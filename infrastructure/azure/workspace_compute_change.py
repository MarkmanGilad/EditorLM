"""Durable stopped-VM reconfiguration, including a concurrent disk expansion.

The existing incarnation and disk are retained. A signed account receipt is
authorization, not evidence that Azure applied either change. Separate saved
steps fence disk and VM requests; ambiguous replies are observed, not resent.
"""
from copy import deepcopy
from uuid import uuid4

from workspace_billing import BillingDenied, BillingUnavailable, BillingConflict, BillingStateError, identifier
from workspace_registration import registration_state, check_intent, check_receipt, registered_binding
from workspace_billing_observer import new_compute_intent, machine_sizes
from workspace_disk_observation import physical_disk, publish_disk_observation
from workspace_filesystem_growth_control import growth_request
from workspace_billing_storage import observed_us, MAX_POLICY_AGE_US

MAX_ATTEMPTS = 8
RETRY_DELAY_US = 60_000_000
VM_UPDATE_API = '?api-version=2024-03-01'


def require(value):
    if not value:
        raise BillingStateError('workspace_compute_change_invalid')


def context(record, controller):
    disk = growth_request(record, '00000000-0000-0000-0000-000000000000')['diskBinding']
    return dict(compute=deepcopy(record['billingCompute']), generation=record['generation'],
                diskBinding=disk, registration=registration_state(record, controller),
                billing=deepcopy(record.get('billing')), growth=deepcopy(record.get('billingDiskGrowth')))


def new_step(now):
    return dict(phase='prepared', requestId=str(uuid4()), responseCode=None, attemptAtUs=now, attempts=[])


def check_step(step):
    require(isinstance(step, dict) and set(step) == {'phase','requestId','responseCode','attemptAtUs','attempts'}
            and step['phase'] in {'prepared','submitted','accepted','rejected','applied'}
            and type(step['attemptAtUs']) is int and 0 <= step['attemptAtUs'] < 2**63
            and isinstance(step['attempts'], list) and len(step['attempts']) < MAX_ATTEMPTS)
    identifier(step['requestId'])
    seen = {step['requestId']}; previous_at = -1
    for prior in step['attempts']:
        require(isinstance(prior, dict) and set(prior) == {'requestId','responseCode','attemptAtUs'}
                and type(prior['responseCode']) is int and 400 <= prior['responseCode'] < 500
                and prior['responseCode'] not in (408,409,429)
                and type(prior['attemptAtUs']) is int
                and previous_at < prior['attemptAtUs'] <= step['attemptAtUs'] - RETRY_DELAY_US)
        identifier(prior['requestId']); require(prior['requestId'] not in seen)
        seen.add(prior['requestId']); previous_at = prior['attemptAtUs']
    code = step['responseCode']
    if step['phase'] in {'prepared','submitted'}:
        require(code is None)
    elif step['phase'] == 'rejected':
        require(type(code) is int and 400 <= code < 500 and code not in (408,409,429))
    elif step['phase'] == 'accepted':
        require(type(code) is int and code in (200,202))
    else:
        require(code is None or type(code) is int and code in (200,202))


def checked_operation(record, configuration):
    controller = configuration['billingControllerId']
    value = record.get('operation')
    require(isinstance(value, dict) and set(value) == {'kind','id','before','target','intent','receipt','disk','vm'}
            and value['kind'] == 'billing-compute-change' and value['before'] == context(record, controller))
    identifier(value['id'])
    before = value['before']; compute = before['compute']; target = value['target']
    sizes = machine_sizes(configuration)
    require(isinstance(target, dict) and set(target) == {'resource','vmSize','diskGiB'}
            and target['resource'] in sizes and target['resource'] != compute['resource']
            and target['vmSize'] == sizes[target['resource']]
            and type(target['diskGiB']) is int and compute['diskGiB'] <= target['diskGiB'] <= 2147483647)
    identifier(compute['azureVmId'])
    billing = before['billing'] or {}
    require(billing.get('phase') == 'closed' and not any(billing.get(k) for k in ('current','pending','queue')))
    previous = before['registration']
    require(previous['pending'] is None and previous['current'] is not None
            and previous['current']['instance_id'] == compute['instanceId']
            and previous['current']['resource'] == compute['resource']
            and previous['current']['disk_gib'] == compute['diskGiB'])
    intent = value['intent']; check_intent(intent, record['workspaceId'])
    require(intent['operation_id'] == value['id'] and intent['instance_id'] == compute['instanceId']
            and intent['expected_revision'] == previous['current']['revision']
            and intent['resource'] == target['resource'] and intent['disk_gib'] == target['diskGiB'])
    if 'retained_disk' in intent:
        require(target['diskGiB'] == compute['diskGiB'] and intent['retained_disk'] == {
            'disk_id': before['diskBinding']['diskId'], 'disk_unique_id': before['diskBinding']['diskUniqueId'],
            'disk_gib': compute['diskGiB']})
    check_step(value['vm'])
    if target['diskGiB'] > compute['diskGiB']:
        check_step(value['disk'])
        require(value['disk']['requestId'] != value['vm']['requestId'])
        require(value['vm']['phase'] == 'prepared' or value['disk']['phase'] == 'applied')
    else:
        require(value['disk'] is None)
    if value['receipt'] is None:
        require(value['vm']['phase'] == 'prepared' and not value['vm']['attempts']
                and (value['disk'] is None or value['disk']['phase'] == 'prepared' and not value['disk']['attempts']))
    else:
        check_receipt(value['receipt'], record, controller)
        require(all(value['receipt'].get(k) == v for k, v in intent.items()))
    return deepcopy(value)


