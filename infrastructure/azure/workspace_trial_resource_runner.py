"""Trial retention through the shared physical executor and durable local fence.

The account service decides eligibility. The controller proves incarnations and
absence. Neither a begin receipt nor a provider acknowledgement proves deletion.
"""
from copy import deepcopy
from datetime import datetime, timezone
from uuid import uuid4

from workspace_billing import BillingStateError, BillingUnavailable, BillingConflict, identifier, integer
from workspace_closure_execution import PINNED, incarnations
from workspace_closure_inventory import ClosureInventoryObserver, CONTEXT, digest
from workspace_closure_resources import ClosureResources
from workspace_registration import registration_state
from workspace_resource_steps import new_steps, validate_steps, advance_resource_steps
from workspace_trial_resource_client import TrialResourceClient, sha


def require(value):
    if not value: raise BillingStateError('trial_resource_journal_invalid')


class PermitUnavailable(BillingUnavailable):
    """The exception occurred before the provider was called."""
    def __init__(self, request, resource):
        super().__init__('trial_resource_permit_unknown')
        self.request, self.resource = request, resource


class PermitDenied(PermitUnavailable):
    def __init__(self, request, resource, reason):
        super().__init__(request, resource)
        self.request, self.resource, self.reason = request, resource, reason


class TrialResources(ClosureResources):
    def __init__(self, runner):
        super().__init__(runner.inventory)
        self.runner = runner

    def submit(self, plan, item, request_id, *, retry_operation=None):
        def authorize():
            record = self.c.read(plan['accountId'])
            journal = record['billingTrialRemoval']
            self.runner._fence(plan['accountId'], journal)
            require(journal['plan'] == plan and journal['started'] is True)
            row = next(r for r in journal['steps'] if r['resource'] == item)
            require(row['state'] == 'submitted' and row['requestId'] == request_id)
            try:
                self.runner.history.publish(plan['accountId'],
                    {'state':'deletion_pending','case_id':plan['caseId']},force=True,plan=plan)
            except Exception:
                # This callback is before both the permit and provider call.
                # Preserve explicit non-dispatch evidence on publication failure.
                raise PermitUnavailable(request_id,item['id']) from None
            try:
                result = self.runner.client.claim(plan['binding'], journal['id'], request_id,
                                                  item['id'], journal['planSha256'])
            except BillingUnavailable:
                raise PermitUnavailable(request_id, item['id']) from None
            if result['send_allowed'] is not True:
                if result.get('state') in {'protected','complete'}:
                    raise PermitDenied(request_id, item['id'], result['state'])
                raise PermitUnavailable(request_id, item['id'])
        return super().submit(plan, item, request_id, retry_operation=retry_operation,
                              authorize_send=authorize)


