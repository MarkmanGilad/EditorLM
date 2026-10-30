"""Durable owner assignment for a consumed anonymous slot.

Only the dedicated entry coordinator may use this journal. It never authorizes
provider calls itself. The personal disk remains workspace-named; the original
compute record stays unchanged until independent attachment and guest proofs.
"""
from copy import deepcopy
from uuid import uuid4

from workspace import template
from workspace_billing import MachineBilling, BillingStateError, identifier
from workspace_warm_pool_binding import from_claim, checked_binding, documents_disk_id
from workspace_target import target

FIELDS = {'kind','id','phase','slot','binding','originalCompute','cycleId',
          'diskUniqueId','diskRequest','attachRequest','guestReceipt'}
TRANSITIONS = {
    'prepared': {'disk-submitted'},
    'disk-submitted': {'disk-ready'},
    'disk-ready': {'attach-submitted'},
    'attach-submitted': {'attached'},
    'attached': {'guest-ready'},
    'guest-ready': set(),
}


def require(value):
    if not value: raise BillingStateError('workspace_warm_assignment_invalid')


def reserved(record):
    compute = record['billingCompute']; billing = record.get('billing') or {}
    hold = billing.get('current')
    require(billing.get('phase') == 'starting' and billing.get('drain') is False
            and billing.get('pending') is None and billing.get('queue') == []
            and isinstance(hold,dict) and hold.get('start') is None)
    intent = hold.get('intent') or {}
    require(intent.get('account_id') == record['userId']
            and intent.get('workspace_id') == record['workspaceId']
            and intent.get('instance_id') == compute['instanceId']
            and intent.get('cycle_id') == billing.get('cycle_id')
            and intent.get('resource') == compute['resource']
            and type(intent.get('hour_number')) is int and intent['hour_number'] == 0 and billing.get('next_hour') == 1)
    MachineBilling._receipt(intent,hold.get('receipt'),'reserved')
    return deepcopy(intent)


def disk_request(configuration, record):
    """Reuse the approved disk template, excluding every compute/network resource."""
    compute = record['billingCompute']
    documents_disk_id(record,configuration)
    restoring = 'diskId' in record
    if restoring:
        require(record.get('diskContract') == 1 and record.get('lifecycle') == 'restoring')
        identifier(record.get('diskUniqueId')); identifier(record.get('filesystemUuid'))
    rendered = template(billing={key:compute[key] for key in ('instanceId','vmSize','diskGiB')})
    rendered['resources'] = [] if restoring else [r for r in rendered['resources'] if r['type']=='Microsoft.Compute/disks']
    # Parameter defaults are not secrets; the disk-only deployment needs no SSH
    # key, image, VM, NIC, identity or guest configuration.
    rendered['parameters'] = {key:rendered['parameters'][key] for key in ('workspaceName','ownerId','workspaceId')}
    parameters = dict(workspaceName='editorlm-ws-'+record['workspaceId'][:8],
                      ownerId=record['userId'],workspaceId=record['workspaceId'])
    return dict(method='PUT',path=target(configuration).scope+'/providers/Microsoft.Resources/deployments/'+compute['deploymentName']+'?api-version=2022-09-01',
                body={'properties':{'mode':'Incremental','template':rendered,
                      'parameters':{key:{'value':value} for key,value in parameters.items()}}})


def prepare(configuration, record, slot):
    require(record.get('operation') is None and record.get('bootstrapped') is not True
            and record['billingCompute']['azureVmId'] is None
            and record['billingCompute']['azureDiskUniqueId'] is None)
    reserved(record)
    value=dict(kind='billing-warm',id=str(uuid4()),phase='prepared',slot=deepcopy(slot),
        binding=from_claim(configuration,slot,record),originalCompute=deepcopy(record['billingCompute']),
        cycleId=record['billing']['cycle_id'],diskUniqueId=None,
        diskRequest=disk_request(configuration,record),attachRequest=None,guestReceipt=None)
    checked(configuration,record,value)
    return value


