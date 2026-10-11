"""Map authoritative Paddle GET results to the existing settlement contract.

This module never trusts browser completion or webhook financial fields. The
caller must fetch the transaction using the isolated server API and resolve its
purchase from the database, then submit the projection under a live event lease.
No ledger access or provider requests happen here.
"""
from datetime import datetime, timezone
import re

from paddle_api import PaddleFault, provider_id


class PaymentEvidenceFault(Exception):
    def __init__(self, code='payment_evidence_invalid'):
        self.code = code
        super().__init__(code)


def require(condition, code='payment_evidence_invalid'):
    if not condition:
        raise PaymentEvidenceFault(code)


def timestamp(value):
    require(isinstance(value, str) and re.fullmatch(
        r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})', value))
    try:
        return datetime.fromisoformat(value.replace('Z', '+00:00')).astimezone(timezone.utc)
    except (ValueError, OverflowError):
        raise PaymentEvidenceFault() from None


def iso(value):
    return value.isoformat(timespec='microseconds').replace('+00:00', 'Z')


def money(value):
    require(isinstance(value, str) and re.fullmatch(r'0|[1-9][0-9]{0,11}', value))
    return int(value)


def one(items):
    require(isinstance(items, list) and len(items) == 1 and isinstance(items[0], dict))
    return items[0]


def same_one(value):
    return type(value) is int and value == 1


def tags(target, intent):
    return {'editorlm_account_id': intent['account_id'], 'editorlm_environment': target['environment'],
            'editorlm_project_ref': target['project_ref'], 'editorlm_intent_id': intent['id'],
            'editorlm_dispatch_id': intent['dispatch_id']}


