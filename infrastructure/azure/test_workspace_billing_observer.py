from copy import deepcopy
import tempfile
import unittest
from unittest.mock import Mock

from test_workspace_billing import Store, USER, WORKSPACE, INSTANCE, CONTROLLER, Accounts
from test_workspace_registration import Registry, OWNER
from workspace_billing import MachineBilling, BillingStateError, HOUR_US
from workspace_registration import MachineRegistration
from workspace_billing_observer import MachineObserver, new_compute_intent, VM_API, DISK_API, DEPLOYMENT_API
from workspace_control import Azure, Fault
from workspace_target import target


class AzureEvidence:
    def __init__(self, configuration):
        self.scope=target(configuration).scope
        self.responses={}
        self.calls=[]
        self.unavailable=False

    def call(self, method, path):
        assert method=='GET' and path.startswith(self.scope+'/providers/')
        self.calls.append(path)
        if self.unavailable: raise RuntimeError('synthetic outage')
        status,value=self.responses.get(path,(404,None))
        return status,{},deepcopy(value)

    def start_billing_vm(self, name, request_id):
        from uuid import UUID
        assert str(UUID(request_id))==request_id
        self.last_client_request_id=request_id
        return self.call('POST',self.scope+'/providers/Microsoft.Compute/virtualMachines/'+name+'/start?api-version=2024-03-01',None)

    def read_start_activity(self, name, request_id, since_us, until_us):
        return None


