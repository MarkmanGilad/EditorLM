"""One permitted add-on mutation; a response is not a paid entitlement."""
from datetime import datetime, timezone
import time

from paddle_api import PaddleFault
from paddle_addon_preview import addon_context, addon_request_items, preview_addon
from paddle_payment import PaymentEvidenceFault, iso, require, tags, timestamp
from paddle_subscription import subscription_observation
from paddle_upgrade import period
from paddle_upgrade_dispatch import local_evidence
from payment_store import PaymentStoreFault


def expected_request(context,permit):
    require(permit['preparation_id']==context['id'])
    require((permit['context']|{'state':None})==(context|{'state':None}))
    body=dict(items=addon_request_items(context),proration_billing_mode='prorated_immediately',on_payment_failure='prevent_change',
        custom_data=tags(context['target'],context['intent'])|dict(editorlm_addon_id=context['id'],
            editorlm_addon_dispatch_id=permit['dispatch_id'],editorlm_addon_quote_sha256=permit['quote_sha256']))
    require(permit['request']==body)
    return body


def observe_addon_response(context,body,value):
    require(value['custom_data']==body['custom_data'])
    changed,_,start,end,_,_=addon_context(context)
    # Check exact new correlation first, then validate ownership and the entire
    # desired item set under the original immutable checkout identity.
    normalized={key:value for key,value in changed.items() if key!='provider_custom_data'}
    observed=subscription_observation(context['target'],normalized,
        value|{'custom_data':tags(context['target'],context['intent'])})
    require(observed['state']=='active' and observed['cancel_at'] is None)
    require(period(value['current_billing_period'])==(start,end) and timestamp(value['next_billed_at'])==end)


def dispatch_addon(api,context,authorize,record,*,monotonic=time.monotonic,now=lambda:datetime.now(timezone.utc)):
    """Recheck a quote, commit permission, send once and retain uncertainty.

    The website invokes this only on an explicit purchase after saved consent.
    Payment reconciliation and paid settlement remain separate worker actions.
    """
    if context.get('state') in ('dispatching','uncertain','observed'):
        return 'reconciliation_pending'
    if context.get('state')!='accepted':return 'not_ready'
    try:
        # A user may spend more than a minute reviewing the saved quote. The
        # final read uses current time while SQL pins every commercial field
        # to that saved quote; a changed amount requires a new consent.
        refreshed=context|{'calculated_at':iso(now())}
        projection,evidence=preview_addon(api,refreshed)
    except (PaddleFault,PaymentEvidenceFault,ValueError,TypeError):
        return 'preview_unavailable'
    def save(outcome,digest):
        try:
            value=record(outcome,digest)
            return outcome if value.get('outcome')==outcome else 'uncertain'
        except PaymentStoreFault:return 'uncertain'
    started=monotonic()
    try:permit=authorize(projection,evidence)
    except PaymentStoreFault:
        return save('not_sent',local_evidence(context['id'],'authorization_reply_missing_before_http'))
    if permit.get('should_send') is not True:return 'reconciliation_pending'
    try:
        body=expected_request(context,permit)
        lifetime=permit['valid_for_seconds']
        require(type(lifetime) is int and 1<=lifetime<=30 and monotonic()-started<lifetime)
    except (PaymentEvidenceFault,KeyError,TypeError,ValueError):
        return save('not_sent',local_evidence(context['id'],'pre_http_permit_invalid_or_expired'))
    try:
        response=api.apply_subscription_addon(context['intent']['subscription_id'],body['items'],body['custom_data'])
    except PaddleFault as error:
        outcome='rejected' if error.outcome=='rejected' and error.evidence_sha256 else 'unknown'
        return save(outcome,error.evidence_sha256 or local_evidence(context['id'],'provider_outcome_unknown'))
    try:observe_addon_response(context,body,response.data)
    except (PaymentEvidenceFault,KeyError,TypeError,ValueError):return save('unknown',response.sha256)
    return save('observed',response.sha256)
