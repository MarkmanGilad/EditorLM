"""Atomic record writer for a stopped VM's tier and optional disk change."""
from copy import deepcopy

from workspace_compute_change import checked_operation, context, RETRY_DELAY_US
from workspace_filesystem_growth_control import pending_growth


def proof_matches(proof, operation, *, disk=False, vm=False):
    before = operation['before']; compute = before['compute']; binding = before['registration']['current']
    if (not isinstance(proof, dict) or proof.get('power') != 'deallocated'
            or proof.get('infrastructure_terminal') is not True
            or any(proof.get(k) != binding[k] for k in ('account_id','workspace_id','instance_id','resource','target'))):
        return False
    physical_disk = proof.get('physical_disk'); physical_vm = proof.get('physical_vm')
    return (physical_disk == {'disk_id':before['diskBinding']['diskId'],
                             'disk_unique_id':before['diskBinding']['diskUniqueId'],
                             'disk_gib':operation['target']['diskGiB'] if disk else compute['diskGiB']}
            and physical_vm == {'vm_id':compute['azureVmId'],
                                'vm_size':operation['target']['vmSize'] if vm else compute['vmSize']})


def step_transition(old, new, name, operation, proof):
    fixed = ('requestId','attempts')
    if old['phase'] == 'rejected' and new['phase'] == 'prepared':
        return (new['requestId'] != old['requestId']
                and new['attemptAtUs'] >= old['attemptAtUs'] + RETRY_DELAY_US
                and new['attempts'] == old['attempts'] + [{k:old[k] for k in ('requestId','responseCode','attemptAtUs')}]
                and proof is None)
    if any(new[k] != old[k] for k in fixed):
        return False
    if old['phase'] == 'prepared' and new['phase'] == 'submitted':
        return new['attemptAtUs'] >= old['attemptAtUs'] and proof is None
    if new['attemptAtUs'] != old['attemptAtUs']:
        return False
    if old['phase'] == 'submitted' and new['phase'] in {'accepted','rejected'}:
        return proof is None
    if old['phase'] in {'submitted','accepted'} and new['phase'] == 'applied':
        return (new['responseCode'] == old['responseCode']
                and proof_matches(proof, operation, disk=operation['disk'] is not None, vm=name == 'vm'))
    return False


def save_compute_change(control, record, expected, *, proof=None):
    from workspace_control import Fault
    configuration = control.configuration; controller = configuration.get('billingControllerId')
    with control.lock:
        current = control.read(record['userId'])
        if (current is None or configuration.get('deploymentTarget') != 'dedicated-test'
                or current.get('operation') != expected
                or context(current, controller) != context(record, controller)):
            raise Fault('workspace_record_stale',409)
        proposed = record.get('operation')
        if expected is not None:
            checked_operation(current, configuration)
        if proposed is not None:
            checked_operation(record, configuration)
            if expected is None:
                valid = proposed['receipt'] is None and proof is None
            else:
                immutable = ('kind','id','before','target','intent')
                valid = all(proposed[k] == expected[k] for k in immutable)
                if expected['receipt'] is None:
                    valid = valid and proposed['receipt'] is not None and proof is None \
                        and all(proposed[k] == expected[k] for k in ('disk','vm'))
                else:
                    changed = [k for k in ('disk','vm') if proposed[k] != expected[k]]
                    valid = valid and proposed['receipt'] == expected['receipt'] and len(changed) == 1
                    if valid:
                        name = changed[0]
                        valid = step_transition(expected[name], proposed[name], name, expected, proof)
            if not valid:
                raise Fault('workspace_record_stale',409)
            current['operation'] = deepcopy(proposed)
        else:
            if (expected is None or expected['vm']['phase'] != 'applied'
                    or expected['disk'] is not None and expected['disk']['phase'] != 'applied'
                    or not proof_matches(proof, expected, disk=expected['disk'] is not None, vm=True)):
                raise Fault('workspace_compute_change_pending',409)
            before = current['billingCompute']
            current['billingCompute'] = dict(before, **expected['target'])
            current['billingRegistration'] = {'schemaVersion':1,'current':deepcopy(expected['receipt']),'pending':None}
            if expected['target']['diskGiB'] > before['diskGiB']:
                if current.get('billingDiskGrowth') is not None:
                    current.setdefault('billingDiskGrowthHistory',[]).append(deepcopy(current['billingDiskGrowth']))
                current['billingDiskGrowth'] = pending_growth(current, expected['id'])
            if current.get('billingComputeChangeLast') is not None:
                current.setdefault('billingComputeChangeHistory',[]).append(deepcopy(current['billingComputeChangeLast']))
            current['billingComputeChangeLast'] = deepcopy(expected)
            current.update(operation=None, bootstrapped=False, status='pending')
            current.pop('billingAdmission',None)
        current.pop('billingDeallocation',None)
        control._write_record(current)
