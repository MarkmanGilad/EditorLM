"""Authenticated credit entry and bounded worker continuation, without runtime startup."""
from copy import deepcopy
import hashlib
import json
import re
import secrets
import time

from workspace_billing import BillingStateError, admission_current, identifier, integer
from workspace_billing_identity import identity_target


def require(value):
    if not value: raise BillingStateError('billing_entry_invalid')


STEP_ACTIONS = frozenset({'wait', 'continue', 'bootstrap', 'verify-software', 'activate', 'ready', 'failed',
                          'denied', 'closed', 'drain', 'holding', 'reconcile', 'archived'})


def timed(step, call, *args):
    """Run one entry step and print only a literal step name, outcome and duration."""
    started = time.monotonic(); outcome = 'error'
    try:
        result = call(*args)
        decision = getattr(result, 'decision', result)
        action = decision.get('action') if isinstance(decision, dict) else None
        outcome = action if action in STEP_ACTIONS else 'other'
        return result
    finally:
        print('EDITORLM_ENTRY_STEP=' + json.dumps({'step': step, 'outcome': outcome,
              'seconds': round(time.monotonic() - started, 1)}, sort_keys=True), flush=True)


class BillingEntry:
    def __init__(self, control, provisioner, release):
        self.c, self.p = control, provisioner
        require(provisioner.c is control and provisioner.identity == identity_target(control.configuration))
        require(type(control.active_limit) is int and 1 <= control.active_limit <= 20)
        from workspace_billing_release import BillingRelease
        self.releases = release if isinstance(release, BillingRelease) else None
        from workspace_billing_prepared_update import BillingPreparedUpdate
        self.prepared_updates = BillingPreparedUpdate(control, provisioner, self.releases) if self.releases is not None else None
        if self.releases is not None:
            require(self.releases.c is control)
            self.release = None
            return
        require(isinstance(release, dict) and set(release) == {'configuration', 'manifest', 'keyring', 'delivery'})
        # Only the operator supplies this assignment; no request field selects
        # release bytes, trust, download origin or execution commands.
        self.release = deepcopy(release)
        configuration = self.release['configuration']
        require(isinstance(configuration, dict) and set(configuration) == {'trustAnchor', 'base', 'node'})
        from cloud_release_contract import verify_release
        verify_release(self.release['manifest'], self.release['keyring'], configuration['trustAnchor'], configuration['node'],
                       channel='sandbox', base=configuration['base'])

    def _record(self, user, email):
        record = self.c.read(identifier(user))
        require(isinstance(record, dict) and record.get('email') == email and record.get('userId') == user)
        require((record.get('operation') or {}).get('kind')!='billing-closure')
        return record

    def _completed_warm_assignment(self, record):
        """A scheduler-completed handoff supersedes its old worker failure."""
        if record.get('operation') is not None:return False
        from workspace_warm_pool_binding import checked_binding
        try:
            binding=checked_binding(record,self.c.configuration)
            disk=identifier(record['billingCompute'].get('azureDiskUniqueId'))
        except (BillingStateError,KeyError,TypeError):return False
        if binding is None:return False
        compute=record['billingCompute'];billing=record.get('billing') or {}
        return (billing.get('phase')=='running' and billing.get('cycle_id')==binding['cycleId']
                and compute.get('azureVmId')==binding['azureVmId']
                and record.get('diskUniqueId',disk)==disk)

    def request(self, user, email):
        with self.c.lock:
            record = self.c.read(identifier(user))
            require(record is None or (record.get('operation') or {}).get('kind')!='billing-closure')
            if record is None:
                if len(self.c.records()) >= 50:
                    from workspace_control import Fault
                    raise Fault('workspace_capacity_reached', 409)
                key = secrets.token_urlsafe(32)
                record = {'userId': user, 'email': email, 'key': key, 'bridgeKeyHash': hashlib.sha256(key.encode()).hexdigest(),
                          'status': 'pending', 'computeReserved': False, 'lifecycle': 'pending', 'bootstrapped': False}
            else:
                require(record.get('email') == email and record.get('userId') == user)
                key = record.get('key')
                require(isinstance(key, str) and re.fullmatch(r'[A-Za-z0-9_-]{43}', key)
                        and record.get('bridgeKeyHash') == hashlib.sha256(key.encode()).hexdigest())
            now = integer(self.p.power.meter.clock()) / 1000000
            record['billingEntry'] = True
            operation = record.get('operation') or {}
            updating = operation.get('kind') == 'billing-idle' and 'replacement' in operation
            # Account-page polling is continuation of this claimed safe-entry
            # update, not a new wake that cancels its idle guard.
            if not updating:record['requestedAt'] = max(now, record.get('requestedAt', 0))
            if not operation:
                # An owner returning before archive claims its fence gets the
                # normal admission/start attempt first. Do not erase a fenced
                # executor's interval when a request arrives after that point.
                record.pop('billingDeallocation',None)
            if operation.get('kind') == 'billing-idle' and not updating:
                if operation['phase'] == 'holding': record['idleTicketCancelled'] = True
                else: record['wakeRequested'] = True
            self.c._write_record(record)
            return record

    def reserve(self, user, email):
        with self.c.lock:
            record = self._record(user, email)
            operation = record.get('operation') or {}
            if operation.get('kind') not in {None, 'billing-identity', 'billing-power', 'billing-warm', 'billing-disk', 'billing-disk-grow', 'billing-compute-change',
                                           'billing-bootstrap', 'billing-software', 'billing-activation', 'billing-software-cleanup'}:
                return False
            reserved = record.get('computeReserved', bool(record.get('vmName')))
            require(type(reserved) is bool)
            if not reserved:
                occupied = sum(bool(item.get('computeReserved', bool(item.get('vmName')))) for item in self.c.records())
                if occupied >= self.c.active_limit:
                    record['capacityWaiting'] = True; self.c._write_record(record)
                    return False
            record['computeReserved'] = True
            record.pop('capacityWaiting', None)
            record['wakeRequested'] = False
            # Preserve the retained-disk restore contract and healthy sessions.
            if record.get('lifecycle') not in {'active', 'archived', 'restoring'}: record['lifecycle'] = 'starting'
            self.c._write_record(record)
            return True

    def release_unused(self, user, email):
        """Free a rejected/unstarted slot only after uncertainty is resolved."""
        with self.c.lock:
            record = self._record(user, email)
            if record.get('operation') is not None: return False
            if 'billingCompute' in record:
                self.p.power.tick(user)
                record = self._record(user, email)
                if (record.get('billing') or {}).get('phase') not in {None, 'closed'}: return False
                proof = self.p.power.observer(record)
                if proof['power'] not in {'absent', 'deallocated'} or proof['operation_terminal'] is not True: return False
            record['computeReserved'] = False
            if record.get('lifecycle') not in {'archived', 'restoring'}:
                record['lifecycle'] = 'sleeping' if record.get('billingCompute') else 'pending'
            record.update(bootstrapped=False, status='pending')
            record.pop('billingAdmission', None)
            self.c._write_record(record)
            return True

    def storage_status(self, token):
        from workspace_storage_status import read_status
        return read_status(self,token)

    def billing_status(self, token):
        from workspace_billing_status import read_status
        return read_status(self,token)

    def owner_stop(self, token):
        user,email=self.c.verify.identity(token)
        with self.c.lock:
            self._record(user,email)
            manager=self.c.lifecycle_manager
            require(manager.c is self.c)
            result=manager.request_owner_stop(user)
            return dict(schemaVersion=1,userId=user,**result)

    def prepare(self, token):
        try:
            return self._prepare(token)
        except Exception as error:
            self._diagnostic(error)
            raise

    @staticmethod
    def _diagnostic(error):
        # The shared formatter emits only literal codes and source locations.
        from pathlib import Path
        import json
        from workspace_installer_delivery import diagnostic
        sources={p.name:p.read_text(encoding='utf-8') for p in Path(__file__).parent.glob('*.py') if not p.name.startswith('test_')}
        print('EDITORLM_ENTRY_DIAGNOSTIC='+json.dumps(diagnostic(error,sources),sort_keys=True),flush=True)

    def _ready(self, user, email, token):
        from cloud_release_contract import ReleaseError
        try:
            return self.p.ready(user, email)
        except ReleaseError as error:
            if str(error) != 'activation_owner_changed':
                raise
            # Coder may mark an OIDC member dormant before its first browser
            # login. Reuse the authenticated, pinned owner/build resume path;
            # it rejects suspended/foreign/privileged identities and rechecks
            # the caller after activation. Never weaken the admission guard.
            self.p.credentials(user, email, token)
            return self.p.ready(user, email)

    def _replace_on_entry(self, user, email):
        """Claim safe entry before wake; never queue a stop for busy work."""
        if self.releases is None: return None
        with self.c.lock:
            record = self._record(user, email)
            operation = record.get('operation') or {}
            replacing = (operation.get('kind') == 'billing-archive'
                and (record.get('billingArchive') or {}).get('plan', {}).get('purpose') == 'release-update-compute')
            if operation.get('kind') == 'billing-idle' and 'replacement' in operation:
                return {'action': 'wait'}
            if not replacing:
                if (user not in self.c.configuration.get('replacementTestUsers', [])
                        or record.get('lifecycle') not in {'sleeping','active'} or operation
                        or record.get('billingRelease') is None): return None
                job = self.c.jobs.get(user)
                if job is not None and not job.done(): return {'action': 'wait'}
        target = None
        if not replacing:
            # Keep the bounded channel/signature I/O outside the controller
            # lock so another owner's meter and idle callbacks can continue.
            from workspace_billing_archive import stopped_replacement
            stopped = stopped_replacement(record)
            if stopped is not None:
                selected = self.releases.replacement(record, stopped['pointer'])
                require(selected['trust'] == stopped['trust'])
            else:
                try: selected = self.releases.replacement(record)
                except Exception:
                    # No target/intent was persisted. Ordinary admission still
                    # independently verifies the installed release.
                    return None
            with self.c.lock:
                current = self._record(user, email)
                if any(current.get(k) != record.get(k) for k in ('operation','lifecycle','generation',
                        'billingCompute','billingRelease','releaseTrust','billingSoftware','billingRecovery',
                        'billingPreparedUpdate','requestedAt','billingIdleLast')): return {'action': 'wait'}
                if selected['trust'] == record.get('releaseTrust'): return None
                target = {'schemaVersion': 1, 'pointer': selected['pointer'], 'trust': selected['trust']}
            if record.get('lifecycle') == 'active':
                manager = self.c.lifecycle_manager
                active = manager.jobs.get(user)
                if active is not None and not active.done(): return None
                # The existing guard retains its idle timer, activity checks,
                # save/disconnect protocol and final freeze proof.
                decision = manager.probe(user, replacement=target)
                return decision if decision.get('action') == 'holding' else None
        result = self.c.lifecycle_manager.archive_runner.step(user, release=target)
        return None if result.get('action') == 'archived' else result

    def _prepare(self, token):
        user, email = self.c.verify.identity(token)
        from workspace_cloud_availability import require_available
        require_available(self.c)
        record = self.request(user, email)
        if ((record.get('operation') or {}).get('kind') == 'billing-trial-removal'
                and (record.get('billingTrialRemoval') or {}).get('recorded') is True):
            from workspace_trial_resource_runner import TrialResourceRunner
            from workspace_billing import BillingDenied, BillingUnavailable
            try:
                TrialResourceRunner(self.c, self.p.power).reenter(user, token)
            except (BillingDenied, BillingUnavailable):
                pass  # Keep the completed-removal fence; the account page can retry.
            record = self._record(user, email)
        replacement = self._replace_on_entry(user, email)
        if replacement is not None:
            return {'schemaVersion': 1, 'userId': user, 'status': 'pending',
                    'bridgeKeyHash': record['bridgeKeyHash'], 'reason': 'release-update'}
        record = self._record(user, email)
        ready = (record.get('computeReserved') is True and record.get('bootstrapped') is True
                 and record.get('operation') is None and self._ready(user, email, token))
        if ready and self.prepared_updates is not None:
            self.prepared_updates.finish(user)
        with self.c.lock:
            current = self._record(user, email)
            ready = ready and admission_current(current, self.p.power.meter.clock())
            if not ready:
                job = self.c.jobs.get(user)
                if job is not None and job.done() and not job.cancelled():
                    outcome = job.result()
                    if (isinstance(outcome,dict) and outcome.get('action')=='failed'
                            and outcome.get('reason')=='warm-assignment-unconfirmed'):
                        # Keep the journal/hold for reconciliation, but never
                        # turn an unconfirmed assignment into endless polling.
                        if not self._completed_warm_assignment(current):
                            from workspace_control import Fault
                            raise Fault('workspace_start_failed',503)
                        # Drop only the obsolete in-memory result. The normal
                        # entry worker still performs admission and bootstrap.
                        self.c.jobs.pop(user);job=None;outcome=None
                    if (isinstance(outcome, dict) and outcome.get('action') == 'failed'
                            and outcome.get('reason') in {'coder-setup-failed', 'bootstrap-setup-failed', 'software-setup-failed'}):
                        # A completed identity/build failure is not progress.
                        # Report it before allowing a later explicit retry;
                        # retain the durable intent for duplicate-safe recovery.
                        self.c.jobs.pop(user)
                        from workspace_control import Fault
                        raise Fault('workspace_start_failed', 503)
                    if isinstance(outcome, dict) and outcome.get('action') == 'denied':
                        # Deliver the completed worker's refusal before scheduling
                        # another reservation. A later explicit retry starts fresh.
                        self.c.jobs.pop(user)
                        from workspace_control import Fault
                        raise Fault('workspace_start_denied', 402)
                if (not job or job.done()) and self.reserve(user, email):
                    self.c.jobs[user] = self.c.executor.submit(self.run, user, email, token)
                current = self._record(user, email)
            result = {'schemaVersion': 1, 'userId': user, 'status': 'ready' if ready else 'pending',
                      'bridgeKeyHash': current['bridgeKeyHash']}
            if ready: result['url'] = current['url']
            elif current.get('capacityWaiting'): result['reason'] = 'capacity'
            return result

    def run(self, user, email, token):
        try:
            return self.advance(user, email, token)
        except Exception as error:
            # Never persist/log bearer or agent credentials, provider payloads,
            # download grants, source paths or exception messages.
            self._diagnostic(error)
            print('Credit workspace entry pending reconciliation.', flush=True)
            try: self.release_unused(user, email)
            except Exception: pass
            from workspace_control import Fault
            if isinstance(error, Fault) and error.code in {
                    'coder_authentication_failed',
                    'coder_member_creation_failed', 'coder_member_activation_failed',
                    'coder_owner_inactive', 'coder_workspace_build_failed'}:
                return {'action': 'failed', 'reason': 'coder-setup-failed'}
            if isinstance(error, ValueError) and str(error) == 'workspace_bootstrap_receipt_invalid':
                return {'action': 'failed', 'reason': 'bootstrap-setup-failed'}
            from cloud_release_contract import ReleaseError
            if isinstance(error, ReleaseError) and str(error) == 'release_installation_failed':
                return {'action': 'failed', 'reason': 'software-setup-failed'}
            return {'action': 'wait'}

    def advance(self, user, email, token):
        require(self.c.verify.identity(token) == (user, email))
        from workspace_cloud_availability import require_available
        require_available(self.c)
        with self.c.lock:
            record = self._record(user, email)
            require(record.get('computeReserved') is True)
            if (record.get('operation') or {}).get('kind') == 'billing-idle': return {'action': 'wait'}
        cleanup=getattr(self.c,'billing_cleanup',None)
        if cleanup is not None and ((record.get('operation') or {}).get('kind')=='billing-software-cleanup'
                or record.get('billingSoftwareCleanupWake') is not None):
            pending=cleanup.resume(user,owner_token=token)
            if pending is not None:return pending
            with self.c.lock:record=self._record(user,email)
        if record.get('bootstrapped') is True and record.get('operation') is None and self._ready(user, email, token):
            if self.prepared_updates is not None:self.prepared_updates.finish(user)
            return {'action': 'ready'}
        release = self.releases.select(user) if self.releases is not None else self.release
        with self.c.lock:
            warm_before = (self._record(user, email).get('operation') or {}).get('kind') == 'billing-warm'
        result = timed('warm-handoff' if warm_before else 'launch', self.p.launch, user, email, token)
        decision, agent = result.decision, result.agent_token
        if not warm_before and decision.get('action') == 'wait':
            with self.c.lock:
                claimed = (self._record(user, email).get('operation') or {}).get('kind') == 'billing-warm'
            if claimed:
                # A warm standby was just claimed. Start its handoff in this
                # pass instead of waiting for the browser's next status check.
                result = timed('warm-handoff', self.p.launch, user, email, token)
                decision, agent = result.decision, result.agent_token
        for _ in range(8):
            require(self.c.verify.identity(token) == (user, email))
            action = decision.get('action')
            if action not in {'continue', 'bootstrap', 'verify-software', 'activate'}:
                if action in {'denied', 'closed'}: self.release_unused(user, email)
                return decision
            if agent is None: agent = timed('credentials', self.p.credentials, user, email, token).agent_token
            if action == 'continue':
                decision = timed('disk', self.p.capture_disk, user, email)
                if decision.get('action') == 'continue': decision = {'action': 'bootstrap'}
            elif action == 'bootstrap':
                decision = timed('bootstrap', self.p.configure, user, email, agent)
            elif action == 'verify-software':
                if cleanup is not None:
                    pending=cleanup.begin(user)
                    if pending is not None:return pending
                # Replacement owns updates. Prepared in-place update helpers
                # remain for historical recovery; entry never starts that path.
                with self.c.lock:
                    current = self._record(user, email)
                    software = current.get('billingSoftware') or {}
                    from workspace_billing_recovery import installed_trust
                    already_verified = (current.get('operation') is None and software.get('binding') is not None
                        and software.get('binding') == (current.get('billingBootstrap') or {}).get('binding')
                        and installed_trust(current) is not None and software.get('trust') == installed_trust(current))
                if already_verified:
                    # Activation verifies the assigned signed release and actual
                    # bytes again; don't run the stopped-software installer on a
                    # previously activated workspace merely because it woke.
                    decision = {'action': 'activate'}
                else:
                    delivery = self.releases.delivery(user, release) if self.releases is not None else release['delivery']
                    decision = timed('software', self.p.install_software, user, email, agent, release['configuration'],
                        release['manifest'], release['keyring'], delivery)
            else:
                try:
                    decision = timed('activate', self.p.activate, user, email, agent, release['configuration'], release['manifest'], release['keyring'])
                except Exception:
                    recovery = self.prepared_updates.activation_failure(user) if self.prepared_updates is not None else None
                    if recovery is None:raise
                    decision, selected = recovery
                    if selected is not None:release = selected
                    continue
                if decision.get('action') == 'ready' and self.prepared_updates is not None:
                    self.prepared_updates.finish(user)
        return decision
