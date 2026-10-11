"""User-authorized refund credit reviews; no provider money mutation."""
import re

from account_gateway import AccountFault, identifier, timestamp
from credit_values import credit_units
from refund_invoice_lines import validate_invoice_lines

CHOICES = ('keep', 'cancel_unused')
STATES = ('queued', 'waiting_for_holds', 'waiting_for_upgrade', 'attention', 'done')
ERRORS = {'refund_review_invalid', 'refund_approved_evidence_required', 'refund_already_decided',
          'refund_evidence_conflict', 'refund_amount_review_required', 'refund_preview_changed', 'action_conflict',
          'refund_original_decision_required', 'refund_reversal_evidence_required', 'refund_reversal_already_recorded', 'refund_reversal_amount_invalid'}


def scope(environment, adjustment, choice):
    if (environment not in ('sandbox', 'live') or not isinstance(adjustment, str)
            or not re.fullmatch(r'adj_[a-z0-9]{26}', adjustment) or choice not in CHOICES):
        raise AccountFault('refund_review_invalid')
    return dict(p_environment=environment, p_adjustment=adjustment, p_choice=choice)


def digest(value):
    if not isinstance(value, str) or not re.fullmatch(r'[a-f0-9]{64}', value):
        raise ValueError()


def arguments(environment, adjustment, choice, preview_sha256, action, reason):
    args = scope(environment, adjustment, choice)
    try:
        digest(preview_sha256)
        if not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 300:
            raise ValueError()
        return args | dict(p_preview_sha256=preview_sha256, p_action_id=identifier(action), p_reason=reason.strip())
    except (ValueError, AccountFault):
        raise AccountFault('refund_review_invalid') from None


def reversal_arguments(environment, original, reversal, preview_sha256, action, reason):
    scope(environment, original, 'keep')
    args = arguments(environment, reversal, 'keep', preview_sha256, action, reason)
    return dict(p_environment=environment,p_original=original,p_reversal=reversal,
                p_preview_sha256=args['p_preview_sha256'],p_action_id=args['p_action_id'],p_reason=args['p_reason'])


def reversal_receipt(value,args):
    try:
        if not isinstance(value,dict) or set(value)!={'action_id','environment','original_adjustment','reversal_adjustment','purchase_id','preview_sha256','result'}:
            raise ValueError()
        identifier(value['purchase_id'])
        for key,arg in (('action_id','p_action_id'),('environment','p_environment'),('original_adjustment','p_original'),
                        ('reversal_adjustment','p_reversal'),('preview_sha256','p_preview_sha256')):
            if value[key]!=args[arg]:
                raise ValueError()
        result=value['result']
        if not isinstance(result,dict) or set(result)!={'state','cancelled_units','restored_units','forfeited_units'} or result['state'] not in STATES:
            raise ValueError()
        amounts=[credit_units(result[key]) for key in ('cancelled_units','restored_units','forfeited_units')]
        if result['state']!='done' and any(amounts):
            raise ValueError()
        return value
    except (ValueError,TypeError,AccountFault):
        raise AccountFault('account_response_invalid') from None


def receipt(value, args):
    try:
        if not isinstance(value, dict) or set(value) != {'action_id', 'environment', 'adjustment_id',
                'purchase_id', 'choice', 'preview_sha256', 'result'}:
            raise ValueError()
        identifier(value['purchase_id'])
        for key, arg in (('action_id', 'p_action_id'), ('environment', 'p_environment'),
                         ('adjustment_id', 'p_adjustment'), ('choice', 'p_choice'), ('preview_sha256', 'p_preview_sha256')):
            if value[key] != args[arg]:
                raise ValueError()
        result = value['result']
        if not isinstance(result, dict) or set(result) != {'state', 'cancelled_units'} or result['state'] not in STATES:
            raise ValueError()
        amount = credit_units(result['cancelled_units'])
        if result['state'] != 'done' and amount != 0:
            raise ValueError()
        return value
    except (ValueError, TypeError, AccountFault):
        raise AccountFault('account_response_invalid') from None


