"""Trusted upgrade send coordinator; financial settlement remains separate.

authorize and record are trusted database callbacks, not browser instructions.
A provider response is only an observation. It never grants a paid allocation.
"""
import hashlib
import json
import time

from paddle_api import PaddleFault
from paddle_payment import PaymentEvidenceFault, require, tags, timestamp
from paddle_subscription import subscription_observation
from paddle_upgrade import preview_upgrade, period
from paddle_upgrade_items import upgrade_item_contract
from payment_store import PaymentStoreFault


def local_evidence(action, reason):
    # A local stage receipt, explicitly not a hash of a provider response.
    return hashlib.sha256(json.dumps({'preparation_id': action, 'local_outcome': reason},
                                    sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def expected_request(context, permit):
    require(permit['preparation_id'] == context['id'])
    require((permit['context'] | {'state': None}) == (context | {'state': None}))
    custom = tags(context['target'], context['intent']) | {
        'editorlm_upgrade_id': context['id'], 'editorlm_upgrade_dispatch_id': permit['dispatch_id'],
        'editorlm_upgrade_quote_sha256': permit['quote_sha256']}
    items = (upgrade_item_contract(context)['items'] if context['intent'].get('addon_offers')
             else [{'price_id': context['offer']['provider_price_id'], 'quantity': 1}])
    body = {'items': items,
            'next_billed_at': context['next_billed_at'], 'proration_billing_mode': 'prorated_immediately',
            'on_payment_failure': 'prevent_change', 'custom_data': custom}
    require(permit['request'] == body)
    return body


def observe_upgrade_response(context, body, value):
    # The original purchase tags remain in the provider object alongside the
    # exact upgrade correlation. Check the extension before reusing the normal
    # subscription validator with the already-validated original tags.
    require(value['custom_data'] == body['custom_data'])
    normalized_intent = {key: value for key, value in context['intent'].items() if key != 'provider_custom_data'}
    observed = subscription_observation(context['target'], normalized_intent | {'offer': context['offer']},
                                        value | {'custom_data': tags(context['target'], context['intent'])})
    require(observed['state'] == 'active' and observed['cancel_at'] is None)
    require(timestamp(value['next_billed_at']) == timestamp(context['next_billed_at'])
            and period(value['current_billing_period'])[1] == timestamp(context['next_billed_at']))


def dispatch_upgrade(api, context, authorize, record, *, monotonic=time.monotonic):
    """Preview, obtain one committed permit, send once, persist the observation.

    Final financial verification and reconciliation own the later transition.
    This function must never be used to resend a pending or uncertain operation.
    """
    if context.get('state') in ('dispatching', 'uncertain', 'observed'):
        return 'reconciliation_pending'
    if context.get('state') != 'accepted':
        return 'not_ready'
    try:
        projection, preview_hash = preview_upgrade(api, context)
    except (PaddleFault, PaymentEvidenceFault):
        return 'preview_unavailable'
    def save(outcome, evidence):
        try:
            result = record(outcome, evidence)
            return outcome if result.get('outcome') == outcome else 'uncertain'
        except PaymentStoreFault:
            return 'uncertain'

    started = monotonic()
    try:
        permit = authorize(projection, preview_hash)
    except PaymentStoreFault:
        # This caller knows it never entered the provider HTTP boundary. Only
        # its exact worker/dispatch pair may close a possibly committed permit.
        return save('not_sent', local_evidence(context['id'], 'authorization_reply_missing_before_http'))
    if permit.get('should_send') is not True:
        return 'reconciliation_pending'

    try:
        body = expected_request(context, permit)
        lifetime = permit['valid_for_seconds']
        require(type(lifetime) is int and 1 <= lifetime <= 30 and monotonic()-started < lifetime)
    except (PaymentEvidenceFault, KeyError, TypeError, ValueError):
        return save('not_sent', local_evidence(context['id'], 'pre_http_permit_invalid_or_expired'))
    try:
        response = api.apply_subscription_upgrade(context['intent']['subscription_id'], context['offer']['provider_price_id'],
                                                 context['next_billed_at'], body['custom_data'], items=body['items'])
    except PaddleFault as error:
        # Only a structured provider rejection has authoritative rejection
        # evidence. Validation/transport failures without that evidence remain
        # unknown once this boundary has been entered.
        outcome = 'rejected' if error.outcome == 'rejected' and error.evidence_sha256 else 'unknown'
        return save(outcome, error.evidence_sha256 or local_evidence(context['id'], 'provider_outcome_unknown'))
    try:
        observe_upgrade_response(context, body, response.data)
    except (PaymentEvidenceFault, KeyError, TypeError, ValueError):
        return save('unknown', response.sha256)
    return save('observed', response.sha256)
