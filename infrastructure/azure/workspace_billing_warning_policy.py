"""Fresh scoped warning policy. Failure must not block independent idle shutdown."""
from workspace_billing import identifier
from workspace_billing_idle_policy import scope, instant, require


def read(control,client,user):
    user=identifier(user);controller=identifier(control.configuration['billingControllerId'])
    with control.lock: identity=scope(control.read(user),controller)
    require(identity['account_id']==user)
    value=client.credit_warning_policy(identity['account_id'],identity['workspace_id'],identity['instance_id'])
    require(isinstance(value,dict) and set(value)==set(identity)|{'observed_at','effective_at','revision','definition'}
            and all(value[k]==v for k,v in identity.items())
            and type(value['revision']) is int and 1<=value['revision']<=2147483647)
    require(instant(value['effective_at'])<=instant(value['observed_at']))
    definition=value['definition']
    require(isinstance(definition,dict) and set(definition)=={'monthly_percent','remaining_minutes','inactive_minutes'}
            and all(type(v) is int and 1<=v<=(100 if k=='monthly_percent' else 35791394) for k,v in definition.items()))
    with control.lock: require(scope(control.read(user),controller)==identity)
    return dict(revision=value['revision'],intervalMs=definition['inactive_minutes']*60000)
