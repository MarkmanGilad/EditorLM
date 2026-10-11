"""Owner-bound preparation and durable consent for a recurring add-on."""
from account_gateway import AccountFault,identifier
from purchase_gateway import digest,positive
from renewal_change_gateway import instant
from sales_catalog import DEFINITION_FIELDS,definition
from subscription_upgrade_gateway import CONSENT_FIELDS
import re

MONEY_FIELDS={'currency','charge_minor','due_now_minor','existing_credit_applied_minor','recurring_amount_minor',
              'next_due_minor','effective_at','paid_end','next_period_end'}
PINNED=('id','price_id','price_revision','offer','money_quote','quote_sha256')


def snapshot(value,environment):
    try:
        if not isinstance(value,dict) or set(value)!={'id','environment','price_id','price_revision','created_at','expires_at',
                'state','offer','money_quote','quote_sha256','consent_action_id'}:raise ValueError()
        identifier(value['id']);identifier(value['price_id'])
        if value['environment']!=environment or not positive(value['price_revision']) or not instant(value['created_at'])<instant(value['expires_at']):raise ValueError()
        if value['state'] not in ('waiting','quoted','accepted','cancelled','expired','dispatching','uncertain','observed','rejected','applied'):raise ValueError()
        offer=value['offer']
        if not isinstance(offer,dict) or set(offer)!=DEFINITION_FIELDS|{'currency','tax_mode','quantity','credit_units','definition_sha256'}:raise ValueError()
        definition({key:offer[key] for key in DEFINITION_FIELDS})
        if (offer['kind'] not in ('capability','storage','compute') or offer['environment']!=environment
                or offer['currency']!='USD' or offer['tax_mode']!='included' or offer['credit_units']!='0' or offer['credits']!='0'
                or type(offer['quantity']) is not int or offer['quantity']!=1 or not digest(offer['definition_sha256'])):raise ValueError()
        consent=value['consent_action_id']
        if consent is not None:identifier(consent)
        quote=value['money_quote']
        if quote is None:
            if value['state'] not in ('waiting','cancelled','expired') or value['quote_sha256'] is not None or consent is not None:raise ValueError()
        else:
            if not isinstance(quote,dict) or set(quote)!=MONEY_FIELDS or quote['currency']!='USD' or not digest(value['quote_sha256']):raise ValueError()
            for key in MONEY_FIELDS:
                if key.endswith('_minor') and (not isinstance(quote[key],str) or not re.fullmatch(r'0|[1-9][0-9]{0,11}',quote[key])):raise ValueError()
            if (int(quote['charge_minor'])>int(offer['amount_minor'])
                or int(quote['due_now_minor'])+int(quote['existing_credit_applied_minor'])!=int(quote['charge_minor'])
                or int(quote['next_due_minor'])>int(quote['recurring_amount_minor'])
                or not instant(value['created_at'])<=instant(quote['effective_at'])<instant(value['expires_at'])<instant(quote['paid_end'])<instant(quote['next_period_end'])
                or value['state']=='waiting'):raise ValueError()
        if value['state'] in ('accepted','dispatching','uncertain','observed','rejected','applied') and consent is None:raise ValueError()
        return value
    except (AccountFault,KeyError,TypeError,ValueError,AttributeError,OverflowError):
        raise AccountFault('account_response_invalid') from None


