"""Audited fresh-read requests; exact retries never create another job."""
from account_gateway import AccountFault, identifier, timestamp
from refund_admin import arguments, digest, scope

ERRORS = {'refund_review_invalid', 'refund_preview_changed', 'adjustment_evidence_required',
          'adjustment_recheck_pending', 'action_conflict'}


def recheck_arguments(environment, adjustment, preview_sha256, action, reason):
    args = arguments(environment, adjustment, 'keep', preview_sha256, action, reason)
    args.pop('p_choice')
    return args


def receipt(value, args):
    try:
        if not isinstance(value, dict) or set(value) != {'action_id', 'environment', 'adjustment_id',
                'account_id', 'preview_sha256', 'event_id', 'state'}:
            raise ValueError()
        for key, arg in (('action_id', 'p_action_id'), ('environment', 'p_environment'),
                         ('adjustment_id', 'p_adjustment'), ('preview_sha256', 'p_preview_sha256')):
            if value[key] != args[arg]:
                raise ValueError()
        identifier(value['account_id'])
        if value['state'] != 'queued' or value['event_id'] != 'adjustment_recheck_' + args['p_action_id']:
            raise ValueError()
        return value
    except (ValueError, TypeError, KeyError, AccountFault):
        raise AccountFault('account_response_invalid') from None


class AdjustmentRecheck:
    def __init__(self, gateway):
        self.gateway = gateway

    def rpc(self, name, token, args):
        if getattr(self.gateway, 'ledger_unit', None) != 'microcredits':
            raise AccountFault('request_not_allowed')
        return self.gateway._rpc(name, token, args)

    def preview(self, token, environment, adjustment):
        scope(environment, adjustment, 'keep')
        value = self.rpc('admin_preview_editorlm_adjustment_recheck', token,
                         dict(p_environment=environment, p_adjustment=adjustment))
        try:
            if not isinstance(value, dict) or set(value) != {'environment', 'adjustment_id', 'account_id',
                    'read_id', 'recorded_at', 'projection_sha256', 'preview_sha256'}:
                raise ValueError()
            if value['environment'] != environment or value['adjustment_id'] != adjustment:
                raise ValueError()
            identifier(value['account_id']); identifier(value['read_id'])
            timestamp(value['recorded_at']); digest(value['projection_sha256']); digest(value['preview_sha256'])
            return value
        except (ValueError, TypeError, KeyError, AccountFault):
            raise AccountFault('account_response_invalid') from None

    def request(self, token, args):
        return receipt(self.rpc('admin_request_editorlm_adjustment_recheck', token, args), args)

    def operation(self, token, args):
        value = self.rpc('admin_get_editorlm_adjustment_recheck_operation', token, args)
        if value == {'state': 'not_confirmed'}:
            return value
        if not isinstance(value, dict) or set(value) != {'state', 'result'} or value['state'] != 'committed':
            raise AccountFault('account_response_invalid')
        receipt(value['result'], args)
        return value
