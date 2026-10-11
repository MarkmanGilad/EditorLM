"""Authenticated operator review of terminal notification failures. No sending."""
from datetime import datetime
import re

from account_gateway import AccountFault, identifier


ERRORS = {'payment_notice_invalid', 'payment_notice_not_failed', 'payment_notice_already_reviewed', 'action_conflict'}


def arguments(notice_id, action_id, reason):
    if not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 300:
        raise AccountFault('payment_notice_invalid')
    return dict(p_notice=identifier(notice_id), p_action_id=identifier(action_id), p_reason=reason.strip())


def timestamp(value):
    if not isinstance(value, str) or len(value) > 40:
        raise ValueError()
    parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if parsed.utcoffset() is None:
        raise ValueError()


def review(value, args=None):
    try:
        if not isinstance(value, dict) or set(value) != {'notice_id', 'action_id', 'actor_id', 'reason', 'reviewed_at'}:
            raise ValueError()
        for key in ('notice_id', 'action_id', 'actor_id'):
            identifier(value[key])
        timestamp(value['reviewed_at'])
        if not isinstance(value['reason'], str) or not 1 <= len(value['reason'].strip()) <= 300:
            raise ValueError()
        if args and any(value[key] != args[arg] for key, arg in
                        (('notice_id', 'p_notice'), ('action_id', 'p_action_id'), ('reason', 'p_reason'))):
            raise ValueError()
        return value
    except (ValueError, TypeError, AccountFault):
        raise AccountFault('account_response_invalid') from None


class PaymentNoticeAdmin:
    def __init__(self, gateway):
        self.gateway = gateway

    def rpc(self, name, token, args):
        if getattr(self.gateway, 'ledger_unit', None) != 'microcredits':
            raise AccountFault('request_not_allowed')
        return self.gateway._rpc(name, token, args)

    def list(self, token, environment, reviewed=False, offset=0):
        if (environment not in ('sandbox', 'live') or type(reviewed) is not bool
                or type(offset) is not int or not 0 <= offset <= 1000000):
            raise AccountFault('payment_notice_invalid')
        result = self.rpc('admin_get_editorlm_failed_notices', token,
                          dict(p_environment=environment, p_reviewed=reviewed, p_offset=offset, p_limit=50))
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
                if not isinstance(row, dict) or set(row) != {'id', 'environment', 'code', 'account_id', 'kind',
                        'occurred_at', 'attempts', 'error_code', 'review'}:
                    raise ValueError()
                ids.append(identifier(row['id']))
                if row['account_id'] is not None:
                    identifier(row['account_id'])
                timestamp(row['occurred_at'])
                if (row['environment'] != environment or row['kind'] not in ('incident', 'escalation', 'recovery')
                        or type(row['attempts']) is not int or row['attempts'] < 0
                        or row['error_code'] not in ('route_changed', 'retry_window_expired')
                        or not isinstance(row['code'], str) or not re.fullmatch(r'[a-z][a-z0-9_]{0,63}', row['code'])
                        or (row['review'] is not None) != reviewed):
                    raise ValueError()
                if row['review'] is not None and review(row['review'])['notice_id'] != row['id']:
                    raise ValueError()
            if ids != sorted(set(ids)):
                raise ValueError()
        except (ValueError, TypeError, KeyError, AccountFault):
            raise AccountFault('account_response_invalid') from None
        return result

    def apply(self, token, notice_id, action_id, reason):
        args = arguments(notice_id, action_id, reason)
        return review(self.rpc('admin_review_editorlm_failed_notice', token, args), args)

    def operation(self, token, notice_id, action_id, reason):
        args = arguments(notice_id, action_id, reason)
        value = self.rpc('admin_get_editorlm_notice_review_operation', token, args)
        if value == {'state': 'not_confirmed'}:
            return value
        if not isinstance(value, dict) or set(value) != {'state', 'result'} or value['state'] != 'committed':
            raise AccountFault('account_response_invalid')
        return {'state': 'committed', 'result': review(value['result'], args)}
