"""MFA operator evidence review; no provider credentials or sending authority."""
import re

from account_gateway import AccountFault, identifier
from payment_notice_admin import timestamp

ERRORS = {'trial_notice_review_invalid', 'trial_notice_review_changed',
          'trial_notice_already_resolved', 'trial_notice_provider_conflict', 'action_conflict'}
FIELDS = {'notice_id', 'action_id', 'reason', 'route', 'outcome', 'provider', 'reference', 'evidence'}
MAPPING = {'notice_id': 'notice_id', 'action_id': 'action_id', 'reason': 'reason',
           'route': 'route_sha256', 'outcome': 'outcome', 'provider': 'provider_id',
           'reference': 'evidence_reference', 'evidence': 'evidence_sha256'}


def digest(value):
    return isinstance(value, str) and re.fullmatch('[a-f0-9]{64}', value) is not None


def arguments(values):
    if not isinstance(values, dict) or set(values) != FIELDS:
        raise AccountFault('trial_notice_review_invalid')
    result = dict(values)
    try:
        for key in ('notice_id', 'action_id'):
            result[key] = identifier(result[key])
        for key, limit in (('reason', 300), ('reference', 200)):
            if not isinstance(result[key], str) or not 1 <= len(result[key].strip()) <= limit:
                raise ValueError()
            result[key] = result[key].strip()
        if not digest(result['route']) or not digest(result['evidence']):
            raise ValueError()
        if result['outcome'] == 'accepted':
            result['provider'] = identifier(result['provider'])
        elif result['outcome'] == 'not_accepted' and result['provider'] in ('', None):
            result['provider'] = None
        else:
            raise ValueError()
    except (ValueError, TypeError, AccountFault):
        raise AccountFault('trial_notice_review_invalid') from None
    return result


def receipt(value, expected=None):
    try:
        if not isinstance(value, dict) or set(value) != set(MAPPING.values()) | {'actor_id', 'resolved_at'}:
            raise ValueError()
        inputs = {key: value[field] for key, field in MAPPING.items()}
        if arguments(inputs) != inputs:
            raise ValueError()
        identifier(value['actor_id'])
        timestamp(value['resolved_at'])
        if expected is not None and inputs != expected:
            raise ValueError()
    except (ValueError, TypeError, AccountFault):
        raise AccountFault('account_response_invalid') from None
    return value


class TrialNoticeAdmin:
    def __init__(self, gateway):
        self.gateway = gateway

    def rpc(self, name, token, args):
        if getattr(self.gateway, 'ledger_unit', None) != 'microcredits':
            raise AccountFault('request_not_allowed')
        return self.gateway._rpc(name, token, args)

    def list(self, token, reviewed=False, offset=0):
        if type(reviewed) is not bool or type(offset) is not int or not 0 <= offset <= 1000000:
            raise AccountFault('trial_notice_review_invalid')
        result = self.rpc('admin_get_editorlm_trial_notice_queue', token,
                          dict(p_reviewed=reviewed, p_offset=offset, p_limit=50))
        try:
            if (not isinstance(result, dict) or set(result) != {'rows', 'total', 'offset', 'limit'}
                    or type(result['total']) is not int or result['total'] < 0
                    or type(result['offset']) is not int or result['offset'] != offset
                    or type(result['limit']) is not int or result['limit'] != 50
                    or not isinstance(result['rows'], list)
                    or len(result['rows']) != min(50, max(0, result['total'] - offset))):
                raise ValueError()
            ids = []
            for row in result['rows']:
                if not isinstance(row, dict) or set(row) != {'id', 'case_id', 'account_id', 'mode', 'stage',
                        'case_state', 'notice_state', 'route_sha256', 'dispatch_started_at',
                        'announced_not_before', 'resolution'}:
                    raise ValueError()
                ids.append(identifier(row['id']))
                for key in ('case_id', 'account_id'):
                    identifier(row[key])
                for key in ('dispatch_started_at', 'announced_not_before'):
                    timestamp(row[key])
                if (row['mode'] not in ('standard', 'empty') or type(row['stage']) is not int
                        or row['stage'] not in (1, 2) or row['mode'] == 'empty' and row['stage'] != 1
                        or row['case_state'] not in ('planned', 'cancelled', 'deleting', 'deleted')
                        or row['notice_state'] not in ('dispatching', 'uncertain', 'sent')
                        or not digest(row['route_sha256']) or (row['resolution'] is not None) != reviewed):
                    raise ValueError()
                if reviewed:
                    saved = receipt(row['resolution'])
                    if saved['notice_id'] != row['id'] or saved['route_sha256'] != row['route_sha256']:
                        raise ValueError()
                elif row['notice_state'] not in ('dispatching', 'uncertain'):
                    raise ValueError()
            if ids != sorted(set(ids)):
                raise ValueError()
        except (ValueError, TypeError, KeyError, AccountFault):
            raise AccountFault('account_response_invalid') from None
        return result

    @staticmethod
    def rpc_args(values):
        return {('p_notice' if key == 'notice_id' else 'p_' + key): value for key, value in values.items()}

    def apply(self, token, values):
        values = arguments(values)
        return receipt(self.rpc('admin_resolve_editorlm_trial_notice', token, self.rpc_args(values)), values)

    def operation(self, token, values):
        values = arguments(values)
        result = self.rpc('admin_get_editorlm_trial_notice_operation', token, self.rpc_args(values))
        if result == {'state': 'not_confirmed'}:
            return result
        if not isinstance(result, dict) or set(result) != {'state', 'result'} or result['state'] != 'committed':
            raise AccountFault('account_response_invalid')
        return {'state': 'committed', 'result': receipt(result['result'], values)}
