"""Authoritative add-on payment facts; never grant rights from a preview."""
from datetime import timedelta
from decimal import Decimal, InvalidOperation
import re

from paddle_api import PaddleFault, provider_id
from paddle_addon_dispatch import expected_request, observe_addon_response
from paddle_addon_preview import addon_context
from paddle_payment import PaymentEvidenceFault, require, money, one, same_one, checked_price, timestamp, iso, totals
from paddle_upgrade import period
from paddle_upgrade_payment import _captures


def addon_payment_observation(permit,transaction,subscription,adjustments):
    """Normalize complete owned reads into a PII-free financial receipt."""
    try:return _observation(permit,transaction,subscription,adjustments)
    except (KeyError,TypeError,ValueError,AttributeError,InvalidOperation,PaddleFault):
        raise PaymentEvidenceFault('addon_payment_evidence_invalid') from None


def _observation(permit,transaction,subscription,adjustments):
    require(permit['state'] in ('dispatching','uncertain','observed'))
    context=permit['context'];body=expected_request(context,permit)
    _,_,old_start,old_end,calculated,expires=addon_context(context)
    intent,offer,approved=context['intent'],context['offer'],permit['preview_projection']
    require(offer['environment']==intent['environment']==context['target']['environment'])
    require(approved['subscription_id']==intent['subscription_id'] and approved['customer_id']==intent['customer_id']
        and approved['added_price_id']==offer['provider_price_id'] and approved['currency']=='USD')
    observe_addon_response(context,body,subscription)
    transaction_id=provider_id(transaction['id'],'txn')
    require(transaction_id!=intent['transaction_id'] and transaction['customer_id']==intent['customer_id']
        and transaction['subscription_id']==intent['subscription_id'] and transaction['custom_data']==body['custom_data'])
    require(transaction['status']=='completed','addon_payment_not_completed')
    require(transaction['origin']=='subscription_update' and transaction['currency_code']=='USD'
        and transaction['collection_mode']=='automatic' and transaction['discount_id'] is None)
    # Even pending, rejected or warning adjustments require separate review.
    # They cannot silently become a fresh entitlement on this admission path.
    require(adjustments==[],'addon_payment_adjusted')
    authorized,deadline=timestamp(permit['authorized_at']),timestamp(permit['send_before'])
    require(calculated<=authorized<deadline<=expires and deadline-authorized<=timedelta(seconds=30))
    created,updated=timestamp(transaction['created_at']),timestamp(transaction['updated_at'])
    upper=deadline+timedelta(seconds=60)
    require(authorized<=created<upper and created<=updated)
    start,end=period(transaction['billing_period'])
    require(timestamp(approved['effective_at'])<=start<upper and end==old_end==timestamp(approved['paid_end']))
    full,charge=money(offer['amount_minor']),money(approved['charge_minor'])
    credit,due=money(approved['existing_credit_applied_minor']),money(approved['due_now_minor'])
    require(0<=credit<=charge<=full and due==charge-credit)
    item=one(transaction['items']);line=one(transaction['details']['line_items'])
    line_id=provider_id(line['id'],'txnitm')
    checked_price(item['price'],offer)
    require(same_one(item['quantity']) and same_one(line['quantity']) and line['price_id']==offer['provider_price_id']
        and line['product']['id']==offer['product_id'])
    proration=line['proration']
    require(item['proration']==proration and period(proration['billing_period'])==(start,end))
    rate=proration['rate']
    require(isinstance(rate,str) and re.fullmatch(r'(0|1)(\.[0-9]{1,18})?',rate) and 0<Decimal(rate)<=1)
    duration=(old_end-old_start)//timedelta(microseconds=1)
    remaining=(end-start)//timedelta(microseconds=1)
    tolerance=(full*60000000+duration-1)//duration+1
    require(abs(charge-full*remaining//duration)<=tolerance
        and abs(Decimal(rate)-Decimal(remaining)/duration)<=Decimal(60000000)/duration+Decimal('0.000001'),
        'addon_payment_not_prorated')
    totals(line['totals'],charge)
    total=transaction['details']['totals'];totals(total,charge)
    require(all(money(total[key])==money(line['totals'][key]) for key in ('subtotal','tax','total')))
    require(total['currency_code']=='USD' and money(total['balance'])==0 and money(total['credit'])==credit
        and money(total['credit_to_balance'])==0 and money(total['grand_total'])==due,'addon_payment_terms_changed')
    paid_at=_captures(transaction,due,created,updated)
    invoice=transaction['invoice_id']
    if invoice is not None:provider_id(invoice,'inv')
    else:
        invoice=transaction['invoice_number']
        require(isinstance(invoice,str) and re.fullmatch(r'[A-Za-z0-9_-]{1,128}',invoice))
    return dict(preparation_id=context['id'],dispatch_id=permit['dispatch_id'],quote_sha256=permit['quote_sha256'],
        transaction_id=transaction_id,subscription_id=intent['subscription_id'],customer_id=intent['customer_id'],
        invoice_id=invoice,line_id=line_id,provider_price_id=offer['provider_price_id'],product_id=offer['product_id'],currency='USD',
        full_amount_minor=str(full),charge_minor=str(charge),existing_credit_applied_minor=str(credit),due_minor=str(due),
        paid_at=paid_at,provider_first_billed_at=iso(timestamp(intent['anchor'])),paid_start=iso(start),paid_end=iso(end))


def read_addon_payment(api,permit,transaction_id):
    """Only GETs: retrying evidence reads never permits another mutation."""
    context=permit['context']
    require(api.configuration.target==context['target'])
    transaction_id=provider_id(transaction_id,'txn')
    transaction=api.get('transactions',transaction_id)
    subscription=api.get('subscriptions',context['intent']['subscription_id'])
    hashes=[transaction.sha256,subscription.sha256];adjustments=[];after=None
    for _ in range(100):
        page=api.transaction_adjustments(transaction_id,after)
        hashes.append(page.sha256);adjustments.extend(page.items)
        if page.after is None:break
        after=page.after
    else:raise PaymentEvidenceFault('addon_adjustments_scan_incomplete')
    return addon_payment_observation(permit,transaction.data,subscription.data,adjustments),hashes
