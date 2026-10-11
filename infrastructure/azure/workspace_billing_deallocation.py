"""Persist observed deallocation intervals; this is never deletion authority.

The archive executor must additionally fence starts, validate the retained disk,
apply the versioned policy and prove continuity across observation gaps.
"""
from copy import deepcopy
import time
from uuid import uuid4

from workspace_billing import BillingStateError, BillingUnavailable, identifier, integer
from workspace_billing_retention import checked_policy


def require(condition):
    if not condition: raise BillingStateError('billing_deallocation_invalid')


def binding(record):
    compute = record['billingCompute']
    value = {'accountId': identifier(record['userId']),
             'workspaceId': identifier(record['workspaceId']),
             'instanceId': identifier(compute['instanceId']),
             'azureVmId': identifier(compute['azureVmId']),
             'cycleId': identifier(record['billing']['cycle_id']),
             'generation': record['generation']}
    require(type(value['generation']) is int and value['generation'] > 0)
    return value


def checked(value, controller):
    require(isinstance(value, dict) and set(value) == {'schemaVersion', 'binding', 'sinceUs', 'lastObservedUs', 'policy', 'observationClock'}
            and type(value['schemaVersion']) is int and value['schemaVersion'] == 1)
    item = value['binding']
    require(isinstance(item, dict) and set(item) == {'accountId', 'workspaceId', 'instanceId', 'azureVmId', 'cycleId', 'generation'})
    for key in ('accountId', 'workspaceId', 'instanceId', 'azureVmId', 'cycleId'): identifier(item[key])
    require(type(item['generation']) is int and item['generation'] > 0)
    require(integer(value['sinceUs']) <= integer(value['lastObservedUs']))
    clock = value['observationClock']
    require(isinstance(clock, dict) and set(clock) == {'epoch', 'startNs', 'lastNs'})
    identifier(clock['epoch'])
    require(integer(clock['startNs']) <= integer(clock['lastNs']))
    if value['policy'] is not None:
        checked_policy(value['policy'], value, controller)
    return deepcopy(value)


class DeallocationTracker:
    def __init__(self, control, power, *, monotonic_ns=None):
        self.c, self.power = control, power
        self.monotonic_ns = monotonic_ns or time.monotonic_ns
        # A fresh monitor cannot count its unobserved downtime as deallocation.
        # Keep the historical policy, but restart elapsed-time measurement.
        self.epoch = str(uuid4())

    def observe(self, user):
        with self.c.lock:
            record = self.c.read(identifier(user))
            require(isinstance(record, dict) and record.get('userId') == user)
            # The executor owns the pinned interval until archive completion.
            if (record.get('operation') or {}).get('kind')=='billing-archive': return None
            previous = record.get('billingDeallocation')
            if previous is not None: checked(previous, self.c.configuration['billingControllerId'])
            # A local operation (including closure) must never acquire archive
            # eligibility. The normal power writer also clears this eagerly.
            billing = record.get('billing') or {}
            job = self.c.jobs.get(user)
            valid = (record.get('operation') is None and (job is None or job.done())
                     and record.get('lifecycle') in {'active', 'sleeping'}
                     and billing.get('phase') == 'closed'
                     and not any(billing.get(key) for key in ('current', 'pending', 'queue')))
            selected = None
            if valid:
                identity = binding(record)
                proof = self.power.observer(record)
                require(proof.get('target') == 'dedicated-test' and proof.get('account_id') == user
                        and proof.get('workspace_id') == record['workspaceId']
                        and proof.get('instance_id') == identity['instanceId'])
                now = integer(self.power.meter.clock())
                if (proof.get('power') == 'deallocated' and proof.get('infrastructure_terminal') is True
                        and proof.get('operation_terminal') is True and now >= billing['last_observed_us']):
                    # Clock reversal discards the old interval, never extends it.
                    if previous is None or now >= previous['lastObservedUs']:
                        since = previous['sinceUs'] if previous is not None and previous['binding'] == identity else now
                        saved_policy = previous['policy'] if previous is not None and previous['binding'] == identity else None
                        monotonic = integer(self.monotonic_ns())
                        old_clock = previous['observationClock'] if previous is not None and previous['binding'] == identity else None
                        clock_start = (old_clock['startNs'] if old_clock is not None and old_clock['epoch'] == self.epoch
                                       and monotonic >= old_clock['lastNs'] else monotonic)
                        selected = {'schemaVersion': 1, 'binding': identity, 'sinceUs': since, 'lastObservedUs': now,
                                    'policy': saved_policy, 'observationClock': {'epoch': self.epoch, 'startNs': clock_start, 'lastNs': monotonic}}
                        controller = self.c.configuration['billingControllerId']
                        if saved_policy is not None:
                            checked_policy(saved_policy, selected, controller)
                        else:
                            try:
                                policy = self.power.client.retention_policy(user, identity['workspaceId'], identity['instanceId'], since)
                                selected['policy'] = checked_policy(policy, selected, controller)
                            except BillingUnavailable:
                                pass  # Retain observed time, but never authorize archive without a policy.
            if selected != previous:
                self.c.save_billing_deallocation(record, selected)
            return deepcopy(selected)
