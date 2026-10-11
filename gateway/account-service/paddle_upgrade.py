"""Read-only provider upgrade preview, pinned to the private SQL preparation.

No update/charge endpoint exists here. A passing synthetic fixture is not proof
that Paddle implements the approved billing reset for every plan combination.
"""
from copy import deepcopy
import calendar
from datetime import timedelta
from decimal import Decimal, InvalidOperation
import re

from paddle_api import PaddleFault, provider_id
from paddle_payment import PaymentEvidenceFault, require, money, one, same_one, timestamp, iso
from paddle_subscription import subscription_observation


def signed_money(value):
    require(isinstance(value, str) and re.fullmatch(r'0|-?[1-9][0-9]{0,11}', value))
    return int(value)


def period(value):
    require(isinstance(value, dict) and set(value) == {'starts_at', 'ends_at'})
    start, end = timestamp(value['starts_at']), timestamp(value['ends_at'])
    require(start < end)
    return start, end


def same_totals(value, amount):
    require(isinstance(value, dict) and money(value.get('discount')) == 0
            and signed_money(value.get('total')) == amount
            and signed_money(value.get('subtotal')) + signed_money(value.get('tax')) == amount)


def month_boundary(anchor, months):
    index = anchor.year * 12 + anchor.month - 1 + months
    year, month = divmod(index, 12)
    return anchor.replace(year=year, month=month+1, day=min(anchor.day, calendar.monthrange(year, month+1)[1]))


def preview_upgrade(api, context):
    """Verify current ownership before sending the fixed read-only PATCH preview."""
    try:
        require(context['target'] == api.configuration.target)
        intent, offer = context['intent'], context['offer']
        require(offer['kind'] == 'base' and offer['environment'] == intent['environment'])
        require(timestamp(context['quote']['calculated_at']) < timestamp(context['expires_at']))
        items = None
        if intent.get('addon_offers'):
            from paddle_upgrade_items import upgrade_item_contract
            items = upgrade_item_contract(context)['items']
        current = api.get('subscriptions', intent['subscription_id'])
        observed = subscription_observation(context['target'], intent, current.data)
        require(observed['state'] == 'active' and observed['cancel_at'] is None, 'upgrade_subscription_unavailable')
        require(period(current.data['current_billing_period']) == period(context['old_billing_period']))
        result = api.preview_subscription_upgrade(intent['subscription_id'], offer['provider_price_id'], context['next_billed_at'], items=items)
        return upgrade_preview_observation(context, result.data), result.sha256
    except (KeyError, TypeError, ValueError, AttributeError, InvalidOperation):
        raise PaymentEvidenceFault('upgrade_preview_invalid') from None


def upgrade_preview_observation(context, value):
    try:
        if context['intent'].get('addon_offers'):
            from paddle_upgrade_items_preview import upgrade_items_preview_observation
            return upgrade_items_preview_observation(context, value)
        return _preview(context, value)
    except (KeyError, TypeError, ValueError, AttributeError, InvalidOperation, PaddleFault):
        raise PaymentEvidenceFault('upgrade_preview_invalid') from None


