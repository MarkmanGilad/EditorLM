"""MFA operator queue and durable recheck receipts; no payment mutation."""
import re

from account_gateway import AccountFault, identifier
from payment_notice_admin import timestamp

ERRORS = {'upgrade_review_invalid', 'upgrade_review_stale', 'upgrade_not_found',
          'upgrade_send_active', 'action_conflict'}
ERRORS |= {value.replace('upgrade_','addon_',1) for value in ERRORS}


def event_id(value):
    if value is not None and (not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', value)):
        raise ValueError()
    return value


def arguments(preparation, expected_event, action, reason):
    try:
        event_id(expected_event)
        if not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 300:
            raise ValueError()
        return dict(p_id=identifier(preparation), p_expected_event=expected_event,
                    p_action_id=identifier(action), p_reason=reason.strip())
    except (ValueError, AccountFault):
        raise AccountFault('upgrade_review_invalid') from None


def review(value, args=None, *, kind='upgrade'):
    try:
        if not isinstance(value, dict) or set(value) != {'action_id', 'preparation_id', 'actor_id',
                'previous_event_id', 'event_id', 'outcome', 'reason', 'recorded_at'}:
            raise ValueError()
        for key in ('action_id', 'preparation_id', 'actor_id'):
            identifier(value[key])
        event_id(value['previous_event_id'])
        event_id(value['event_id'])
        timestamp(value['recorded_at'])
        if value['outcome'] not in ('queued', 'already_scheduled', 'no_longer_pending'):
            raise ValueError()
        if not isinstance(value['reason'], str) or not 1 <= len(value['reason'].strip()) <= 300:
            raise ValueError()
        if value['outcome'] == 'queued' and value['event_id'] != kind+'_admin_' + value['action_id']:
            raise ValueError()
        if value['outcome'] == 'already_scheduled' and (value['event_id'] is None or value['event_id'] != value['previous_event_id']):
            raise ValueError()
        if args and any(value[key] != args[arg] for key, arg in (
                ('preparation_id', 'p_id'), ('previous_event_id', 'p_expected_event'),
                ('action_id', 'p_action_id'), ('reason', 'p_reason'))):
            raise ValueError()
        return value
    except (ValueError, TypeError, AccountFault):
        raise AccountFault('account_response_invalid') from None


class SubscriptionUpgradeAdmin:
    def __init__(self, gateway, *, kind='upgrade'):
        if kind not in ('upgrade','addon'):raise ValueError('payment_change_kind_invalid')
        self.gateway,self.kind = gateway,kind

    def rpc(self, name, token, args):
        if getattr(self.gateway, 'ledger_unit', None) != 'microcredits':
            raise AccountFault('request_not_allowed')
        return self.gateway._rpc(name.replace('_upgrade','_'+self.kind), token, args)

    def list(self, token, environment, offset=0):
        if environment not in ('sandbox', 'live') or type(offset) is not int or not 0 <= offset <= 1000000:
            raise AccountFault('upgrade_review_invalid')
        result = self.rpc('admin_get_editorlm_upgrade_queue', token,
                          dict(p_environment=environment, p_offset=offset, p_limit=50))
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
                if not isinstance(row, dict) or set(row) != {'id', 'account_id', 'environment', 'state',
                        'authorized_at', 'send_before', 'event_id', 'event_state', 'error_code',
                        'available_at', 'candidate_id', 'review'}:
                    raise ValueError()
                ids.append(identifier(row['id']))
                identifier(row['account_id'])
                timestamp(row['authorized_at'])
                timestamp(row['send_before'])
                event_id(row['event_id'])
                if row['environment'] != environment or row['state'] not in ('dispatching', 'uncertain', 'observed'):
                    raise ValueError()
                if row['event_id'] is None:
                    if any(row[k] is not None for k in ('event_state', 'error_code', 'available_at', 'candidate_id')):
                        raise ValueError()
                else:
                    if row['event_state'] not in ('queued', 'processing', 'processed', 'attention'):
                        raise ValueError()
                    timestamp(row['available_at'])
                if row['error_code'] is not None and (not isinstance(row['error_code'], str)
                        or not re.fullmatch(r'[a-z][a-z0-9_]{0,63}', row['error_code'])):
                    raise ValueError()
                if row['candidate_id'] is not None and (not isinstance(row['candidate_id'], str)
                        or not re.fullmatch(r'txn_[a-z0-9]{26}', row['candidate_id'])):
                    raise ValueError()
                if row['review'] is not None and review(row['review'],kind=self.kind)['preparation_id'] != row['id']:
                    raise ValueError()
            if ids != sorted(set(ids)):
                raise ValueError()
        except (ValueError, TypeError, KeyError, AccountFault):
            raise AccountFault('account_response_invalid') from None
        return result

    def apply(self, token, preparation, expected_event, action, reason):
        args = arguments(preparation, expected_event, action, reason)
        return review(self.rpc('admin_recheck_editorlm_upgrade', token, args), args,kind=self.kind)

    def operation(self, token, preparation, expected_event, action, reason):
        args = arguments(preparation, expected_event, action, reason)
        result = self.rpc('admin_get_editorlm_upgrade_review_operation', token, args)
        if result == {'state': 'not_confirmed'}:
            return result
        if not isinstance(result, dict) or set(result) != {'state', 'result'} or result['state'] != 'committed':
            raise AccountFault('account_response_invalid')
        return {'state': 'committed', 'result': review(result['result'], args,kind=self.kind)}
