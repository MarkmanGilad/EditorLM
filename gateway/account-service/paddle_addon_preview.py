"""Normalize a prorated add-on quote without changing paid rights or billing.

The entire existing recurring item set remains in the requested configuration.
Only the new item's remaining-period cost may appear in the immediate charge.
"""
from copy import deepcopy
from datetime import timedelta
from decimal import Decimal, InvalidOperation
import re

from paddle_api import PaddleFault
from paddle_payment import PaymentEvidenceFault, require, timestamp, iso, money, one, same_one
from paddle_subscription import subscription_observation
from paddle_subscription_items import subscription_offers
from paddle_upgrade import period, month_boundary, same_totals, signed_money


def addon_context(context):
    intent,offer=context['intent'],context['offer']
    existing=subscription_offers(intent)
    require(offer['kind'] in ('capability','storage','compute'), 'addon_offer_invalid')
    changed=deepcopy(intent)|{'addon_offers':[*intent.get('addon_offers',[]),offer]}
    desired=subscription_offers(changed)
    start,end=period(context['old_billing_period'])
    calculated,expires=timestamp(context['calculated_at']),timestamp(context['expires_at'])
    require(start<=calculated<expires<=end-timedelta(minutes=30), 'addon_quote_expired')
    require(timestamp(context['next_billed_at'])==end, 'addon_period_changed')
    require(len(desired)==len(existing)+1 and money(offer['amount_minor'])>0, 'addon_offer_invalid')
    return changed,desired,start,end,calculated,expires


def addon_request_items(context):
    """A complete list derived only from the server's recorded offer set."""
    _,offers,*_=addon_context(context)
    return [{'price_id':offer['provider_price_id'],'quantity':1} for offer in offers]


def preview_addon(api,context):
    """Read current owned items before the fixed non-mutating preview call."""
    try:
        require(context['target']==api.configuration.target)
        _,_,start,end,_,_=addon_context(context)
        intent=context['intent']
        current=api.get('subscriptions',intent['subscription_id'])
        state=subscription_observation(context['target'],intent,current.data)
        require(state['state']=='active' and state['cancel_at'] is None, 'addon_subscription_unavailable')
        require(period(current.data['current_billing_period'])==(start,end)
                and timestamp(current.data['next_billed_at'])==end, 'addon_period_changed')
        result=api.preview_subscription_addon(intent['subscription_id'],addon_request_items(context))
        return addon_preview_observation(context,result.data),result.sha256
    except (KeyError,TypeError,ValueError,AttributeError,InvalidOperation):
        raise PaymentEvidenceFault('addon_preview_invalid') from None


def _line(line,offer,amount):
    require(line['price_id']==offer['provider_price_id'] and same_one(line['quantity'])
            and line['product']['id']==offer['product_id'], 'addon_line_invalid')
    same_totals(line['totals'],amount)
    require(money(line['totals']['subtotal'])+money(line['totals']['tax'])==amount)


def _recurring(details,offers,window):
    lines=details['line_items']
    require(isinstance(lines,list) and len(lines)==len(offers), 'addon_recurring_items_invalid')
    expected={offer['provider_price_id']:offer for offer in offers}
    total=0;subtotal=0;tax=0
    for line in lines:
        require(isinstance(line,dict) and isinstance(line.get('price_id'),str)
                and line['price_id'] in expected, 'addon_recurring_items_invalid')
        offer=expected.pop(line['price_id']);amount=money(offer['amount_minor'])
        _line(line,offer,amount);total+=amount
        subtotal+=money(line['totals']['subtotal']);tax+=money(line['totals']['tax'])
        proration=line.get('proration')
        if proration is not None:
            require(isinstance(proration,dict) and isinstance(proration.get('rate'),str)
                    and re.fullmatch(r'1(?:\.0+)?',proration['rate'])
                    and period(proration['billing_period'])==window, 'addon_recurring_proration')
    require(not expected and details['totals']['currency_code']=='USD')
    same_totals(details['totals'],total)
    require(money(details['totals']['subtotal'])==subtotal and money(details['totals']['tax'])==tax)
    return total


