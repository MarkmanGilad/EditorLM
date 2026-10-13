"""Owner-authorized start of the same VM with cleanup fencing preserved.

The existing power state machine owns dispatch/reconciliation and billing.
Its terminal save restores the cleanup operation atomically, never None.
"""
from copy import deepcopy
import re
from uuid import uuid4
from cloud_release_contract import require
from workspace_billing import identifier, integer, BillingStateError

KIND='billing-software-cleanup'
WAKE='billingSoftwareCleanupWake'


def checked_operation(record,operation=None):
    op=record.get('operation') if operation is None else operation
    require(isinstance(op,dict) and set(op)=={'kind','id','nonce','observationReceipt','observation','policy',
        'releaseId','trust','binding','createdAtUs'} and op['kind']==KIND
        and isinstance(op['id'],str) and re.fullmatch('[a-f0-9]{32}',op['id'])
        and isinstance(op['nonce'],str) and re.fullmatch('[a-f0-9]{64}',op['nonce']), 'cleanup_wake_invalid')
    software=record.get('billingSoftware') or {};compute=record.get('billingCompute') or {}
    binding=op['binding']
    require(isinstance(binding,dict) and binding==software.get('binding')==(record.get('billingBootstrap') or {}).get('binding')
        and binding.get('userId')==record.get('userId') and binding.get('workspaceId')==record.get('workspaceId')
        and type(record.get('generation')) is int and binding.get('generation')==record['generation']
        and binding.get('instanceId')==compute.get('instanceId')==record.get('billingDiskInstance')
        and op['trust']==software.get('trust')==record.get('releaseTrust') and op['releaseId']==software.get('releaseId')
        and record.get('billingRecovery') is None and record.get('bootstrapped') is False
        and record.get('billingAdmission') is None and record.get('status')=='pending','cleanup_wake_invalid')
    for field in ('userId','workspaceId'):identifier(record[field])
    identifier(compute.get('instanceId'));identifier(compute.get('azureVmId'));integer(op['createdAtUs'])
    return deepcopy(op)


def stopped_cleanup(record):
    # Used only after the observer has independently proved physical
    # deallocation. A pending file transaction must not keep charging a VM
    # that is off; this does not assert that software cleanup has completed.
    try:checked_operation(record);return WAKE not in record
    except (ValueError,KeyError,TypeError,BillingStateError):return False


def checked_wake(record):
    value=record.get(WAKE)
    require(isinstance(value,dict) and set(value)=={'schemaVersion','cleanup','powerOperationId','instanceId','generation','vmId'}
        and type(value['schemaVersion']) is int and value['schemaVersion']==1
        and value['instanceId']==record['billingCompute']['instanceId']
        and type(value['generation']) is int and value['generation']==record['generation']
        and value['vmId']==record['billingCompute']['azureVmId'],'cleanup_wake_invalid')
    checked_operation(record,value['cleanup']);identifier(value['powerOperationId'])
    operation=record.get('operation') or {}
    require(operation.get('kind')=='billing-power' and operation.get('id')==value['powerOperationId']
        and operation.get('action')=='start' and operation.get('instanceId')==value['instanceId'], 'cleanup_wake_invalid')
    return deepcopy(value)


def owner_start(control,power,user,owner_token):
    """Only an authenticated entry can create a start intent; never a timer."""
    with control.lock:
        record=control.read(identifier(user));op=checked_operation(record)
        require(WAKE not in record and control.verify.identity(owner_token)==(user,record['email']), 'cleanup_wake_owner_invalid')
        proof=power.observer(record)
        if proof['power']!='deallocated' or proof['operation_terminal'] is not True:return {'action':'wait'}
        # Settle the previous stopped cycle, then use the ordinary reservation
        # and admission contract. No resize, replacement or new Coder identity.
        decision=power.meter.tick(user)
        if decision.get('action') not in ('closed','wait'):return decision
        before=control.read(user)
        require(checked_operation(before)==op,'cleanup_wake_changed')
        admission=power.meter.authorize_start(user)
        if admission.get('action')!='start':return admission
        current=control.read(user)
        require(checked_operation(current)==op and control.verify.identity(owner_token)==(user,current['email']),
            'cleanup_wake_owner_invalid')
        proof=power.observer(current)
        if proof['power']!='deallocated' or proof['operation_terminal'] is not True:return {'action':'wait'}
        request=power._request(current,'start')
        from workspace_billing_power import digest
        operation={'kind':'billing-power','id':str(uuid4()),'instanceId':current['billingCompute']['instanceId'],
            'cycleId':admission['cycle_id'],'action':'start','phase':'prepared','request':request,
            'requestSha256':digest(request),'responseCode':None}
        current[WAKE]={'schemaVersion':1,'cleanup':op,'powerOperationId':operation['id'],
            'instanceId':current['billingCompute']['instanceId'],'generation':current['generation'],
            'vmId':current['billingCompute']['azureVmId']}
        current['operation']=operation;current.pop('billingDeallocation',None)
        checked_wake(current);control._write_record(current)
        return power.tick(user)


def restore_after_power(power,record,expected):
    """The terminal power write restores the original operation in one fsync."""
    control=power.c
    with control.lock:
        current=control.read(record['userId']);wake=checked_wake(current)
        require(current.get('operation')==expected and current.get(WAKE)==record.get(WAKE)
            and current['billingCompute']==record['billingCompute'] and current['generation']==record['generation'],
            'cleanup_wake_changed')
        power._operation(current)
        last=record.get('billingPowerLast') or {}
        require(all(last.get(k)==expected.get(k) for k in ('id','instanceId','cycleId','action','requestSha256'))
            and last.get('result') in ('running','stopped','rejected'),'cleanup_wake_outcome_invalid')
        proof=power.observer(current)
        require(proof['infrastructure_terminal'] is True
            and proof['power']==('running' if last['result']=='running' else 'deallocated'),'cleanup_wake_outcome_invalid')
        current['billingPowerLast']=deepcopy(last)
        current['operation']=wake['cleanup'];current.pop(WAKE)
        checked_operation(current);control._write_record(current)
