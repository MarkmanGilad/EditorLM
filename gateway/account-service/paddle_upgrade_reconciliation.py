"""Bounded read-only search for a sent upgrade; absence is not failure proof."""
import hashlib
import re

from paddle_api import PaddleFault, provider_id


def scan_upgrade_page(api, permission, progress=None):
    empty = {'after': None, 'candidate_id': None, 'complete': False, 'conflict': False, 'evidence_sha256': '0'*64}
    if progress is None:
        progress = empty
    if (not isinstance(progress, dict) or set(progress) != set(empty)
            or type(progress['complete']) is not bool or type(progress['conflict']) is not bool
            or not isinstance(progress['evidence_sha256'], str) or not re.fullmatch('[a-f0-9]{64}', progress['evidence_sha256'])
            or progress['complete'] and progress['after'] is not None):
        raise PaddleFault('paddle_reconciliation_invalid')
    for key in ('after', 'candidate_id'):
        if progress[key] is not None:
            provider_id(progress[key], 'txn')
    if progress['complete'] and progress['candidate_id'] is None and not progress['conflict']:
        progress = empty
    if progress['complete'] or progress['conflict']:
        return progress
    intent = permission['context']['intent']
    page = api.upgrade_transactions(intent['customer_id'], intent['subscription_id'], progress['after'])
    tags = permission['request']['custom_data']
    candidate, conflict = progress['candidate_id'], False
    for value in page.items:
        custom = value.get('custom_data')
        if isinstance(custom, dict) and custom.get('editorlm_upgrade_id') == tags['editorlm_upgrade_id']:
            if custom != tags:
                conflict = True
                continue
            found = provider_id(value.get('id'), 'txn')
            conflict |= candidate is not None and candidate != found
            candidate = candidate or found
    digest = hashlib.sha256((progress['evidence_sha256'] + page.sha256).encode('ascii')).hexdigest()
    return {'after': page.after, 'candidate_id': candidate, 'complete': page.after is None,
            'conflict': conflict, 'evidence_sha256': digest}


def verify_upgrade_candidate(api, permission, candidate):
    response = api.get('transactions', provider_id(candidate, 'txn'))
    value, intent = response.data, permission['context']['intent']
    if (value.get('custom_data') != permission['request']['custom_data'] or value.get('customer_id') != intent['customer_id']
            or value.get('subscription_id') != intent['subscription_id'] or value.get('origin') != 'subscription_update'
            or value.get('status') not in {'draft', 'ready', 'billed', 'paid', 'completed', 'past_due', 'canceled'}):
        raise PaddleFault('paddle_reconciliation_conflict')
    return response
