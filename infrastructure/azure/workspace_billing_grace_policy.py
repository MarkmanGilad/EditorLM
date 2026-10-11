"""Account-authorized grace settings, retained across account-service outages."""
from copy import deepcopy
from datetime import datetime, timezone

from workspace_billing import BillingStateError, BillingUnavailable, identifier


def require(value):
    if not value: raise BillingStateError('billing_grace_policy_invalid')


def scope(record, controller):
    registered = record['billingRegistration']['current']
    require(isinstance(registered,dict) and registered.get('controller_id') == controller
        and registered.get('account_id') == record['userId'] and registered.get('workspace_id') == record['workspaceId']
        and registered.get('target') == 'dedicated-test')
    instance = identifier(registered.get('instance_id'))
    if record.get('billingCompute') is not None:
        require(record['billingCompute']['instanceId'] == instance)
    return {'controller_id': identifier(controller), 'account_id': identifier(record['userId']),
        'workspace_id': identifier(record['workspaceId']),
        'instance_id': instance}


def instant(value):
    require(isinstance(value, str) and len(value) <= 40)
    try:
        result = datetime.fromisoformat(value.replace('Z', '+00:00'))
        require(result.tzinfo is not None and result >= datetime(1970, 1, 1, tzinfo=timezone.utc))
        return result
    except (ValueError, TypeError, OverflowError):
        raise BillingStateError('billing_grace_policy_invalid') from None


def checked(value, identity):
    require(isinstance(value, dict) and set(value) == set(identity)|{
        'revision','effective_at','observed_at','definition'}
        and all(value[k] == v for k, v in identity.items())
        and type(value['revision']) is int and 1 <= value['revision'] <= 2147483647)
    require(instant(value['effective_at']) <= instant(value['observed_at']))
    definition = value['definition']
    require(isinstance(definition, dict) and set(definition) == {'grace_minutes'}
        and all(type(v) is int and 1 <= v <= 35791394 for v in definition.values()))
    return deepcopy(value)


def duration_us(value):
    return value['definition']['grace_minutes'] * 60_000_000


def forward(previous, value, identity):
    checked(value, identity)
    if previous is None: return
    # A new compute incarnation obtains its own authenticated snapshot.
    if any(previous.get(k) != v for k,v in identity.items()): return
    checked(previous, identity)
    require(value['revision'] >= previous['revision']
        and instant(value['observed_at']) >= instant(previous['observed_at']))
    if value['revision'] == previous['revision']:
        require(value['definition'] == previous['definition'] and value['effective_at'] == previous['effective_at'])
    else:
        require(instant(value['effective_at']) > instant(previous['effective_at']))


class GracePolicies:
    def __init__(self, control, client):
        self.c, self.client = control, client
        self.controller = identifier(control.configuration['billingControllerId'])

    def read(self, user, *, require_fresh=False):
        with self.c.lock:
            record = deepcopy(self.c.read(identifier(user)))
            identity = scope(record, self.controller)
            previous = deepcopy(record.get('billingGracePolicy'))
        try:
            value = self.client.grace_policy(identity['account_id'], identity['workspace_id'], identity['instance_id'])
        except BillingUnavailable:
            if require_fresh or previous is None: raise
            # Only a prior authenticated snapshot for this incarnation is usable.
            value = checked(previous, identity)
        else:
            value = checked(value, identity)
            forward(previous, value, identity)
        with self.c.lock:
            current = self.c.read(user)
            require(scope(current, self.controller) == identity and current.get('billingGracePolicy') == previous)
            if (previous is None or any(previous.get(k) != v for k,v in identity.items())
                    or value['revision'] != previous['revision']):
                current['billingGracePolicy'] = value
                self.c.save_billing_grace_policy(current, previous)
        return deepcopy(value)
