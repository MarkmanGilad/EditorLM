"""Owner-bound deferred subscription changes over the existing account RPCs."""
from datetime import datetime
import re

from account_gateway import AccountFault, identifier, timestamp
from purchase_gateway import digest, positive, purchase_snapshot
from subscription_upgrade_gateway import CONSENT_FIELDS
from deferred_items_gateway import checked_addon_changes


STATES = {'waiting','quoted','accepted','cancelled','expired','dispatching','uncertain','observed','rejected','scheduled','applied','superseded','subscription_ended'}
MONEY_FIELDS = {'currency','due_now_minor','credit_now_minor','recurring_amount_minor',
                'existing_credit_applied_minor','next_due_minor','effective_at','next_period_end'}
PINNED = ('id','price_id','price_revision','policy_revision','offer','consent_terms','effective_at','money_quote','quote_sha256')


def instant(value):
    timestamp(value)
    return datetime.fromisoformat(value.replace('Z','+00:00'))


def snapshot(value, environment):
    try:
        if not isinstance(value,dict) or set(value)-{'addon_changes'} != {'id','environment','price_id','price_revision','policy_revision',
                'created_at','expires_at','effective_at','state','offer','consent_terms','money_quote','quote_sha256','consent_action_id'}:
            raise ValueError()
        identifier(value['id'])
        if value['state'] not in STATES or not instant(value['created_at']) < instant(value['expires_at']) < instant(value['effective_at']):
            raise ValueError()
        purchase_snapshot({key:value[key] for key in ('environment','price_id','price_revision','policy_revision','offer')}
                          | {'offer_sha256':'0'*64},environment)
        if value['offer']['kind'] != 'base':
            raise ValueError()
        recurring_amount = int(value['offer']['amount_minor'])
        if 'addon_changes' in value:
            recurring_amount+=checked_addon_changes(value['addon_changes'],environment,value['offer']['billing_cycle'])
        terms=value['consent_terms']
        if (not isinstance(terms,dict) or set(terms) != {'terms_version','privacy_version'}
                or any(not isinstance(v,str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,127}',v) for v in terms.values())):
            raise ValueError()
        if value['consent_action_id'] is not None:
            identifier(value['consent_action_id'])
        quote = value['money_quote']
        if quote is None:
            if value['quote_sha256'] is not None or value['consent_action_id'] is not None or value['state'] not in ('waiting','expired','cancelled','subscription_ended'):
                raise ValueError()
        else:
            if not isinstance(quote,dict) or set(quote) != MONEY_FIELDS or quote['currency'] != 'USD' or not digest(value['quote_sha256']):
                raise ValueError()
            for key in MONEY_FIELDS:
                if key.endswith('_minor') and (not isinstance(quote[key],str) or not re.fullmatch(r'0|[1-9][0-9]{0,11}',quote[key])):
                    raise ValueError()
            if (quote['due_now_minor'] != '0' or quote['credit_now_minor'] != '0'
                    or quote['recurring_amount_minor'] != str(recurring_amount)
                    or int(quote['next_due_minor'])+int(quote['existing_credit_applied_minor']) != int(quote['recurring_amount_minor'])
                    or instant(quote['effective_at']) != instant(value['effective_at'])
                    or instant(quote['next_period_end']) <= instant(quote['effective_at']) or value['state']=='waiting'):
                raise ValueError()
        if value['state'] in ('accepted','dispatching','uncertain','observed','rejected','scheduled','applied','superseded') and value['consent_action_id'] is None:
            raise ValueError()
        return value
    except (AccountFault,ValueError,TypeError,KeyError,AttributeError,OverflowError):
        raise AccountFault('account_response_invalid') from None


class RenewalChangeGateway:
    def __init__(self,purchases):
        self.purchases,self.gateway,self.configuration=purchases,purchases.gateway,purchases.configuration

    def _read(self,token,action):
        value=self.gateway._rpc('get_editorlm_renewal_change',token,{'p_id':action})
        if value is None:
            return None
        value=snapshot(value,self.configuration.environment)
        if value['id'] != action:
            raise AccountFault('account_response_invalid')
        return value

    def get(self,token,action):
        self.purchases.context(token)
        value=self._read(token,identifier(action))
        if value is None:
            raise AccountFault('renewal_change_not_found')
        return value

    def current(self,token):
        self.purchases.context(token)
        value=self.gateway._rpc('get_editorlm_current_renewal_change',token,{})
        return None if value is None else snapshot(value,self.configuration.environment)

    def prepare(self,token,action,price,revision):
        action,price=identifier(action),identifier(price)
        if not positive(revision):
            raise AccountFault('renewal_change_invalid')
        self.purchases.context(token)
        value=self._read(token,action)
        if value is None:
            self.purchases.context(token,for_new_purchase=True)
            value=snapshot(self.gateway._rpc('prepare_editorlm_renewal_change',token,
                {'p_action_id':action,'p_price_id':price,'p_revision':revision}),self.configuration.environment)
        if value.get('addon_changes',{}).get('removed'):
            raise AccountFault('renewal_change_action_conflict')
        if (value['id'],value['price_id'],value['price_revision']) != (action,price,revision):
            raise AccountFault('renewal_change_action_conflict')
        return value

    def _replace(self,token,action,parent,price=None,revision=None):
        action,parent=identifier(action),identifier(parent)
        self.purchases.context(token)
        prior=self._read(token,action)
        if prior is None:
            self.purchases.context(token,for_new_purchase=True)
        # Always recover through the parent-bound RPC; the ordinary owner
        # snapshot does not prove which scheduled change this action replaces.
        name='prepare_editorlm_renewal_restore' if price is None else 'prepare_editorlm_renewal_replacement'
        args={'p_parent':parent,'p_action_id':action}
        if price is not None:
            args|={'p_price_id':price,'p_revision':revision}
        value=self.gateway._rpc(name,token,args)
        if not isinstance(value,dict) or set(value)!={'item','replaces_id'} or value['replaces_id']!=parent:
            raise AccountFault('account_response_invalid')
        item=snapshot(value['item'],self.configuration.environment)
        if item['id']!=action or (price is not None and (item['price_id'],item['price_revision'])!=(price,revision)):
            raise AccountFault('account_response_invalid')
        return item

    def replace(self,token,action,parent,price,revision):
        price=identifier(price)
        if not positive(revision):
            raise AccountFault('renewal_change_invalid')
        return self._replace(token,action,parent,price,revision)

    def restore(self,token,action,parent):
        return self._replace(token,action,parent)

    def accept(self,token,action,values):
        action=identifier(action)
        if not isinstance(values,dict) or set(values) != CONSENT_FIELDS or not digest(values['quote_sha256']):
            raise AccountFault('renewal_change_consent_invalid')
        values=values|{'action_id':identifier(values['action_id'])}
        for key in ('terms_version','privacy_version'):
            if not isinstance(values[key],str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,127}',values[key]):
                raise AccountFault('renewal_change_consent_invalid')
        item=self.get(token,action)
        if item['quote_sha256'] != values['quote_sha256'] or any(item['consent_terms'][key] != values[key] for key in ('terms_version','privacy_version')):
            raise AccountFault('renewal_change_consent_conflict')
        if item['consent_action_id'] is not None:
            if item['consent_action_id'] != values['action_id']:
                raise AccountFault('renewal_change_consent_conflict')
            return item
        self.purchases.context(token,for_new_purchase=True)
        if any(values[doc.kind+'_version'] != doc.version for doc in self.configuration.documents):
            raise AccountFault('purchase_terms_changed')
        value=snapshot(self.gateway._rpc('accept_editorlm_renewal_change',token,
            {'p_id':action}|{'p_'+key:val for key,val in values.items()}),self.configuration.environment)
        if (value['consent_action_id'] != values['action_id'] or any(value[key] != item[key] for key in PINNED)
                or value.get('addon_changes') != item.get('addon_changes')):
            raise AccountFault('account_response_invalid')
        return value

    def cancel(self,token,action):
        self.purchases.context(token)
        action=identifier(action)
        value=snapshot(self.gateway._rpc('cancel_editorlm_renewal_change',token,{'p_id':action}),self.configuration.environment)
        if value['id'] != action:
            raise AccountFault('account_response_invalid')
        return value