class RefundAdmin:
    def __init__(self, gateway):
        self.gateway = gateway

    def rpc(self, name, token, args):
        if getattr(self.gateway, 'ledger_unit', None) != 'microcredits':
            raise AccountFault('request_not_allowed')
        return self.gateway._rpc(name, token, args)

    def list(self, token, environment, offset=0):
        if environment not in ('sandbox', 'live') or type(offset) is not int or not 0 <= offset <= 1000000:
            raise AccountFault('refund_review_invalid')
        result = self.rpc('admin_get_editorlm_refund_queue', token,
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
                if not isinstance(row, dict) or set(row) != {'environment', 'adjustment_id', 'purchase_id',
                        'account_id', 'transaction_id', 'action', 'status', 'total_minor', 'updated_at',
                        'decision', 'work_state', 'decision_current', 'evidence_conflict', 'cancelled_units','restored_units','reversal',
                        'dispute_hold_open','dispute_resolution'}:
                    raise ValueError()
                scope(row['environment'], row['adjustment_id'], 'keep')
                if row['environment'] != environment:
                    raise ValueError()
                ids.append(row['adjustment_id'])
                identifier(row['purchase_id']); identifier(row['account_id'])
                if not isinstance(row['transaction_id'], str) or not re.fullmatch(r'txn_[a-z0-9]{26}', row['transaction_id']):
                    raise ValueError()
                if row['action'] not in ('refund', 'credit', 'credit_reverse', 'chargeback', 'chargeback_reverse',
                                          'chargeback_warning', 'chargeback_warning_reverse'):
                    raise ValueError()
                if row['status'] not in ('pending_approval', 'approved', 'rejected', 'reversed'):
                    raise ValueError()
                timestamp(row['updated_at']); credit_units(row['total_minor']); credit_units(row['cancelled_units'])
                credit_units(row['restored_units'])
                if type(row['dispute_hold_open']) is not bool:
                    raise ValueError()
                resolution=row['dispute_resolution']
                if resolution is not None:
                    if not isinstance(resolution,dict) or set(resolution)!={'actor_id','reason','recorded_at'}:
                        raise ValueError()
                    identifier(resolution['actor_id']);timestamp(resolution['recorded_at'])
                    if not isinstance(resolution['reason'],str) or not 1<=len(resolution['reason'])<=300:
                        raise ValueError()
                reversal=row['reversal']
                if reversal is not None:
                    if not isinstance(reversal,dict) or set(reversal)!={'original_adjustment','actor_id','reason','recorded_at'}:
                        raise ValueError()
                    scope(environment,reversal['original_adjustment'],'keep')
                    identifier(reversal['actor_id']);timestamp(reversal['recorded_at'])
                    if not isinstance(reversal['reason'],str) or not 1<=len(reversal['reason'])<=300:
                        raise ValueError()
                if row['work_state'] is not None and row['work_state'] not in STATES:
                    raise ValueError()
                if type(row['decision_current']) is not bool or type(row['evidence_conflict']) is not bool:
                    raise ValueError()
                decision = row['decision']
                if decision is not None:
                    if not isinstance(decision, dict) or set(decision) != {'choice', 'reason', 'actor_id', 'recorded_at', 'source'}:
                        raise ValueError()
                    if decision['choice'] not in CHOICES or not isinstance(decision['reason'], str) or not 1 <= len(decision['reason']) <= 300:
                        raise ValueError()
                    if decision['source'] == 'administrator':
                        identifier(decision['actor_id'])
                    elif decision['source'] != 'provider_chargeback' or decision['actor_id'] is not None or decision['choice'] != 'cancel_unused':
                        raise ValueError()
                    timestamp(decision['recorded_at'])
                elif row['decision_current']:
                    raise ValueError()
            if ids != sorted(set(ids)):
                raise ValueError()
        except (ValueError, TypeError, AccountFault):
            raise AccountFault('account_response_invalid') from None
        return result

    def preview(self, token, environment, adjustment, choice):
        args = scope(environment, adjustment, choice)
        value = self.rpc('admin_preview_editorlm_refund', token, args)
        try:
            if not isinstance(value, dict) or set(value)-{'invoice_lines'} != {'environment', 'adjustment_id', 'account_id',
                    'purchase_id', 'observation_sha256', 'choice', 'refund_minor', 'denominator_minor',
                    'previous_cancel_minor', 'cumulative_cancel_minor', 'allocations', 'monthly_credit_units',
                    'paid_end', 'account_status', 'preview_sha256'}:
                raise ValueError()
            if any(value[key] != args[arg] for key, arg in (('environment','p_environment'),
                    ('adjustment_id','p_adjustment'), ('choice','p_choice'))):
                raise ValueError()
            identifier(value['account_id']); identifier(value['purchase_id'])
            digest(value['preview_sha256']); digest(value['observation_sha256'])
            refund, denominator, prior, cumulative = [credit_units(value[k]) for k in
                ('refund_minor', 'denominator_minor', 'previous_cancel_minor', 'cumulative_cancel_minor')]
            credit_units(value['monthly_credit_units'])
            validate_invoice_lines(value,'refund')
            if denominator < 1 or refund > denominator or cumulative > denominator or cumulative != prior + (refund if choice == 'cancel_unused' else 0):
                raise ValueError()
            if value['paid_end'] is not None:
                timestamp(value['paid_end'])
            if value['account_status'] not in ('active', 'suspended', 'closing', 'deleted', 'invited'):
                raise ValueError()
            if not isinstance(value['allocations'], list):
                raise ValueError()
            ids = []
            for lot in value['allocations']:
                if not isinstance(lot, dict) or set(lot) != {'id', 'credit_units', 'used_units', 'reserved_units',
                                                          'cancelled_units', 'refunded_units', 'target_units'}:
                    raise ValueError()
                ids.append(identifier(lot['id']))
                amounts = {key: credit_units(lot[key]) for key in lot if key != 'id'}
                if (sum(amounts[k] for k in ('used_units','reserved_units','cancelled_units')) > amounts['credit_units']
                        or amounts['refunded_units'] > amounts['cancelled_units']
                        or amounts['target_units'] != amounts['credit_units'] * cumulative // denominator):
                    raise ValueError()
            if ids != sorted(set(ids)):
                raise ValueError()
        except (ValueError, TypeError, AccountFault):
            raise AccountFault('account_response_invalid') from None
        return value

    def apply(self, token, *values):
        args = arguments(*values)
        return receipt(self.rpc('admin_decide_editorlm_refund', token, args), args)

    def operation(self, token, *values):
        args = arguments(*values)
        result = self.rpc('admin_get_editorlm_refund_operation', token, args)
        if result == {'state': 'not_confirmed'}:
            return result
        if not isinstance(result, dict) or set(result) != {'state', 'result'} or result['state'] != 'committed':
            raise AccountFault('account_response_invalid')
        return {'state': 'committed', 'result': receipt(result['result'], args)}

    def reversal_preview(self,token,environment,original,reversal):
        scope(environment,original,'keep');scope(environment,reversal,'keep')
        value=self.rpc('admin_preview_editorlm_refund_reversal',token,dict(p_environment=environment,p_original=original,p_reversal=reversal))
        try:
            if not isinstance(value,dict) or set(value)-{'invoice_lines'}!={'environment','original_adjustment','reversal_adjustment','original_action','purchase_id',
                    'account_id','original_sha256','reversal_sha256','reversal_minor','remaining_minor','denominator_minor','cumulative_cancel_minor','allocations','account_status','preview_sha256'}:
                raise ValueError()
            if (value['environment'],value['original_adjustment'],value['reversal_adjustment'])!=(environment,original,reversal):
                raise ValueError()
            for key in ('original_action','purchase_id','account_id'):
                identifier(value[key])
            for key in ('original_sha256','reversal_sha256','preview_sha256'):
                digest(value[key])
            amount,remaining,denominator,net=[credit_units(value[key]) for key in ('reversal_minor','remaining_minor','denominator_minor','cumulative_cancel_minor')]
            invoice=validate_invoice_lines(value,'reversal')
            if not 0<=amount<=remaining<=denominator or not 0<=net<=denominator or (amount==0 and not invoice):
                raise ValueError()
            if value['account_status'] not in ('invited','active','suspended','closing','deleted') or not isinstance(value['allocations'],list):
                raise ValueError()
            ids=[]
            for lot in value['allocations']:
                if not isinstance(lot,dict) or set(lot)!={'id','expires_at','credit_units','used_units','reserved_units','cancelled_units','refunded_units','target_units'}:
                    raise ValueError()
                ids.append(identifier(lot['id']))
                if lot['expires_at'] is not None:
                    timestamp(lot['expires_at'])
                amounts={key:credit_units(lot[key]) for key in lot if key not in ('id','expires_at')}
                if (sum(amounts[k] for k in ('used_units','reserved_units','cancelled_units'))>amounts['credit_units']
                        or amounts['refunded_units']>amounts['cancelled_units'] or amounts['target_units']!=amounts['credit_units']*net//denominator):
                    raise ValueError()
            if ids!=sorted(set(ids)):
                raise ValueError()
            return value
        except (ValueError,TypeError,AccountFault):
            raise AccountFault('account_response_invalid') from None

    def reverse(self,token,*values):
        args=reversal_arguments(*values)
        return reversal_receipt(self.rpc('admin_reverse_editorlm_refund',token,args),args)

    def reversal_operation(self,token,*values):
        args=reversal_arguments(*values)
        result=self.rpc('admin_get_editorlm_refund_reversal_operation',token,args)
        if result=={'state':'not_confirmed'}:
            return result
        if not isinstance(result,dict) or set(result)!={'state','result'} or result['state']!='committed':
            raise AccountFault('account_response_invalid')
        return {'state':'committed','result':reversal_receipt(result['result'],args)}
