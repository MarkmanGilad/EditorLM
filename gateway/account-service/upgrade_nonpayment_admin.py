"""Strict MFA RPC contract for closing proven unpaid subscription changes."""
import re

from account_gateway import AccountFault,identifier,timestamp
from refund_admin import digest

ERRORS={'upgrade_not_found','upgrade_review_stale','upgrade_nonpayment_fresh_read_required',
    'upgrade_nonpayment_review_required','action_conflict'}
ERRORS |= {value.replace('upgrade_','addon_',1) for value in ERRORS}


def arguments(preparation,preview,action,reason):
    try:
        digest(preview)
        if not isinstance(reason,str) or not 1<=len(reason.strip())<=300:
            raise ValueError()
        return dict(p_id=identifier(preparation),p_preview_sha256=preview,p_action_id=identifier(action),p_reason=reason.strip())
    except (ValueError,TypeError,AccountFault):
        raise AccountFault('upgrade_review_invalid') from None


def receipt(value,args):
    try:
        if not isinstance(value,dict) or set(value)!={'action_id','preparation_id','read_id','preview_sha256','state'}:
            raise ValueError()
        identifier(value['read_id'])
        if (value['action_id']!=args['p_action_id'] or value['preparation_id']!=args['p_id']
            or value['preview_sha256']!=args['p_preview_sha256'] or value['state']!='rejected'):
            raise ValueError()
        return value
    except (ValueError,TypeError,AccountFault):
        raise AccountFault('account_response_invalid') from None


class UpgradeNonpaymentAdmin:
    def __init__(self,gateway,*,kind='upgrade'):
        if kind not in ('upgrade','addon'):raise ValueError('nonpayment_kind_invalid')
        self.gateway,self.kind=gateway,kind

    def rpc(self,name,token,args):
        if getattr(self.gateway,'ledger_unit',None)!='microcredits':
            raise AccountFault('request_not_allowed')
        return self.gateway._rpc(name.replace('_upgrade_nonpayment','_'+self.kind+'_nonpayment'),token,args)

    def preview(self,token,preparation):
        value=self.rpc('admin_preview_editorlm_upgrade_nonpayment',token,dict(p_id=identifier(preparation)))
        try:
            if not isinstance(value,dict) or set(value)!={'preparation_id','read_id','account_id','environment','transaction_id',
                'subscription_id','recorded_at','old_price_id','old_paid_end','state','event_id','subscription_revision','evidence_sha256','preview_sha256'}:
                raise ValueError()
            for key in ('preparation_id','read_id','account_id'):
                identifier(value[key])
            for key in ('recorded_at','old_paid_end'):
                timestamp(value[key])
            for key in ('evidence_sha256','preview_sha256'):
                digest(value[key])
            for key,prefix in (('transaction_id','txn'),('subscription_id','sub'),('old_price_id','pri')):
                if not isinstance(value[key],str) or not re.fullmatch(prefix+'_[a-z0-9]{26}',value[key]):
                    raise ValueError()
            if (value['preparation_id']!=preparation or value['environment'] not in ('sandbox','live')
                or value['state'] not in ('dispatching','uncertain','observed')
                or not isinstance(value['event_id'],str) or not re.fullmatch('[A-Za-z0-9_-]{1,128}',value['event_id'])
                or type(value['subscription_revision']) is not int or value['subscription_revision']<0):
                raise ValueError()
            return value
        except (ValueError,TypeError,AccountFault):
            raise AccountFault('account_response_invalid') from None

    def resolve(self,token,args):
        return receipt(self.rpc('admin_resolve_editorlm_upgrade_nonpayment',token,args),args)

    def operation(self,token,args):
        value=self.rpc('admin_get_editorlm_upgrade_nonpayment_operation',token,args)
        if value=={'state':'not_confirmed'}:
            return value
        if not isinstance(value,dict) or set(value)!={'state','result'} or value['state']!='committed':
            raise AccountFault('account_response_invalid')
        receipt(value['result'],args)
        return value
