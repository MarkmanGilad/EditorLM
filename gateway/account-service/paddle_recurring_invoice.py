"""Full recurring invoice evidence; cash/credit are never invented per item.

Historical local items authorize the invoice. A separate current subscription
context authorizes its present state. This module records no funds or rights.
"""
import re

from paddle_api import PaddleFault,provider_id
from paddle_payment import PaymentEvidenceFault,require,checked_price,provider_tags,money,totals,same_one,timestamp,iso
from paddle_subscription import subscription_observation
from paddle_subscription_items import subscription_offers
from paddle_upgrade import month_boundary,period
from paddle_upgrade_payment import _captures


def recurring_invoice_observation(target,intent,transaction,subscription):
    try:return _observation(target,intent,transaction,subscription)
    except (KeyError,TypeError,ValueError,AttributeError,PaddleFault):
        raise PaymentEvidenceFault('recurring_invoice_invalid') from None


def read_recurring_invoice(api,intent,transaction_id):
    transaction=api.get('transactions',provider_id(transaction_id,'txn'))
    subscription=api.get('subscriptions',provider_id(intent['subscription_id'],'sub'))
    return recurring_invoice_observation(api.configuration.target,intent,transaction.data,subscription.data),[transaction.sha256,subscription.sha256]


def _observation(target,intent,transaction,subscription):
    offers=subscription_offers(intent)
    require(2<=len(offers)<=100 and intent['environment']==target['environment'])
    identifier=provider_id(transaction['id'],'txn')
    customer=provider_id(transaction['customer_id'],'ctm')
    subscription_id=provider_id(transaction['subscription_id'],'sub')
    correlation=provider_tags(target,intent)
    require(transaction['status']=='completed' and transaction['origin']=='subscription_recurring'
        and identifier!=intent['transaction_id'] and customer==intent['customer_id']
        and subscription_id==intent['subscription_id'] and transaction['custom_data']==correlation
        and transaction['currency_code']=='USD' and transaction['collection_mode']=='automatic'
        and transaction['discount_id'] is None)
    expected={offer['provider_price_id']:offer for offer in offers}
    items=transaction['items']
    require(isinstance(items,list) and len(items)==len(expected))
    for item in items:
        require(isinstance(item,dict) and isinstance(item.get('price'),dict))
        price=item['price']['id'];require(isinstance(price,str) and price in expected)
        checked_price(item['price'],expected.pop(price))
        require(same_one(item['quantity']) and item['proration'] is None)
    require(not expected)
    expected={offer['provider_price_id']:offer for offer in offers}
    details=transaction['details'];lines=details['line_items']
    require(isinstance(lines,list) and len(lines)==len(expected))
    normalized=[];seen=set()
    for line in lines:
        price=line['price_id'];require(isinstance(price,str) and price in expected)
        offer=expected.pop(price);line_id=provider_id(line['id'],'txnitm')
        require(line_id not in seen);seen.add(line_id)
        require(same_one(line['quantity']) and line['proration'] is None and line['product']['id']==offer['product_id'])
        amount=money(offer['amount_minor']);require(amount>0)
        totals(line['totals'],amount)
        normalized.append(dict(kind=offer['kind'],provider_price_id=price,product_id=offer['product_id'],line_id=line_id,
            amount_minor=str(amount),subtotal_minor=str(money(line['totals']['subtotal'])),tax_minor=str(money(line['totals']['tax']))))
    require(not expected)
    amount=sum(int(line['amount_minor']) for line in normalized)
    require(amount<=999999999999)
    total=details['totals'];totals(total,amount)
    subtotal=sum(int(line['subtotal_minor']) for line in normalized);tax=sum(int(line['tax_minor']) for line in normalized)
    credit=money(total['credit']);cash=money(total['grand_total'])
    require(total['currency_code']=='USD' and money(total['subtotal'])==subtotal and money(total['tax'])==tax
        and credit<=amount and cash+credit==amount and money(total['balance'])==0 and money(total['credit_to_balance'])==0)
    created,updated=timestamp(transaction['created_at']),timestamp(transaction['updated_at'])
    require(created<=updated)
    paid_at=_captures(transaction,cash,created,updated)
    invoice=transaction['invoice_id']
    if invoice is not None:provider_id(invoice,'inv')
    else:
        invoice=transaction['invoice_number']
        require(isinstance(invoice,str) and re.fullmatch(r'[A-Za-z0-9_-]{1,128}',invoice))
    start,end=period(transaction['billing_period']);anchor=timestamp(intent['anchor'])
    months=(start.year-anchor.year)*12+start.month-anchor.month
    cadence=12 if intent['offer']['billing_cycle']=='year' else 1
    require(months>=0 and months%cadence==0 and start==month_boundary(anchor,months)
        and end==month_boundary(anchor,months+cadence),'recurring_invoice_period_invalid')
    current=intent.get('subscription_context',intent|{'anchor':intent['provider_anchor']})
    require(all(current[key]==intent[key] for key in ('id','account_id','environment','customer_id','subscription_id')))
    state=subscription_observation(target,current,subscription)['state']
    require(timestamp(subscription['first_billed_at'])==timestamp(intent['provider_anchor']))
    return dict(intent_id=intent['id'],transaction_id=identifier,customer_id=customer,subscription_id=subscription_id,
        invoice_id=invoice,currency='USD',amount_minor=str(amount),cash_minor=str(cash),credit_minor=str(credit),
        subtotal_minor=str(subtotal),tax_minor=str(tax),paid_at=paid_at,paid_start=iso(start),paid_end=iso(end),
        anchor=iso(anchor),provider_anchor=iso(timestamp(intent['provider_anchor'])),subscription_state=state,
        correlation=dict(correlation),items=sorted(normalized,key=lambda line:line['provider_price_id']))
