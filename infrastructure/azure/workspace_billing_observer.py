"""Read-only Azure/Coder evidence for a fresh, credit-managed compute intent.

The provisioning owner persists the intent before registering or reserving it.
An incarnation UUID is known before Azure creates a VM, so the first hour can
be held before deployment. Its tag and subsequently pinned Azure vmId identify
the same incarnation. This module never creates, starts, stops or adopts a VM.
"""
from copy import deepcopy
import re
from uuid import uuid4

from workspace_billing import MachineBilling, BillingStateError, BillingUnavailable, identifier
from workspace_registration import infrastructure, registered_binding, registration_state
from workspace_target import target
from workspace_warm_pool_binding import machine_name, documents_disk_id, checked_binding

COMPUTE_FIELDS={'schemaVersion','instanceId','vmName','resource','vmSize','diskGiB','azureVmId','azureDiskUniqueId','deploymentName'}
VM_API='?api-version=2024-03-01&$expand=instanceView'
DISK_API='?api-version=2024-03-02'
DEPLOYMENT_API='?api-version=2022-09-01'


def require(condition):
    if not condition:
        raise BillingStateError('billing_machine_evidence_invalid')


def same_resource(actual, expected):
    return isinstance(actual,str) and actual.casefold()==expected.casefold()


def machine_sizes(configuration):
    require(isinstance(configuration,dict) and configuration.get('deploymentTarget')=='dedicated-test')
    sizes=configuration.get('billingMachineSizes')
    require(isinstance(sizes,dict) and 1<=len(sizes)<=16)
    for resource,sku in sizes.items():
        require(isinstance(resource,str) and re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,79}',resource)
                and isinstance(sku,str) and re.fullmatch(r'Standard_[A-Za-z0-9_]{2,60}',sku))
    require(len(set(sizes.values()))==len(sizes))
    return deepcopy(sizes)


def new_compute_intent(record, offer, configuration):
    """Build only; caller must durably save before any provisioning RPC.

    Replacing a prior intent additionally requires settled billing and verified
    absence through the lifecycle coordinator. This helper grants no permission.
    """
    sizes=machine_sizes(configuration)
    identifier(record.get('userId')); identifier(record.get('workspaceId'))
    require(isinstance(offer,dict) and infrastructure(offer) and offer.get('account_id')==record['userId']
            and offer['resource'] in sizes)
    incarnation=str(uuid4())
    return {'schemaVersion':1,'instanceId':incarnation,'vmName':'editorlm-ws-'+record['workspaceId'][:8],
            'resource':offer['resource'],'vmSize':sizes[offer['resource']],'diskGiB':offer['disk_gib'],
            'azureVmId':None,'azureDiskUniqueId':None,'deploymentName':'editorlm-billing-'+incarnation.replace('-','')}


