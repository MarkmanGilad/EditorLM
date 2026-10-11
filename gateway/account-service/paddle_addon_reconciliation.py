"""Resume bounded read-only discovery; an empty result never permits resend."""
import hashlib
import re

from paddle_api import PaddleFault,provider_id
from paddle_addon_dispatch import expected_request
from paddle_payment import PaymentEvidenceFault


def _scope(api,permit):
    try:
        if permit['state'] not in ('dispatching','uncertain','observed') or api.configuration.target!=permit['context']['target']:
            raise ValueError()
        return expected_request(permit['context'],permit)['custom_data']
    except (KeyError,TypeError,ValueError,PaymentEvidenceFault):
        raise PaddleFault('paddle_reconciliation_invalid') from None


def scan_addon_page(api,permit,progress=None):
    tags=_scope(api,permit)
    empty=dict(after=None,candidate_id=None,complete=False,conflict=False,evidence_sha256='0'*64)
    if progress is None:progress=empty
    if (not isinstance(progress,dict) or set(progress)!=set(empty)
        or type(progress['complete']) is not bool or type(progress['conflict']) is not bool
        or not isinstance(progress['evidence_sha256'],str) or not re.fullmatch('[a-f0-9]{64}',progress['evidence_sha256'])
        or progress['complete'] and progress['after'] is not None):
        raise PaddleFault('paddle_reconciliation_invalid')
    for key in ('after','candidate_id'):
        if progress[key] is not None:provider_id(progress[key],'txn')
    if progress['complete'] and progress['candidate_id'] is None and not progress['conflict']:progress=empty
    if progress['complete'] or progress['conflict']:return progress
    intent=permit['context']['intent']
    page=api.upgrade_transactions(intent['customer_id'],intent['subscription_id'],progress['after'])
    candidate,conflict=progress['candidate_id'],False
    for value in page.items:
        custom=value.get('custom_data')
        if isinstance(custom,dict) and custom.get('editorlm_addon_id')==tags['editorlm_addon_id']:
            if custom!=tags:
                conflict=True
                continue
            found=provider_id(value.get('id'),'txn')
            conflict|=candidate is not None and candidate!=found
            candidate=candidate or found
    digest=hashlib.sha256((progress['evidence_sha256']+page.sha256).encode('ascii')).hexdigest()
    return dict(after=page.after,candidate_id=candidate,complete=page.after is None,conflict=conflict,evidence_sha256=digest)


def verify_addon_candidate(api,permit,candidate):
    tags=_scope(api,permit)
    response=api.get('transactions',provider_id(candidate,'txn'))
    value,intent=response.data,permit['context']['intent']
    if (value.get('custom_data')!=tags or value.get('customer_id')!=intent['customer_id']
        or value.get('subscription_id')!=intent['subscription_id'] or value.get('origin')!='subscription_update'
        or value.get('status') not in ('draft','ready','billed','paid','completed','past_due','canceled')):
        raise PaddleFault('paddle_reconciliation_conflict')
    return response
