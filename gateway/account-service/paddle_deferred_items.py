"""Complete recurring terms for a change taking effect at paid-period end.

An omitted selection preserves every current add-on. An explicit selection
may remove whole, unchanged local offers. A separately pinned restoration
snapshot can restore the original contract through new consent, but cannot
introduce an unrelated offer. Provider configuration is not entitlement.
"""
from copy import deepcopy
import re

from paddle_payment import require, money, same_one
from paddle_subscription_items import subscription_offers
from paddle_upgrade import period, same_totals


def deferred_subscription_intent(context):
    current = context['intent']
    old = subscription_offers(current)
    retained = context.get('retained_addon_offers', list(old[1:]))
    require(isinstance(retained, list), 'renewal_change_items_invalid')
    known = {offer['provider_price_id']: offer for offer in old[1:]}
    restorable = context.get('restorable_addon_offers', [])
    # SQL supplies this immutable, owned ancestor snapshot only for an explicit
    # restoration. It is not populated from a provider or browser response.
    eligible = subscription_offers(current | {'offer': context['offer'], 'addon_offers': restorable})[1:]
    for offer in eligible:
        price = offer['provider_price_id']
        require(price not in known or known[price] == offer, 'renewal_change_items_invalid')
        known[price] = offer
    for offer in retained:
        require(isinstance(offer, dict) and isinstance(offer.get('provider_price_id'), str),
                'renewal_change_items_invalid')
        require(known.pop(offer['provider_price_id'], None) == offer,
                'renewal_change_items_invalid')
    changed = deepcopy(current) | {'offer': deepcopy(context['offer']), 'addon_offers': deepcopy(retained)}
    # In particular, a cadence change cannot carry incompatible old add-ons.
    subscription_offers(changed)
    return changed


def deferred_items(context):
    return [{'price_id': offer['provider_price_id'], 'quantity': 1}
            for offer in subscription_offers(deferred_subscription_intent(context))]


def full_period_details(details, intent, billing_period, *, with_balance=False):
    """Verify every full-period line and its tax, then the aggregate totals.

    Existing customer credit is an invoice-level amount. It is never invented as
    a per-item allocation or confused with a refund for the removed item.
    """
    offers = subscription_offers(intent)
    lines = details['line_items']
    require(isinstance(lines, list) and len(lines) == len(offers), 'renewal_change_items_mismatch')
    expected = {offer['provider_price_id']: offer for offer in offers}
    subtotal = tax = total = 0
    for line in lines:
        require(isinstance(line, dict) and isinstance(line.get('price_id'), str),
                'renewal_change_items_mismatch')
        offer = expected.pop(line['price_id'], None)
        require(offer is not None and same_one(line['quantity'])
                and line['product']['id'] == offer['product_id'], 'renewal_change_items_mismatch')
        amount = money(offer['amount_minor'])
        require(amount > 0)
        same_totals(line['totals'], amount)
        subtotal += money(line['totals']['subtotal'])
        tax += money(line['totals']['tax'])
        total += amount
        proration = line.get('proration')
        if proration is not None:
            require(isinstance(proration['rate'], str) and re.fullmatch(r'1(?:\.0+)?', proration['rate']))
            require(period(proration['billing_period']) == billing_period)
    require(not expected, 'renewal_change_items_mismatch')
    totals = details['totals']
    same_totals(totals, total)
    require(totals['currency_code'] == 'USD' and money(totals['subtotal']) == subtotal
            and money(totals['tax']) == tax)
    credit = 0
    if with_balance:
        credit = money(totals['credit'])
        require(credit <= total and money(totals['credit_to_balance']) == 0)
        require(money(totals['grand_total']) == total-credit and money(totals['balance']) == total-credit)
    return total, credit
