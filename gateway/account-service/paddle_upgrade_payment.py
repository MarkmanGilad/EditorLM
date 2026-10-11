"""Authoritative upgrade financial evidence; no grants or provider mutations.

The durable SQL send permit supplies the consented terms. A completed transaction
and actual adjustments are checked independently of preview/update responses.
The runtime worker submits this evidence through its event-owned SQL boundary.
"""
from datetime import timedelta
from decimal import Decimal, InvalidOperation
import re
from uuid import UUID

from paddle_api import PaddleFault, provider_id
from paddle_payment import PaymentEvidenceFault, require, money, one, checked_price, timestamp, iso
from paddle_upgrade import period, same_totals, signed_money, month_boundary
from paddle_upgrade_dispatch import expected_request, observe_upgrade_response


def _proration(value, lower, upper, end):
    require(isinstance(value, dict))
    rate = value['rate']
    require(isinstance(rate, str) and re.fullmatch(r'(0|1)(\.[0-9]{1,18})?', rate)
            and 0 < Decimal(rate) <= 1)
    start, stop = period(value['billing_period'])
    require(lower <= start < upper and stop == end)


def _captures(transaction, due, created, updated):
    attempts = transaction['payments']
    require(isinstance(attempts, list) and len(attempts) <= 100)
    seen, captured, amount = set(), [], 0
    for attempt in attempts:
        identifier = attempt['payment_attempt_id']
        require(isinstance(identifier, str) and str(UUID(identifier)) == identifier and identifier not in seen)
        seen.add(identifier)
        if attempt['status'] == 'captured':
            at = timestamp(attempt['captured_at'])
            require(created <= at <= updated)
            captured.append(at)
            amount += money(attempt['amount'])
        else:
            require(attempt['status'] in {'error', 'authorized', 'authorized_flagged', 'canceled',
                'action_required', 'pending_no_action_required', 'created', 'dropped', 'unknown'}
                and attempt['captured_at'] is None)
    require(amount == due and (due == 0 or captured), 'upgrade_payment_not_captured')
    billed = timestamp(transaction['billed_at'])
    require(created <= billed <= updated)
    # A fully credit-funded completed transaction has no invented card capture.
    return iso(max(captured) if captured else billed)


def upgrade_payment_observation(permit, transaction, subscription, old_adjustments, new_adjustments):
    """Inputs must be complete authoritative reads, not webhook/browser fields."""
    try:
        if permit['context']['intent'].get('addon_offers'):
            from paddle_upgrade_items_payment import upgrade_items_payment_observation
            return upgrade_items_payment_observation(permit, transaction, subscription, old_adjustments, new_adjustments)
        return _observation(permit, transaction, subscription, old_adjustments, new_adjustments)
    except (KeyError, TypeError, ValueError, AttributeError, InvalidOperation, PaddleFault):
        raise PaymentEvidenceFault('upgrade_payment_evidence_invalid') from None


