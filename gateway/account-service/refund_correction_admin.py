"""Strict append-only corrections; original credit choice is not editable."""
from account_gateway import AccountFault, identifier, timestamp
from adjustment_recheck import AdjustmentRecheck, recheck_arguments
from adjustment_review import projection
from credit_values import credit_units
from refund_admin import CHOICES, STATES, digest, scope
from refund_invoice_lines import validate_invoice_lines

ERRORS={'refund_review_invalid','refund_preview_changed','refund_original_decision_required','refund_evidence_conflict',
        'refund_correction_evidence_required','refund_correction_not_needed','refund_reversal_amount_invalid',
        'refund_amount_review_required','adjustment_fresh_read_required','adjustment_recheck_pending','adjustment_review_stale','action_conflict'}


def correction_arguments(environment,original,preview_sha256,action,reason):
    args=recheck_arguments(environment,original,preview_sha256,action,reason)
    args['p_original']=args.pop('p_adjustment')
    return args


def receipt(value,args):
    try:
        if not isinstance(value,dict) or set(value)!={'action_id','environment','original_adjustment','purchase_id',
                'preview_sha256','net_refund_minor','result'}:
            raise ValueError()
        for key,arg in (('action_id','p_action_id'),('environment','p_environment'),('original_adjustment','p_original'),('preview_sha256','p_preview_sha256')):
            if value[key]!=args[arg]:
                raise ValueError()
        identifier(value['purchase_id']);credit_units(value['net_refund_minor'])
        result=value['result']
        if not isinstance(result,dict) or set(result)!={'state','cancelled_units','restored_units','forfeited_units'} or result['state'] not in STATES:
            raise ValueError()
        for key in ('cancelled_units','restored_units','forfeited_units'):
            credit_units(result[key])
        return value
    except (ValueError,TypeError,KeyError,AccountFault):
        raise AccountFault('account_response_invalid') from None


class RefundCorrectionAdmin(AdjustmentRecheck):
    def preview(self,token,environment,original):
        scope(environment,original,'keep')
        value=self.rpc('admin_preview_editorlm_refund_correction',token,dict(p_environment=environment,p_original=original))
        try:
            if not isinstance(value,dict) or set(value)-{'invoice_lines'}!={'environment','original_adjustment','original_action','purchase_id','account_id',
                'choice','previous_refund_minor','net_refund_minor','denominator_minor','cumulative_cancel_minor','reversal_actions',
                'evidence','allocations','refund_basis','account_status','preview_sha256'}:
                raise ValueError()
            if value['environment']!=environment or value['original_adjustment']!=original or value['choice'] not in CHOICES:
                raise ValueError()
            for key in ('original_action','purchase_id','account_id'):
                identifier(value[key])
            for key in ('preview_sha256','refund_basis'):
                digest(value[key])
            validate_invoice_lines(value,'correction')
            amounts={key:credit_units(value[key]) for key in ('previous_refund_minor','net_refund_minor','denominator_minor','cumulative_cancel_minor')}
            if amounts['denominator_minor']==0 or any(amounts[key]>amounts['denominator_minor'] for key in ('net_refund_minor','cumulative_cancel_minor')):
                raise ValueError()
            if value['account_status'] not in ('invited','active','suspended','closing','deleted'):
                raise ValueError()
            reversals=value['reversal_actions']
            if not isinstance(reversals,list) or len(reversals)!=len(set(reversals)):
                raise ValueError()
            for action in reversals:
                identifier(action)
            evidence=value['evidence']
            if not isinstance(evidence,list) or not evidence:
                raise ValueError()
            ids=set();reads=set()
            for row in evidence:
                if not isinstance(row,dict) or set(row)!={'read_id','adjustment_id','provider_updated_at','projection_sha256','projection','recorded_at'}:
                    raise ValueError()
                identifier(row['read_id']);scope(environment,row['adjustment_id'],'keep');digest(row['projection_sha256'])
                timestamp(row['provider_updated_at']);timestamp(row['recorded_at']);projection(row['projection'],row['adjustment_id'])
                if row['adjustment_id'] in ids or row['read_id'] in reads:
                    raise ValueError()
                ids.add(row['adjustment_id']);reads.add(row['read_id'])
            if original not in ids or not isinstance(value['allocations'],list):
                raise ValueError()
            allocation_ids=set()
            for row in value['allocations']:
                if not isinstance(row,dict) or set(row)!={'id','expires_at','credit_units','used_units','reserved_units','cancelled_units','refunded_units','target_units'}:
                    raise ValueError()
                identifier(row['id'])
                if row['id'] in allocation_ids:
                    raise ValueError()
                allocation_ids.add(row['id'])
                if row['expires_at'] is not None:
                    timestamp(row['expires_at'])
                values={key:credit_units(row[key]) for key in ('credit_units','used_units','reserved_units','cancelled_units','refunded_units','target_units')}
                if values['used_units']+values['reserved_units']+values['cancelled_units']>values['credit_units'] or values['target_units']>values['credit_units']:
                    raise ValueError()
            return value
        except (ValueError,TypeError,KeyError,AccountFault):
            raise AccountFault('account_response_invalid') from None

    def correct(self,token,args):
        return receipt(self.rpc('admin_correct_editorlm_refund',token,args),args)

    def operation(self,token,args):
        value=self.rpc('admin_get_editorlm_refund_correction_operation',token,args)
        if value=={'state':'not_confirmed'}:
            return value
        if not isinstance(value,dict) or set(value)!={'state','result'} or value['state']!='committed':
            raise AccountFault('account_response_invalid')
        receipt(value['result'],args)
        return value