def _preview(context, value):
    intent, offer, quote = context['intent'], context['offer'], context['quote']
    desired_end = timestamp(context['next_billed_at'])
    calculated = timestamp(quote['calculated_at'])
    span = {'month': 1, 'year': 12}.get(offer['billing_cycle'])
    require(span is not None and desired_end == month_boundary(calculated, span), 'upgrade_reset_not_supported')
    # Reuse the established owner, custom-data, price, quantity and tax checks.
    changed_intent = deepcopy(intent) | {'offer': offer}
    # Paddle's preview schema has no required subscription id. Identity comes
    # from the fixed preview endpoint, after the authoritative ownership GET.
    require('id' not in value or value['id'] == intent['subscription_id'])
    observed = subscription_observation(context['target'], changed_intent, value | {'id': intent['subscription_id']})
    require(observed['state'] == 'active' and observed['cancel_at'] is None)
    require(timestamp(value['next_billed_at']) == desired_end)
    require(period(value['current_billing_period'])[1] == desired_end)
    new_price = money(offer['amount_minor'])
    require(new_price > 0)
    immediate = value['immediate_transaction']
    billing_start, billing_end = period(immediate['billing_period'])
    # Paddle samples the preview after the committed local calculation. This
    # allows that read latency, not an old/future unrelated billing interval.
    require(calculated <= billing_start < min(calculated + timedelta(seconds=60), timestamp(context['expires_at']))
            and billing_end == desired_end, 'upgrade_reset_not_supported')
    details = immediate['details']
    lines = details['line_items']
    require(isinstance(lines, list) and len(lines) in (1, 2))
    line = one([item for item in lines if item['price_id'] == offer['provider_price_id']])
    require(line['price_id'] == offer['provider_price_id'] and same_one(line['quantity'])
            and line['product']['id'] == offer['product_id'])
    same_totals(line['totals'], new_price)
    proration = line.get('proration')
    require(isinstance(proration, dict))
    line_start, line_end = period(proration['billing_period'])
    require(calculated <= line_start < min(calculated + timedelta(seconds=60), timestamp(context['expires_at']))
            and line_end == billing_end)
    rate = proration.get('rate')
    require(isinstance(rate, str) and re.fullmatch(r'(0|1)(\.[0-9]{1,18})?', rate)
            and Decimal(rate) > 0 and Decimal(rate) <= 1)
    totals = details['totals']
    require(totals['currency_code'] == 'USD')
    # Paddle represents credit either by a negative old-price line or by an
    # adjustment to the settled old transaction. Never count both forms.
    old_start, old_end = period(context['old_billing_period'])
    credit, credit_start, credit_end = 0, billing_start, old_end
    negative_line = len(lines) == 2
    if negative_line:
        require(immediate['adjustments'] == [])
        old_line = one([item for item in lines if item is not line])
        require(old_line['price_id'] == intent['offer']['provider_price_id']
                and old_line['product']['id'] == intent['offer']['product_id']
                and type(old_line['quantity']) is int and old_line['quantity'] == -1)
        credit = -signed_money(old_line['totals']['total'])
        require(credit >= 0 and signed_money(old_line['totals']['subtotal']) <= 0
                and signed_money(old_line['totals']['tax']) <= 0)
        same_totals(old_line['totals'], -credit)
        credit_start, credit_end = period(old_line['proration']['billing_period'])
    elif immediate['adjustments'] != []:
        adjustment = one(immediate['adjustments'])
        require(provider_id(adjustment['transaction_id'], 'txn') == context['old_transaction_id'])
        adjusted = one(adjustment['items'])
        require(adjusted['item_id'] == context['old_line_id'] and adjusted['type'] == 'proration')
        credit = money(adjusted['totals']['total'])
        require(money(adjusted['totals']['subtotal']) + money(adjusted['totals']['tax']) == credit)
        require(money(adjustment['totals']['total']) == credit and adjustment['totals']['currency_code'] == 'USD'
                and all(adjustment['totals'][key] == adjusted['totals'][key] for key in ('subtotal','tax','total')))
        credit_start, credit_end = period(adjusted['proration']['billing_period'])
    require(calculated <= credit_start < min(calculated + timedelta(seconds=60), timestamp(context['expires_at']))
            and credit_end == old_end and old_start <= credit_start < old_end)
    old_price = money(intent['offer']['amount_minor'])
    require(credit <= old_price)
    duration = (old_end-old_start) // timedelta(microseconds=1)
    remaining = (old_end-credit_start) // timedelta(microseconds=1)
    # Paddle prorates to the minute. Allow at most one minute of provider
    # boundary rounding plus one currency minor unit, not an arbitrary credit.
    expected = old_price * remaining // duration
    tolerance = (old_price * 60000000 + duration - 1) // duration + 1
    require(abs(credit-expected) <= tolerance, 'upgrade_credit_not_prorated')
    net = new_price-credit
    applied_credit, due = money(totals['credit']), money(totals['grand_total'])
    if negative_line:
        same_totals(totals, net)
        require(money(totals['credit_to_balance']) == max(0, -net)
                and due == max(0, net)-applied_credit)
        existing_credit = applied_credit
    else:
        same_totals(totals, new_price)
        require(money(totals['credit_to_balance']) == 0
                and new_price-applied_credit == due
                and applied_credit >= min(new_price, credit), 'upgrade_credit_not_applied')
        existing_credit = applied_credit-min(new_price, credit)
    require(money(totals['balance']) == due)
    summary = value['update_summary']
    require(all(summary[key]['currency_code'] == 'USD' for key in ('credit', 'charge', 'result')))
    # Official examples use both a negative credit component and a positive
    # credit magnitude. Reconcile the magnitude with actual adjustment lines.
    require(abs(signed_money(summary['credit']['amount'])) == credit
            and money(summary['charge']['amount']) == new_price)
    require(summary['result']['action'] == ('charge' if net >= 0 else 'credit')
            and abs(signed_money(summary['result']['amount'])) == abs(net))

    recurring = value['recurring_transaction_details']
    recurring_line = one(recurring['line_items'])
    require(recurring_line['price_id'] == offer['provider_price_id'] and same_one(recurring_line['quantity'])
            and recurring_line['product']['id'] == offer['product_id'])
    same_totals(recurring_line['totals'], new_price)
    same_totals(recurring['totals'], new_price)
    require(recurring['totals']['currency_code'] == 'USD')
    upcoming = value['next_transaction']
    require(period(upcoming['billing_period']) == (desired_end, month_boundary(calculated, span*2))
            and upcoming['adjustments'] == [])
    same_totals(upcoming['details']['totals'], new_price)
    require(upcoming['details']['totals']['currency_code'] == 'USD')
    upcoming_line = one(upcoming['details']['line_items'])
    require(upcoming_line['price_id'] == offer['provider_price_id'] and same_one(upcoming_line['quantity'])
            and upcoming_line['product']['id'] == offer['product_id'])
    same_totals(upcoming_line['totals'], new_price)
    return {'subscription_id': intent['subscription_id'], 'customer_id': intent['customer_id'],
        'currency': 'USD', 'new_price_id': offer['provider_price_id'], 'old_transaction_id': context['old_transaction_id'],
        'old_line_id': context['old_line_id'], 'new_cycle_amount_minor': str(new_price), 'old_credit_minor': str(credit),
        'existing_credit_applied_minor': str(existing_credit), 'due_minor': str(due),
        'future_credit_minor': str(max(0, credit-new_price)), 'recurring_amount_minor': str(new_price),
        'effective_at': iso(billing_start), 'next_billed_at': iso(desired_end)}