class TrialResourceRunner:
    def __init__(self, control, power, client=None):
        require(power.c is control)
        self.c, self.power = control, power
        self.inventory = ClosureInventoryObserver(control, power.observer)
        self.client = client or TrialResourceClient(power.client, self.inventory.controller)
        self.resources = TrialResources(self)
        from workspace_trial_history_publication import HistoryPublication
        self.history=HistoryPublication(self)

    def _binding(self, record):
        state = registration_state(record, self.inventory.controller)
        require(state['current'] is not None and state['pending'] is None)
        value = state['current']
        require(value['instance_id'] == record['billingCompute']['instanceId'])
        return {k: value[k] for k in ('account_id', 'workspace_id', 'instance_id')} | {
            'binding_revision': value['revision']}

    def _validate(self, journal):
        require(isinstance(journal, dict) and set(journal) == {
            'schemaVersion','id','plan','planSha256','inventory','started','steps','completion','recorded',
            'abortRequested','aborted','denials','pendingNonDispatch'}
            and type(journal['schemaVersion']) is int and journal['schemaVersion'] == 1
            and all(type(journal[k]) is bool for k in ('started','recorded','abortRequested','aborted')))
        identifier(journal['id']); sha(journal['planSha256'])
        plan = journal['plan']
        require(isinstance(plan, dict) and set(plan) == {'purpose','accountId','controllerId','scope',
            'binding','caseId','context','resources','inventoryId','inventorySha256','observedAt'}
            and plan['purpose'] == 'trial-resource-removal' and digest(plan) == journal['planSha256']
            and plan['controllerId'] == self.inventory.controller and plan['scope'] == self.inventory.target.scope)
        for key in ('accountId','caseId','inventoryId'): identifier(plan[key])
        sha(plan['inventorySha256'])
        require(isinstance(plan['context'], dict) and set(plan['context']) == set(CONTEXT)
            and plan['context']['operation'] is None and plan['context']['bootstrapped'] is False
            and plan['context']['lifecycle'] in {'sleeping','archived'}
            and plan['context']['userId'] == plan['accountId']
            and plan['binding'] == self._binding(plan['context']))
        rows = plan['resources']
        require(isinstance(rows, list) and 2 <= len(rows) <= 5
            and len({r['kind'] for r in rows}) == len(rows)
            and {'workspace','documents_disk'} <= {r['kind'] for r in rows}
            and len({r['id'].casefold() for r in rows}) == len(rows))
        for row in rows:
            require(set(row) == {'id','kind','identity','action'} and row['action'] == 'delete')
            identifier(row['identity'])
        workspace = next(r for r in rows if r['kind'] == 'workspace')
        require(workspace['id'] == workspace['identity'] == plan['binding']['workspace_id'])
        validate_steps(journal['steps'], rows)
        require(isinstance(journal['denials'], dict) and set(journal['denials']) <= {r['id'] for r in rows})
        for denial in journal['denials'].values():
            require(isinstance(denial, dict) and set(denial) == {'requestId','reason','count'}
                and denial['reason'] in {'protected','complete','not-sent'} and type(denial['count']) is int and denial['count'] > 0)
            identifier(denial['requestId'])
        pending = journal['pendingNonDispatch']
        if pending is not None:
            require(isinstance(pending, dict) and set(pending) == {'requestId','resourceId','previousStep','evidenceSha256'})
            row = next((r for r in journal['steps'] if r['resource']['id'] == pending['resourceId']), None)
            require(row is not None and row['requestId'] == pending['requestId'] and row['state'] == 'submitted'
                and row['responseCode'] is None and row['providerOperationId'] is None
                and pending['previousStep']['state'] in {'pending','retryable'}
                and pending['evidenceSha256'] == self._non_dispatch_hash(journal, pending))
            validate_steps([pending['previousStep']], [row['resource']])
        if journal['inventory'] is not None:
            receipt = journal['inventory']
            require(set(receipt) == {'id','manifest_sha256','expires_at'} and receipt['id'] == plan['inventoryId'])
            sha(receipt['manifest_sha256'])
        require(not journal['started'] or journal['inventory'] is not None)
        if journal['completion'] is not None:
            require(journal['started'] and all(r['state'] == 'done' for r in journal['steps']))
            sha(journal['completion'])
        require(not journal['recorded'] or journal['completion'] is not None)
        require(not journal['aborted'] or journal['abortRequested'] and not journal['recorded']
                and journal['completion'] is None)

    def _operation(self, journal):
        return {'kind':'billing-trial-removal','id':journal['id'],'planSha256':journal['planSha256']}

    def _fence(self, user, journal):
        self._validate(journal)
        record = self.c.read(identifier(user)); plan = journal['plan']
        require(plan['accountId'] == user and record.get('billingTrialRemoval') == journal
            and record.get('operation') == self._operation(journal)
            and record.get('lifecycle') == 'trial-removing' and record.get('bootstrapped') is False
            and all(record.get(k) == plan['context'].get(k) for k in PINNED)
            and record.get('vmName') == plan['context']['vmName'])
        self._closed(record)
        return record

    def _closed(self, record):
        billing = record.get('billing') or {}
        require(billing.get('phase') == 'closed' and not any(billing.get(k) for k in ('current','pending','queue')))
        job = self.c.jobs.get(record['userId'])
        require(job is None or job.done())

    def _persist(self, user, saved, previous):
        record = self._fence(user, previous)
        self._validate(saved)
        require(all(saved[k] == previous[k] for k in ('schemaVersion','id','plan','planSha256')))
        record['billingTrialRemoval'] = deepcopy(saved)
        if saved['recorded']: record['computeReserved'] = False
        self.c._write_record(record)

    def _prepare(self, user, record):
        if record.get('lifecycle') not in {'sleeping','archived'} or record.get('bootstrapped') is not False:
            return {'action':'wait'}
        self._closed(record)
        scope = self._binding(record)
        status = self.client.status(scope)
        if self.history.publish(user,status,force=status['state']=='ready_for_resource_verification'):
            status=self.client.status(scope)
        record=self.c.read(user)
        if status['state'] != 'ready_for_resource_verification': return {'action':'wait'}
        observed = datetime.fromtimestamp(integer(self.power.meter.clock()) / 1_000_000, timezone.utc)
        snapshot = self.inventory.collect(user)
        require(snapshot['evidence']['power'] in {'deallocated','absent'}
            and snapshot['binding_revision'] == scope['binding_revision'])
        plan = dict(purpose='trial-resource-removal', accountId=user, controllerId=self.inventory.controller,
            scope=self.inventory.target.scope, binding=scope, caseId=status['case_id'],
            context=deepcopy(snapshot['evidence']['context']),
            resources=[row | {'action':'delete'} for row in incarnations(snapshot)],
            inventoryId=str(uuid4()), inventorySha256=snapshot['evidence_sha256'],
            observedAt=observed.strftime('%Y-%m-%dT%H:%M:%S.%fZ'))
        journal = dict(schemaVersion=1, id=str(uuid4()), plan=plan, planSha256=digest(plan),
            inventory=None, started=False, steps=new_steps(plan['resources']), completion=None, recorded=False,
            abortRequested=False, aborted=False, denials={}, pendingNonDispatch=None)
        self._validate(journal)
        current = self.c.read(user)
        require(current == record and current.get('billingTrialRemoval') is None)
        current.update(operation=self._operation(journal), billingTrialRemoval=journal,
            lifecycle='trial-removing', bootstrapped=False, status='pending')
        current.pop('billingAdmission', None)
        self.c._write_record(current)
        return {'action':'trial-removing'}

    def _abort(self, user, journal):
        if not journal['abortRequested']:
            saved = deepcopy(journal); saved['abortRequested'] = True
            self._persist(user, saved, journal); journal = saved
        plan = journal['plan']
        if not journal['aborted']:
            receipt = self.client.abort(plan['binding'], plan['caseId'], journal['id'],
                                        plan['inventoryId'], journal['planSha256'])
            require(type(receipt['aborted']) is bool)
            saved = deepcopy(journal)
            if receipt['aborted'] is False:
                # The service did not attest that this preparation is unused.
                # Keep the steps; elapsed time cannot clear this fence.
                require(journal['started'])
                saved['abortRequested'] = False
                self._persist(user, saved, journal)
                return {'action':'trial-removing','state':'requires_attention'}
            saved['aborted'] = True
            self._persist(user, saved, journal); journal = saved
        record = self._fence(user, journal)
        history = record.setdefault('billingTrialRemovalHistory', [])
        require(isinstance(history, list))
        history.append(deepcopy(journal))
        record.pop('billingTrialRemoval')
        record.pop('billingDeallocation', None)
        record.update(operation=None, lifecycle=plan['context']['lifecycle'], bootstrapped=False, status='pending')
        self.c._write_record(record)
        return {'action':'trial-removal-aborted'}

    def _denied(self, user, previous, error):
        current = self.c.read(user)['billingTrialRemoval']
        self._fence(user, current)
        row = next(r for r in current['steps'] if r['resource']['id'] == error.resource)
        require(row['state'] == 'submitted' and row['requestId'] == error.request)
        # Only an explicit authenticated no-send outcome allows restoring the prior
        # step. A lost claim or replayed one-shot permit never enters this path.
        saved = deepcopy(previous)
        count = (saved['denials'].get(error.resource) or {}).get('count', 0)
        saved['denials'][error.resource] = dict(requestId=error.request, reason=error.reason, count=count+1)
        self._persist(user, saved, current)
        return self._abort(user, saved)

    def _non_dispatch_hash(self, journal, value):
        return digest(dict(actionId=journal['id'], planSha256=journal['planSha256'],
            requestId=value['requestId'], resourceId=value['resourceId'], previousStep=value['previousStep'],
            reason='permit-returned-without-provider-call'))

    def _remember_non_dispatch(self, user, previous, error):
        current = self.c.read(user)['billingTrialRemoval']; self._fence(user, current)
        old = next(r for r in previous['steps'] if r['resource']['id'] == error.resource)
        saved = deepcopy(current)
        pending = dict(requestId=error.request, resourceId=error.resource, previousStep=deepcopy(old))
        pending['evidenceSha256'] = self._non_dispatch_hash(saved, pending)
        saved['pendingNonDispatch'] = pending
        # This evidence is only created while handling the pre-provider claim
        # exception. A restart from merely "submitted" cannot manufacture it.
        self._persist(user, saved, current)
        return self._record_non_dispatch(user, saved)

    def _record_non_dispatch(self, user, journal):
        pending = journal['pendingNonDispatch']; require(pending is not None)
        plan = journal['plan']
        self.client.unsent(plan['binding'], journal['id'], pending['requestId'], pending['resourceId'],
                           journal['planSha256'], pending['evidenceSha256'])
        saved = deepcopy(journal)
        index = next(i for i,r in enumerate(saved['steps']) if r['resource']['id'] == pending['resourceId'])
        saved['steps'][index] = deepcopy(pending['previousStep'])
        count = (saved['denials'].get(pending['resourceId']) or {}).get('count', 0)
        saved['denials'][pending['resourceId']] = dict(requestId=pending['requestId'],reason='not-sent',count=count+1)
        saved['pendingNonDispatch'] = None
        self._persist(user, saved, journal)
        return self._abort(user, saved)

    def step(self, user):
        with self.c.lock:
            record = self.c.read(identifier(user)); require(isinstance(record, dict))
            operation = record.get('operation')
            if operation is None: return self._prepare(user, record)
            if operation.get('kind') != 'billing-trial-removal': return {'action':'wait'}
            journal = record['billingTrialRemoval']; self._fence(user, journal)
            if journal['recorded']: return {'action':'trial-removed'}
            if journal['pendingNonDispatch'] is not None: return self._record_non_dispatch(user, journal)
            if journal['abortRequested']: return self._abort(user, journal)
            plan = journal['plan']; saved = deepcopy(journal)
            if not journal['started']:
                observed = datetime.fromisoformat(plan['observedAt'].replace('Z','+00:00'))
                if integer(self.power.meter.clock()) >= int(observed.timestamp()*1_000_000) + 90_000_000:
                    return self._abort(user, journal)
            if journal['inventory'] is None:
                saved['inventory'] = self.client.inventory(plan['binding'], plan['inventoryId'],
                    [{k:r[k] for k in ('id','kind')} for r in plan['resources']],
                    plan['inventorySha256'], plan['observedAt'])
            elif not journal['started']:
                try:
                    self.history.publish(user,{'state':'ready_for_resource_verification','case_id':plan['caseId']},
                        force=True,plan=plan)
                    self.client.begin(plan['binding'], plan['caseId'], journal['id'], plan['inventoryId'], journal['planSha256'])
                except BillingConflict:
                    return self._abort(user, journal)
                saved['started'] = True
            elif journal['completion'] is not None:
                self.client.complete(plan['binding'], journal['id'], plan['caseId'], journal['planSha256'],
                    [{k:r[k] for k in ('id','kind')} | {'state':'deleted'} for r in plan['resources']], journal['completion'])
                saved['recorded'] = True
            else:
                try:
                    result = advance_resource_steps(self.resources, plan, journal,
                        clock_us=lambda: integer(self.power.meter.clock()), authorize=lambda: self._fence(user, journal),
                        persist=lambda value, expected: self._persist(user, value, expected))
                except PermitDenied as error:
                    return self._denied(user, journal, error)
                except PermitUnavailable as error:
                    return self._remember_non_dispatch(user, journal, error)
                if result is not None: return {'action':'trial-removing', 'state':result['state']}
                saved['completion'] = self.resources.complete(plan)
            self._persist(user, saved, journal)
            # Keep the local fence after completion until the explicit new-
            # environment path takes over. Deleted disk IDs cannot be reused.
            return {'action':'trial-removed' if saved['recorded'] else 'trial-removing'}

    def reenter(self, user, owner_token):
        """An owner entry can prepare a fresh identity after verified deletion.

        Keep the completed financial and physical history. No provider create
        is issued here; ordinary provisioning rechecks owner and entitlements.
        """
        from workspace_registration import infrastructure
        with self.c.lock:
            record = self.c.read(identifier(user)); require(isinstance(record, dict))
            if (record.get('operation') or {}).get('kind') != 'billing-trial-removal':
                return {'action':'wait'}
            journal = record['billingTrialRemoval']; self._fence(user, journal)
            if not journal['recorded']: return {'action':'wait'}
            require(self.c.verify.identity(owner_token) == (user, record['email']))
            offer = self.power.client.provisioning_offer(owner_token)
            require(isinstance(offer, dict) and offer.get('account_id') == user and infrastructure(offer))
            # Completion may be old. A new resource under any old identity
            # must be reconciled, never adopted or silently abandoned.
            self.resources.complete(journal['plan'])
            require(self.c.verify.identity(owner_token) == (user, record['email']))
            current = self._fence(user, journal)
            require(current == record)
            history = deepcopy(current.get('billingTrialRemovalHistory', []))
            require(isinstance(history, list) and not any(row.get('id') == journal['id'] for row in history))
            history.append(deepcopy(journal))
            retired = {k:deepcopy(v) for k,v in current.items() if k.startswith('billing')
                and k not in {'billingHistory','billingEnvironmentHistory','billingTrialRemovalHistory','billingEntry','billingResourceCosts'}}
            environments = deepcopy(current.get('billingEnvironmentHistory', []))
            require(isinstance(environments, list)); environments.append(retired)
            billing_history = deepcopy(current.get('billingHistory', []))
            require(isinstance(billing_history, list)); billing_history.append(deepcopy(current['billing']))
            fresh = {k:deepcopy(current[k]) for k in ('userId','email','key','bridgeKeyHash','requestedAt') if k in current}
            # Cost evidence is an account-wide append chain. Retiring the old
            # environment must not strand its pending delivery or reset IDs.
            if 'billingResourceCosts' in current:
                from workspace_resource_cost_delivery import checked
                fresh['billingResourceCosts'] = checked(current['billingResourceCosts'], user)
            if 'releaseTrust' in current: fresh['releaseTrust'] = deepcopy(current['releaseTrust'])
            returned = dict(actionId=journal['id'], controllerId=self.inventory.controller,
                binding=deepcopy(journal['plan']['binding']), coderOwnerId=current['coderOwnerId'])
            fresh.update(operation=None, lifecycle='pending', status='pending', bootstrapped=False,
                computeReserved=False, billingEntry=True, coderOwnerId=current['coderOwnerId'],
                billingHistory=billing_history, billingEnvironmentHistory=environments,
                billingTrialRemovalHistory=history, billingTrialReturn=returned)
            from workspace_trial_reentry import context
            context(fresh, self.inventory.controller)
            # One atomic replacement removes every old live-resource pointer.
            self.c._write_record(fresh)
            return {'action':'fresh-environment'}