class MachineObserver:
    def __init__(self, control):
        self.c=control
        self.sizes=machine_sizes(control.configuration)
        self.target=target(control.configuration)
        require(getattr(control.azure,'scope',None)==self.target.scope)
        self.controller=identifier(control.configuration.get('billingControllerId'))

    def _get(self, path):
        try:
            status,_,value=self.c.azure.call('GET',path)
        except Exception:
            raise BillingUnavailable('billing_observation_unavailable') from None
        if type(status) is not int or status not in (200,404):
            raise BillingUnavailable('billing_observation_unavailable')
        return status,value

    def _coder(self, record):
        owner=identifier(record.get('coderOwnerId'))
        template_id=identifier(self.c.configuration.get('templateId'))
        try:
            workspace=self.c.coder.call('GET','/workspaces/'+record['workspaceId'])
        except Exception:
            raise BillingUnavailable('billing_observation_unavailable') from None
        require(isinstance(workspace,dict) and workspace.get('id')==record['workspaceId']
                and workspace.get('owner_id')==owner and workspace.get('template_id')==template_id
                and workspace.get('name')=='integration-workspace' and workspace.get('deleted') is False)
        build=workspace.get('latest_build')
        require(isinstance(build,dict) and build.get('workspace_id')==record['workspaceId'])
        identifier(build.get('id'))
        job=build.get('job')
        require(isinstance(job,dict))
        return job.get('status') in ('succeeded','failed','canceled')

    def retained_binding(self, record):
        require(type(record.get('diskContract')) is int and record['diskContract']==1)
        identifier(record.get('diskUniqueId')); identifier(record.get('filesystemUuid'))
        expected=self.target.scope+'/providers/Microsoft.Compute/disks/editorlm-ws-'+identifier(record.get('workspaceId'))[:8]+'-data'
        require(record.get('diskId')==expected)
        compute=record.get('billingCompute')
        require(isinstance(compute,dict))
        pinned=compute.get('azureDiskUniqueId')
        if pinned is None:
            history=record.get('billingComputeHistory')
            require(isinstance(history,list) and bool(history) and isinstance(history[-1],dict))
            pinned=history[-1].get('azureDiskUniqueId')
        require(pinned==record['diskUniqueId'])
        return expected

    def retained_disk(self, record, *, detached):
        disk_id=self.retained_binding(record)
        status,disk=self._get(disk_id+DISK_API)
        if status!=200: raise BillingUnavailable('billing_retained_disk_unavailable')
        require(isinstance(disk,dict) and same_resource(disk.get('id'),disk_id)
                and disk.get('location')==self.target.location)
        tags=disk.get('tags'); properties=disk.get('properties')
        require(isinstance(tags,dict) and tags.get('product')=='EditorLM'
                and tags.get('ownerId')==record['userId'] and tags.get('workspaceId')==record['workspaceId']
                and isinstance(properties,dict) and properties.get('uniqueId')==record['diskUniqueId']
                and not disk.get('managedByExtended') and type(properties.get('maxShares',1)) is int
                and properties.get('maxShares',1)==1
                and type(properties.get('diskSizeGB')) is int and properties['diskSizeGB']>0)
        if detached:
            require(not disk.get('managedBy') and not disk.get('managedByExtended') and properties.get('diskState')=='Unattached')
        if properties.get('provisioningState')!='Succeeded':
            raise BillingUnavailable('billing_retained_disk_unavailable')
        return disk

    def __call__(self, supplied_record):
        with self.c.lock:
            record=self.c.read(identifier(supplied_record.get('userId')))
            require(isinstance(record,dict) and record.get('userId')==supplied_record['userId']
                    and record.get('workspaceId')==supplied_record.get('workspaceId'))
            identifier(record.get('workspaceId'))
            compute=record.get('billingCompute')
            require(isinstance(compute,dict) and set(compute) in (COMPUTE_FIELDS, COMPUTE_FIELDS | {'warmBinding'})
                    and type(compute['schemaVersion']) is int and compute['schemaVersion']==1)
            instance=identifier(compute['instanceId'])
            require(compute['vmName']==machine_name(record,self.c.configuration)
                    and (record.get('vmName')==compute['vmName']
                         or record.get('vmName') is None and record.get('lifecycle')=='archived' and record.get('bootstrapped') is False)
                    and compute['deploymentName']=='editorlm-billing-'+instance.replace('-','')
                    and isinstance(compute['resource'],str) and compute['resource'] in self.sizes
                    and compute['vmSize']==self.sizes[compute['resource']]
                    and type(compute['diskGiB']) is int and 1<=compute['diskGiB']<=2147483647)
            if compute['azureVmId'] is not None:
                identifier(compute['azureVmId'])
                require(isinstance(compute['azureDiskUniqueId'],str) and 1<=len(compute['azureDiskUniqueId'])<=128)
            else:
                require(compute['azureDiskUniqueId'] is None)
            proof={'target':'dedicated-test','account_id':record['userId'],'workspace_id':record['workspaceId'],
                   'instance_id':instance,'resource':compute['resource'],'disk_gib':compute['diskGiB'],
                   'power':'unknown','operation_terminal':False,'infrastructure_terminal':False}
            try:
                return self._observe(record,compute,proof)
            except BillingUnavailable:
                # Unknown evidence preserves holds; it never proves a stop.
                return dict(proof,power='unknown',operation_terminal=False,infrastructure_terminal=False)

    def _observe(self, record, compute, proof):
        from workspace_disk_growth import allowed_capacities
        capacities=allowed_capacities(record,self.controller)
        sizes={compute['vmSize']}
        changing=(record.get('operation') or {}).get('kind')=='billing-compute-change'
        if changing:
            from workspace_compute_change import physical_options
            capacities,sizes=physical_options(record,self.c.configuration)
        coder_terminal=self._coder(record)
        root=self.target.scope+'/providers/'
        vm_id=root+'Microsoft.Compute/virtualMachines/'+compute['vmName']
        deployment_id=root+'Microsoft.Resources/deployments/'+compute['deploymentName']
        deployment_status,deployment=self._get(deployment_id+DEPLOYMENT_API)
        deployment_terminal=False
        proof['deployment_state']=None
        if deployment_status==200:
            require(isinstance(deployment,dict) and same_resource(deployment.get('id'),deployment_id)
                    and isinstance(deployment.get('properties'),dict))
            state=deployment['properties'].get('provisioningState')
            if state in ('Succeeded','Failed','Canceled'):
                proof['deployment_state']=state
                deployment_terminal=True
        vm_status,vm=self._get(vm_id+VM_API)
        local_terminal=record.get('operation') is None
        if vm_status==404:
            # No Azure VM ever observed + no deployment exists is the only
            # initial absence proof. Missing deployment history on a previously
            # observed VM cannot establish that a pending operation is done.
            terminal=(deployment_terminal or deployment_status==404 and compute['azureVmId'] is None)
            proof.update(power='absent',infrastructure_terminal=terminal and coder_terminal,
                         operation_terminal=terminal and coder_terminal and local_terminal)
            previous=registration_state(record,self.controller)['current']
            if proof['operation_terminal'] and previous and previous['instance_id']!=compute['instanceId']:
                previous_instance=identifier(previous['instance_id'])
                prior_id=root+'Microsoft.Resources/deployments/editorlm-billing-'+previous_instance.replace('-','')
                prior_status,prior=self._get(prior_id+DEPLOYMENT_API)
                if (prior_status==200 and isinstance(prior,dict) and same_resource(prior.get('id'),prior_id)
                        and isinstance(prior.get('properties'),dict)
                        and prior['properties'].get('provisioningState') in ('Succeeded','Failed','Canceled')):
                    proof.update(previous_instance_id=previous_instance,previous_instance_absent=True)
                else:
                    proof['operation_terminal']=False
                    proof['infrastructure_terminal']=False
            if (proof['operation_terminal'] or proof['infrastructure_terminal']
                    and (record.get('operation') or {}).get('kind')=='billing-disk-grow') and record.get('diskContract')==1:
                retained=self.retained_disk(record,detached=True)
                require(retained['properties']['diskSizeGB'] in capacities)
                proof['physical_disk']={'disk_id':record['diskId'],'disk_unique_id':record['diskUniqueId'],
                    'disk_gib':retained['properties']['diskSizeGB']}
            return proof
        require(isinstance(vm,dict) and same_resource(vm.get('id'),vm_id)
                and vm.get('location')==self.target.location and not vm.get('identity'))
        tags=vm.get('tags')
        require(isinstance(tags,dict) and tags.get('product')=='EditorLM' and tags.get('ownerId')==record['userId']
                and tags.get('workspaceId')==record['workspaceId'] and tags.get('billingInstanceId')==compute['instanceId'])
        properties=vm.get('properties')
        require(isinstance(properties,dict) and isinstance(properties.get('hardwareProfile'),dict)
                and properties['hardwareProfile'].get('vmSize') in sizes)
        actual=identifier(properties.get('vmId'))
        warm=checked_binding(record,self.c.configuration)
        if warm is not None: require(actual==warm['azureVmId'])
        if compute['azureVmId'] is not None: require(actual==compute['azureVmId'])
        storage=properties.get('storageProfile')
        require(isinstance(storage,dict))
        disks=storage.get('dataDisks')
        require(isinstance(disks,list) and len(disks)==1 and isinstance(disks[0],dict)
                and type(disks[0].get('lun')) is int and disks[0]['lun']==0 and disks[0].get('deleteOption')=='Detach')
        expected_disk=documents_disk_id(record,self.c.configuration)
        require(isinstance(expected_disk,str) and re.fullmatch(re.escape(root)+r'Microsoft.Compute/disks/[A-Za-z0-9_-]{1,80}',expected_disk)
                and isinstance(disks[0].get('managedDisk'),dict)
                and same_resource(disks[0]['managedDisk'].get('id'),expected_disk))
        status,disk=self._get(expected_disk+DISK_API)
        if status!=200: raise BillingUnavailable('billing_observation_unavailable')
        require(isinstance(disk,dict) and same_resource(disk.get('id'),expected_disk)
                and disk.get('location')==self.target.location and same_resource(disk.get('managedBy'),vm_id))
        disk_properties=disk.get('properties'); disk_tags=disk.get('tags')
        require(isinstance(disk_properties,dict) and type(disk_properties.get('diskSizeGB')) is int
                and disk_properties['diskSizeGB'] in capacities
                and not disk.get('managedByExtended') and type(disk_properties.get('maxShares',1)) is int
                and disk_properties.get('maxShares',1)==1
                and isinstance(disk_properties.get('uniqueId'),str) and 1<=len(disk_properties['uniqueId'])<=128
                and isinstance(disk_tags,dict) and disk_tags.get('ownerId')==record['userId']
                and disk_tags.get('workspaceId')==record['workspaceId'] and disk_tags.get('product')=='EditorLM')
        if 'diskId' in record:
            require(isinstance(record.get('diskUniqueId'),str) and bool(record['diskUniqueId'])
                    and disk_properties.get('uniqueId')==record['diskUniqueId'])
        if compute['azureDiskUniqueId'] is not None:
            require(disk_properties['uniqueId']==compute['azureDiskUniqueId'])
        require(isinstance(properties.get('instanceView'),dict))
        states=properties['instanceView'].get('statuses')
        require(isinstance(states,list) and all(isinstance(item,dict) for item in states))
        powers=[item.get('code') for item in states if isinstance(item.get('code'),str) and item['code'].startswith('PowerState/')]
        if len(powers)!=1: return proof
        power={'PowerState/running':'running','PowerState/deallocated':'deallocated'}.get(powers[0],'unknown')
        terminal=(deployment_terminal and coder_terminal
                  and properties.get('provisioningState')=='Succeeded' and disk_properties.get('provisioningState')=='Succeeded')
        if compute['azureVmId'] is None:
            # First capture is restricted to the exact admitted, held creation.
            # A tagged existing VM alone cannot become a billable incarnation.
            registration=registered_binding(record,proof,self.controller)
            billing=record.get('billing') or {}
            held=billing.get('current') or {}
            intent=held.get('intent') or {}
            if (registration is None or billing.get('phase')!='starting' or not held.get('receipt')
                    or intent.get('instance_id')!=compute['instanceId']):
                return proof
            require(all(intent.get(key)==proof[key] for key in ('account_id','workspace_id','instance_id','resource')))
            MachineBilling._receipt(intent,held['receipt'],'reserved')
            compute['azureVmId']=actual
            compute['azureDiskUniqueId']=disk_properties['uniqueId']
            self.c.save_billing_fields(record,{'billingCompute'})
        if terminal and power=='deallocated':
            from workspace_software_cleanup_wake import stopped_cleanup
            local_terminal=local_terminal or stopped_cleanup(record)
        proof.update(power=power,infrastructure_terminal=terminal,operation_terminal=terminal and local_terminal)
        if terminal and power in {'running','deallocated'}:
            proof['physical_disk']={'disk_id':expected_disk,'disk_unique_id':disk_properties['uniqueId'],
                'disk_gib':disk_properties['diskSizeGB']}
            if changing:
                proof['physical_vm']={'vm_id':actual,'vm_size':properties['hardwareProfile']['vmSize']}
        return proof
