"""A claimed compute name never changes the canonical personal disk identity."""
from copy import deepcopy
import unittest

import test_workspace_billing_observer as physical
from test_workspace_billing import USER, WORKSPACE, INSTANCE, CONTROLLER
from test_workspace_warm_pool_contract import SLOT
from workspace_billing import BillingStateError
from workspace_billing_observer import VM_API, DISK_API
from workspace_resource_cost_observer import ResourceCostObserver
from workspace_target import target
from workspace_warm_pool_contract import slot_intent
from workspace_warm_pool_binding import from_claim, checked_binding, machine_name, documents_disk_id


def claim_fixture(f):
    config=f.store.configuration
    config.update(sshPublicKey='ssh-ed25519 '+'a'*44,
        warmPool=dict(enabled=True,poolId=CONTROLLER,targetReady=1,maximumUnclaimed=1,
            slotTtlSeconds=600,expiresAtUs=2_000_000_000,resource='standard',allowedUsers=[USER]))
    selected=target(config)
    config['imageVersionId']=selected.scope+'/providers/Microsoft.Compute/galleries/'+selected.gallery+'/images/editorlmWorkspace/versions/1.0.0'
    intent=slot_intent(config,SLOT,100)
    record=f.store.read(USER)
    slot=dict(intent=intent,phase='claimed',observation=dict(slotId=SLOT,azureVmId=INSTANCE,
        etag='"current"',observedAtUs=101,guestReceiptSha256='a'*64),claim=dict(userId=USER,
        workspaceId=WORKSPACE,instanceId=record['billingCompute']['instanceId'],
        cycleId=record['billing']['cycle_id'],claimedAtUs=102))
    return slot


def assign_fixture(f, slot):
    record=f.store.read(USER)
    value=from_claim(f.store.configuration,slot,record)
    record['billingCompute'].update(vmName=value['vmName'],warmBinding=value)
    record['vmName']=value['vmName']
    # Seed an already assigned fixture; ordinary writers intentionally cannot
    # change the VM name after a real journal handoff.
    f.store._write_record(record)
    f.vm_id=f.root+'Microsoft.Compute/virtualMachines/'+value['vmName']
    f.vm['id']=f.vm_id; f.disk['managedBy']=f.vm_id
    f.publish_vm()
    return value


