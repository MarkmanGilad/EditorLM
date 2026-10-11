"""Strict administrator contract for reviewed dispute money and paid rights."""
from account_gateway import AccountFault, identifier, timestamp
from credit_values import credit_units
from refund_admin import arguments, digest, scope

ERRORS = {'dispute_resolution_invalid', 'dispute_reversal_required', 'dispute_financial_review_pending',
          'dispute_resolution_not_needed', 'dispute_preview_changed', 'action_conflict'}
STATUSES = ('invited', 'active', 'suspended', 'closing', 'deleted')


def resolution_arguments(environment, original, preview_sha256, action, reason, reversal=None):
    value = arguments(environment, original, 'keep', preview_sha256, action, reason)
    if reversal is not None:
        scope(environment, reversal, 'keep')
    return dict(p_environment=environment, p_original=original, p_preview_sha256=value['p_preview_sha256'],
                p_action_id=value['p_action_id'], p_reason=value['p_reason'], p_reversal=reversal)


def receipt(value, args):
    try:
        if not isinstance(value, dict) or set(value) != {'action_id', 'environment', 'original_adjustment',
                'account_id', 'preview_sha256', 'released_holds', 'remaining_holds', 'account_status','reversal_adjustment'}:
            raise ValueError()
        for key, arg in (('action_id','p_action_id'), ('environment','p_environment'),
                         ('original_adjustment','p_original'), ('preview_sha256','p_preview_sha256'),('reversal_adjustment','p_reversal')):
            if value[key] != args[arg]:
                raise ValueError()
        identifier(value['account_id'])
        if (type(value['released_holds']) is not int or value['released_holds'] < 1
                or type(value['remaining_holds']) is not int or value['remaining_holds'] < 0
                or value['account_status'] not in STATUSES):
            raise ValueError()
        return value
    except (ValueError, TypeError, AccountFault):
        raise AccountFault('account_response_invalid') from None


class DisputeAdmin:
    def __init__(self, gateway):
        self.gateway = gateway

    def rpc(self, name, token, args):
        if getattr(self.gateway, 'ledger_unit', None) != 'microcredits':
            raise AccountFault('request_not_allowed')
        return self.gateway._rpc(name, token, args)

    def preview(self, token, environment, original, reversal=None):
        scope(environment, original, 'keep')
        if reversal is not None:
            scope(environment, reversal, 'keep')
        value = self.rpc('admin_preview_editorlm_dispute_resolution', token,
                         dict(p_environment=environment, p_original=original, p_reversal=reversal))
        try:
            if not isinstance(value, dict) or set(value) != {'environment', 'original_adjustment', 'purchase_id',
                    'account_id', 'account_status', 'refund_basis', 'holds', 'entitlement_disposition', 'preview_sha256',
                    'refunded_minor','denominator_minor','reversal_adjustment'}:
                raise ValueError()
            if (value['environment'] != environment or value['original_adjustment'] != original
                    or value['reversal_adjustment'] != reversal or value['account_status'] not in STATUSES
                    or value['entitlement_disposition'] not in ('existing_rights_unchanged','retained_partial_payment','withdrawn_full_payment')
                    or not isinstance(value['holds'], list) or not value['holds']):
                raise ValueError()
            identifier(value['account_id']); identifier(value['purchase_id'])
            refunded,denominator=credit_units(value['refunded_minor']),credit_units(value['denominator_minor'])
            if not 0<=refunded<=denominator or denominator==0:
                raise ValueError()
            expected='existing_rights_unchanged' if refunded==0 else 'withdrawn_full_payment' if refunded==denominator else 'retained_partial_payment'
            if value['entitlement_disposition']!=expected:
                raise ValueError()
            digest(value['refund_basis']); digest(value['preview_sha256'])
            ids = []
            for hold in value['holds']:
                if not isinstance(hold, dict) or set(hold) != {'adjustment_id', 'observed_at', 'observation_sha256'}:
                    raise ValueError()
                scope(environment, hold['adjustment_id'], 'keep')
                timestamp(hold['observed_at']); digest(hold['observation_sha256'])
                ids.append(hold['adjustment_id'])
            if ids != sorted(set(ids)):
                raise ValueError()
            return value
        except (ValueError, TypeError, AccountFault):
            raise AccountFault('account_response_invalid') from None

    def resolve(self, token, args):
        return receipt(self.rpc('admin_resolve_editorlm_dispute', token, args), args)

    def operation(self, token, args):
        value = self.rpc('admin_get_editorlm_dispute_resolution_operation', token, args)
        if value == {'state': 'not_confirmed'}:
            return value
        if not isinstance(value, dict) or set(value) != {'state', 'result'} or value['state'] != 'committed':
            raise AccountFault('account_response_invalid')
        receipt(value['result'], args)
        return value
