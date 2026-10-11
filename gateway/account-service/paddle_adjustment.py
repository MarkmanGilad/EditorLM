"""Normalize authoritative adjustment facts without deciding credit disposition."""
from decimal import Decimal
import re
from paddle_api import PaddleFault, provider_id
from paddle_payment import PaymentEvidenceFault, require, money, timestamp, iso

ACTIONS = {'refund', 'credit', 'credit_reverse', 'chargeback', 'chargeback_reverse',
           'chargeback_warning', 'chargeback_warning_reverse'}
STATUSES = {'pending_approval', 'approved', 'rejected', 'reversed'}


def totals(value):
    require(isinstance(value, dict))
    subtotal, tax, total = (money(value[key]) for key in ('subtotal', 'tax', 'total'))
    require(subtotal + tax == total)
    return dict(subtotal_minor=str(subtotal), tax_minor=str(tax), total_minor=str(total))


def adjustment_observation(value):
    """Omit free-form reasons, payout details and other unnecessary metadata."""
    try:
        identifier = provider_id(value['id'], 'adj')
        transaction = provider_id(value['transaction_id'], 'txn')
        customer = provider_id(value['customer_id'], 'ctm')
        subscription = value['subscription_id']
        if subscription is not None:
            provider_id(subscription, 'sub')
        require(value['action'] in ACTIONS and value['status'] in STATUSES
                and value['type'] in (None, 'full', 'partial') and value['currency_code'] == 'USD')
        created, updated = timestamp(value['created_at']), timestamp(value['updated_at'])
        require(created <= updated)
        require(value['totals']['currency_code'] == value['currency_code'])
        total = totals(value['totals'])
        require(isinstance(value['items'], list) and 1 <= len(value['items']) <= 100)
        items, ids = [], set()
        for item in value['items']:
            item_id, line_id = provider_id(item['id'], 'adjitm'), provider_id(item['item_id'], 'txnitm')
            require(item_id not in ids)
            ids.add(item_id)
            require(item['type'] in ('full', 'partial', 'tax', 'proration'))
            amount = item['amount']
            if amount is not None:
                money(amount)
            require(item['type'] != 'partial' or amount is not None)
            item_totals = totals(item['totals'])
            if item['type'] == 'partial':
                require(amount == item_totals['total_minor'])
            if item['type'] == 'tax':
                require(item_totals['subtotal_minor'] == '0')
            proration = item['proration']
            if item['type'] == 'proration':
                # Retain the bounded period/rate needed to distinguish upgrade
                # credit from an unrelated refund; do not infer either here.
                require(isinstance(proration, dict) and isinstance(proration['rate'], str)
                        and re.fullmatch(r'(0|1)(\.[0-9]{1,18})?', proration['rate'])
                        and 0 <= Decimal(proration['rate']) <= 1)
                start = timestamp(proration['billing_period']['starts_at'])
                end = timestamp(proration['billing_period']['ends_at'])
                require(start < end)
                proration = dict(rate=proration['rate'], starts_at=iso(start), ends_at=iso(end))
            else:
                require(proration is None)
            items.append(dict(id=item_id, line_id=line_id, type=item['type'], amount_minor=amount,
                              proration=proration, **item_totals))
        for key in ('subtotal_minor', 'tax_minor', 'total_minor'):
            require(sum(int(item[key]) for item in items) == int(total[key]))
        return dict(id=identifier, transaction_id=transaction, customer_id=customer, subscription_id=subscription,
                    action=value['action'], status=value['status'], type=value['type'], currency='USD',
                    created_at=iso(created), updated_at=iso(updated), items=sorted(items, key=lambda item: item['id']), **total)
    except (KeyError, TypeError, ValueError, AttributeError, PaddleFault, PaymentEvidenceFault):
        raise PaymentEvidenceFault('payment_adjustment_evidence_invalid') from None