class AddonChangeGateway:
    def __init__(self,purchases):
        self.purchases,self.gateway,self.configuration=purchases,purchases.gateway,purchases.configuration

    def offers(self,token,after=None):
        self.purchases.context(token,for_new_purchase=True)
        after=identifier(after) if after is not None else None
        rows=self.gateway._rpc('list_editorlm_addon_offers',token,{'p_after':after})
        if not isinstance(rows,list) or len(rows)>51:raise AccountFault('account_response_invalid')
        last=after
        for row in rows:
            if (not isinstance(row,dict) or set(row)!={'price_id','price_revision','name','kind','amount_minor','billing_cycle',
                    'credit_units','capability_id','machine_resource','storage_gib'}
                or not positive(row['price_revision']) or not isinstance(row['name'],str) or not 1<=len(row['name'])<=120
                or row['kind'] not in ('capability','storage','compute') or row['billing_cycle'] not in ('month','year')
                or row['credit_units']!='0' or not isinstance(row['amount_minor'],str) or not re.fullmatch(r'[1-9][0-9]{0,11}',row['amount_minor'])):
                raise AccountFault('account_response_invalid')
            current=identifier(row['price_id'])
            if last is not None and current<=last:raise AccountFault('account_response_invalid')
            for key,kind,pattern in (('capability_id','capability',r'[a-z0-9][a-z0-9._-]{0,119}'),
                                     ('machine_resource','compute',r'[a-z0-9][a-z0-9._-]{0,79}')):
                if ((row['kind']==kind and (not isinstance(row[key],str) or not re.fullmatch(pattern,row[key])))
                    or (row['kind']!=kind and row[key] is not None)):raise AccountFault('account_response_invalid')
            if ((row['kind']=='storage' and not positive(row['storage_gib']))
                or (row['kind']!='storage' and row['storage_gib'] is not None)):raise AccountFault('account_response_invalid')
            last=current
        return rows[:50],rows[49]['price_id'] if len(rows)==51 else None

    def current(self,token):
        self.purchases.context(token)
        value=self.gateway._rpc('get_editorlm_current_addon_change',token,{})
        return None if value is None else snapshot(value,self.configuration.environment)

    def _read(self,token,action):
        value=self.gateway._rpc('get_editorlm_addon_change',token,{'p_id':action})
        if value is None:return None
        value=snapshot(value,self.configuration.environment)
        if value['id']!=action:raise AccountFault('account_response_invalid')
        return value

    def get(self,token,action):
        self.purchases.context(token)
        value=self._read(token,identifier(action))
        if value is None:raise AccountFault('addon_change_not_found')
        return value

    def prepare(self,token,action,price,revision):
        action,price=identifier(action),identifier(price)
        if not positive(revision):raise AccountFault('addon_change_invalid')
        self.purchases.context(token)
        value=self._read(token,action)
        if value is None:
            self.purchases.context(token,for_new_purchase=True)
            value=snapshot(self.gateway._rpc('prepare_editorlm_addon_change',token,
                {'p_action_id':action,'p_price_id':price,'p_revision':revision}),self.configuration.environment)
        if (value['id'],value['price_id'],value['price_revision'])!=(action,price,revision):raise AccountFault('addon_change_action_conflict')
        return value

    def accept(self,token,action,values):
        action=identifier(action)
        if not isinstance(values,dict) or set(values)!=CONSENT_FIELDS or not digest(values['quote_sha256']):raise AccountFault('addon_consent_invalid')
        values=values|{'action_id':identifier(values['action_id'])}
        for key in ('terms_version','privacy_version'):
            if not isinstance(values[key],str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,127}',values[key]):raise AccountFault('addon_consent_invalid')
        item=self.get(token,action)
        if item['quote_sha256']!=values['quote_sha256'] or any(item['offer'][key]!=values[key] for key in ('terms_version','privacy_version')):raise AccountFault('addon_consent_conflict')
        if item['consent_action_id'] is not None:
            if item['consent_action_id']!=values['action_id']:raise AccountFault('addon_consent_conflict')
            return item
        self.purchases.context(token,for_new_purchase=True)
        if any(values[doc.kind+'_version']!=doc.version for doc in self.configuration.documents):raise AccountFault('purchase_terms_changed')
        value=snapshot(self.gateway._rpc('accept_editorlm_addon_change',token,{'p_id':action}|{'p_'+key:val for key,val in values.items()}),self.configuration.environment)
        if value['consent_action_id']!=values['action_id'] or any(value[key]!=item[key] for key in PINNED):raise AccountFault('account_response_invalid')
        return value

    def cancel(self,token,action):
        self.purchases.context(token);action=identifier(action)
        value=snapshot(self.gateway._rpc('cancel_editorlm_addon_change',token,{'p_id':action}),self.configuration.environment)
        if value['id']!=action:raise AccountFault('account_response_invalid')
        return value
