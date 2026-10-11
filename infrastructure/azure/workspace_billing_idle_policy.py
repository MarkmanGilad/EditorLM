"""Account-authorized idle settings, retained across account-service outages."""
from copy import deepcopy
from datetime import datetime, timezone

from workspace_billing import BillingStateError, BillingUnavailable, identifier
from workspace_billing_editor import policy


def require(value):
    if not value: raise BillingStateError('billing_idle_policy_invalid')


def scope(record, controller):
    return {'controller_id': identifier(controller), 'account_id': identifier(record['userId']),
        'workspace_id': identifier(record['workspaceId']),
        'instance_id': identifier(record['billingCompute']['instanceId'])}


def instant(value):
    require(isinstance(value, str) and len(value) <= 40)
    try:
        result = datetime.fromisoformat(value.replace('Z', '+00:00'))
        require(result.tzinfo is not None and result >= datetime(1970, 1, 1, tzinfo=timezone.utc))
        return result
    except (ValueError, TypeError, OverflowError):
        raise BillingStateError('billing_idle_policy_invalid') from None


def checked(value, identity):
    require(isinstance(value, dict) and set(value) == set(identity)|{
        'revision','effective_at','observed_at','definition'}
        and all(value[k] == v for k, v in identity.items())
        and type(value['revision']) is int and 1 <= value['revision'] <= 2147483647)
    require(instant(value['effective_at']) <= instant(value['observed_at']))
    definition = value['definition']
    require(isinstance(definition, dict) and set(definition) == {'warning_minutes','disconnect_minutes'}
        and all(type(v) is int and 1 <= v <= 2147483647 for v in definition.values())
        and definition['warning_minutes'] < definition['disconnect_minutes'])
    return deepcopy(value)


def editor_policy(value):
    return policy({'revision':value['revision'], 'warningMs':value['definition']['warning_minutes']*60000,
        'disconnectMs':value['definition']['disconnect_minutes']*60000})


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


class IdlePolicies:
    def __init__(self, control, client):
        self.c, self.client = control, client
        self.controller = identifier(control.configuration['billingControllerId'])

    def read(self, user, *, require_fresh=False):
        with self.c.lock:
            record = deepcopy(self.c.read(identifier(user)))
            identity = scope(record, self.controller)
            previous = deepcopy(record.get('billingIdlePolicy'))
        try:
            value = self.client.idle_policy(identity['account_id'], identity['workspace_id'], identity['instance_id'])
        except BillingUnavailable:
            if require_fresh or previous is None: raise
            # Only a prior authenticated snapshot for this incarnation is usable.
            value = checked(previous, identity)
        else:
            value = checked(value, identity)
            forward(previous, value, identity)
        with self.c.lock:
            current = self.c.read(user)
            require(scope(current, self.controller) == identity and current.get('billingIdlePolicy') == previous)
            if (previous is None or any(previous.get(k) != v for k,v in identity.items())
                    or value['revision'] != previous['revision']):
                current['billingIdlePolicy'] = value
                self.c.save_billing_idle_policy(current, previous)
        return editor_policy(value)
