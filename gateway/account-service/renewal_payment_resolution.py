"""MFA-only completion receipts for fully refunded payments retained for review."""
import re

from account_gateway import AccountFault,identifier,timestamp
from refund_admin import digest

ERRORS={'renewal_payment_review_missing','renewal_payment_review_invalid','renewal_payment_review_stale',
    'renewal_payment_rights_review_required','renewal_payment_full_refund_required','adjustment_fresh_read_required',
    'adjustment_recheck_pending','refund_evidence_conflict','adjustment_review_stale','action_conflict'}


def amount(value):
    if not isinstance(value,str) or not re.fullmatch(r'0|[1-9][0-9]{0,11}',value):raise ValueError()


def provider(value,prefix):
    if not isinstance(value,str) or not re.fullmatch(prefix+r'_[a-z0-9]{26}',value):raise ValueError()


def arguments(purchase,preview,action,reason):
    try:
        digest(preview)
        if not isinstance(reason,str) or not 1<=len(reason.strip())<=300:raise ValueError()
        return dict(p_purchase=identifier(purchase),p_preview_sha256=preview,p_action_id=identifier(action),p_reason=reason.strip())
    except (ValueError,TypeError,AccountFault):
        raise AccountFault('renewal_payment_review_invalid') from None


def receipt(value,args):
    try:
        if not isinstance(value,dict) or set(value)!={'action_id','purchase_id','preview_sha256','state','recorded_at'}:raise ValueError()
        timestamp(value['recorded_at'])
        if (value['action_id'],value['purchase_id'],value['preview_sha256'],value['state'])!=(
                args['p_action_id'],args['p_purchase'],args['p_preview_sha256'],'recorded'):raise ValueError()
        return value
    except (ValueError,TypeError,AccountFault):
        raise AccountFault('account_response_invalid') from None


class RenewalPaymentResolution:
    def __init__(self,gateway):self.gateway=gateway

    def rpc(self,name,token,args):
        if getattr(self.gateway,'ledger_unit',None)!='microcredits':raise AccountFault('request_not_allowed')
        return self.gateway._rpc(name,token,args)

    def list(self,token,environment,offset=0):
        if environment not in ('sandbox','live') or type(offset) is not int or not 0<=offset<=1000000:
            raise AccountFault('renewal_payment_review_invalid')
        value=self.rpc('admin_get_editorlm_renewal_payment_queue',token,dict(p_environment=environment,p_offset=offset,p_limit=50))
        try:
            if (not isinstance(value,dict) or set(value)!={'total','items'} or type(value['total']) is not int
                    or value['total']<0 or not isinstance(value['items'],list) or len(value['items'])>50):raise ValueError()
            previous=None
            for row in value['items']:
                if not isinstance(row,dict) or set(row)!={'purchase_id','account_id','transaction_id','environment','amount_minor','recorded_at','refund_minor','coverage'}:raise ValueError()
                current=identifier(row['purchase_id']);identifier(row['account_id']);timestamp(row['recorded_at'])
                provider(row['transaction_id'],'txn');amount(row['amount_minor']);amount(row['refund_minor'])
                if (row['environment']!=environment or (previous is not None and current<=previous)
                        or row['coverage'] not in {'existing_rights_unchanged','retained_partial_payment','withdrawn_full_payment','review_required'}):raise ValueError()
                previous=current
            return value
        except (ValueError,TypeError,AccountFault):
            raise AccountFault('account_response_invalid') from None

    def preview(self,token,purchase):
        purchase=identifier(purchase)
        value=self.rpc('admin_preview_editorlm_renewal_payment_resolution',token,dict(p_purchase=purchase))
        try:
            if not isinstance(value,dict) or set(value)!={'purchase_id','account_id','environment','transaction_id','subscription_id',
                    'amount_minor','refund_minor','facts_sha256','refund_basis','proofs','preview_sha256'}:raise ValueError()
            if value['purchase_id']!=purchase or value['environment'] not in ('sandbox','live'):raise ValueError()
            identifier(value['account_id']);provider(value['transaction_id'],'txn');provider(value['subscription_id'],'sub')
            amount(value['amount_minor']);amount(value['refund_minor'])
            if value['amount_minor']=='0' or value['amount_minor']!=value['refund_minor']:raise ValueError()
            for key in ('facts_sha256','refund_basis','preview_sha256'):digest(value[key])
            if not isinstance(value['proofs'],list) or not value['proofs']:raise ValueError()
            previous=None
            for proof in value['proofs']:
                if not isinstance(proof,dict) or set(proof)!={'read_id','adjustment_id','provider_updated_at','projection_sha256','recorded_at'}:raise ValueError()
                identifier(proof['read_id']);provider(proof['adjustment_id'],'adj');digest(proof['projection_sha256'])
                timestamp(proof['provider_updated_at']);timestamp(proof['recorded_at'])
                if previous is not None and proof['adjustment_id']<=previous:raise ValueError()
                previous=proof['adjustment_id']
            return value
        except (ValueError,TypeError,AccountFault):
            raise AccountFault('account_response_invalid') from None

    def resolve(self,token,args):
        return receipt(self.rpc('admin_resolve_editorlm_renewal_payment',token,args),args)

    def operation(self,token,args):
        value=self.rpc('admin_get_editorlm_renewal_payment_resolution_operation',token,args)
        if value=={'state':'not_confirmed'}:return value
        if not isinstance(value,dict) or set(value)!={'state','result'} or value['state']!='committed':raise AccountFault('account_response_invalid')
        receipt(value['result'],args)
        return value
