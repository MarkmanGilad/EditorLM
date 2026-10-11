"""Prepare exact resource candidates for the existing lifecycle archive path.

A candidate is not a delete permit. The executor still has to establish
deallocation continuity and durably fence competing starts before dispatch.
"""
from copy import deepcopy

from workspace_billing import HOUR_US, integer, BillingStateError
from workspace_billing_deallocation import DeallocationTracker, binding, checked
from workspace_closure_inventory import ClosureInventoryObserver, CONTEXT, digest
from workspace_closure_resources import ClosureResources


def require(condition):
    if not condition: raise BillingStateError('billing_archive_candidate_invalid')


class ArchivePreparation:
    def __init__(self, control, power, tracker):
        require(power.c is control and isinstance(tracker, DeallocationTracker) and tracker.c is control)
        self.c, self.power, self.tracker = control, power, tracker
        self.inventory = ClosureInventoryObserver(control, power.observer)
        self.resources = ClosureResources(self.inventory)

    def candidate(self, user):
        with self.c.lock:
            interval = self.tracker.observe(user)
            if interval is None or interval['policy'] is None: return {'action': 'wait'}
            checked(interval, self.c.configuration['billingControllerId'])
            now = integer(self.power.meter.clock())
            deadline = interval['sinceUs'] + interval['policy']['definition']['archive_after_hours'] * HOUR_US
            if now < deadline: return {'action': 'wait', 'notBeforeUs': deadline}
            clock = interval['observationClock']
            require(clock['epoch'] == self.tracker.epoch)
            duration_ns = interval['policy']['definition']['archive_after_hours'] * HOUR_US * 1000
            if clock['lastNs'] - clock['startNs'] < duration_ns:
                return {'action': 'wait', 'reason': 'deallocation_observation_pending'}
            before = self.c.read(user)
            require(before['billingDeallocation'] == interval and binding(before) == interval['binding']
                    and before.get('operation') is None and before.get('lifecycle') == 'sleeping'
                    and before.get('bootstrapped') is False)
            # A tagged document disk alone is insufficient: archive must retain
            # the initialized filesystem identity already used by restoration.
            retained = self.power.observer.retained_disk(before, detached=False)
            snapshot = self.inventory.collect(user)
            require(snapshot['evidence']['power'] == 'deallocated')
            resources = []
            for item in snapshot['evidence']['resources']:
                require(item['kind'] in {'vm', 'os_disk', 'network', 'documents_disk'})
                resources.append({k: item[k] for k in ('id', 'kind', 'identity')} |
                    {'action': 'preserve' if item['kind'] == 'documents_disk' else 'delete'})
            require(len(resources) == 4 and {r['kind'] for r in resources} == {'vm','os_disk','network','documents_disk'})
            disk = next(r for r in resources if r['kind'] == 'documents_disk')
            require(disk['id'] == before['diskId'] and disk['identity'] == before['diskUniqueId']
                    and retained['properties']['uniqueId'] == disk['identity'])
            plan = {'schemaVersion': 1, 'purpose': 'archive-compute', 'accountId': user,
                    'controllerId': self.inventory.controller, 'scope': self.inventory.target.scope,
                    'context': deepcopy(snapshot['evidence']['context']), 'resources': resources,
                    'deallocation': deepcopy(interval), 'notBeforeUs': deadline,
                    'observedAtUs': now, 'inventorySha256': snapshot['evidence_sha256']}
            vm = next(r for r in resources if r['kind'] == 'vm')
            require(self.resources.observe(plan, vm)['state'] == 'present')
            after = self.c.read(user)
            require(after.get('billingDeallocation') == interval and after.get('billing') == before.get('billing')
                    and {k: after.get(k) for k in CONTEXT} == {k: before.get(k) for k in CONTEXT})
            return {'action': 'candidate', 'plan': plan, 'planSha256': digest(plan)}
