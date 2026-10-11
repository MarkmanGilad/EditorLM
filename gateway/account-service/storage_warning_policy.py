"""Closed administrator policy contract; no cloud operations or deletion client."""
from copy import deepcopy
from datetime import datetime

from account_gateway import AccountFault, identifier, timestamp

FIELDS = ('first_percent', 'final_percent')


def definition(value):
    if (not isinstance(value, dict) or set(value) != set(FIELDS)
            or any(type(value[k]) is not int or not 1 <= value[k] <= 99 for k in FIELDS)
            or value['first_percent'] >= value['final_percent']):
        raise AccountFault('storage_warning_invalid')
    return deepcopy(value)


def row(value):
    if (not isinstance(value, dict) or set(value) != {'revision', 'definition', 'effective_at', 'changed_by', 'reason'}
            or type(value['revision']) is not int or not 1 <= value['revision'] <= 2147483647
            or not isinstance(value['reason'], str) or not 1 <= len(value['reason'].strip()) <= 300):
        raise AccountFault('account_response_invalid')
    definition(value['definition']); timestamp(value['effective_at'])
    if value['changed_by'] is not None: identifier(value['changed_by'])
    elif value['revision'] != 1: raise AccountFault('account_response_invalid')
    return deepcopy(value)


def warning_values(value):
    if (not isinstance(value,dict) or set(value)!={'revision',*FIELDS}
            or type(value['revision']) is not int or not 1<=value['revision']<=2147483647):
        raise AccountFault('storage_warning_invalid')
    definition({k:value[k] for k in FIELDS})
    return deepcopy(value)


class StorageWarningPolicy:
    def __init__(self, gateway): self.gateway = gateway

    def get(self, token):
        value = self.gateway._rpc('admin_get_editorlm_storage_warning_policy', token, {})
        if (not isinstance(value, dict) or set(value) != {'current', 'history'}
                or not isinstance(value['history'], list) or not 1 <= len(value['history']) <= 20):
            raise AccountFault('account_response_invalid')
        current = row(value['current']); history = [row(item) for item in value['history']]
        if history[0] != current: raise AccountFault('account_response_invalid')
        for previous, item in zip(history, history[1:]):
            if (previous['revision'] != item['revision'] + 1
                    or datetime.fromisoformat(previous['effective_at'].replace('Z', '+00:00')) <= datetime.fromisoformat(item['effective_at'].replace('Z', '+00:00'))):
                raise AccountFault('account_response_invalid')
        return {'current': current, 'history': history}

    def put(self, token, expected, value, action_id, reason):
        value = definition(value)
        if (type(expected) is not int or not 1 <= expected < 2147483647
                or not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 300):
            raise AccountFault('storage_warning_invalid')
        result = row(self.gateway._rpc('admin_put_editorlm_storage_warning_policy', token,
            {'p_expected_revision': expected, 'p_definition': value,
             'p_action_id': identifier(action_id), 'p_reason': reason.strip()}))
        if result['revision'] != expected + 1 or result['definition'] != value or result['reason'] != reason.strip():
            raise AccountFault('account_response_invalid')
        return result
