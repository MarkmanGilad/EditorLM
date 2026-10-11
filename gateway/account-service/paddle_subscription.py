"""Normalize an authoritative subscription read against its recorded purchase.

The SQL read ticket is committed before GET and checked again when applying
the result. No webhook fields, provider links or personal data are persisted.
"""
from paddle_api import PaddleFault, provider_id
from paddle_payment import PaymentEvidenceFault, require, provider_tags, timestamp, iso, same_one
from paddle_subscription_items import checked_subscription_items


def subscription_observation(target, intent, subscription):
    try:
        return _observation(target, intent, subscription)
    except (KeyError, TypeError, ValueError, AttributeError, PaddleFault):
        raise PaymentEvidenceFault('subscription_evidence_invalid') from None


def _observation(target, intent, value):
    require(isinstance(intent, dict) and isinstance(value, dict), 'subscription_evidence_invalid')
    offer = intent['offer']
    require(intent['environment'] == target['environment'] and offer['kind'] == 'base')
    subscription = provider_id(value.get('id'), 'sub')
    customer = provider_id(value.get('customer_id'), 'ctm')
    require(subscription == intent['subscription_id'] and customer == intent['customer_id']
            and value.get('custom_data') == provider_tags(target, intent)
            and value.get('currency_code') == 'USD' and value.get('collection_mode') == 'automatic'
            and timestamp(value.get('first_billed_at')) == timestamp(intent['anchor']))
    cycle = {'interval': offer['billing_cycle'], 'frequency': 1}
    require(value.get('billing_cycle') == cycle and same_one(value['billing_cycle'].get('frequency')))
    require(all(key in value for key in ('discount', 'scheduled_change', 'canceled_at', 'paused_at')))
    require(value['discount'] is None and value['paused_at'] is None, 'subscription_change_review')
    checked_subscription_items(intent, value.get('items'))
    state = {'active': 'active', 'past_due': 'retrying', 'canceled': 'ended'}.get(value.get('status'))
    require(state is not None, 'subscription_change_review')
    cancelled = value['canceled_at']
    require((state == 'ended') == (cancelled is not None))
    ended_at = iso(timestamp(cancelled)) if cancelled is not None else None
    change = value['scheduled_change']
    cancel_at = None
    if change is not None:
        require(state != 'ended' and isinstance(change, dict) and change.get('action') == 'cancel'
                and change.get('resume_at') is None, 'subscription_change_review')
        cancel_at = iso(timestamp(change.get('effective_at')))
    return {'subscription_id': subscription, 'customer_id': customer, 'state': state,
            'cancel_at': cancel_at, 'ended_at': ended_at}
