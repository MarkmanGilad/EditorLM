"""Credit idle scheduling using the existing guest guard and lifecycle tickets.

No controller startup or deployment is enabled here. BillingPower remains the
only wake path; confirmed physical deallocation precedes ledger settlement.
"""
from copy import deepcopy
import hashlib
import json
import math
import re
import secrets
import threading
import time
from uuid import uuid4

from workspace_billing import BillingStateError, identifier, integer, HOUR_US
from workspace_billing_editor import parse, policy
from workspace_billing_idle_policy import IdlePolicies, checked as checked_idle_policy, scope as idle_policy_scope, editor_policy
from workspace_billing_identity import identity_target
from workspace_billing_funding_control import FundingDelivery
from workspace_billing_storage_control import StorageDelivery
from workspace_billing_deallocation import DeallocationTracker
from workspace_billing_archive import ArchivePreparation, stopped_replacement
from workspace_billing_archive_runner import ArchiveRunner
from workspace_lifecycle import Lifecycle, credit_probe_script, hold_script
from workspace_target import target


def require(condition):
    if not condition: raise BillingStateError('billing_idle_state_invalid')


def entry_handoff_pending(record, now_us):
    """Allow the browser handoff after either a poll or a completed activation.

    Slow provisioning may consume the poll window before the editor can open.
    Only this incarnation's completed activation starts another fixed window;
    readiness/admission refreshes do not renew its persisted timestamp.
    """
    if 0 <= now_us / 1000000 - record.get('requestedAt', 0) < 120:
        return True
    activation = record.get('billingActivation') or {}
    verified = activation.get('verifiedAtUs')
    binding = activation.get('binding') or {}
    return (type(verified) is int and 0 <= now_us - verified < 120000000
            and activation.get('cycleId') == (record.get('billing') or {}).get('cycle_id')
            and binding == (record.get('billingSoftware') or {}).get('binding')
            and binding.get('userId') == record['userId']
            and binding.get('workspaceId') == record['workspaceId']
            and binding.get('instanceId') == record['billingCompute']['instanceId']
            and binding.get('generation') == record['generation'])


def denied_activation(record, activation):
    """Validate delivered revocation, without inventing a ready receipt."""
    from workspace_billing_funding import activation_denial
    billing=record['billing']; compute=record['billingCompute']
    require(isinstance(activation,dict) and activation.get('kind')=='billing-activation'
        and billing['drain'] is True and activation['cycleId']==billing['cycle_id']
        and activation['binding']==(record.get('billingSoftware') or {}).get('binding'))
    binding=activation['binding']
    require(binding['userId']==record['userId'] and binding['workspaceId']==record['workspaceId']
        and binding['instanceId']==compute['instanceId'] and binding['generation']==record['generation'])
    revoked=record.get('billingFundingRevoke') or {}; published=record.get('billingFunding') or {}
    require(revoked.get('delivered') is True and published.get('delivered') is True)
    request=revoked['request']; value=published['grant']
    require(request['activation']=={key:activation[key] for key in ('binding','cycleId','funding')}
        | {'activationId':activation['id']} and request['revocation']['reason']==billing['drain_reason']
        and value==activation_denial(request,value['binding']['bootId']))
    return value['binding']['bootId']


def idle_binding(record, activation=None):
    compute = record['billingCompute']; billing = record['billing']
    generation = record['generation']
    require(type(generation) is int and generation > 0)
    if activation is None:
        operation=record.get('operation') or {}
        activation=operation if operation.get('kind')=='billing-activation' else operation.get('activation')
    boot=denied_activation(record,activation) if activation is not None else record['billingActivation']['evidence']['bootId']
    return {'instanceId': identifier(compute['instanceId']), 'cycleId': identifier(billing['cycle_id']),
            'vmId': identifier(compute['azureVmId']), 'generation': generation,
            'bootId': identifier(boot)}