def provider_tags(target, intent):
    """Only durable SQL terms may extend the original checkout identity."""
    original = tags(target, intent)
    supplied = intent.get('provider_custom_data', original)
    require(isinstance(supplied, dict))
    if supplied == original:
        return original
    if 'editorlm_addon_id' in supplied:
        identifiers = ('editorlm_addon_id', 'editorlm_addon_dispatch_id')
        quote = 'editorlm_addon_quote_sha256'
    elif 'editorlm_renewal_change_id' in supplied:
        identifiers = ('editorlm_renewal_change_id', 'editorlm_renewal_dispatch_id')
        quote = 'editorlm_renewal_quote_sha256'
    else:
        identifiers = ('editorlm_upgrade_id', 'editorlm_upgrade_dispatch_id')
        quote = 'editorlm_upgrade_quote_sha256'
    extra = set(identifiers) | {quote}
    require(set(supplied) == set(original) | extra and all(supplied[key] == value for key, value in original.items()))
    for key in identifiers:
        require(isinstance(supplied[key], str) and re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', supplied[key]))
    require(isinstance(supplied[quote], str) and re.fullmatch(r'[a-f0-9]{64}', supplied[quote]))
    return supplied


def checked_price(value, offer):
    # A paid historical price can now be archived. Its immutable commercial
    # terms still have to match the accepted purchase; no current catalog read
    # or publication state can reinterpret already collected money.
    require(isinstance(value, dict))
    cycle = {'interval': offer['billing_cycle'], 'frequency': 1} if offer['billing_cycle'] in {'month', 'year'} else None
    require(value.get('id') == offer['provider_price_id'] and value.get('product_id') == offer['product_id']
            and value.get('status') in {'active', 'archived'}
            and value.get('unit_price') == {'amount': offer['amount_minor'], 'currency_code': 'USD'}
            and value.get('tax_mode') == 'internal' and value.get('billing_cycle') == cycle
            and value.get('unit_price_overrides') == [] and value.get('trial_period') is None)
    if cycle is not None:
        require(same_one(value['billing_cycle'].get('frequency')))


def totals(value, amount, *, transaction=False):
    require(isinstance(value, dict))
    require(money(value.get('discount')) == 0 and money(value.get('total')) == amount
            and money(value.get('subtotal')) + money(value.get('tax')) == amount)
    if transaction:
        require(value.get('currency_code') == 'USD' and money(value.get('balance')) == 0
                and money(value.get('credit')) == 0 and money(value.get('credit_to_balance')) == 0
                and money(value.get('grand_total')) == amount)


def payment_observation(target, intent, transaction, subscription=None, *, renewal=False):
    """Return the exact SQL observation; exclude PII, card data, URLs and secrets.

    Only the approved single-line base/topup/service path is normalized here.
    Upgrades and adjustments need their separate contracts, never a fabricated
    full-price payment. Incomplete or changed evidence raises a fixed error.
    """
    try:
        return _observation(target, intent, transaction, subscription, renewal)
    except (KeyError, TypeError, ValueError, AttributeError, PaddleFault):
        raise PaymentEvidenceFault() from None


def _observation(target, intent, transaction, subscription, renewal):
    require(isinstance(intent, dict) and isinstance(transaction, dict) and type(renewal) is bool)
    offer = intent['offer']
    require(intent['environment'] == target['environment'] and offer['kind'] in {'base', 'topup', 'service'})
    transaction_id = provider_id(transaction.get('id'), 'txn')
    customer = provider_id(transaction.get('customer_id'), 'ctm')
    require(customer == intent['customer_id'] and transaction.get('custom_data') == provider_tags(target, intent))
    require(transaction.get('status') == 'completed', 'payment_not_completed')
    require(transaction.get('currency_code') == 'USD' and transaction.get('collection_mode') == 'automatic'
            and transaction.get('discount_id') is None)
    if renewal:
        require(offer['kind'] == 'base' and transaction.get('origin') == 'subscription_recurring'
                and transaction_id != intent['transaction_id'])
    else:
        require(transaction.get('origin') == 'api' and transaction_id == intent['transaction_id'])
    item = one(transaction.get('items'))
    require(same_one(item.get('quantity')) and item.get('proration') is None)
    checked_price(item.get('price'), offer)
    details = transaction.get('details')
    require(isinstance(details, dict))
    line = one(details.get('line_items'))
    line_id = provider_id(line.get('id'), 'txnitm')
    require(line.get('price_id') == offer['provider_price_id'] and same_one(line.get('quantity'))
            and line.get('proration') is None and isinstance(line.get('product'), dict)
            and line['product'].get('id') == offer['product_id'])
    amount = money(offer['amount_minor'])
    require(amount > 0)
    totals(line.get('totals'), amount)
    transaction_totals = details.get('totals')
    credit = money(transaction_totals.get('credit'))
    due = amount-credit
    if renewal and credit:
        totals(transaction_totals, amount)
        require(due >= 0 and transaction_totals.get('currency_code') == 'USD'
                and money(transaction_totals.get('balance')) == 0 and money(transaction_totals.get('credit_to_balance')) == 0
                and money(transaction_totals.get('grand_total')) == due)
    else:
        totals(transaction_totals, amount, transaction=True)
    payments = transaction.get('payments')
    require(isinstance(payments, list) and len(payments) <= 100 and (due == 0 or len(payments) > 0))
    captured, seen, paid = [], set(), 0
    for attempt in payments:
        require(isinstance(attempt, dict) and isinstance(attempt.get('payment_attempt_id'), str)
                and re.fullmatch(r'[a-f0-9-]{36}', attempt['payment_attempt_id'])
                and attempt['payment_attempt_id'] not in seen)
        seen.add(attempt['payment_attempt_id'])
        if attempt.get('status') == 'captured':
            captured.append(timestamp(attempt.get('captured_at')))
            paid += money(attempt.get('amount'))
        else:
            require(attempt.get('status') in {'error', 'authorized', 'authorized_flagged', 'canceled', 'action_required', 'pending_no_action_required', 'created', 'dropped', 'unknown'}
                    and attempt.get('captured_at') is None)
    require(paid == due and (captured or due == 0))
    paid_at = max(captured) if captured else timestamp(transaction.get('billed_at'))
    invoice = transaction.get('invoice_id')
    if invoice is not None:
        provider_id(invoice, 'inv')
    else:
        # invoice_id is deprecated by Paddle. A retained invoice number is
        # still a provider-issued invoice identity in the local SQL contract.
        invoice = transaction.get('invoice_number')
        require(isinstance(invoice, str) and re.fullmatch(r'[A-Za-z0-9_-]{1,128}', invoice))
    subscription_id, state, anchor, starts, ends = None, None, None, None, None
    if offer['kind'] == 'base':
        subscription_id = provider_id(transaction.get('subscription_id'), 'sub')
        if intent.get('subscription_context') is not None:
            from paddle_subscription import subscription_observation
            current = intent['subscription_context']
            require(current['id'] == intent['id'] and current['account_id'] == intent['account_id']
                    and current['customer_id'] == customer and current['subscription_id'] == subscription_id)
            state = subscription_observation(target, current, subscription)['state']
            require(timestamp(subscription['first_billed_at']) == timestamp(intent['provider_anchor']))
            anchor = timestamp(intent['anchor'])
        else:
            require(isinstance(subscription, dict) and subscription.get('id') == subscription_id
                    and subscription.get('customer_id') == customer and subscription.get('custom_data') == provider_tags(target, intent)
                    and subscription.get('currency_code') == 'USD' and subscription.get('collection_mode') == 'automatic')
            state = {'active': 'active', 'past_due': 'retrying', 'canceled': 'ended'}.get(subscription.get('status'))
            require(state is not None, 'payment_subscription_review')
            anchor = timestamp(subscription.get('first_billed_at'))
            cycle = {'interval': offer['billing_cycle'], 'frequency': 1}
            require(subscription.get('billing_cycle') == cycle and same_one(subscription['billing_cycle'].get('frequency')))
        period = transaction.get('billing_period')
        if period is None and not renewal:
            # Initial transactions may omit billing_period. Accept the current
            # provider period only when it is provably the very first period.
            # A repeated initial event after an upgrade may no longer have its
            # first window in current_billing_period. SQL can supply that same
            # transaction's already verified immutable period for replay only.
            period = intent.get('initial_billing_period') or subscription.get('current_billing_period')
        require(isinstance(period, dict))
        starts, ends = timestamp(period.get('starts_at')), timestamp(period.get('ends_at'))
        require(ends > starts and starts >= anchor and (renewal or starts == anchor))
        if renewal:
            require(subscription_id == intent['subscription_id'] and iso(anchor) == iso(timestamp(intent['anchor'])))
    else:
        # A standalone topup transaction need not carry Paddle subscription_id.
        # Its business association is the immutable owner-approved local offer.
        require(transaction.get('subscription_id') is None and transaction.get('billing_period') is None and subscription is None)
        if offer['kind'] == 'topup':
            subscription_id = provider_id(offer.get('subscription_id'), 'sub')
    result = {'status': 'paid', 'currency': 'USD', 'tax_mode': 'included', 'quantity': 1, 'line_count': 1,
            'amount_minor': str(amount), 'customer_id': customer, 'invoice_id': invoice, 'line_id': line_id,
            'product_id': offer['product_id'], 'provider_price_id': offer['provider_price_id'], 'transaction_id': transaction_id,
            'paid_at': iso(paid_at), 'subscription_id': subscription_id, 'subscription_state': state,
            'anchor': iso(anchor) if anchor else None, 'paid_start': iso(starts) if starts else None, 'paid_end': iso(ends) if ends else None}
    if credit:
        result['payment_funding'] = {'cash_minor': str(due), 'credit_minor': str(credit)}
    change=intent.get('renewal_change_id')
    if change is not None:
        require(renewal and offer['kind']=='base' and isinstance(change,str)
                and re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}',change)
                and provider_tags(target,intent).get('editorlm_renewal_change_id')==change)
        result['renewal_change_id']=change
    return result
