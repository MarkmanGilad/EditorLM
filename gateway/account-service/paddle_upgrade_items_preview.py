"""Read-only full-item reset preview, bound to each actual old paid line.

This validator is not yet a sending or settlement path. SQL consent and
financial posting must explicitly adopt its complete item projection.
"""
from datetime import timedelta
from decimal import Decimal,InvalidOperation
import re

from paddle_api import PaddleFault,provider_id
from paddle_payment import PaymentEvidenceFault,require,money,same_one,timestamp,iso
from paddle_subscription import subscription_observation
from paddle_upgrade import period,month_boundary,same_totals,signed_money
from paddle_upgrade_items import upgrade_item_contract,upgrade_item_credit
from paddle_deferred_items import full_period_details


def upgrade_items_preview_observation(context,value):
    try:return _preview(context,value)
    except (KeyError,TypeError,ValueError,AttributeError,InvalidOperation,PaddleFault):
        raise PaymentEvidenceFault('upgrade_items_preview_invalid') from None


def _preview(context,value):
    contract=upgrade_item_contract(context)
    intent=contract['intent'];sources=contract['paid_items']
    calculated=timestamp(context['quote']['calculated_at'])
    upper=min(calculated+timedelta(seconds=60),timestamp(context['expires_at']))
    end=timestamp(context['next_billed_at']);span={'month':1,'year':12}[intent['offer']['billing_cycle']]
    require(end==month_boundary(calculated,span),'upgrade_reset_not_supported')
    require('id' not in value or value['id']==intent['subscription_id'])
    state=subscription_observation(context['target'],intent,value|{'id':intent['subscription_id']})
    require(state['state']=='active' and state['cancel_at'] is None)
    require(timestamp(value['next_billed_at'])==end and period(value['current_billing_period'])[1]==end)
    immediate=value['immediate_transaction'];start,stop=period(immediate['billing_period'])
    require(calculated<=start<upper and stop==end,'upgrade_reset_not_supported')
    offers=[intent['offer'],*intent.get('addon_offers',[])]
    positive={offer['provider_price_id']:offer for offer in offers}
    credits={};details=immediate['details'];lines=details['line_items']
    require(isinstance(lines,list) and len(offers)<=len(lines)<=len(offers)+len(sources))
    for line in lines:
        price=line['price_id'];quantity=line['quantity']
        require(isinstance(price,str) and type(quantity) is int and quantity in (1,-1))
        if quantity==1:
            offer=positive.pop(price,None);require(offer is not None)
            require(line['product']['id']==offer['product_id'])
            amount=money(offer['amount_minor']);same_totals(line['totals'],amount)
            require(money(line['totals']['subtotal'])+money(line['totals']['tax'])==amount)
            proration=line['proration'];a,b=period(proration['billing_period'])
            rate=proration['rate']
            require(calculated<=a<upper and b==end and isinstance(rate,str)
                and re.fullmatch(r'(0|1)(\.[0-9]{1,18})?',rate) and 0<Decimal(rate)<=1)
        else:
            require(price in sources and price not in credits)
            require(line['product']['id']==sources[price]['offer']['product_id'])
            credits[price]=upgrade_item_credit(sources[price],line['totals'],line['proration'],calculated,upper,negative=True)
    require(not positive)
    negative=bool(credits);adjustments=immediate['adjustments']
    require(isinstance(adjustments,list))
    require(not negative or adjustments==[])
    by_line={(item['transaction_id'],item['line_id']):price for price,item in sources.items()}
    transactions=set()
    for adjustment in adjustments:
        transaction=provider_id(adjustment['transaction_id'],'txn')
        require(transaction not in transactions);transactions.add(transaction)
        parts=adjustment['items'];require(isinstance(parts,list) and 0<len(parts)<=len(sources))
        sums={'subtotal':0,'tax':0,'total':0}
        for part in parts:
            key=(transaction,part['item_id']);price=by_line.get(key)
            require(price is not None and price not in credits and part['type']=='proration')
            credits[price]=upgrade_item_credit(sources[price],part['totals'],part['proration'],calculated,upper)
            for key in sums:sums[key]+=money(part['totals'][key])
        require(adjustment['totals']['currency_code']=='USD'
            and all(money(adjustment['totals'][key])==amount for key,amount in sums.items()))
    # An omitted zero-value credit is acceptable only when the remaining paid
    # interval rounds to zero within the same narrow provider tolerance.
    for price,record in sources.items():
        if price not in credits:
            interval={'billing_period':{'starts_at':iso(start),'ends_at':record['paid_end']},'rate':'1'}
            upgrade_item_credit(record,{'subtotal':'0','tax':'0','total':'0'},interval,calculated,upper)
            credits[price]=0
    credit=sum(credits.values());new=money(contract['new_cycle_amount_minor']);net=new-credit
    totals=details['totals'];applied=money(totals['credit']);due=money(totals['grand_total'])
    same_totals(totals,net if negative else new)
    require(totals['currency_code']=='USD' and money(totals['balance'])==due)
    require(all(sum(signed_money(line['totals'][key]) for line in lines)==signed_money(totals[key])
        for key in ('subtotal','tax','total')))
    if negative:
        require(money(totals['credit_to_balance'])==max(0,-net) and due==max(0,net)-applied)
        existing=applied
    else:
        require(money(totals['credit_to_balance'])==0 and new-applied==due and applied>=min(new,credit))
        existing=applied-min(new,credit)
    summary=value['update_summary']
    require(all(summary[key]['currency_code']=='USD' for key in ('credit','charge','result')))
    require(abs(signed_money(summary['credit']['amount']))==credit and money(summary['charge']['amount'])==new
        and summary['result']['action']==('charge' if net>=0 else 'credit')
        and abs(signed_money(summary['result']['amount']))==abs(net))
    full_period_details(value['recurring_transaction_details'],intent,(start,end))
    upcoming=value['next_transaction'];following=month_boundary(calculated,span*2)
    require(period(upcoming['billing_period'])==(end,following) and upcoming['adjustments']==[])
    full_period_details(upcoming['details'],intent,(end,following),with_balance=True)
    return dict(subscription_id=intent['subscription_id'],customer_id=intent['customer_id'],currency='USD',
        new_price_id=intent['offer']['provider_price_id'],old_transaction_id=context['old_transaction_id'],
        old_line_id=context['old_line_id'],new_cycle_amount_minor=str(new),old_credit_minor=str(credit),
        existing_credit_applied_minor=str(existing),due_minor=str(due),future_credit_minor=str(max(0,-net)),
        recurring_amount_minor=str(new),effective_at=iso(start),next_billed_at=iso(end),
        paid_item_credits=[dict(provider_price_id=price,transaction_id=record['transaction_id'],
            line_id=record['line_id'],credit_minor=str(credits[price])) for price,record in sorted(sources.items())])
