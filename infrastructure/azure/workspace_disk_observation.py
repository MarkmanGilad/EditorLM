"""Publish only a current trusted observer's physical disk assertion."""
from workspace_billing import BillingStateError, identifier
from workspace_registration import registered_binding, registration_state


def physical_disk(record, proof):
    value=proof.get('physical_disk')
    expected='/providers/Microsoft.Compute/disks/editorlm-ws-'+identifier(record.get('workspaceId'))[:8]+'-data'
    compute=record.get('billingCompute') or {}
    if (not isinstance(value,dict) or set(value)!={'disk_id','disk_unique_id','disk_gib'}
            or not isinstance(value['disk_id'],str) or not value['disk_id'].endswith(expected)
            or type(value['disk_gib']) is not int or value['disk_gib']!=proof.get('disk_gib')
            or value['disk_gib']!=compute.get('diskGiB')
            or value['disk_unique_id'] not in {compute.get('azureDiskUniqueId'),record.get('diskUniqueId')}
            or proof.get('power') not in {'running','deallocated','absent'}
            or proof.get('infrastructure_terminal') is not True):
        raise BillingStateError('machine_disk_observation_invalid')
    identifier(value['disk_unique_id'])
    return dict(value)


def publish_disk_observation(client, controller, record, proof):
    binding=registered_binding(record,proof,controller)
    if binding is None:
        # An archived VM has no physical tier. Completed disk growth can have
        # registered the next tier while preserving the old incarnation's
        # truthful compute history. Publish only the retained disk evidence;
        # this does not admit the old VM or authorize the next incarnation.
        state=registration_state(record,controller);current=state['current']
        last=record.get('billingDiskGrowthLast') or {};billing=record.get('billing') or {}
        previous=(last.get('before') or {}).get('compute') or {}
        if (current is not None and state['pending'] is None
                and record.get('lifecycle')=='archived' and record.get('operation') is None
                and proof.get('power')=='absent' and proof.get('operation_terminal') is True
                and billing.get('phase')=='closed' and not any(billing.get(k) for k in ('current','pending','queue'))
                and last.get('kind')=='billing-disk-grow' and last.get('phase') in {'submitted','accepted'}
                and last.get('receipt')==current and last.get('id')==current['operation_id']
                and last.get('targetGiB')==current['disk_gib']
                and previous.get('instanceId')==current['instance_id']
                and previous.get('resource')==proof.get('resource')==(record.get('billingCompute') or {}).get('resource')
                and all(current[k]==proof.get(k) for k in ('account_id','workspace_id','instance_id','disk_gib','target'))):
            binding=current
    if binding is None:
        raise BillingStateError('machine_disk_observation_invalid')
    value=physical_disk(record,proof)
    value.update(account_id=record['userId'],workspace_id=record['workspaceId'],
        instance_id=proof['instance_id'],binding_revision=binding['revision'])
    return client.observe_disk(controller,value)
