"""Owned addon inventory and recoverable paid-period-end removal preparation."""
from account_gateway import AccountFault, identifier, timestamp
from purchase_gateway import digest, positive
from sales_catalog import DEFINITION_FIELDS, definition


def checked_addon_changes(changes, environment, cycle, *, allow_empty=False):
    """Validate public offer snapshots and return retained recurring money."""
    if not isinstance(changes,dict) or set(changes)!={'retained','removed'}: raise ValueError()
    seen=set(); amount=0
    for role in ('retained','removed'):
        rows=changes[role]
        if not isinstance(rows,list) or len(rows)>99: raise ValueError()
        for row in rows:
            if not isinstance(row,dict) or set(row)!={'price_id','price_revision','offer'}: raise ValueError()
            price=identifier(row['price_id'])
            if price in seen or not positive(row['price_revision']): raise ValueError()
            seen.add(price)
            offer=row['offer']
            if not isinstance(offer,dict) or set(offer)!=DEFINITION_FIELDS|{'currency','tax_mode','quantity','credit_units','definition_sha256'}: raise ValueError()
            definition({key:offer[key] for key in DEFINITION_FIELDS})
            if (offer['environment']!=environment or offer['kind'] not in ('capability','storage','compute')
                or offer['currency']!='USD' or offer['tax_mode']!='included' or offer['credit_units']!='0'
                or offer['credits']!='0' or type(offer['quantity']) is not int or offer['quantity']!=1
                or not digest(offer['definition_sha256'])): raise ValueError()
            if role=='retained':
                if offer['billing_cycle']!=cycle: raise ValueError()
                amount+=int(offer['amount_minor'])
    if len(seen)>99 or (not seen and not allow_empty): raise ValueError()
    return amount


def inventory(value, environment):
    try:
        if value is None: return None
        if not isinstance(value,dict) or set(value)!={'base_price_id','base_price_revision','billing_cycle','effective_at','addons'}:
            raise ValueError()
        base=identifier(value['base_price_id'])
        if not positive(value['base_price_revision']) or value['billing_cycle'] not in ('month','year'): raise ValueError()
        timestamp(value['effective_at'])
        checked_addon_changes({'retained':value['addons'],'removed':[]},environment,value['billing_cycle'],allow_empty=True)
        if any(row['price_id']==base for row in value['addons']): raise ValueError()
        return value
    except (AccountFault,ValueError,TypeError,KeyError,AttributeError,OverflowError):
        raise AccountFault('account_response_invalid') from None


def removal_selection(value):
    if not isinstance(value,list) or not 1<=len(value)<=99:
        raise AccountFault('renewal_change_items_invalid')
    prices=[identifier(item) for item in value]
    if len(set(prices))!=len(prices): raise AccountFault('renewal_change_items_invalid')
    return sorted(prices)


class DeferredItemsGateway:
    def __init__(self,owner):
        self.owner=owner
        self.purchases,self.gateway,self.configuration=owner.purchases,owner.gateway,owner.configuration

    def items(self,token):
        self.purchases.context(token)
        return inventory(self.gateway._rpc('get_editorlm_subscription_items',token,{}),self.configuration.environment)

    def prepare(self,token,action,price,revision,removals):
        # Import only at call time: the renewal snapshot uses the common public
        # addon validator above, while this coordinator reuses that snapshot.
        from renewal_change_gateway import snapshot
        action,price=identifier(action),identifier(price)
        if not positive(revision): raise AccountFault('renewal_change_invalid')
        removals=removal_selection(removals)
        self.purchases.context(token)
        value=self.owner._read(token,action)
        if value is None:
            self.purchases.context(token,for_new_purchase=True)
            value=snapshot(self.gateway._rpc('prepare_editorlm_renewal_items',token,{
                'p_action_id':action,'p_price_id':price,'p_revision':revision,'p_remove_prices':removals}),self.configuration.environment)
        selected=sorted(row['price_id'] for row in value.get('addon_changes',{}).get('removed',[]))
        if (value['id'],value['price_id'],value['price_revision'],selected)!=(action,price,revision,removals):
            raise AccountFault('renewal_change_action_conflict')
        return value