class ObservationTests(unittest.TestCase):
    def setUp(self):
        self.folder=self.enterContext(tempfile.TemporaryDirectory())
        self.store=Store(self.folder)
        self.store.configuration.update(templateId=WORKSPACE,billingMachineSizes={'standard':'Standard_D2as_v5'})
        self.store.azure=AzureEvidence(self.store.configuration)
        self.workspace={'id':WORKSPACE,'owner_id':CONTROLLER,'template_id':WORKSPACE,
                        'name':'integration-workspace','deleted':False,
                        'latest_build':{'id':INSTANCE,'workspace_id':WORKSPACE,'job':{'status':'succeeded'}}}
        self.store.coder=Mock()
        self.store.coder.call.side_effect=lambda method,path:deepcopy(self.workspace)
        record={'userId':USER,'workspaceId':WORKSPACE,'coderOwnerId':CONTROLLER,'vmName':'editorlm-ws-'+WORKSPACE[:8]}
        self.store.save(record)
        self.registry=Registry()
        self.compute=new_compute_intent(record,self.registry.offer,self.store.configuration)
        self.record_compute(self.compute)
        self.root=self.store.azure.scope+'/providers/'
        self.vm_id=self.root+'Microsoft.Compute/virtualMachines/'+record['vmName']
        self.deployment_id=self.root+'Microsoft.Resources/deployments/'+self.compute['deploymentName']
        self.disk_id=self.root+'Microsoft.Compute/disks/'+record['vmName']+'-data'
        tags={'product':'EditorLM','ownerId':USER,'workspaceId':WORKSPACE,'billingInstanceId':self.compute['instanceId']}
        self.vm={'id':self.vm_id,'location':'israelcentral','tags':deepcopy(tags),'properties':{
            'vmId':INSTANCE,'provisioningState':'Succeeded','hardwareProfile':{'vmSize':'Standard_D2as_v5'},
            'storageProfile':{'dataDisks':[{'lun':0,'deleteOption':'Detach','managedDisk':{'id':self.disk_id}}]},
            'instanceView':{'statuses':[{'code':'PowerState/running'}]}}}
        self.disk={'id':self.disk_id,'location':'israelcentral','managedBy':self.vm_id,'tags':deepcopy(tags),
                   'properties':{'diskSizeGB':16,'uniqueId':USER,'provisioningState':'Succeeded'}}
        self.deployment={'id':self.deployment_id,'properties':{'provisioningState':'Succeeded'}}
        self.observer=MachineObserver(self.store)
        self.accounts=Accounts()
        self.now=1_000_000
        self.meter=MachineBilling(self.store,self.accounts,self.observer,clock=lambda:self.now)
        self.registration=MachineRegistration(self.store,self.registry,self.observer)

    def record_compute(self, compute):
        record=self.store.read(USER); record['billingCompute']=deepcopy(compute)
        self.store.save_billing_fields(record,{'billingCompute'})

    def observe(self):
        return self.observer(self.store.read(USER))

    def publish_vm(self):
        self.store.azure.responses[self.vm_id+VM_API]=(200,self.vm)
        self.store.azure.responses[self.disk_id+DISK_API]=(200,self.disk)
        self.store.azure.responses[self.deployment_id+DEPLOYMENT_API]=(200,self.deployment)

    def reserve(self):
        self.assertEqual(self.registration.register(USER,OWNER)['action'],'bound')
        self.assertEqual(self.meter.authorize_start(USER)['action'],'start')

    def test_fresh_absence_reservation_capture_measurement_and_verified_stop(self):
        proof=self.observe()
        self.assertEqual((proof['power'],proof['operation_terminal']),('absent',True))
        self.reserve()
        stale=self.store.read(USER)
        self.publish_vm()
        self.assertEqual(self.meter.tick(USER)['action'],'continue')
        self.assertEqual(self.store.read(USER)['billingCompute']['azureVmId'],INSTANCE)
        self.store.save(stale)
        self.assertEqual(self.store.read(USER)['billingCompute']['azureVmId'],INSTANCE)
        self.now+=HOUR_US//4
        self.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/deallocated'}]
        self.assertEqual(self.meter.tick(USER)['action'],'closed')
        self.assertEqual(self.accounts.finish_calls[-1][2:],(HOUR_US//4,False))
        self.assertTrue(all(path.startswith(self.store.azure.scope+'/providers/') for path in self.store.azure.calls))
        self.store.coder.call.assert_called_with('GET','/workspaces/'+WORKSPACE)

    def test_existing_tagged_machine_cannot_be_adopted_without_registered_reserved_creation(self):
        self.publish_vm()
        self.assertEqual(self.observe()['power'],'unknown')
        self.assertIsNone(self.store.read(USER)['billingCompute']['azureVmId'])
        self.assertEqual(self.registration.register(USER,OWNER)['action'],'wait')
        self.assertEqual(self.accounts.reserve_calls,[])

    def test_replaced_actual_vm_id_is_rejected_even_with_identical_tags_and_resource_name(self):
        self.reserve(); self.publish_vm(); self.observe()
        self.vm['properties']['vmId']=USER
        with self.assertRaises(BillingStateError): self.observe()
        self.assertEqual(self.store.read(USER)['billingCompute']['azureVmId'],INSTANCE)

    def test_fresh_disk_identity_is_pinned_before_the_retention_record_exists(self):
        self.reserve(); self.publish_vm(); self.observe()
        self.assertEqual(self.store.read(USER)['billingCompute']['azureDiskUniqueId'],USER)
        self.disk['properties']['uniqueId']=WORKSPACE
        with self.assertRaises(BillingStateError): self.observe()
        self.assertEqual(self.accounts.finish_calls,[])

    def test_foreign_target_owner_instance_size_and_attachment_never_reach_meter(self):
        self.reserve(); self.publish_vm()
        changes=[('id',self.vm_id.replace('rg-editorlm-test-ilc','foreign')),
                 ('location','westus'),('identity',{'type':'SystemAssigned'}),
                 ('tags',self.vm['tags']|{'ownerId':WORKSPACE}),
                 ('tags',self.vm['tags']|{'workspaceId':USER}),
                 ('tags',self.vm['tags']|{'billingInstanceId':INSTANCE})]
        for key,value in changes:
            old=deepcopy(self.vm.get(key)); self.vm[key]=value
            with self.subTest(key=key,value=value), self.assertRaises(BillingStateError): self.observe()
            if old is None: self.vm.pop(key)
            else: self.vm[key]=old
        self.vm['properties']['hardwareProfile']['vmSize']='Standard_D4as_v5'
        with self.assertRaises(BillingStateError): self.observe()
        self.vm['properties']['hardwareProfile']['vmSize']='Standard_D2as_v5'
        self.disk['managedBy']=self.vm_id+'-foreign'
        with self.assertRaises(BillingStateError): self.observe()
        self.assertEqual(self.accounts.finish_calls,[])

    def test_retained_disk_unique_identity_and_size_are_checked(self):
        self.reserve(); self.publish_vm()
        record=self.store.read(USER); record.update(diskId=self.disk_id,diskUniqueId=USER); self.store.save(record)
        self.assertEqual(self.observe()['power'],'running')
        for key,value in [('uniqueId',WORKSPACE),('diskSizeGB',32),('diskSizeGB',True)]:
            old=self.disk['properties'][key]; self.disk['properties'][key]=value
            with self.assertRaises(BillingStateError): self.observe()
            self.disk['properties'][key]=old

    def test_uncertain_provider_response_preserves_hold_and_cannot_confirm_deallocation(self):
        self.reserve(); self.publish_vm(); self.meter.tick(USER)
        self.store.azure.unavailable=True
        self.now+=HOUR_US*3
        result=self.meter.tick(USER)
        self.assertEqual(result,{'action':'verify','allow_new_work':False})
        state=self.store.read(USER)['billing']
        self.assertTrue(state['drain'])
        self.assertEqual(state['outages'][0]['deadline'],1_000_000+HOUR_US*3)
        self.assertEqual(self.accounts.finish_calls,[])
        self.assertIsNotNone(state['current'])

    def test_inflight_deployment_local_operation_or_coder_build_cannot_release_failed_start(self):
        self.reserve()
        self.store.azure.responses[self.deployment_id+DEPLOYMENT_API]=(200,{
            'id':self.deployment_id,'properties':{'provisioningState':'Running'}})
        self.assertEqual(self.meter.tick(USER,failed_start=True)['action'],'verify')
        self.store.azure.responses.clear()
        record=self.store.read(USER); record['operation']={'kind':'create'}; self.store.save(record)
        self.assertFalse(self.observe()['operation_terminal'])
        record['operation']=None; self.store.save(record)
        self.workspace['latest_build']['job']['status']='running'
        self.assertFalse(self.observe()['operation_terminal'])
        self.assertEqual(self.accounts.finish_calls,[])

    def test_replacement_absence_requires_terminal_previous_deployment(self):
        self.reserve()
        record=self.store.read(USER)
        compute=new_compute_intent(record,self.registry.offer,self.store.configuration)
        self.record_compute(compute)
        self.assertFalse(self.observe()['operation_terminal'])
        self.store.azure.responses[self.deployment_id+DEPLOYMENT_API]=(200,self.deployment)
        proof=self.observe()
        self.assertTrue(proof['previous_instance_absent'])
        self.assertEqual(proof['previous_instance_id'],self.compute['instanceId'])

    def test_billed_machine_absence_does_not_prove_paid_stop(self):
        self.reserve(); self.publish_vm(); self.meter.tick(USER)
        self.store.azure.responses[self.vm_id+VM_API]=(404,None)
        self.assertEqual(self.meter.tick(USER)['action'],'verify')
        self.assertEqual(self.accounts.finish_calls,[])

    def test_coder_identity_template_and_build_binding_are_independent_gates(self):
        for key,value in [('owner_id',USER),('template_id',USER),('id',USER),('deleted',True),('name','my-workspace')]:
            old=self.workspace[key]; self.workspace[key]=value
            with self.assertRaises(BillingStateError): self.observe()
            self.workspace[key]=old
        self.workspace['latest_build']['workspace_id']=USER
        with self.assertRaises(BillingStateError): self.observe()
        self.assertEqual(self.store.azure.calls,[])

    def test_malformed_resource_metadata_is_rejected_without_pinning_or_settlement(self):
        self.reserve(); self.publish_vm()
        for target,key in ((self.vm,'id'),(self.disk,'managedBy'),
                           (self.vm['properties'],'instanceView'),
                           (self.vm['properties']['storageProfile']['dataDisks'][0],'managedDisk')):
            old=deepcopy(target[key]); target[key]=None
            with self.assertRaises(BillingStateError): self.observe()
            target[key]=old
        self.assertIsNone(self.store.read(USER)['billingCompute']['azureVmId'])
        self.assertEqual(self.accounts.finish_calls,[])

    def test_old_deployment_outage_cannot_leave_partial_absence_proof_authorized(self):
        self.reserve()
        self.record_compute(new_compute_intent(self.store.read(USER),self.registry.offer,self.store.configuration))
        self.store.azure.responses[self.deployment_id+DEPLOYMENT_API]=(503,None)
        proof=self.observe()
        self.assertEqual((proof['power'],proof['operation_terminal']),('unknown',False))
        self.assertNotIn('previous_instance_absent',proof)

    def test_sku_configuration_has_no_fallback_and_cannot_point_to_old_azure(self):
        for sizes in ({},{'standard':'Standard_D2as_v5','large':'Standard_D2as_v5'},{'standard':'../../vm'}):
            self.store.configuration['billingMachineSizes']=sizes
            with self.assertRaises(BillingStateError): MachineObserver(self.store)
        self.store.configuration['billingMachineSizes']={'standard':'Standard_D2as_v5'}
        self.store.azure.scope=target({'deploymentTarget':'production'}).scope
        with self.assertRaises(BillingStateError): MachineObserver(self.store)
        self.store.configuration['deploymentTarget']='production'
        with self.assertRaises(BillingStateError): new_compute_intent(self.store.read(USER),self.registry.offer,self.store.configuration)

    def test_real_azure_transport_refuses_other_target_before_identity_token_request(self):
        azure=Azure({'deploymentTarget':'dedicated-test'})
        azure.http.session.close(); azure.http=Mock()
        for path in (target().scope+'/providers/Microsoft.Compute/x',azure.scope+'/../other',azure.scope+'/%2e%2e/other'):
            with self.assertRaises(Fault): azure.call('GET',path)
        azure.http.call.assert_not_called()
        azure.http.call.side_effect=[(200,{}, {'access_token':'fixture'}),(404,{},None)]
        self.assertEqual(azure.vm('editorlm-ws-'+WORKSPACE[:8])[0],404)
        self.assertEqual(azure.http.call.call_args.args[1],'https://management.azure.com'+self.vm_id+VM_API)


if __name__=='__main__': unittest.main()
