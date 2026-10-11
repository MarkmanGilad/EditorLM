"""Read-only recovery of an existing, server-journaled provider operation.

Absence in a list is never permission to repeat a POST. A bounded page advances
a durable cursor; only a complete unique match and a fresh individual GET may
resolve the original operation. Payloads and email addresses remain transient.
"""
import hashlib
import re

from paddle_api import PaddleFault, provider_id
from paddle_payment import PaymentEvidenceFault, checked_price, one, same_one


def scan_page(api, kind, match, tags, progress=None):
    prefix = {'customers': 'ctm', 'transactions': 'txn'}[kind]
    empty = {'after': None, 'candidate_id': None, 'complete': False, 'conflict': False, 'evidence_sha256': '0' * 64}
    if progress is None:
        progress = empty
    if (not isinstance(progress, dict) or set(progress) != set(empty)
            or type(progress['complete']) is not bool or type(progress['conflict']) is not bool
            or not isinstance(progress['evidence_sha256'], str) or not re.fullmatch('[a-f0-9]{64}', progress['evidence_sha256'])
            or (progress['complete'] and progress['after'] is not None)):
        raise PaddleFault('paddle_reconciliation_invalid')
    for field in ('after', 'candidate_id'):
        if progress[field] is not None:
            provider_id(progress[field], prefix)
    if progress['complete'] and progress['candidate_id'] is None:
        progress = empty
    if progress['complete'] or progress['conflict']:
        return progress
    page = api.page(kind, match, progress['after'])
    candidate, conflict = progress['candidate_id'], False
    for value in page.items:
        scoped = (isinstance(value.get('email'), str) and value['email'].casefold() == match.casefold()) if kind == 'customers' else value.get('customer_id') == match
        if not scoped:
            raise PaddleFault('paddle_reconciliation_scope_invalid')
        if value.get('custom_data') == tags:
            identifier = provider_id(value.get('id'), prefix)
            if candidate is not None and candidate != identifier:
                conflict = True
            candidate = candidate or identifier
    digest = hashlib.sha256((progress['evidence_sha256'] + page.sha256).encode('ascii')).hexdigest()
    return {'after': page.after, 'candidate_id': candidate, 'complete': page.after is None,
            'conflict': conflict, 'evidence_sha256': digest}


def verify_candidate(api, kind, match, tags, candidate, *, offer=None):
    response = api.get(kind, candidate)
    value = response.data
    if value.get('custom_data') != tags:
        raise PaddleFault('paddle_reconciliation_conflict')
    if kind == 'customers':
        if (not isinstance(value.get('email'), str) or value['email'].casefold() != match.casefold()
                or value.get('status') != 'active'):
            raise PaddleFault('paddle_reconciliation_conflict')
    else:
        if (value.get('customer_id') != match or value.get('origin') != 'api'
                or value.get('currency_code') != 'USD' or value.get('collection_mode') != 'automatic'
                or value.get('discount_id') is not None
                or value.get('status') not in {'draft', 'ready', 'billed', 'paid', 'completed', 'past_due', 'canceled'}):
            raise PaddleFault('paddle_reconciliation_conflict')
        try:
            item = one(value.get('items'))
            if not same_one(item.get('quantity')) or item.get('proration') is not None:
                raise PaymentEvidenceFault()
            checked_price(item.get('price'), offer)
        except (KeyError, TypeError, PaymentEvidenceFault):
            raise PaddleFault('paddle_reconciliation_conflict') from None
        if value['status'] == 'canceled':
            payments = value.get('payments')
            # Do not discard any captured/ambiguous money based on status alone.
            if (not isinstance(payments, list) or len(payments) > 100
                    or any(not isinstance(attempt, dict) or attempt.get('status') not in {'error', 'canceled', 'dropped'}
                           or attempt.get('captured_at') is not None for attempt in payments)):
                raise PaddleFault('paddle_reconciliation_conflict')
    return response
