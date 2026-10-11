"""Complete upgrade items and independently paid proration sources.

The SQL preparation must supply immutable owned payment snapshots. Provider
responses cannot supply missing offers or assign invoice cash to an item.
This module sends nothing and does not grant or replace entitlements.
"""
from copy import deepcopy
from datetime import timedelta
from decimal import Decimal, InvalidOperation
import re

from paddle_api import PaddleFault, provider_id
from paddle_payment import PaymentEvidenceFault, require, money, timestamp
from paddle_subscription_items import subscription_offers
from paddle_upgrade import period, same_totals, signed_money


def upgrade_item_contract(context):
    """Preserve every addon and bind each old item to its actual paid line.

    An addon bought mid-period may have a separate transaction and a shorter
    paid interval. Its remaining credit is based on that paid line, not on a
    made-up fraction of the base transaction or the full catalog price.
    """
    try:
        intent=context['intent'];old=subscription_offers(intent)
        changed=deepcopy(intent)|{'offer':deepcopy(context['offer'])}
        new=subscription_offers(changed)
        require(context['target']['environment']==intent['environment'])
        old_start,old_end=period(context['old_billing_period'])
        calculated=timestamp(context['quote']['calculated_at'])
        require(old_start<=calculated<old_end)
        records=context['paid_items']
        require(isinstance(records,list) and len(records)==len(old),'upgrade_paid_items_invalid')
        known={offer['provider_price_id']:offer for offer in old};bound={};seen=set()
        for record in records:
            require(isinstance(record,dict) and set(record)=={
                'offer','transaction_id','line_id','paid_start','paid_end','amount_minor'},'upgrade_paid_items_invalid')
            offer=record['offer'];price=offer['provider_price_id']
            require(known.pop(price,None)==offer,'upgrade_paid_items_invalid')
            identity=(provider_id(record['transaction_id'],'txn'),provider_id(record['line_id'],'txnitm'))
            require(identity[1] not in seen,'upgrade_paid_items_invalid');seen.add(identity[1])
            start,end=timestamp(record['paid_start']),timestamp(record['paid_end'])
            amount=money(record['amount_minor']);full=money(offer['amount_minor'])
            require(old_start<=start<=calculated<end==old_end and 0<amount<=full,'upgrade_paid_items_invalid')
            if price==intent['offer']['provider_price_id']:
                require(identity==(context['old_transaction_id'],context['old_line_id'])
                    and (start,end)==(old_start,old_end) and amount==full,'upgrade_paid_items_invalid')
            bound[price]=deepcopy(record)
        require(not known,'upgrade_paid_items_invalid')
        # The shared validator rejects incompatible addon cadence, foreign
        # environment, duplicate price IDs and addons that mint usage credits.
        amount=sum(money(offer['amount_minor']) for offer in new)
        require(0<amount<=999999999999 and all(money(offer['amount_minor'])>0 for offer in new))
        return {'intent':changed,'items':[{'price_id':offer['provider_price_id'],'quantity':1} for offer in new],
            'new_cycle_amount_minor':str(amount),'paid_items':bound}
    except (KeyError,TypeError,ValueError,AttributeError,PaddleFault):
        raise PaymentEvidenceFault('upgrade_paid_items_invalid') from None


def upgrade_item_credit(record, totals, proration, lower, upper, *, negative=False):
    """Check one unused paid interval, with only minute/currency rounding.

    Cash and customer credit remain invoice-level facts. This return value is
    a commercial proration amount; it is never a per-item cash allocation.
    """
    try:
        require(type(negative) is bool)
        amount=(-signed_money(totals['total']) if negative else money(totals['total']))
        require(amount>=0)
        # Adjustment totals omit discount in Paddle's schema; if present it
        # must still be exactly zero, like a transaction line discount.
        same_totals(totals|{'discount':totals.get('discount','0')},-amount if negative else amount)
        require(all((signed_money(totals[key])<=0 if negative else signed_money(totals[key])>=0)
            for key in ('subtotal','tax')))
        start,end=period(proration['billing_period'])
        paid_start,paid_end=timestamp(record['paid_start']),timestamp(record['paid_end'])
        rate=proration['rate']
        require(isinstance(rate,str) and re.fullmatch(r'(0|1)(\.[0-9]{1,18})?',rate)
            and 0<Decimal(rate)<=1)
        require(paid_start<=lower<=start<upper and start<end==paid_end)
        paid=money(record['amount_minor']);require(0<paid and amount<=paid)
        duration=(paid_end-paid_start)//timedelta(microseconds=1)
        remaining=(paid_end-start)//timedelta(microseconds=1)
        expected=paid*remaining//duration
        tolerance=(paid*60000000+duration-1)//duration+1
        require(abs(amount-expected)<=tolerance,'upgrade_credit_not_prorated')
        return amount
    except (KeyError,TypeError,ValueError,AttributeError,InvalidOperation,PaddleFault,ZeroDivisionError):
        raise PaymentEvidenceFault('upgrade_item_credit_invalid') from None
