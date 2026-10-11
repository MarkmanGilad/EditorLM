"""Short-lived display evidence only; never an idle/stop permission."""
import math

from workspace_billing import BillingStateError, identifier, integer
from workspace_billing_editor import policy

MAX_AGE_US=90_000_000  # Technical freshness for the 30-second observer, not pricing.


def require(value):
    if not value:raise BillingStateError('workspace_idle_observation_invalid')


def report(value):
    require(isinstance(value,dict) and set(value)=={'schemaVersion','state','blocker'}
        and type(value['schemaVersion']) is int and value['schemaVersion']==1
        and isinstance(value['state'],str) and isinstance(value['blocker'],str))
    require((value['state'],value['blocker']) in {('idle','none'),('busy','editor'),('busy','background'),('unknown','unknown')})
    return dict(value)


def scope(record):
    from workspace_billing_lifecycle import idle_binding
    requested=record.get('requestedAt',0)
    require(type(requested) in (int,float) and 0<=requested<=9223372036854775807 and math.isfinite(requested))
    previous=(record.get('billingIdleLast') or {}).get('operation')
    return dict(userId=identifier(record['userId']),workspaceId=identifier(record['workspaceId']),
        binding=idle_binding(record),requestedAt=requested,previousIdleId=identifier(previous['id']) if previous else None)


def save(control,record,selected,value,observed_at_us):
    """Store a matching observation without replacing current financial fields."""
    value=report(value); selected=policy(selected); integer(observed_at_us)
    identity=scope(record)
    with control.lock:
        current=control.read(identity['userId'])
        if (control.configuration.get('deploymentTarget')!='dedicated-test' or not current
                or current.get('operation')!=record.get('operation') or scope(current)!=identity
                or current.get('lifecycle')!=record.get('lifecycle') or current.get('bootstrapped')!=record.get('bootstrapped')):
            return False
        previous=current.get('billingIdleObservation')
        if isinstance(previous,dict) and previous.get('scope')==identity:
            previous_time=previous.get('observedAtUs')
            if type(previous_time) is int and previous_time>observed_at_us:return False
        current['billingIdleObservation']=dict(schemaVersion=1,scope=identity,policy=selected,
            observedAtUs=observed_at_us,report=value)
        control._write_record(current)
        return True


def read(record,now_us):
    missing=dict(blocker='unknown',observedAtUs=None)
    try:
        integer(now_us)
        value=record['billingIdleObservation']
        require(isinstance(value,dict) and set(value)=={'schemaVersion','scope','policy','observedAtUs','report'}
            and type(value['schemaVersion']) is int and value['schemaVersion']==1 and value['scope']==scope(record)
            and record.get('operation') is None and record.get('lifecycle')=='active' and record.get('bootstrapped') is True)
        observed=integer(value['observedAtUs']);require(0<=now_us-observed<=MAX_AGE_US)
        from workspace_billing_idle_policy import editor_policy
        require(policy(value['policy'])==editor_policy(record['billingIdlePolicy']))
        result=report(value['report'])
        if result['blocker']=='unknown':return missing
        return dict(blocker=result['blocker'],observedAtUs=str(observed))
    except (ValueError,KeyError,TypeError,BillingStateError):return missing