def _observation(permit, transaction, subscription, old_adjustments, new_adjustments):
    require(permit['state'] in {'dispatching', 'uncertain', 'observed'})
    context = permit['context']
    body = expected_request(context, permit)
    approved, intent, offer = permit['preview_projection'], context['intent'], context['offer']
    require(offer['environment'] == intent['environment'] == context['target']['environment'])
    require(approved['subscription_id'] == intent['subscription_id']
            and approved['customer_id'] == intent['customer_id'] and approved['currency'] == 'USD'
            and approved['new_price_id'] == offer['provider_price_id']
            and approved['old_transaction_id'] == context['old_transaction_id']
            and approved['old_line_id'] == context['old_line_id'])
    observe_upgrade_response(context, body, subscription)
    transaction_id = provider_id(transaction['id'], 'txn')
    require(transaction_id != context['old_transaction_id']
            and transaction_id != intent['transaction_id']
            and transaction['customer_id'] == intent['customer_id']
            and transaction['subscription_id'] == intent['subscription_id']
            and transaction['custom_data'] == body['custom_data'])
    require(transaction['status'] == 'completed', 'upgrade_payment_not_completed')
    require(transaction['origin'] == 'subscription_update' and transaction['currency_code'] == 'USD'
            and transaction['collection_mode'] == 'automatic' and transaction['discount_id'] is None)
    # Include every adjustment action/status in the read. Refunded/disputed new
    # charges and altered old charges need separate review, never a fresh grant.
    require(new_adjustments == [] and isinstance(old_adjustments, list))
    authorized, deadline = timestamp(permit['authorized_at']), timestamp(permit['send_before'])
    calculated, expiry = timestamp(context['quote']['calculated_at']), timestamp(context['expires_at'])
    require(calculated <= authorized < deadline <= expiry)
    created, updated = timestamp(transaction['created_at']), timestamp(transaction['updated_at'])
    # A bounded provider processing interval after the one permitted send. It
    # permits delayed observation, never a future unrelated subscription change.
    upper = deadline + timedelta(seconds=60)
    require(authorized <= created < upper and created <= updated)
    starts, ends = period(transaction['billing_period'])
    require(calculated <= starts < upper and ends == timestamp(context['next_billed_at'])
            and ends == timestamp(approved['next_billed_at'])
            and ends == month_boundary(calculated, {'month': 1, 'year': 12}[offer['billing_cycle']]))
    new_amount = money(approved['new_cycle_amount_minor'])
    credit, cash_credit = money(approved['old_credit_minor']), money(approved['existing_credit_applied_minor'])
    due, future = money(approved['due_minor']), money(approved['future_credit_minor'])
    require(new_amount == money(offer['amount_minor']) == money(approved['recurring_amount_minor'])
            and due == max(0, new_amount-credit)-cash_credit and future == max(0, credit-new_amount))
    details = transaction['details']
    lines, items = details['line_items'], transaction['items']
    require(isinstance(lines, list) and len(lines) in (1, 2) and isinstance(items, list) and len(items) == len(lines))
    new_line = one([line for line in lines if line['price_id'] == offer['provider_price_id']])
    identifiers = [provider_id(line['id'], 'txnitm') for line in lines]
    require(len(set(identifiers)) == len(lines))
    old_end = period(context['old_billing_period'])[1]
    for line in lines:
        is_new = line is new_line
        terms = offer if is_new else intent['offer']
        quantity, amount, end = (1, new_amount, ends) if is_new else (-1, -credit, old_end)
        require(line['price_id'] == terms['provider_price_id'] and line['product']['id'] == terms['product_id']
                and type(line['quantity']) is int and line['quantity'] == quantity)
        same_totals(line['totals'], amount)
        require(all((signed_money(line['totals'][key]) >= 0 if is_new else signed_money(line['totals'][key]) <= 0)
                    for key in ('subtotal', 'tax')))
        _proration(line['proration'], calculated, upper, end)
        item = one([item for item in items if item['price']['id'] == terms['provider_price_id']])
        checked_price(item['price'], terms)
        require(type(item['quantity']) is int and item['quantity'] == quantity and item['proration'] == line['proration'])
    adjustment_id = None
    if len(lines) == 2:
        require(old_adjustments == [])  # Never count both credit representations.
        expected_total, applied, credit_to_balance = new_amount-credit, cash_credit, future
    else:
        if credit:
            adjustment = one(old_adjustments)
            adjustment_id = provider_id(adjustment['id'], 'adj')
            require(adjustment['action'] == 'credit' and adjustment['status'] == 'approved'
                    and adjustment['credit_applied_to_balance'] is True
                    and adjustment['transaction_id'] == context['old_transaction_id']
                    and adjustment['customer_id'] == intent['customer_id']
                    and adjustment['subscription_id'] == intent['subscription_id']
                    and adjustment['currency_code'] == 'USD' and adjustment['reason'] == 'subscription_update'
                    and authorized <= timestamp(adjustment['created_at']) < upper)
            part = one(adjustment['items'])
            provider_id(part['id'], 'adjitm')
            require(part['item_id'] == context['old_line_id'] and part['type'] == 'proration')
            _proration(part['proration'], calculated, upper, old_end)
            require(money(part['totals']['total']) == credit
                    and money(part['totals']['subtotal']) + money(part['totals']['tax']) == credit
                    and adjustment['totals']['currency_code'] == 'USD'
                    and all(adjustment['totals'][key] == part['totals'][key] for key in ('subtotal', 'tax', 'total')))
        else:
            require(old_adjustments == [])
        expected_total, applied, credit_to_balance = new_amount, min(new_amount, credit)+cash_credit, 0
    totals = details['totals']
    same_totals(totals, expected_total)
    require(all(sum(signed_money(line['totals'][key]) for line in lines) == signed_money(totals[key])
                for key in ('subtotal', 'tax', 'total')))
    require(totals['currency_code'] == 'USD' and money(totals['balance']) == 0
            and money(totals['credit']) == applied and money(totals['credit_to_balance']) == credit_to_balance
            and money(totals['grand_total']) == due, 'upgrade_payment_terms_changed')
    paid_at = _captures(transaction, due, created, updated)
    invoice = transaction['invoice_id']
    if invoice is not None:
        provider_id(invoice, 'inv')
    else:
        invoice = transaction['invoice_number']
        require(isinstance(invoice, str) and re.fullmatch(r'[A-Za-z0-9_-]{1,128}', invoice))
    return {'preparation_id': context['id'], 'dispatch_id': permit['dispatch_id'], 'quote_sha256': permit['quote_sha256'],
        'transaction_id': transaction_id, 'subscription_id': intent['subscription_id'], 'customer_id': intent['customer_id'],
        'invoice_id': invoice, 'line_id': new_line['id'], 'adjustment_id': adjustment_id,
        'provider_price_id': offer['provider_price_id'], 'product_id': offer['product_id'], 'currency': 'USD',
        'new_cycle_amount_minor': str(new_amount), 'old_credit_minor': str(credit),
        'existing_credit_applied_minor': str(cash_credit), 'due_minor': str(due), 'future_credit_minor': str(future),
        'paid_at': paid_at, 'provider_first_billed_at': iso(timestamp(intent['anchor'])),
        'credit_anchor': iso(calculated), 'paid_start': iso(starts), 'paid_end': iso(ends)}


def read_upgrade_payment(api, permit, transaction_id):
    """Read-only retry: missing/incomplete evidence leaves the send unresolved.

    Candidate identity comes from the event/reconciliation queue. No list result
    or HTTP failure can release the barrier or authorize a repeat PATCH.
    """
    context = permit['context']
    if context['intent'].get('addon_offers'):
        from paddle_upgrade_items_payment import read_upgrade_items_payment
        return read_upgrade_items_payment(api, permit, transaction_id)
    require(api.configuration.target == context['target'])
    transaction = api.get('transactions', transaction_id)
    subscription = api.get('subscriptions', context['intent']['subscription_id'])
    hashes = [transaction.sha256, subscription.sha256]
    def adjustments(identifier):
        collected, after = [], None
        for _ in range(100):
            page = api.transaction_adjustments(identifier, after)
            hashes.append(page.sha256)
            collected.extend(page.items)
            if page.after is None:
                return collected
            after = page.after
        raise PaymentEvidenceFault('upgrade_adjustments_scan_incomplete')
    old = adjustments(context['old_transaction_id'])
    new = adjustments(transaction_id)
    observation = upgrade_payment_observation(permit, transaction.data, subscription.data, old, new)
    return observation, hashes
