"""Versioned operator-supplied cost evidence, independent of customer prices."""
from copy import deepcopy
from datetime import date, datetime
import re

from account_gateway import AccountFault, identifier, timestamp

KINDS = ('machine', 'disk', 'embedding', 'ocr', 'paddle')
FIELDS = frozenset({'kind', 'resource', 'region', 'provider_sku', 'measure', 'cost_microusd', 'basis_quantity',
                    'capacity_gib', 'fee_basis_points', 'fee_base', 'source_reference', 'source_date', 'enabled'})


def definition(value):
    def matches(v, pattern): return isinstance(v, str) and re.fullmatch(pattern, v) is not None
    if not isinstance(value, dict) or set(value) != FIELDS: raise AccountFault('cost_quote_invalid')
    kind = value['kind']
    if (not isinstance(kind, str) or kind not in KINDS or type(value['enabled']) is not bool
            or not matches(value['resource'], r'[a-z0-9][a-z0-9._-]{0,79}')
            or not matches(value['region'], r'[a-z][a-z0-9-]{0,39}')
            or not matches(value['provider_sku'], r'[A-Za-z0-9][A-Za-z0-9._:-]{0,119}')
            or not matches(value['cost_microusd'], r'0|[1-9][0-9]{0,17}')
            or not matches(value['basis_quantity'], r'[1-9][0-9]{0,17}')
            or not isinstance(value['source_reference'], str) or not 1 <= len(value['source_reference'].strip()) <= 500
            or re.search(r'[\x00-\x1f\x7f]', value['source_reference'])
            or not matches(value['source_date'], r'[0-9]{4}-[0-9]{2}-[0-9]{2}')):
        raise AccountFault('cost_quote_invalid')
    try: date.fromisoformat(value['source_date'])
    except ValueError: raise AccountFault('cost_quote_invalid') from None
    measure = {'embedding': 'tokens', 'ocr': 'pages', 'paddle': 'transaction'}.get(kind, 'microseconds')
    if (value['measure'] != measure
            or kind in {'embedding', 'paddle'} and value['region'] != 'global'
            or kind in {'machine', 'disk'} and value['region'] == 'global'):
        raise AccountFault('cost_quote_invalid')
    if kind in {'machine', 'disk'} and int(value['basis_quantity']) % 3600: raise AccountFault('cost_quote_invalid')
    if kind == 'disk':
        if type(value['capacity_gib']) is not int or not 1 <= value['capacity_gib'] <= 2147483647:
            raise AccountFault('cost_quote_invalid')
    elif value['capacity_gib'] is not None: raise AccountFault('cost_quote_invalid')
    if kind == 'paddle':
        if (type(value['fee_basis_points']) is not int or not 0 <= value['fee_basis_points'] <= 10000
                or value['fee_base'] not in ('gross', 'net') or value['basis_quantity'] != '1'):
            raise AccountFault('cost_quote_invalid')
    elif value['fee_basis_points'] is not None or value['fee_base'] is not None: raise AccountFault('cost_quote_invalid')
    return deepcopy(value)


def row(value):
    try:
        if (not isinstance(value, dict) or set(value) != {'quote_id', 'revision', 'definition', 'effective_at', 'changed_by', 'reason'}
                or type(value['revision']) is not int or not 1 <= value['revision'] <= 2147483647
                or not isinstance(value['reason'], str) or not 1 <= len(value['reason'].strip()) <= 300):
            raise AccountFault()
        identifier(value['quote_id']); identifier(value['changed_by']); timestamp(value['effective_at'])
        definition(value['definition'])
    except AccountFault: raise AccountFault('account_response_invalid') from None
    return deepcopy(value)


class CostCatalog:
    def __init__(self, gateway): self.gateway = gateway

    def get(self, token, quote_id=None, offset=0, limit=50):
        if quote_id is not None: identifier(quote_id)
        if type(offset) is not int or not 0 <= offset <= 1000000 or type(limit) is not int or not 1 <= limit <= 50:
            raise AccountFault('cost_quote_invalid')
        value = self.gateway._rpc('admin_get_editorlm_cost_quotes', token, {'p_id': quote_id, 'p_offset': offset, 'p_limit': limit})
        if (not isinstance(value, dict) or set(value) != {'total', 'offset', 'limit', 'rows'}
                or type(value['total']) is not int or value['total'] < 0
                or type(value['offset']) is not int or type(value['limit']) is not int or value['offset'] != offset or value['limit'] != limit
                or not isinstance(value['rows'], list) or len(value['rows']) != min(limit, max(0, value['total'] - offset))):
            raise AccountFault('account_response_invalid')
        records = [row(item) for item in value['rows']]
        if quote_id is not None:
            if any(item['quote_id'] != quote_id for item in records): raise AccountFault('account_response_invalid')
            if records and records[0]['revision'] != value['total'] - offset: raise AccountFault('account_response_invalid')
            if any(a['revision'] != b['revision'] + 1
                   or datetime.fromisoformat(a['effective_at'].replace('Z', '+00:00')) <= datetime.fromisoformat(b['effective_at'].replace('Z', '+00:00'))
                   for a, b in zip(records, records[1:])):
                raise AccountFault('account_response_invalid')
        elif len({item['quote_id'] for item in records}) != len(records): raise AccountFault('account_response_invalid')
        return value | {'rows': records}

    def put(self, token, quote_id, expected, value, action, reason):
        value = definition(value)
        if (type(expected) is not int or not 0 <= expected < 2147483647
                or not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 300): raise AccountFault('cost_quote_invalid')
        result = row(self.gateway._rpc('admin_put_editorlm_cost_quote', token, dict(p_id=identifier(quote_id),
            p_expected_revision=expected, p_definition=value, p_action_id=identifier(action), p_reason=reason.strip())))
        if result['quote_id'] != quote_id or result['revision'] != expected + 1 or result['definition'] != value or result['reason'] != reason.strip():
            raise AccountFault('account_response_invalid')
        return result
