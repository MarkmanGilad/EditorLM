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
            if interval is None: return {'action': 'wait'}
            pending = stopped_replacement(self.c.read(user))
            if pending is not None:
                validate_replacement(self.c,self.c.read(user),pending)
                return self._candidate(user,interval,interval['sinceUs'],integer(self.power.meter.clock()),release=pending)
            if interval['policy'] is None: return {'action': 'wait'}
            checked(interval, self.c.configuration['billingControllerId'])
            now = integer(self.power.meter.clock())
            deadline = interval['sinceUs'] + interval['policy']['definition']['archive_after_hours'] * HOUR_US
            if now < deadline: return {'action': 'wait', 'notBeforeUs': deadline}
            clock = interval['observationClock']
            require(clock['epoch'] == self.tracker.epoch)
            duration_ns = interval['policy']['definition']['archive_after_hours'] * HOUR_US * 1000
            if clock['lastNs'] - clock['startNs'] < duration_ns:
                return {'action': 'wait', 'reason': 'deallocation_observation_pending'}
            return self._candidate(user, interval, deadline, now)

    def replacement_candidate(self, user, release):
        """An explicit safe-entry update, independent of archive age/policy."""
        with self.c.lock:
            before = self.c.read(user)
            job = self.c.jobs.get(user)
            if (before.get('operation') is not None or before.get('lifecycle') != 'sleeping'
                    or job is not None and not job.done()): return {'action': 'wait'}
            interval = self.tracker.observe(user)
            if interval is None: return {'action': 'wait'}
            validate_replacement(self.c, before, release)
            now = integer(self.power.meter.clock())
            return self._candidate(user, interval, interval['sinceUs'], now, release=release)

    def _candidate(self, user, interval, deadline, now, *, release=None):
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
        if release is not None:
            plan.update(purpose='release-update-compute', targetRelease=deepcopy(release))
            for key in ('releaseTrust','billingRelease','billingSoftware','billingRecovery','billingPreparedUpdate'):
                if key in before: plan['context'][key]=deepcopy(before[key])
        vm = next(r for r in resources if r['kind'] == 'vm')
        require(self.resources.observe(plan, vm)['state'] == 'present')
        after = self.c.read(user)
        require(after.get('billingDeallocation') == interval and after.get('billing') == before.get('billing')
                and {k: after.get(k) for k in CONTEXT} == {k: before.get(k) for k in CONTEXT}
                and (release is None or all(after.get(k)==before.get(k) for k in
                    ('releaseTrust','billingRelease','billingSoftware','billingRecovery','billingPreparedUpdate'))))
        return {'action': 'candidate', 'plan': plan, 'planSha256': digest(plan)}


def validate_replacement(control, record, assignment, *, verify=True, authorize=True):
    """Reverify signed authority and the previous installed trust on every fence."""
    require(control.configuration.get('deploymentTarget') == 'dedicated-test')
    if authorize: require(record['userId'] in control.configuration.get('replacementTestUsers', []))
    require(isinstance(assignment, dict) and set(assignment) == {'schemaVersion', 'pointer', 'trust'}
            and type(assignment['schemaVersion']) is int and assignment['schemaVersion'] == 1)
    releases = control.billing_releases
    require(releases.c is control)
    from workspace_billing_recovery import installed_trust
    previous = installed_trust(record)
    require(previous is not None and isinstance(assignment['trust'], dict)
            and type(assignment['trust'].get('highestSequence')) is int
            and assignment['trust']['highestSequence'] > record['releaseTrust']['highestSequence'])
    pending = record.get('billingPreparedUpdate') or {}
    require(pending.get('phase') in {None, 'complete'})
    if verify:
        selected = releases._checked(assignment['pointer'], record.get('releaseTrust'))
        require(selected['trust'] == assignment['trust'])
        return selected


def stopped_replacement(record):
    """A completed safe stop carries its exact target into the common rebuild."""
    last = record.get('billingIdleLast') or {}
    operation = last.get('operation') or {}
    if last.get('outcome') != 'deallocated' or operation.get('replacement') is None:
        return None
    from workspace_billing_lifecycle import idle_binding, idle_operation
    if operation.get('binding') != idle_binding(record): return None
    idle_operation(record,operation)
    require(operation['phase'] in {'committed','submitted'})
    return deepcopy(operation['replacement'])