def idle_operation(record, value):
    recovery=isinstance(value,dict) and 'activation' in value
    owner=isinstance(value,dict) and 'ownerStop' in value
    replacement=isinstance(value,dict) and 'replacement' in value
    require(isinstance(value, dict) and set(value) == {'kind', 'id', 'binding', 'ticket', 'policy',
            'phase', 'requestedAt', 'attempt', 'submittedAtUs', 'responseCode'} | ({'activation','activationLifecycle'} if recovery else set()) | ({'ownerStop'} if owner else set()) | ({'replacement'} if replacement else set())
            and value['kind'] == 'billing-idle' and value['binding'] == idle_binding(record,value.get('activation'))
            and isinstance(value['ticket'], str) and re.fullmatch(r'[a-f0-9]{64}', value['ticket'])
            and value['phase'] in {'holding', 'committed', 'submitted'}
            and type(value['requestedAt']) in (int, float) and math.isfinite(value['requestedAt']) and value['requestedAt'] >= 0
            and type(value['attempt']) is int and 0 <= value['attempt'] < 2147483647
            and (value['responseCode'] is None or type(value['responseCode']) is int and 100 <= value['responseCode'] <= 599))
    identifier(value['id']); policy(value['policy'])
    if owner:
        from workspace_owner_stop import permit, binding as owner_binding
        consent=permit(value['ownerStop'])
        require(not recovery and consent['binding']==owner_binding(record,consent['binding']['deploymentId']))
    if replacement:
        selected=value['replacement']
        require(not owner and not recovery and isinstance(selected,dict)
            and set(selected)=={'schemaVersion','pointer','trust'}
            and type(selected['schemaVersion']) is int and selected['schemaVersion']==1
            and isinstance(selected['pointer'],dict) and isinstance(selected['trust'],dict)
            and type(selected['trust'].get('highestSequence')) is int
            and selected['trust']['highestSequence']>record['releaseTrust']['highestSequence'])
    if recovery: require(value['activationLifecycle'] is None or isinstance(value['activationLifecycle'],str)
        and value['activationLifecycle'] not in ('holding','stopping','sleeping'))
    if value['phase'] == 'submitted':
        require(value['attempt'] > 0 and value['submittedAtUs'] is not None); integer(value['submittedAtUs'])
    else:
        require(value['attempt'] == 0 and value['submittedAtUs'] is None and value['responseCode'] is None)
    return value


def response(output):
    require(isinstance(output, str) and len(output) <= 65536)
    rows = [parse(line) for line in output.splitlines() if line.startswith('{') and line.endswith('}')]
    require(len(rows) == 1 and type(rows[0].get('schemaVersion')) is int and rows[0]['schemaVersion'] == 1)
    return rows[0]