class WarmBindingTests(unittest.TestCase):
    def setUp(self):
        self.f=physical.ObservationTests(methodName='runTest')
        self.f.setUp();self.addCleanup(self.f.doCleanups)
        self.f.reserve()
        self.slot=claim_fixture(self.f)

    def test_warm_vm_is_metered_only_after_exact_admission_and_personal_disk_verification(self):
        value=assign_fixture(self.f,self.slot)
        self.assertEqual(self.f.meter.tick(USER)['action'],'continue')
        record=self.f.store.read(USER)
        self.assertEqual(record['billingCompute']['azureVmId'],INSTANCE)
        self.assertEqual(machine_name(record,self.f.store.configuration),value['vmName'])
        self.assertEqual(documents_disk_id(record,self.f.store.configuration),self.f.disk_id)
        self.assertNotIn(value['vmName']+'-data',self.f.disk_id)
        self.assertEqual(len(self.f.accounts.reserve_calls),1)

    def test_first_capture_cannot_adopt_another_physical_vm_even_with_matching_tags(self):
        assign_fixture(self.f,self.slot)
        self.f.vm['properties']['vmId']=USER
        with self.assertRaises(BillingStateError):self.f.observe()
        self.assertIsNone(self.f.store.read(USER)['billingCompute']['azureVmId'])

    def test_foreign_name_without_a_complete_matching_claim_never_reaches_provider(self):
        value=assign_fixture(self.f,self.slot)
        good=deepcopy(self.f.store.read(USER))
        for key,changed in [('accountId',WORKSPACE),('workspaceId',USER),('instanceId',USER),
                            ('controllerId',USER),('azureVmId',True),('schemaVersion',True),
                            ('claimedAtUs',True),('imageVersionId','https://untrusted/image'),
                            ('catalogReceiptSha256','unknown')]:
            with self.subTest(key=key):
                record=deepcopy(good);record['billingCompute']['warmBinding'][key]=changed
                self.f.store.save_billing_fields(record,{'billingCompute'})
                self.f.store.azure.calls.clear()
                with self.assertRaises(BillingStateError):self.f.observe()
                self.assertEqual(self.f.store.azure.calls,[])
        record=deepcopy(good);record['billingCompute'].pop('warmBinding')
        self.f.store.save_billing_fields(record,{'billingCompute'})
        with self.assertRaises(BillingStateError):self.f.observe()

    def test_consumed_binding_survives_policy_expiry_and_later_billing_cycles(self):
        assign_fixture(self.f,self.slot)
        record=self.f.store.read(USER);record['billing']['cycle_id']=USER
        config=deepcopy(self.f.store.configuration);config.pop('warmPool')
        record['billingCompute'].update(resource='larger',vmSize='Standard_D4as_v5')
        self.assertEqual(checked_binding(record,config)['cycleId'],self.slot['claim']['cycleId'])
        self.assertEqual(machine_name(record,config),'editorlm-ws-'+SLOT[:8])
        self.assertEqual(documents_disk_id(record,config),self.f.disk_id)

    def test_claim_factory_rejects_wrong_funding_binding_stale_readiness_and_wrong_machine_class(self):
        record=self.f.store.read(USER)
        for part,key,value in [('claim','cycleId',USER),('claim','instanceId',USER),
                               ('claim','workspaceId',USER),('claim','claimedAtUs',40_000_000),
                               ('observation','guestReceiptSha256','missing'),('observation','azureVmId',True)]:
            slot=deepcopy(self.slot);slot[part][key]=value
            with self.subTest(part=part,key=key),self.assertRaises((BillingStateError,ValueError)):
                from_claim(self.f.store.configuration,slot,record)
        record=deepcopy(record);record['billingCompute']['resource']='larger'
        with self.assertRaises(BillingStateError):from_claim(self.f.store.configuration,self.slot,record)

    def test_closure_inventory_keeps_warm_compute_and_original_personal_disk_together(self):
        from workspace_closure_inventory import ClosureInventoryObserver, NIC_API
        binding=assign_fixture(self.f,self.slot);self.f.meter.tick(USER)
        f=self.f;name=binding['vmName']
        os_id=f.root+'Microsoft.Compute/disks/'+name+'-os'
        nic_id=f.root+'Microsoft.Network/networkInterfaces/'+name+'-nic'
        f.vm['etag']='vm';f.disk['etag']='data'
        f.vm['properties']['storageProfile']['osDisk']=dict(deleteOption='Delete',managedDisk=dict(id=os_id))
        f.vm['properties']['networkProfile']=dict(networkInterfaces=[dict(id=nic_id,properties=dict(deleteOption='Delete'))])
        os_disk=dict(id=os_id,location='israelcentral',managedBy=f.vm_id,etag='os',
            properties=dict(provisioningState='Succeeded',diskSizeGB=64,uniqueId=INSTANCE))
        nic=dict(id=nic_id,location='israelcentral',etag='nic',tags=dict(product='EditorLM'),
            properties=dict(provisioningState='Succeeded',resourceGuid=CONTROLLER,virtualMachine=dict(id=f.vm_id),
                ipConfigurations=[dict(properties=dict(subnet=dict(id=f.root+'Microsoft.Network/virtualNetworks/editorlm-vnet/subnets/workspaces')))]))
        f.store.azure.responses[os_id+DISK_API]=(200,os_disk)
        f.store.azure.responses[nic_id+NIC_API]=(200,nic)
        def collection(continuation):
            self.assertIsNone(continuation)
            return 200,{},dict(value=[dict(id=v['id'],name=v['id'].rsplit('/',1)[1],
                type=v['id'].split('/providers/')[1].rsplit('/',1)[0],location=v['location'],tags=v.get('tags',{}))
                for v in (f.vm,f.disk,os_disk,nic)])
        f.store.azure.list_billing_resources=collection
        result=ClosureInventoryObserver(f.store,f.observer).collect(USER)
        actual={v['kind']:v['id'] for v in result['resources']}
        self.assertEqual(actual,dict(workspace=WORKSPACE,vm=f.vm_id,documents_disk=f.disk_id,os_disk=os_id,network=nic_id))
        self.assertNotIn(f.root+'Microsoft.Compute/disks/'+name+'-data'+DISK_API,f.store.azure.calls)

    def test_cost_sampling_uses_the_warm_os_disk_and_original_personal_disk(self):
        binding=assign_fixture(self.f,self.slot);self.f.meter.tick(USER)
        os_id=self.f.root+'Microsoft.Compute/disks/'+binding['vmName']+'-os'
        os_disk=dict(id=os_id,location='israelcentral',managedBy=self.f.vm_id,
            sku=dict(name='Synthetic_OS'),tags=dict(product='EditorLM'),
            properties=dict(uniqueId=CONTROLLER,diskSizeGB=64,provisioningState='Succeeded'))
        self.f.store.azure.responses[os_id+DISK_API]=(200,os_disk)
        self.f.vm['properties']['storageProfile']['osDisk']={'managedDisk':{'id':os_id}}
        self.f.disk['sku']={'name':'Synthetic_Data'}
        result=ResourceCostObserver(self.f.store).collect(USER)
        self.assertEqual([r['state'] for r in result['resources']],['present']*3)
        self.assertEqual([r['physical_id'] for r in result['resources']],[INSTANCE,CONTROLLER,USER])
        self.assertIn(self.f.disk_id+DISK_API,self.f.store.azure.calls)
        wrong=self.f.root+'Microsoft.Compute/disks/'+binding['vmName']+'-data'+DISK_API
        self.assertNotIn(wrong,self.f.store.azure.calls)


if __name__=='__main__':unittest.main()
