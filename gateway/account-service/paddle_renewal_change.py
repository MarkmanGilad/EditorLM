"""Provider previews for changes effective only at the next paid renewal.

This module neither updates Paddle nor writes entitlements. Changing provider
items with do_not_bill is not evidence of payment for the future plan.
"""
from datetime import timedelta

from paddle_api import PaddleFault
from paddle_payment import PaymentEvidenceFault, require, money, timestamp, iso
from paddle_subscription import subscription_observation
from paddle_upgrade import period, month_boundary, signed_money
from paddle_deferred_items import deferred_subscription_intent, deferred_items, full_period_details


def _context(context):
    intent, offer = context['intent'], context['offer']
    require(offer['kind'] == 'base' and offer['environment'] == intent['environment'])
    start, end = period(context['old_billing_period'])
    at, expires = timestamp(context['calculated_at']), timestamp(context['expires_at'])
    require(start <= at < expires <= end - timedelta(minutes=30), 'renewal_change_too_late')
    require(timestamp(context['next_billed_at']) == end, 'renewal_change_period_changed')
    span = {'month': 1, 'year': 12}.get(offer['billing_cycle'])
    require(span is not None and money(offer['amount_minor']) > 0)
    return intent, offer, start, end, span


def preview_renewal_change(api, context):
    """Read current ownership, then ask only the non-mutating preview endpoint."""
    try:
        require(context['target'] == api.configuration.target)
        intent, _, start, end, _ = _context(context)
        current = api.get('subscriptions', intent['subscription_id'])
        state = subscription_observation(context['target'], intent, current.data)
        require(state['state'] == 'active' and state['cancel_at'] is None)
        require(period(current.data['current_billing_period']) == (start, end)
                and timestamp(current.data['next_billed_at']) == end, 'renewal_change_period_changed')
        response = api.preview_subscription_renewal_change(intent['subscription_id'],
            context['offer']['provider_price_id'], context['next_billed_at'], items=deferred_items(context))
        return renewal_preview_observation(context, response.data), response.sha256
    except (KeyError, TypeError, ValueError, AttributeError):
        raise PaymentEvidenceFault('renewal_change_preview_invalid') from None


def renewal_preview_observation(context, value):
    try:
        intent, offer, start, end, span = _context(context)
        require('id' not in value or value['id'] == intent['subscription_id'])
        changed = deferred_subscription_intent(context)
        state = subscription_observation(context['target'], changed, value | {'id': intent['subscription_id']})
        require(state['state'] == 'active' and state['cancel_at'] is None)
        require(period(value['current_billing_period']) == (start, end)
                and timestamp(value['next_billed_at']) == end, 'renewal_change_period_changed')
        require(value['immediate_transaction'] is None, 'renewal_change_immediate_charge')
        summary = value['update_summary']
        if summary is not None:
            require(all(summary[key]['currency_code'] == 'USD' and signed_money(summary[key]['amount']) == 0
                        for key in ('credit', 'charge', 'result')), 'renewal_change_proration')
            require(summary['result']['action'] in ('charge', 'credit'))
        upcoming = value['next_transaction']
        next_end = month_boundary(end, span)
        require(period(upcoming['billing_period']) == (end, next_end) and upcoming['adjustments'] == [])
        amount, credit = full_period_details(upcoming['details'], changed, (end, next_end), with_balance=True)
        # Recurring totals may omit transaction-only balance/credit fields.
        recurring = value['recurring_transaction_details']
        recurring_amount, _ = full_period_details(recurring, changed, (end, next_end))
        require(recurring_amount == amount)
        return {'subscription_id': intent['subscription_id'], 'customer_id': intent['customer_id'],
            'old_price_id': intent['offer']['provider_price_id'], 'new_price_id': offer['provider_price_id'],
            'currency': 'USD', 'due_now_minor': '0', 'credit_now_minor': '0',
            'recurring_amount_minor': str(amount), 'existing_credit_applied_minor': str(credit),
            'next_due_minor': str(amount-credit), 'effective_at': iso(end), 'next_period_end': iso(next_end)}
    except (KeyError, TypeError, ValueError, AttributeError, PaddleFault):
        raise PaymentEvidenceFault('renewal_change_preview_invalid') from None