class BillingLifecycle(Lifecycle):
    def __init__(self, control, fault, power):
        self.power = power
        self.target = target(control.configuration)
        account = identity_target(control.configuration)
        require(control.configuration.get('deploymentTarget') == 'dedicated-test' and power.c is control
                and power.observer.target == self.target)
        self.credit = {'deploymentId': 'credits-new-azure:' + account.project_ref + ':' + account.account_origin}
        self.idle_policies = IdlePolicies(control,power.client)
        self.funding = FundingDelivery(control,power)
        self.storage = StorageDelivery(control,power)
        self.deallocation = DeallocationTracker(control,power)
        self.archive = ArchivePreparation(control,power,self.deallocation)
        self.archive_runner = ArchiveRunner(self.archive)
        self.trial_runner = None
        super().__init__(control, fault)
        self.quiescing = threading.Event()

    def now(self): return integer(self.power.meter.clock()) / 1000000

    def _record(self, user):
        record = self.c.read(identifier(user))
        require(isinstance(record, dict) and record.get('userId') == user)
        identifier(record.get('workspaceId'))
        return record

    def _operation(self, record):
        value = record.get('operation')
        return idle_operation(record, value) if isinstance(value, dict) and value.get('kind') == 'billing-idle' else None

    def _save(self, record, operation, expected, **kwargs):
        record['operation'] = operation
        self.c.save_billing_idle(record, expected, **kwargs)

    def _ticket(self, digest):
        require(isinstance(digest, str) and re.fullmatch(r'[a-f0-9]{64}', digest))
        file = self.folder / (digest + '.json')
        require(file.is_file() and not file.is_symlink())
        require(file.stat().st_size <= 8192)
        grant = parse(file.read_bytes())
        require(isinstance(grant, dict) and set(grant) == {'userId', 'workspaceId', 'binding', 'operationId',
                'expiresAt', 'state', 'launchReady'} and grant['state'] in {'holding', 'committed', 'cancelled'}
                and type(grant['launchReady']) is bool and type(grant['expiresAt']) in (int, float)
                and math.isfinite(grant['expiresAt']))
        identifier(grant['userId']); identifier(grant['workspaceId']); identifier(grant['operationId'])
        return grant

    def _same(self, record, operation, grant):
        return (grant['userId'] == record['userId'] and grant['workspaceId'] == record['workspaceId']
                and grant['binding'] == operation['binding'] and grant['operationId'] == operation['id'])

    def _submit(self, user, method, *args):
        with self.c.lock:
            if self.quiescing.is_set(): return False
            job = self.jobs.get(user)
            if job and not job.done(): return False
            self.jobs[user] = self.executor.submit(method, user, *args)
            return True

    def start(self):
        if self.thread is not None: return
        def loop():
            while not self.shutdown.is_set():
                started = time.monotonic()
                try: self.tick()
                except Exception:
                    self.report_health(1)
                    print('Credit lifecycle check deferred safely.', flush=True)
                # Remote checks consume the refresh interval too. Waiting a
                # further 30 seconds after a slow sweep can let the existing
                # 60-second proxy lease expire between successful checks.
                # Keep its expiry unchanged and avoid a tight retry loop.
                delay = max(1, 30 - max(0, time.monotonic() - started))
                if self.shutdown.wait(delay): break
        thread = threading.Thread(target=loop, daemon=True)
        thread.start()
        self.thread = thread

    def report_health(self, errors=0):
        from workspace_billing_health import event
        costs = getattr(self.c, 'resource_costs', None)
        if costs is not None: errors += costs.errors()
        warm = getattr(self.c, 'warm_pool', None)
        if warm is not None: errors += warm.errors()
        try:
            with self.c.lock:
                value = event(self.c.records(), errors)
        except Exception:
            value = event([], max(1, errors))
        # One aggregate heartbeat per completed sweep. Existing host monitoring
        # can detect attention, an unknown sweep, or silence without PII/keys.
        print(json.dumps(value, separators=(',', ':')), flush=True)

    def tick(self):
        errors = 0
        from workspace_cloud_availability import enabled
        try:
            cloud_open = enabled(self.c)
        except Exception:
            # Unknown policy bars entry/pool creation, but is not an order to
            # interrupt already funded work or discard pending settlements.
            cloud_open = None
            errors += 1
        snapshots=self.c.records()
        warm=getattr(self.c,'warm_pool',None)
        if warm is not None: warm.schedule()
        costs=getattr(self.c,'resource_costs',None)
        if costs is not None:
            try:
                costs.schedule_many([s['userId'] for s in snapshots if (s.get('billingRegistration') or {}).get('current')
                                     or (s.get('billingResourceCosts') or {}).get('queue')])
            except Exception:
                errors+=1
                print('Resource cost scheduling pending.',flush=True)
        for snapshot in snapshots:
            if 'billingCompute' not in snapshot: continue
            if (snapshot.get('operation') or {}).get('kind')=='billing-closure':continue
            user = snapshot['userId']
            try:
                if cloud_open is False:
                    self.power.meter.block_new_work(user)
                with self.c.lock:
                    current=self._record(user)
                    kind=(current.get('operation') or {}).get('kind')
                    if kind=='billing-trial-removal':
                        if not (current.get('billingTrialRemoval') or {}).get('recorded'):
                            self._submit(user,self.retain_trial)
                        continue
                    if kind=='billing-archive':
                        self._submit(user,self.archive_runner.step)
                        continue
                    if kind=='billing-warm':
                        from workspace_warm_pool_handoff import WarmHandoff
                        self._submit(user,WarmHandoff(self.power).advance_ready)
                        continue
                    if kind in {'billing-disk-grow','billing-compute-change'}:
                        self._submit(user,self.power.tick)
                        continue
                    if kind=='billing-closure':continue
                    if current.get('lifecycle')=='archived':
                        self._submit(user,self.retain_trial)
                        continue
                # Renewal is independent of a slow guest command or frozen stop.
                self.power.tick(user)
                interval=self.deallocation.observe(user)
                coordinator = getattr(self.c, 'billing_provisioner', None)
                if coordinator is not None and snapshot.get('bootstrapped') is True and snapshot.get('lifecycle') == 'active':
                    # The fast proxy lease must remain fresh even when the
                    # owner never polls the account page again.
                    coordinator.ready(user, snapshot['email'])
                with self.c.lock:
                    record = self._record(user); operation = self._operation(record)
                    if (record.get('operation') or {}).get('kind')=='billing-software-cleanup':
                        cleanup=getattr(self.c,'billing_cleanup',None)
                        if cleanup is not None:self._submit(user,cleanup.resume)
                        continue
                    if (record.get('operation') or {}).get('kind')=='billing-archive':
                        self._submit(user,self.archive_runner.step)
                        continue
                    if interval is not None and record.get('lifecycle')=='sleeping' and stopped_replacement(record) is not None:
                        self._submit(user,self.archive_runner.step)
                        continue
                    if interval is not None and interval['policy'] is not None and record.get('lifecycle')=='sleeping':
                        duration=interval['policy']['definition']['archive_after_hours']*HOUR_US
                        elapsed=interval['observationClock']['lastNs']-interval['observationClock']['startNs']
                        if interval['lastObservedUs']-interval['sinceUs']>=duration and elapsed>=duration*1000:
                            self._submit(user,self.archive_runner.step)
                            continue
                    if (record.get('billing') or {}).get('drain') is True and (record.get('operation') or {}).get('kind')=='billing-activation':
                        self._submit(user,self.recover_activation)
                        continue
                    if operation:
                        grant = self._ticket(operation['ticket']); require(self._same(record, operation, grant))
                        if grant['state'] == 'committed' and operation['phase'] == 'holding':
                            operation = dict(operation, phase='committed'); self._save(record, operation, record['operation'])
                        if operation['phase'] == 'holding':
                            proof = self.power.observer(record)
                            if proof['power'] == 'deallocated' and proof['infrastructure_terminal']:
                                self._submit(user, self.stop)
                                continue
                            if grant['state'] == 'cancelled' or grant['expiresAt'] <= self.now() or record.get('idleTicketCancelled'):
                                self.cancel(record, operation['ticket'], grant)
                            continue
                        self._submit(user, self.stop)
                        continue
                    if record.get('operation') is not None or record.get('lifecycle') != 'active' or not record.get('bootstrapped'):
                        if record.get('operation') is None and record.get('lifecycle')=='sleeping':
                            self._submit(user,self.retain_trial)
                        continue
                    active = self.c.jobs.get(user)
                    if active and not active.done(): continue
                self._submit(user, self.maintain)
            except Exception:
                errors += 1
                print('Credit workspace retained pending lifecycle reconciliation.', flush=True)
        self.report_health(errors)

    def retain_trial(self,user):
        # Use the existing per-owner lifecycle worker, including restart
        # recovery; no independent dispatcher can race an archive or stop.
        if self.trial_runner is None:
            from workspace_trial_resource_runner import TrialResourceRunner
            self.trial_runner = TrialResourceRunner(self.c,self.power)
        return self.trial_runner.step(user)

    def maintain(self,user):
        # Delivery runs in the existing per-owner lifecycle worker. A slow
        # guest must not block the scheduler's independent meter renewal.
        delivered=self.funding.sync(user)
        if delivered['action'] not in {'current','delivered'}: return delivered
        # Unknown storage metadata blocks new ingestion through its expiry.
        # It must not prevent independent funding drain or safe idle shutdown.
        try:self.storage.sync(user)
        except Exception:print('Workspace storage policy refresh pending.',flush=True)
        result=self.probe(user) if self.enabled or delivered.get('state')=='draining' else {'action':'funding-refreshed'}
        # Give funding/idle shutdown priority. Observation checks admission and
        # operation again, and never delays an already-claimed idle operation.
        retention=getattr(self.c,'billing_retention',None)
        if retention is not None:
            try:retention.observe(user)
            except Exception:print('Software retention observation pending.',flush=True)
        return result

    def recover_activation(self,user):
        delivered=self.funding.revoke_activation(user)
        if delivered.get('state')!='draining': return delivered
        return self.probe(user,activation_recovery=True)

    def request_owner_stop(self, user):
        """One bounded attempt, serialized with the existing lifecycle worker.

        A busy worker is not a queued future shutdown. If this process exits
        before a ticket is saved, the owner must retry; no delayed stop resumes.
        """
        from workspace_owner_stop import permit, binding as owner_binding, MAX_AGE_US
        with self.c.lock:
            record=self._record(user)
            if record.get('operation') is not None:return {'action':'busy'}
            if record.get('lifecycle')!='active' or record.get('bootstrapped') is not True:return {'action':'unavailable'}
            active=self.c.jobs.get(user)
            if active and not active.done():return {'action':'busy'}
            now=integer(self.power.meter.clock())
            consent=permit(dict(schemaVersion=1,requestId=secrets.token_hex(32),binding=owner_binding(record,self.credit['deploymentId']),
                                issuedAtUs=now,expiresAtUs=now+MAX_AGE_US))
            accepted=self._submit(user,self.owner_probe,consent,record.get('requestedAt',0))
            return {'action':'accepted' if accepted else 'busy'}

    def owner_probe(self,user,consent,requested_at):
        return self.probe(user,owner_stop=consent,owner_requested_at=requested_at)

    def probe(self, user, *, activation_recovery=False, owner_stop=None, owner_requested_at=None, replacement=None):
        with self.c.lock:
            record = self._record(user)
            previous=deepcopy(record.get('operation'))
            if replacement is not None:
                from workspace_billing_archive import validate_replacement
                require(not activation_recovery and owner_stop is None)
                validate_replacement(self.c,record,replacement)
                active=self.c.jobs.get(user)
                if active is not None and not active.done():return {'action':'wait'}
            if owner_stop is not None:
                from workspace_owner_stop import permit, binding as owner_binding
                consent=permit(owner_stop)
                if (activation_recovery or consent['binding']!=owner_binding(record,self.credit['deploymentId'])
                        or owner_requested_at!=record.get('requestedAt',0)
                        or not consent['issuedAtUs']<=integer(self.power.meter.clock())<consent['expiresAtUs']):
                    return {'action':'wait'}
            if activation_recovery:
                if not previous or previous.get('kind')!='billing-activation' or record.get('bootstrapped') is not False:
                    return {'action':'wait'}
                denied_activation(record,previous)
            elif previous is not None or record.get('lifecycle') != 'active' or not record.get('bootstrapped'):
                return {'action':'wait'}
            # An authenticated entry poll can precede the browser's first
            # extension host. Give that handoff a short, renewable window;
            # funding drain, explicit stop and safe replacement keep priority.
            billing = record.get('billing') or {}
            now_us = integer(self.power.meter.clock())
            if (record.get('billingEntry') is True and not activation_recovery
                    and owner_stop is None and replacement is None
                    and billing.get('phase') == 'running' and billing.get('drain') is False
                    and now_us < billing.get('coverage_end', 0)
                    and entry_handoff_pending(record, now_us)):
                return {'action': 'wait'}
            binding = idle_binding(record); requested = record.get('requestedAt', 0)
            proof = self.power.observer(record)
            if proof['power'] != 'running' or not proof['infrastructure_terminal']: return {'action': 'wait'}
        selected_policy = self.idle_policies.read(user)
        credit = dict(self.credit,policy=selected_policy)
        if owner_stop is not None:credit['ownerStop']=deepcopy(owner_stop)
        if not activation_recovery and owner_stop is None:
            from workspace_billing_warning_policy import read as warning_policy
            try: credit['usagePolicy'] = warning_policy(self.c, self.power.client, user)
            except Exception: print('Workspace usage warning policy refresh pending.', flush=True)
        from workspace_idle_observation import report,save as save_observation
        observed_at_us=integer(self.power.meter.clock())
        try:
            output = self.c.azure.command(record['vmName'], credit_probe_script(credit, control_origin=self.target.control_origin))
            checked = report(response(output))
        except Exception:
            # Invalidate an earlier display observation on a failed guest read.
            try:save_observation(self.c,record,selected_policy,{'schemaVersion':1,'state':'unknown','blocker':'unknown'},observed_at_us)
            except Exception:pass
            raise
        # Manual consent bypasses the timer; its result must not be displayed
        # as evidence that the independent automatic-idle window has elapsed.
        try:
            if owner_stop is None:save_observation(self.c,record,selected_policy,checked,observed_at_us)
        except Exception:pass  # Display persistence cannot veto the independent stop proof.
        if checked['state'] != 'idle': return {'action': 'wait'}
        with self.c.lock:
            current = self._record(user)
            if current.get('operation') != previous or idle_binding(current) != binding or current.get('requestedAt', 0) != requested:
                return {'action': 'wait'}
            if owner_stop is not None and (owner_stop['binding']!=owner_binding(current,self.credit['deploymentId'])
                    or integer(self.power.meter.clock())>=owner_stop['expiresAtUs']):return {'action':'wait'}
            cached = checked_idle_policy(current.get('billingIdlePolicy'),idle_policy_scope(current,self.idle_policies.controller))
            if editor_policy(cached) != selected_policy: return {'action':'wait'}
            if activation_recovery:
                if current.get('bootstrapped') is not False or current.get('lifecycle')!=record.get('lifecycle'): return {'action':'wait'}
            elif current.get('lifecycle') != 'active' or current.get('bootstrapped') is not True: return {'action': 'wait'}
            ticket = secrets.token_urlsafe(32); digest = hashlib.sha256(ticket.encode()).hexdigest()
            operation = {'kind': 'billing-idle', 'id': str(uuid4()), 'binding': binding, 'ticket': digest,
                         'policy': deepcopy(selected_policy), 'phase': 'holding', 'requestedAt': requested,
                         'attempt': 0, 'submittedAtUs': None, 'responseCode': None}
            if activation_recovery:
                operation.update(activation=previous,activationLifecycle=current.get('lifecycle'))
            if owner_stop is not None:operation['ownerStop']=deepcopy(owner_stop)
            if replacement is not None:
                require(all(current.get(k)==record.get(k) for k in
                    ('billingRelease','releaseTrust','billingSoftware','billingRecovery','billingPreparedUpdate')))
                operation['replacement']=deepcopy(replacement)
            grant = {'userId': user, 'workspaceId': current['workspaceId'], 'binding': binding, 'operationId': operation['id'],
                     'expiresAt': owner_stop['expiresAtUs']/1000000 if owner_stop is not None else self.now() + 300,
                     'state': 'holding', 'launchReady': False}
            self.save_ticket(digest, grant)
            self._save(current, operation, previous)
        self.launch_guard(user, ticket, grant['expiresAt'])
        return {'action': 'holding'}

    def launch_guard(self, user, ticket, expires):
        digest = hashlib.sha256(ticket.encode()).hexdigest()
        with self.c.lock:
            record = self._record(user); operation = self._operation(record)
            if not operation or operation['ticket'] != digest or operation['phase'] != 'holding': return
        credit=dict(self.credit,policy=operation['policy'])
        if 'ownerStop' in operation:credit['ownerStop']=deepcopy(operation['ownerStop'])
        output = self.c.azure.command(record['vmName'], hold_script(ticket, expires,
            control_origin=self.target.control_origin, credit=credit))
        if 'EDITORLM_IDLE_GUARD_STARTED' not in output: raise self.fault('idle_guard_launch_unknown')
        with self.c.lock:
            grant = self._ticket(digest)
            if grant['state'] == 'holding':
                grant['launchReady'] = True; self.save_ticket(digest, grant)

    def cancel(self, record, digest, grant):
        operation = self._operation(record)
        if not operation or operation['ticket'] != digest: return {'decision': 'cancel'}
        require(self._same(record, operation, grant))
        if grant['state'] == 'committed' or operation['phase'] != 'holding': return {'decision': 'commit'}
        grant['state'] = 'cancelled'; self.save_ticket(digest, grant)
        self._save(record, None, operation, outcome='cancelled')
        return {'decision': 'cancel'}

    def confirm(self, ticket, state):
        require(isinstance(ticket, str) and re.fullmatch(r'[A-Za-z0-9_-]{43}', ticket) and state in {'held', 'busy', 'unknown'})
        digest = hashlib.sha256(ticket.encode()).hexdigest()
        with self.c.lock:
            grant = self._ticket(digest); record = self._record(grant['userId']); operation = self._operation(record)
            if not operation or operation['ticket'] != digest: return {'decision': 'cancel'}
            require(self._same(record, operation, grant))
            if grant['state'] != 'committed':
                if (state != 'held' or grant['state'] != 'holding' or grant['expiresAt'] <= self.now()
                        or record.get('idleTicketCancelled') or record.get('requestedAt', 0) != operation['requestedAt']):
                    return self.cancel(record, digest, grant)
                if not grant['launchReady']: raise self.fault('idle_guard_launch_pending')
                proof = self.power.observer(record)
                if proof['power'] != 'running' or not proof['infrastructure_terminal']:
                    raise self.fault('idle_machine_observation_pending')
                grant['state'] = 'committed'; self.save_ticket(digest, grant)
            if operation['phase'] == 'holding': self._save(record, dict(operation, phase='committed'), operation)
        self._submit(record['userId'], self.stop)
        return {'decision': 'commit'}

    def stop(self, user):
        with self.c.lock:
            record = self._record(user); operation = self._operation(record)
            if not operation: return self.power.tick(user)
            grant = self._ticket(operation['ticket']); require(self._same(record, operation, grant))
            proof = self.power.observer(record)
            if proof['power'] == 'deallocated' and proof['infrastructure_terminal']:
                self._save(record, None, operation, outcome='deallocated', proof=proof, observed_at_us=self.power.meter.clock())
                return self.power.tick(user)
            if operation['phase'] == 'holding' or grant['state'] != 'committed': return {'action': 'wait'}
            if proof['power'] != 'running' or not proof['infrastructure_terminal']: return {'action': 'reconcile'}
            if operation['submittedAtUs'] is not None and self.power.meter.clock() < operation['submittedAtUs'] + 30000000:
                return {'action': 'reconcile'}
        checked = response(self.c.azure.command(record['vmName'],
            '/usr/bin/python3 /opt/editorlm/provision/idle_guard.py status ' + operation['ticket']))
        require(set(checked) == {'schemaVersion', 'committed', 'frozen'}
                and type(checked['committed']) is bool and type(checked['frozen']) is bool)
        if checked['committed'] is not True or checked['frozen'] is not True: return {'action': 'reconcile'}
        from workspace_trial_history_control import capture
        history=capture(self.c,record,operation)
        with self.c.lock:
            current = self._record(user)
            if current.get('operation') != operation or idle_binding(current) != operation['binding']: return {'action': 'reconcile'}
            proof = self.power.observer(current)
            if proof['power'] != 'running' or not proof['infrastructure_terminal']: return {'action': 'reconcile'}
            self.c.save_billing_trial_history_stop(current,history)
            submitted = dict(operation, phase='submitted', attempt=operation['attempt'] + 1,
                             submittedAtUs=self.power.meter.clock(), responseCode=None)
            self._save(current, submitted, operation)
            # Retrying this idempotent operation is confined to the same still-
            # frozen incarnation and committed cycle. No wake can cross its fence.
            path = self.target.scope + '/providers/Microsoft.Compute/virtualMachines/' + current['vmName'] + '/deallocate?api-version=2024-03-01'
            try: status, _, _ = self.c.azure.call('POST', path, None)
            except Exception: return {'action': 'reconcile'}
            if type(status) is not int or not 100 <= status <= 599: return {'action': 'reconcile'}
            self._save(self._record(user), dict(submitted, responseCode=status), submitted)
        return {'action': 'reconcile'}
