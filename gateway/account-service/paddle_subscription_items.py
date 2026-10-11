"""Exact recurring-item evidence bound to durable local commercial snapshots.

Provider order is immaterial. Unknown, missing or duplicate items never become
local entitlements, and this module does not infer offers from provider data.
"""
from paddle_api import provider_id
from paddle_payment import require, checked_price, same_one


def subscription_offers(intent):
    base=intent['offer']
    addons=intent.get('addon_offers', [])
    require(isinstance(base,dict) and base.get('kind')=='base'
            and isinstance(addons,list) and len(addons)<100, 'subscription_items_invalid')
    offers=[base,*addons]
    seen=set()
    for index,offer in enumerate(offers):
        require(isinstance(offer,dict), 'subscription_items_invalid')
        # Existing base snapshots bind environment at intent level. New
        # add-on snapshots must each carry their explicit environment.
        require(offer.get('environment',intent['environment'] if index==0 else None)==intent['environment']
                and offer.get('billing_cycle') in ('month','year')
                and offer['billing_cycle']==base['billing_cycle'], 'subscription_items_invalid')
        price=provider_id(offer.get('provider_price_id'),'pri')
        provider_id(offer.get('product_id'),'pro')
        require(price not in seen, 'subscription_items_invalid')
        seen.add(price)
        if index:
            require(offer.get('kind') in ('capability','storage','compute')
                    and offer.get('credit_units')=='0', 'subscription_items_invalid')
    return tuple(offers)


def checked_subscription_items(intent, items):
    offers=subscription_offers(intent)
    require(isinstance(items,list) and len(items)==len(offers), 'subscription_items_mismatch')
    expected={offer['provider_price_id']:offer for offer in offers}
    for item in items:
        require(isinstance(item,dict) and isinstance(item.get('price'),dict), 'subscription_items_mismatch')
        price=item['price'].get('id')
        require(isinstance(price,str) and price in expected, 'subscription_items_mismatch')
        offer=expected.pop(price)
        require(same_one(item.get('quantity')) and item.get('recurring') is True
                and item.get('status') in ('active','inactive') and item.get('trial_dates') is None,
                'subscription_items_mismatch')
        checked_price(item['price'],offer)
    require(not expected, 'subscription_items_mismatch')
