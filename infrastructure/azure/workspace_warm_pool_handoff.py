"""Single-dispatch warm attachment and fenced guest preparation.

Network and guest calls run outside the controller financial lock. A submitted
mutation is observed, never resubmitted. The owner journal keeps an uncertain
assignment fenced; callers receive a bounded failure rather than endless entry.
"""
from copy import deepcopy

from workspace_billing import BillingDenied, BillingUnavailable, BillingStateError, identifier
from workspace_billing_idle_policy import IdlePolicies
from workspace_billing_observer import VM_API, DISK_API, same_resource
from workspace_warm_pool_assignment import checked, reserved, require
from workspace_warm_pool_binding import documents_disk_id
from workspace_warm_pool_contract import observe_standby, claim_request, HANDOFF_TIMEOUT_US
from workspace_warm_pool_guest_assignment import script as guest_script, receipt as guest_receipt

TIMEOUT_US=HANDOFF_TIMEOUT_US


class WarmHandoff:
    def __init__(self,power):
        self.power,self.c=power,power.c
        self.runtime=getattr(self.c,'warm_pool',None)
        require(self.runtime is not None)
        self.catalog=self.runtime.pool.catalog
        self.configuration=self.c.configuration

    def _record(self,user):
        with self.c.lock:
            record=self.c.read(identifier(user))
            require(isinstance(record,dict))
            operation=checked(self.configuration,record,record.get('operation'))
            require([s for s in self.catalog.read()['slots'] if s['intent']['slotId']==operation['binding']['slotId']]==[operation['slot']])
            return record,operation

    def _change(self,record,operation,phase,**values):
        record=deepcopy(record);record['operation']=dict(operation,phase=phase,**values)
        self.c.save_billing_warm(record,operation)

    def _admit(self,record):
        intent=reserved(record)
        IdlePolicies(self.c,self.power.client).read(record['userId'],require_fresh=True)
        value=self.power.client.admit(record['userId'],intent['id'])
        if (not isinstance(value,dict) or type(value.get('hour_number')) is not int
                or value!=dict(intent,admitted=True) or value.get('admitted') is not True):
            raise BillingUnavailable('billing_admission_invalid')
        current,operation=self._record(record['userId'])
        require(current['operation']==record['operation'] and reserved(current)==intent)

    def _disk(self,record,operation,*,detached):
        expected=documents_disk_id(record,self.configuration)
        status,value=self.power.observer._get(expected+DISK_API)
        if status!=200:return None
        require(isinstance(value,dict) and same_resource(value.get('id'),expected)
                and value.get('location')==self.power.observer.target.location)
        properties=value.get('properties') or {};tags=value.get('tags') or {}
        require(tags.get('product')=='EditorLM' and tags.get('ownerId')==record['userId']
                and tags.get('workspaceId')==record['workspaceId']
                and not value.get('managedByExtended') and type(properties.get('maxShares',1)) is int
                and properties.get('maxShares',1)==1
                and type(properties.get('diskSizeGB')) is int
                and properties['diskSizeGB']==operation['originalCompute']['diskGiB'])
        unique=identifier(properties.get('uniqueId'))
        if 'diskId' in record:require(unique==record['diskUniqueId'])
        else:require(tags.get('billingInstanceId')==operation['binding']['instanceId'])
        if operation['diskUniqueId'] is not None:require(unique==operation['diskUniqueId'])
        if detached:require(not value.get('managedBy') and properties.get('diskState')=='Unattached')
        if properties.get('provisioningState')!='Succeeded':return None
        return value

    def _anonymous(self,operation,*,retry_at_us=None):
        intent=operation['slot']['intent'];now=self.power.meter.clock()
        status,vm=self.power.observer._get(self.power.observer.target.scope+'/providers/Microsoft.Compute/virtualMachines/'+intent['vmName']+VM_API)
        if status!=200:return None
        proof=observe_standby(self.configuration,intent,vm,now_us=now,claim=operation['slot']['claim'],
            retry_at_us=operation.get('retryAtUs') if retry_at_us is None else retry_at_us)
        require(proof['azureVmId']==operation['binding']['azureVmId'])
        return proof

    def _attached(self,record,operation):
        # Reuse the ordinary billing observer with a read-only proposed binding.
        # Both physical IDs are already pinned, so observation cannot capture or
        # save a different VM/disk while the canonical record remains unchanged.
        binding=operation['binding'];proposed=deepcopy(record)
        compute=dict(operation['originalCompute'],vmName=binding['vmName'],warmBinding=binding,
            azureVmId=binding['azureVmId'],azureDiskUniqueId=operation['diskUniqueId'])
        proposed.update(billingCompute=compute,vmName=binding['vmName'])
        proof=dict(target='dedicated-test',account_id=record['userId'],workspace_id=record['workspaceId'],
            instance_id=compute['instanceId'],resource=compute['resource'],disk_gib=compute['diskGiB'],
            power='unknown',operation_terminal=False,infrastructure_terminal=False)
        result=self.power.observer._observe(proposed,compute,proof)
        return result['power']=='running' and result['infrastructure_terminal'] is True

    def advance_ready(self,user):
        """Consume already-complete phases without another scheduler interval."""
        return self.advance(user,continue_ready=True)

    def retry_unattached(self,user,operation_id):
        """Operator-only recovery after review; never called by entry polling.

        The controller must be quiesced before the operator invokes this method.
        No Azure mutation occurs here, and only one pre-attachment retry is allowed.
        """
        if not self.runtime.assignment_lock.acquire(blocking=False):return {'action':'wait'}
        try:
            require(getattr(self.c,'_started',None) is False and not self.c.jobs)
            record,operation=self._record(user);now=self.power.meter.clock()
            require(operation['id']==operation_id and operation['phase']=='disk-ready'
                    and operation['attachRequest'] is None and operation['guestReceipt'] is None
                    and 'retryAtUs' not in operation and type(now) is int
                    and now>operation['slot']['claim']['claimedAtUs']+TIMEOUT_US)
            canonical=self.power.observer.target.scope+'/providers/Microsoft.Compute/virtualMachines/'+record['billingCompute']['vmName']+VM_API
            require(self.power.observer._get(canonical)[0]==404)
            require(self._disk(record,operation,detached=True) is not None)
            require(self._anonymous(operation,retry_at_us=now) is not None)
            self._admit(record)
            current,latest=self._record(user)
            require(latest==operation and {k:v for k,v in current.items() if k!='billingIdlePolicy'}
                    =={k:v for k,v in record.items() if k!='billingIdlePolicy'})
            from workspace_warm_pool_assignment import save_retry
            current['operation']=dict(operation,retryAtUs=now)
            save_retry(self.c,current,operation)
            return {'action':'retry-prepared','retryAtUs':now}
        finally:self.runtime.assignment_lock.release()

    def advance(self,user,*,continue_ready=False):
        if not self.runtime.assignment_lock.acquire(blocking=False):return {'action':'wait'}
        try:
            try:
                # Six forward transitions cover the fixed journal. Each step
                # retains its independent identity/funding checks and persists
                # a submission before calling Azure. Unchanged/unknown phases
                # return immediately; this is not a provider polling loop.
                for _ in range(6 if continue_ready else 1):
                    _,before=self._record(user)
                    result=self._advance(user)
                    if not continue_ready or result.get('action')!='wait':break
                    with self.c.lock:after=(self.c.read(user) or {}).get('operation')
                    if (not isinstance(after,dict) or after.get('kind')!='billing-warm'
                            or after.get('id')!=before['id'] or after.get('phase')==before['phase']):break
            except BillingDenied:result={'action':'denied'}
            except BillingUnavailable:result={'action':'wait'}
            except (BillingStateError,ValueError):result={'action':'failed','reason':'warm-assignment-unconfirmed'}
            report=getattr(self.runtime,'assignment_result',None)
            if report is not None:report(user,result)
            return result
        finally:self.runtime.assignment_lock.release()

    def _advance(self,user):
        record,operation=self._record(user)
        now=self.power.meter.clock();claimed=operation.get('retryAtUs',operation['slot']['claim']['claimedAtUs'])
        require(type(now) is int and now>=claimed)
        if now-claimed>TIMEOUT_US:return {'action':'failed','reason':'warm-assignment-unconfirmed'}
        phase=operation['phase']
        if phase=='prepared':
            # All canonical resources were absent before selection; check again
            # just before a disk-only deployment. Retained storage is GET-only.
            canonical=self.power.observer.target.scope+'/providers/Microsoft.Compute/virtualMachines/'+record['billingCompute']['vmName']+VM_API
            require(self.power.observer._get(canonical)[0]==404)
            self.power._fresh_resources(record)
            proof=self._anonymous(operation)
            if proof is None:return {'action':'wait'}
            status,_=self.power.observer._get(operation['diskRequest']['path'])
            require(status==404)
            self._admit(record)
            self._change(record,operation,'disk-submitted')
            request=operation['diskRequest']
            try:self.c.azure.call(request['method'],request['path'],request['body'])
            except Exception:pass  # Persisted submission owns reconciliation.
            return {'action':'wait'}
        if phase=='disk-submitted':
            status,deployment=self.power.observer._get(operation['diskRequest']['path'])
            if status!=200:return {'action':'wait'}
            require(isinstance(deployment,dict) and same_resource(deployment.get('id'),operation['diskRequest']['path'].split('?')[0]))
            state=(deployment.get('properties') or {}).get('provisioningState')
            if state in ('Failed','Canceled'):return {'action':'failed','reason':'warm-assignment-unconfirmed'}
            if state!='Succeeded':return {'action':'wait'}
            disk=self._disk(record,operation,detached=True)
            if disk is None:return {'action':'wait'}
            self._change(record,operation,'disk-ready',diskUniqueId=disk['properties']['uniqueId'])
            return {'action':'wait'}
        if phase=='disk-ready':
            if self._disk(record,operation,detached=True) is None:return {'action':'wait'}
            proof=self._anonymous(operation)
            if proof is None:return {'action':'wait'}
            self._admit(record)
            binding={k:operation['slot']['claim'][k] for k in ('userId','workspaceId','instanceId','cycleId')}
            request=claim_request(self.configuration,operation['slot']['intent'],proof,binding,
                now_us=self.power.meter.clock(),claim=operation['slot']['claim'],retry_at_us=operation.get('retryAtUs'))
            self._change(record,operation,'attach-submitted',attachRequest=request)
            try:
                self.c.azure.attach_warm_disk(self.configuration,operation['slot']['intent'],proof,binding,
                    now_us=self.power.meter.clock(),request_id=operation['id'],claim=operation['slot']['claim'],retry_at_us=operation.get('retryAtUs'))
            except Exception:pass
            return {'action':'wait'}
        if phase=='attach-submitted':
            # An unchanged anonymous VM is pending, never evidence to repeat PATCH.
            status,vm=self.power.observer._get(operation['attachRequest']['path'].split('?')[0]+VM_API)
            if status!=200:return {'action':'wait'}
            require(isinstance(vm,dict) and (vm.get('properties') or {}).get('vmId')==operation['binding']['azureVmId'])
            tags=vm.get('tags') or {}
            if 'ownerId' not in tags:
                from workspace_warm_pool_contract import slot_tags
                require(tags==slot_tags(operation['slot']['intent']))
                require((vm.get('properties') or {}).get('storageProfile',{}).get('dataDisks')==[])
                return {'action':'wait'}
            if not self._attached(record,operation):return {'action':'wait'}
            self._change(record,operation,'attached')
            return {'action':'wait'}
        if phase=='attached':
            if not self._attached(record,operation):return {'action':'wait'}
            self._admit(record)
            if not self._attached(record,operation):return {'action':'wait'}
            output=self.c.azure.command(operation['binding']['vmName'],guest_script(self.configuration,record,operation))
            receipt=guest_receipt(output,operation)
            if not self._attached(record,operation):return {'action':'wait'}
            self._change(record,operation,'guest-ready',guestReceipt=receipt)
            return {'action':'wait'}
        require(phase=='guest-ready')
        if not self._attached(record,operation):return {'action':'wait'}
        self._admit(record)
        record['operation']=None
        self.c.save_billing_warm(record,operation,complete=True)
        return self.power.tick(user)