def addon_preview_observation(context,value):
    """Return only quote facts; no tokens, card data, payment or entitlement."""
    try:
        return _preview(context,value)
    except (KeyError,TypeError,ValueError,AttributeError,InvalidOperation,PaddleFault):
        raise PaymentEvidenceFault('addon_preview_invalid') from None


def _preview(context,value):
    changed,offers,start,end,calculated,expires=addon_context(context)
    intent,offer=context['intent'],context['offer']
    require('id' not in value or value['id']==intent['subscription_id'])
    observed=subscription_observation(context['target'],changed,value|{'id':intent['subscription_id']})
    require(observed['state']=='active' and observed['cancel_at'] is None, 'addon_subscription_unavailable')
    require(period(value['current_billing_period'])==(start,end)
            and timestamp(value['next_billed_at'])==end, 'addon_period_changed')
    immediate=value['immediate_transaction']
    effective,paid_end=period(immediate['billing_period'])
    require(calculated<=effective<min(calculated+timedelta(seconds=60),expires)
            and paid_end==end and immediate['adjustments']==[], 'addon_proration_invalid')
    line=one(immediate['details']['line_items'])
    charge=money(line['totals']['total']);full=money(offer['amount_minor'])
    _line(line,offer,charge)
    proration=line['proration'];rate=proration['rate']
    require(period(proration['billing_period'])==(effective,end)
            and isinstance(rate,str) and re.fullmatch(r'(0|1)(\.[0-9]{1,18})?',rate)
            and Decimal(0)<Decimal(rate)<=Decimal(1), 'addon_proration_invalid')
    duration=(end-start)//timedelta(microseconds=1)
    remaining=(end-effective)//timedelta(microseconds=1)
    expected=full*remaining//duration
    # Paddle prorates to minute precision. Bound both the monetary result and
    # reported rate by that rounding, rather than trusting a provider total.
    tolerance=(full*60000000+duration-1)//duration+1
    require(charge<=full and abs(charge-expected)<=tolerance
            and abs(Decimal(rate)-Decimal(remaining)/duration)<=Decimal(60000000)/duration+Decimal('0.000001'),
            'addon_charge_not_prorated')
    totals=immediate['details']['totals'];same_totals(totals,charge)
    credit,due=money(totals['credit']),money(totals['grand_total'])
    require(totals['currency_code']=='USD' and credit<=charge and due==charge-credit
            and money(totals['balance'])==due and money(totals['credit_to_balance'])==0)
    summary=value['update_summary']
    require(all(summary[key]['currency_code']=='USD' for key in ('credit','charge','result'))
            and signed_money(summary['credit']['amount'])==0 and money(summary['charge']['amount'])==charge
            and summary['result']['action']=='charge' and money(summary['result']['amount'])==charge)
    span=12 if intent['offer']['billing_cycle']=='year' else 1
    window=(end,month_boundary(end,span))
    next_transaction=value['next_transaction']
    require(period(next_transaction['billing_period'])==window and next_transaction['adjustments']==[])
    recurring=_recurring(value['recurring_transaction_details'],offers,window)
    require(_recurring(next_transaction['details'],offers,window)==recurring)
    next_totals=next_transaction['details']['totals'];next_credit=money(next_totals['credit'])
    require(next_credit<=recurring and money(next_totals['grand_total'])==recurring-next_credit
            and money(next_totals['balance'])==recurring-next_credit and money(next_totals['credit_to_balance'])==0)
    return dict(subscription_id=intent['subscription_id'],customer_id=intent['customer_id'],
        added_price_id=offer['provider_price_id'],currency='USD',charge_minor=str(charge),
        existing_credit_applied_minor=str(credit),due_now_minor=str(due),
        recurring_amount_minor=str(recurring),next_due_minor=str(recurring-next_credit),
        effective_at=iso(effective),paid_end=iso(end),next_period_end=iso(window[1]))