def checked(configuration, record, value):
    require(isinstance(value,dict) and set(value) in (FIELDS,FIELDS|{'retryAtUs'}) and value['kind']=='billing-warm'
            and value['phase'] in TRANSITIONS and record['billingCompute']==value['originalCompute'])
    identifier(value['id']); identifier(value['cycleId'])
    require(value['cycleId']==record['billing']['cycle_id']
            and value['binding']==from_claim(configuration,value['slot'],record)
            and value['diskRequest']==disk_request(configuration,record))
    reserved(record)
    if 'retryAtUs' in value:
        from workspace_warm_pool_contract import HANDOFF_TIMEOUT_US
        require(type(value['retryAtUs']) is int and value['slot']['claim']['claimedAtUs']+HANDOFF_TIMEOUT_US<value['retryAtUs']<2**63)
    phase=value['phase']
    if phase in ('prepared','disk-submitted'):
        require(value['diskUniqueId'] is None)
    else:
        identifier(value['diskUniqueId'])
        if 'diskId' in record:require(value['diskUniqueId']==record['diskUniqueId'])
    request=value['attachRequest']
    if phase in ('prepared','disk-submitted','disk-ready'):
        require(request is None)
    else:
        # An immutable conditional request is the exact dispatch receipt, not
        # permission to resubmit it after a timeout or a controller restart.
        from workspace_warm_pool_contract import claim_request
        require(isinstance(request,dict) and set(request)=={'method','path','headers','body'})
        proof=deepcopy(value['slot']['observation'])
        proof['etag']=(request.get('headers') or {}).get('If-Match')
        binding={key:value['slot']['claim'][key] for key in ('userId','workspaceId','instanceId','cycleId')}
        require(request==claim_request(configuration,value['slot']['intent'],proof,binding,
                                     now_us=value['slot']['claim']['claimedAtUs']))
    receipt=value['guestReceipt']
    if phase=='guest-ready':
        require(receipt==dict(schemaVersion=1,assignmentId=value['id'],slotId=value['binding']['slotId'],
            azureVmId=value['binding']['azureVmId'],diskUniqueId=value['diskUniqueId'],state='fenced-home-ready'))
        require(type(receipt['schemaVersion']) is int)
    else:require(receipt is None)
    return deepcopy(value)


def save(control, supplied, previous, *, complete=False):
    """CAS the full owner/admission context; no catalog claim can be synthesized."""
    with control.lock:
        current=control.read(identifier(supplied.get('userId')))
        require(isinstance(current,dict) and control.configuration.get('deploymentTarget')=='dedicated-test')
        context=('userId','workspaceId','coderOwnerId','vmName','generation','lifecycle','bootstrapped',
                 'billingCompute','billingRegistration','billing','diskId','diskUniqueId','filesystemUuid','diskContract')
        require(all(current.get(k)==supplied.get(k) for k in context) and current.get('operation')==previous)
        value = previous if complete else supplied.get('operation')
        checked(control.configuration,current,value)
        runtime=getattr(control,'warm_pool',None)
        require(runtime is not None)
        catalog=runtime.pool.catalog
        require(catalog.configuration==control.configuration)
        matches=[s for s in catalog.read()['slots'] if s['intent']['slotId']==value['binding']['slotId']]
        require(matches==[value['slot']])
        if previous is None:
            require(not complete and value['phase']=='prepared' and 'retryAtUs' not in value)
        else:
            checked(control.configuration,current,previous)
            if complete:
                require(previous['phase']=='guest-ready' and supplied.get('operation') is None)
            else:
                require(value['phase'] in TRANSITIONS[previous['phase']])
                mutable={'phase'}
                if value['phase']=='disk-ready':mutable.add('diskUniqueId')
                if value['phase']=='attach-submitted':mutable.add('attachRequest')
                if value['phase']=='guest-ready':mutable.add('guestReceipt')
                require(set(value)==set(previous) and all(value[k]==previous[k] for k in set(previous)-mutable))
        if complete:
            binding=value['binding']
            compute=dict(current['billingCompute'],vmName=binding['vmName'],warmBinding=binding,
                         azureVmId=binding['azureVmId'],azureDiskUniqueId=value['diskUniqueId'])
            checked_binding(current,control.configuration,compute)
            current.update(billingCompute=compute,vmName=binding['vmName'],operation=None)
        else:current['operation']=deepcopy(value)
        control._write_record(current)


def save_retry(control, supplied, previous):
    """One explicit operator retry, before any attachment was submitted."""
    with control.lock:
        current=control.read(identifier(supplied.get('userId')))
        require(control.configuration.get('deploymentTarget')=='dedicated-test' and current is not None
                and getattr(control,'_started',None) is False and not control.jobs)
        require({k:v for k,v in supplied.items() if k!='operation'}=={k:v for k,v in current.items() if k!='operation'}
                and current.get('operation')==previous)
        checked(control.configuration,current,previous)
        value=checked(control.configuration,current,supplied.get('operation'))
        require(previous['phase']=='disk-ready' and previous['attachRequest'] is None
                and previous['guestReceipt'] is None and 'retryAtUs' not in previous
                and set(value)==set(previous)|{'retryAtUs'} and all(value[k]==v for k,v in previous.items()))
        catalog=control.warm_pool.pool.catalog
        require(catalog.configuration==control.configuration
                and [s for s in catalog.read()['slots'] if s['intent']['slotId']==previous['binding']['slotId']]==[previous['slot']])
        current['operation']=deepcopy(value);control._write_record(current)
