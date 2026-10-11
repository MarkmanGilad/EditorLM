"""Complete paid upgrade invoice evidence; no grants or provider mutations.

Every old transaction is read, including standalone addon purchases. Cash and
customer credit remain invoice totals; positive paid lines retain their own
commercial values for future entitlement and refund accounting.
"""
from datetime import timedelta
from decimal import InvalidOperation
import re

from paddle_api import PaddleFault,provider_id
from paddle_payment import PaymentEvidenceFault,require,money,checked_price,timestamp,iso,tags
from paddle_subscription import subscription_observation
from paddle_upgrade import period,month_boundary,same_totals,signed_money
from paddle_upgrade_items import upgrade_item_contract
from paddle_upgrade_payment import _captures,_proration


def upgrade_items_payment_observation(permit,transaction,subscription,old_adjustments,new_adjustments):
    try:return _observation(permit,transaction,subscription,old_adjustments,new_adjustments)
    except (KeyError,TypeError,ValueError,AttributeError,InvalidOperation,PaddleFault):
        raise PaymentEvidenceFault('upgrade_items_payment_invalid') from None


def _observation(permit,transaction,subscription,old_adjustments,new_adjustments):
    require(permit['state'] in ('dispatching','uncertain','observed'))
    context=permit['context'];contract=upgrade_item_contract(context);intent=context['intent'];offer=context['offer']
    require(permit['preparation_id']==context['id'])
    custom=tags(context['target'],intent)|dict(editorlm_upgrade_id=context['id'],
        editorlm_upgrade_dispatch_id=permit['dispatch_id'],editorlm_upgrade_quote_sha256=permit['quote_sha256'])
    body=dict(items=contract['items'],next_billed_at=context['next_billed_at'],custom_data=custom,
        proration_billing_mode='prorated_immediately',on_payment_failure='prevent_change')
    require(permit['request']==body)
    observed=subscription_observation(context['target'],contract['intent']|{'provider_custom_data':custom},subscription)
    require(observed['state']=='active' and observed['cancel_at'] is None)
    approved=permit['preview_projection'];sources=contract['paid_items']
    require(approved['subscription_id']==intent['subscription_id'] and approved['customer_id']==intent['customer_id']
        and approved['currency']=='USD' and approved['new_price_id']==offer['provider_price_id']
        and approved['old_transaction_id']==context['old_transaction_id'] and approved['old_line_id']==context['old_line_id'])
    credits={}
    require(isinstance(approved['paid_item_credits'],list) and len(approved['paid_item_credits'])==len(sources))
    for row in approved['paid_item_credits']:
        require(isinstance(row,dict) and set(row)=={'provider_price_id','transaction_id','line_id','credit_minor'})
        price=row['provider_price_id'];require(price in sources and price not in credits)
        source=sources[price]
        require((row['transaction_id'],row['line_id'])==(source['transaction_id'],source['line_id']))
        credits[price]=money(row['credit_minor']);require(credits[price]<=money(source['amount_minor']))
    new=money(contract['new_cycle_amount_minor']);credit=sum(credits.values())
    existing=money(approved['existing_credit_applied_minor']);due=money(approved['due_minor']);future=money(approved['future_credit_minor'])
    require(money(approved['new_cycle_amount_minor'])==new==money(approved['recurring_amount_minor'])
        and money(approved['old_credit_minor'])==credit and due==max(0,new-credit)-existing and future==max(0,credit-new))
    identifier=provider_id(transaction['id'],'txn');old_ids={item['transaction_id'] for item in sources.values()}
    require(identifier not in old_ids and identifier!=intent['transaction_id']
        and transaction['customer_id']==intent['customer_id'] and transaction['subscription_id']==intent['subscription_id']
        and transaction['custom_data']==custom and transaction['status']=='completed'
        and transaction['origin']=='subscription_update' and transaction['currency_code']=='USD'
        and transaction['collection_mode']=='automatic' and transaction['discount_id'] is None)
    require(isinstance(old_adjustments,dict) and set(old_adjustments)==old_ids
        and all(isinstance(rows,list) for rows in old_adjustments.values()) and new_adjustments==[])
    authorized,deadline=timestamp(permit['authorized_at']),timestamp(permit['send_before'])
    calculated,expiry=timestamp(context['quote']['calculated_at']),timestamp(context['expires_at'])
    require(calculated<=authorized<deadline<=expiry)
    upper=deadline+timedelta(seconds=60)
    created,updated=timestamp(transaction['created_at']),timestamp(transaction['updated_at'])
    require(authorized<=created<upper and created<=updated)
    start,end=period(transaction['billing_period'])
    require(calculated<=start<upper and end==timestamp(context['next_billed_at'])==timestamp(approved['next_billed_at'])
        and end==month_boundary(calculated,12 if offer['billing_cycle']=='year' else 1)
        and timestamp(subscription['next_billed_at'])==end and period(subscription['current_billing_period'])[1]==end)
    offers={item['provider_price_id']:item for item in [offer,*intent['addon_offers']]}
    details=transaction['details'];lines=details['line_items'];items=transaction['items']
    require(isinstance(lines,list) and len(offers)<=len(lines)<=len(offers)+len(sources)
        and isinstance(items,list) and len(items)==len(lines))
    actual_items={}
    for item in items:
        key=(item['price']['id'],item['quantity'])
        require(isinstance(key[0],str) and type(key[1]) is int and key[1] in (1,-1) and key not in actual_items)
        actual_items[key]=item
    seen=set();positive={};negative={};invoice_lines=[]
    for line in lines:
        price,quantity=line['price_id'],line['quantity']
        require(isinstance(price,str) and type(quantity) is int and quantity in (1,-1))
        key=(price,quantity);item=actual_items.pop(key,None);require(item is not None)
        line_id=provider_id(line['id'],'txnitm');require(line_id not in seen);seen.add(line_id)
        if quantity==1:
            terms=offers.get(price);require(terms is not None and price not in positive)
            amount=money(terms['amount_minor']);finish=end;positive[price]=line_id
        else:
            source=sources.get(price);require(source is not None and price not in negative)
            terms=source['offer'];amount=-credits[price];finish=timestamp(source['paid_end']);negative[price]=line_id
        require(line['product']['id']==terms['product_id']);same_totals(line['totals'],amount)
        require(all((signed_money(line['totals'][key])>=0 if quantity==1 else signed_money(line['totals'][key])<=0)
            for key in ('subtotal','tax')))
        _proration(line['proration'],calculated,upper,finish)
        checked_price(item['price'],terms);require(item['proration']==line['proration'])
        invoice_lines.append(dict(line_id=line_id,provider_price_id=price,product_id=terms['product_id'],kind=terms['kind'],
            quantity=quantity,amount_minor=str(amount),subtotal_minor=line['totals']['subtotal'],tax_minor=line['totals']['tax']))
    require(set(positive)==set(offers) and not actual_items)
    adjustment_ids=[];credited=set()
    if negative:
        require(all(not rows for rows in old_adjustments.values()))
        require(all(price in negative or amount==0 for price,amount in credits.items()))
    else:
        seen_adjustments=set();seen_parts=set()
        by_line={(record['transaction_id'],record['line_id']):price for price,record in sources.items()}
        for transaction_id,rows in old_adjustments.items():
            for adjustment in rows:
                adjustment_id=provider_id(adjustment['id'],'adj');require(adjustment_id not in seen_adjustments)
                seen_adjustments.add(adjustment_id)
                require(adjustment['action']=='credit' and adjustment['status']=='approved'
                    and adjustment['credit_applied_to_balance'] is True and adjustment['transaction_id']==transaction_id
                    and adjustment['customer_id']==intent['customer_id'] and adjustment['subscription_id']==intent['subscription_id']
                    and adjustment['currency_code']=='USD' and adjustment['reason']=='subscription_update'
                    and authorized<=timestamp(adjustment['created_at'])<upper)
                parts=adjustment['items'];require(isinstance(parts,list) and 0<len(parts)<=len(sources))
                sums={'subtotal':0,'tax':0,'total':0}
                for part in parts:
                    part_id=provider_id(part['id'],'adjitm');require(part_id not in seen_parts);seen_parts.add(part_id)
                    price=by_line.get((transaction_id,part['item_id']));require(price is not None and price not in credited)
                    credited.add(price);require(part['type']=='proration')
                    _proration(part['proration'],calculated,upper,timestamp(sources[price]['paid_end']))
                    require(money(part['totals']['total'])==credits[price]
                        and money(part['totals']['subtotal'])+money(part['totals']['tax'])==credits[price])
                    for key in sums:sums[key]+=money(part['totals'][key])
                require(adjustment['totals']['currency_code']=='USD'
                    and all(money(adjustment['totals'][key])==amount for key,amount in sums.items()))
                adjustment_ids.append(dict(transaction_id=transaction_id,adjustment_id=adjustment_id))
        require(all(price in credited or amount==0 for price,amount in credits.items()))
    totals=details['totals'];same_totals(totals,new-credit if negative else new)
    require(totals['currency_code']=='USD' and money(totals['balance'])==0 and money(totals['grand_total'])==due
        and money(totals['credit'])==(existing if negative else min(new,credit)+existing)
        and money(totals['credit_to_balance'])==(future if negative else 0)
        and all(sum(signed_money(line['totals'][key]) for line in lines)==signed_money(totals[key]) for key in ('subtotal','tax','total')))
    paid_at=_captures(transaction,due,created,updated)
    invoice=transaction['invoice_id']
    if invoice is not None:provider_id(invoice,'inv')
    else:
        invoice=transaction['invoice_number'];require(isinstance(invoice,str) and re.fullmatch(r'[A-Za-z0-9_-]{1,128}',invoice))
    return dict(preparation_id=context['id'],dispatch_id=permit['dispatch_id'],quote_sha256=permit['quote_sha256'],
        transaction_id=identifier,customer_id=intent['customer_id'],subscription_id=intent['subscription_id'],
        invoice_id=invoice,line_id=positive[offer['provider_price_id']],provider_price_id=offer['provider_price_id'],
        product_id=offer['product_id'],currency='USD',new_cycle_amount_minor=str(new),old_credit_minor=str(credit),
        existing_credit_applied_minor=str(existing),due_minor=str(due),future_credit_minor=str(future),paid_at=paid_at,
        provider_first_billed_at=iso(timestamp(intent['anchor'])),credit_anchor=iso(calculated),paid_start=iso(start),paid_end=iso(end),
        invoice_lines=sorted(invoice_lines,key=lambda line:line['line_id']),
        credit_adjustments=sorted(adjustment_ids,key=lambda item:(item['transaction_id'],item['adjustment_id'])))


def read_upgrade_items_payment(api,permit,transaction_id):
    context=permit['context'];contract=upgrade_item_contract(context)
    require(api.configuration.target==context['target'])
    transaction=api.get('transactions',provider_id(transaction_id,'txn'))
    subscription=api.get('subscriptions',context['intent']['subscription_id'])
    hashes=[transaction.sha256,subscription.sha256]
    def adjustments(identifier):
        collected=[];after=None
        for _ in range(100):
            page=api.transaction_adjustments(identifier,after);hashes.append(page.sha256);collected.extend(page.items)
            if page.after is None:return collected
            after=page.after
        raise PaymentEvidenceFault('upgrade_adjustments_scan_incomplete')
    old={identifier:adjustments(identifier) for identifier in sorted({row['transaction_id'] for row in contract['paid_items'].values()})}
    new=adjustments(transaction_id)
    return upgrade_items_payment_observation(permit,transaction.data,subscription.data,old,new),hashes
