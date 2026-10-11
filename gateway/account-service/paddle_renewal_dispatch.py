"""One-use deferred change send; no local payment or entitlement authority."""
import time

from paddle_api import PaddleFault
from paddle_payment import PaymentEvidenceFault, require, tags, timestamp, iso
from paddle_renewal_change import preview_renewal_change
from paddle_deferred_items import deferred_subscription_intent, deferred_items
from paddle_subscription import subscription_observation
from paddle_upgrade import period, month_boundary
from paddle_upgrade_dispatch import local_evidence
from payment_store import PaymentStoreFault


def expected_request(context, permit):
    require(permit['preparation_id'] == context['id'])
    require((permit['context'] | {'state': None}) == (context | {'state': None}))
    custom = tags(context['target'], context['intent']) | {
        'editorlm_renewal_change_id': context['id'], 'editorlm_renewal_dispatch_id': permit['dispatch_id'],
        'editorlm_renewal_quote_sha256': permit['quote_sha256']}
    body = {'items': deferred_items(context),
        'next_billed_at': context['next_billed_at'], 'proration_billing_mode': 'do_not_bill',
        'on_payment_failure': 'prevent_change', 'custom_data': custom}
    require(permit['request'] == body)
    return body


def renewal_change_observation(permit, value):
    """Read back the exact dispatched configuration, including after renewal.

    Configuration confirmation is not proof the future period was paid. The
    existing transaction settlement remains responsible for granting rights.
    """
    try:
        context = permit['context']
        body = expected_request(context, permit)
        intent = deferred_subscription_intent(context) | {'provider_custom_data': body['custom_data']}
        observed = subscription_observation(context['target'], intent, value)
        updated = timestamp(value['updated_at'])
        require(updated >= timestamp(permit['authorized_at']))
        start, end = period(context['old_billing_period'])
        current = value['current_billing_period']
        if current is not None:
            lower, upper = period(current)
            if lower < end:
                require((lower, upper) == (start, end), 'renewal_change_period_changed')
            else:
                months = (lower.year-end.year)*12+lower.month-end.month
                span = {'month': 1, 'year': 12}[context['offer']['billing_cycle']]
                require(months >= 0 and months % span == 0 and lower == month_boundary(end, months)
                        and upper == month_boundary(end, months+span), 'renewal_change_period_changed')
            if observed['state'] == 'active' and observed['cancel_at'] is None:
                require(timestamp(value['next_billed_at']) == upper)
        else:
            require(observed['state'] == 'ended')
        return {'preparation_id': context['id'], 'dispatch_id': permit['dispatch_id'],
            'quote_sha256': permit['quote_sha256'], 'subscription_id': observed['subscription_id'],
            'customer_id': observed['customer_id'], 'new_price_id': context['offer']['provider_price_id'],
            'effective_at': iso(end), 'provider_updated_at': iso(updated)}
    except (KeyError, TypeError, ValueError, AttributeError, PaddleFault):
        raise PaymentEvidenceFault('renewal_change_evidence_invalid') from None


def ended_before_renewal_change(permit, value):
    """Recognize terminal old terms only; SQL still adjudicates paid coverage.

    This is not proof that the PATCH failed. It only permits the ordinary
    lifecycle read/receipt to process a subscription that already ended.
    """
    try:
        context=permit['context']
        expected_request(context,permit)
        observed=subscription_observation(context['target'],context['intent'],value)
        require(observed['state']=='ended' and observed['cancel_at'] is None)
        require(value['current_billing_period'] is None and value['next_billed_at'] is None)
        require(timestamp(value['updated_at'])>=timestamp(observed['ended_at']))
        return True
    except (PaymentEvidenceFault,KeyError,TypeError,ValueError,AttributeError,PaddleFault):
        return False


def dispatch_renewal_change(api, context, authorize, record, *, monotonic=time.monotonic):
    if context.get('state') in ('dispatching','uncertain','observed','scheduled','applied'):
        return 'reconciliation_pending'
    if context.get('state') != 'accepted':
        return 'not_ready'
    try:
        projection, evidence = preview_renewal_change(api, context)
    except (PaddleFault, PaymentEvidenceFault):
        return 'preview_unavailable'
    def save(outcome, digest):
        try:
            result = record(outcome, digest)
            return outcome if result.get('outcome') == outcome else 'uncertain'
        except PaymentStoreFault:
            return 'uncertain'
    started = monotonic()
    try:
        permit = authorize(projection, evidence)
    except PaymentStoreFault:
        return save('not_sent', local_evidence(context['id'], 'renewal_authorization_reply_missing_before_http'))
    if permit.get('should_send') is not True:
        return 'reconciliation_pending'
    try:
        body = expected_request(context, permit)
        seconds = permit['valid_for_seconds']
        require(type(seconds) is int and 1 <= seconds <= 30 and monotonic()-started < seconds)
    except (PaymentEvidenceFault, KeyError, TypeError, ValueError):
        return save('not_sent', local_evidence(context['id'], 'renewal_pre_http_permit_invalid_or_expired'))
    try:
        response = api.apply_subscription_renewal_change(context['intent']['subscription_id'],
            context['offer']['provider_price_id'], context['next_billed_at'], body['custom_data'], items=body['items'])
    except PaddleFault as error:
        outcome = 'rejected' if error.outcome == 'rejected' and error.evidence_sha256 else 'unknown'
        return save(outcome, error.evidence_sha256 or local_evidence(context['id'], 'renewal_provider_outcome_unknown'))
    try:
        renewal_change_observation(permit, response.data)
    except PaymentEvidenceFault:
        return save('unknown', response.sha256)
    return save('observed', response.sha256)
