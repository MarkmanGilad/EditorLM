"""Closed administrator policy contract; no cloud operations or deletion client."""
from copy import deepcopy
from datetime import datetime

from account_gateway import AccountFault, identifier, timestamp

FIELDS = ('archive_after_hours', 'trial_retention_days', 'trial_first_notice_days',
          'trial_final_notice_days', 'empty_trial_retention_days', 'empty_trial_notice_days')


def definition(value):
    if (not isinstance(value, dict) or set(value) != set(FIELDS)
            or any(type(value[k]) is not int or not 1 <= value[k] <= 999999 for k in FIELDS)
            or value['archive_after_hours'] > 876000 or value['trial_retention_days'] > 36500
            or not value['trial_retention_days'] > value['trial_first_notice_days'] > value['trial_final_notice_days']
            or not value['empty_trial_notice_days'] < value['empty_trial_retention_days'] <= value['trial_retention_days']):
        raise AccountFault('cloud_retention_invalid')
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


class CloudRetentionPolicy:
    def __init__(self, gateway): self.gateway = gateway

    def get(self, token):
        value = self.gateway._rpc('admin_get_editorlm_cloud_retention_policy', token, {})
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
            raise AccountFault('cloud_retention_invalid')
        result = row(self.gateway._rpc('admin_put_editorlm_cloud_retention_policy', token,
            {'p_expected_revision': expected, 'p_definition': value,
             'p_action_id': identifier(action_id), 'p_reason': reason.strip()}))
        if result['revision'] != expected + 1 or result['definition'] != value or result['reason'] != reason.strip():
            raise AccountFault('account_response_invalid')
        return result