def physical_options(record, configuration):
    """Observer allowlist; widening requires an already-saved dispatch fence."""
    operation = checked_operation(record, configuration)
    compute = operation['before']['compute']
    disks = {compute['diskGiB']}; sizes = {compute['vmSize']}
    if operation['disk'] and operation['disk']['phase'] in {'submitted','accepted','applied'}:
        disks.add(operation['target']['diskGiB'])
    if operation['vm']['phase'] in {'submitted','accepted','applied'}:
        sizes.add(operation['target']['vmSize'])
    return disks, sizes


class ComputeChange:
    def __init__(self, power):
        self.p = power; self.c = power.c; self.controller = power.observer.controller

    def _save(self, record, value, expected, **kwargs):
        record['operation'] = deepcopy(value)
        self.c.save_billing_compute_change(record, expected, **kwargs)

    def prepare(self, user, owner_token):
        record = self.c.read(user)
        if record.get('diskContract') != 1 or not (record.get('billingCompute') or {}).get('azureVmId'):
            return None
        proof = self.p.observer(record)
        billing = record.get('billing') or {}
        if (proof['power'] != 'deallocated' or not proof['operation_terminal']
                or billing.get('phase') != 'closed' or any(billing.get(k) for k in ('current','pending','queue'))):
            return None
        binding = registered_binding(record, proof, self.controller)
        if binding is None:
            return None
        try:
            offer = self.p.client.provisioning_offer(owner_token)
        except BillingDenied:
            return {'action':'denied'}
        except BillingUnavailable:
            return {'action':'wait'}
        selected = new_compute_intent(record, offer, self.c.configuration)
        compute = record['billingCompute']
        if selected['resource'] == compute['resource']:
            return None
        disk = physical_disk(record, proof)
        operation_id = str(uuid4())
        target = {k: selected[k] for k in ('resource','vmSize','diskGiB')}
        target['diskGiB'] = max(target['diskGiB'], compute['diskGiB'])
        intent = dict(operation_id=operation_id, workspace_id=record['workspaceId'], instance_id=compute['instanceId'],
                      assignment_id=offer['assignment_id'], resource=target['resource'], disk_gib=target['diskGiB'],
                      expected_revision=binding['revision'])
        if target['diskGiB'] > offer['disk_gib']:
            try:
                publish_disk_observation(self.p.client, self.controller, record, proof)
            except BillingDenied:
                return {'action':'denied'}
            except BillingUnavailable:
                return {'action':'wait'}
            intent['retained_disk'] = disk
        now = self.p.meter.clock()
        operation = dict(kind='billing-compute-change', id=operation_id, before=context(record, self.controller),
                         target=target, intent=intent, receipt=None,
                         disk=new_step(now) if target['diskGiB'] > compute['diskGiB'] else None, vm=new_step(now))
        self._save(record, operation, None)
        return self.advance(user, owner_token)

    def _proof(self, record, operation):
        proof = self.p.observer(record)
        if proof['power'] != 'deallocated' or proof['infrastructure_terminal'] is not True:
            return None
        disks, sizes = physical_options(record, self.c.configuration)
        disk = proof.get('physical_disk'); vm = proof.get('physical_vm'); before = operation['before']
        require(isinstance(disk, dict) and set(disk) == {'disk_id','disk_unique_id','disk_gib'}
                and disk['disk_id'] == before['diskBinding']['diskId']
                and disk['disk_unique_id'] == before['diskBinding']['diskUniqueId']
                and type(disk['disk_gib']) is int and disk['disk_gib'] in disks
                and isinstance(vm, dict) and set(vm) == {'vm_id','vm_size'}
                and vm['vm_id'] == before['compute']['azureVmId'] and vm['vm_size'] in sizes)
        if operation['disk'] and operation['disk']['phase'] == 'applied':
            require(disk['disk_gib'] == operation['target']['diskGiB'])
        if operation['vm']['phase'] == 'applied':
            require(vm['vm_size'] == operation['target']['vmSize'])
        return proof

    def _authorized(self, record, operation, owner_token):
        # The old binding receipt may be replayed after cancellation. Read both
        # current owner entitlement and the enabled exact binding before send.
        offer = self.p.client.provisioning_offer(owner_token)
        selected = new_compute_intent(record, offer, self.c.configuration)
        require(offer['assignment_id'] == operation['intent']['assignment_id'])
        if (selected['resource'] != operation['target']['resource']
                or max(selected['diskGiB'], operation['before']['compute']['diskGiB']) != operation['target']['diskGiB']):
            return False
        receipt = operation['receipt']
        policy = self.p.client.storage_policy(self.controller, record['userId'], record['workspaceId'],
                                             receipt['instance_id'], receipt['revision'])
        now = self.p.meter.clock(); at = observed_us(policy['observed_at'])
        require(all(policy.get(k) == receipt[k] for k in
                    ('controller_id','account_id','workspace_id','instance_id','assignment_id'))
                and type(policy.get('binding_revision')) is int and policy['binding_revision'] == receipt['revision']
                and type(policy.get('registered_disk_gib')) is int
                and policy['registered_disk_gib'] == operation['target']['diskGiB']
                and type(policy.get('quota_gib')) is int and policy['quota_gib'] == selected['diskGiB']
                and at <= now < at + MAX_POLICY_AGE_US)
        return True

    def advance(self, user, owner_token=None):
        record = self.c.read(user); operation = checked_operation(record, self.c.configuration)
        proof = self._proof(record, operation)
        if proof is None:
            return {'action':'wait'}
        if operation['receipt'] is None:
            if owner_token is None:
                return {'action':'wait'}
            try:
                receipt = self.p.client.bind_workspace(owner_token, deepcopy(operation['intent']))
            except BillingDenied:
                return {'action':'denied'}
            except BillingConflict:
                return {'action':'reconcile'}
            except BillingUnavailable:
                return {'action':'wait'}
            check_receipt(receipt, record, self.controller)
            require(all(receipt.get(k) == v for k, v in operation['intent'].items()))
            updated = dict(operation, receipt=deepcopy(receipt))
            self._save(record, updated, operation); operation = updated
        for name in ('disk','vm'):
            step = operation[name]
            if step is None or step['phase'] == 'applied':
                continue
            if step['phase'] in {'submitted','accepted'}:
                applied = (proof['physical_disk']['disk_gib'] == operation['target']['diskGiB'] if name == 'disk'
                           else proof['physical_vm']['vm_size'] == operation['target']['vmSize'])
                if not applied:
                    return {'action':'reconcile'}
                updated = dict(operation, **{name:dict(step, phase='applied')})
                self._save(record, updated, operation, proof=proof); operation = updated
                continue
            if owner_token is None:
                return {'action':'wait'}
            now = self.p.meter.clock()
            if step['phase'] == 'rejected':
                if len(step['attempts']) + 1 >= MAX_ATTEMPTS or now < step['attemptAtUs'] + RETRY_DELAY_US:
                    return {'action':'reconcile'}
            try:
                if not self._authorized(record, operation, owner_token):
                    return {'action':'denied'}
            except BillingDenied:
                return {'action':'denied'}
            except BillingUnavailable:
                return {'action':'wait'}
            record = self.c.read(user)
            require(record.get('operation') == operation)
            if self._proof(record, operation) is None:
                return {'action':'wait'}
            if step['phase'] == 'rejected':
                retried = new_step(now)
                retried['attempts'] = step['attempts'] + [{k:step[k] for k in ('requestId','responseCode','attemptAtUs')}]
                updated = dict(operation, **{name:retried})
                self._save(record, updated, operation); operation = updated; step = retried
            submitted = dict(step, phase='submitted', attemptAtUs=self.p.meter.clock())
            updated = dict(operation, **{name:submitted})
            self._save(record, updated, operation); operation = updated
            try:
                if name == 'disk':
                    status, _, _ = self.c.azure.grow_billing_disk(operation['before']['diskBinding']['diskId'],
                        operation['target']['diskGiB'], submitted['requestId'])
                else:
                    status, _, _ = self.c.azure.resize_billing_vm(operation['before']['compute']['vmName'],
                        operation['target']['vmSize'], submitted['requestId'])
            except Exception:
                return {'action':'reconcile'}
            if type(status) is not int:
                return {'action':'reconcile'}
            if status in (200,202):
                phase = 'accepted'
            elif 400 <= status < 500 and status not in (408,409,429):
                phase = 'rejected'
            else:
                return {'action':'reconcile'}
            record = self.c.read(user)
            self._save(record, dict(operation, **{name:dict(submitted, phase=phase, responseCode=status)}), operation)
            return self.advance(user, owner_token)
        record = self.c.read(user)
        proof = self._proof(record, operation)
        if proof is None:
            return {'action':'wait'}
        require(proof['physical_disk']['disk_gib'] == operation['target']['diskGiB']
                and proof['physical_vm']['vm_size'] == operation['target']['vmSize'])
        self._save(record, None, operation, proof=proof)
        return {'action':'configured'}
