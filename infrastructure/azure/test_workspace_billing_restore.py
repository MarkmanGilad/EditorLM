import base64
from copy import deepcopy
import json
import unittest

import test_workspace_billing_power as power_tests
import test_workspace_billing_observer as observation_tests
from test_workspace_billing import USER, INSTANCE, CONTROLLER, HOUR_US
from test_workspace_registration import OWNER
from workspace_billing import BillingStateError
from workspace_control import Control, Fault
from workspace import template


class RestoreTests(unittest.TestCase):
    record_compute=observation_tests.ObservationTests.record_compute
    restart=power_tests.PowerTests.restart
    launch=power_tests.PowerTests.launch

    def publish_vm(self):
        self.disk['managedBy']=self.vm_id
        self.disk['properties']['diskState']='Attached'
        observation_tests.ObservationTests.publish_vm(self)

    def setUp(self):
        power_tests.PowerTests.setUp(self)
        self.assertEqual(self.launch()['action'],'continue')
        self.now+=HOUR_US//4
        self.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/deallocated'}]
        self.assertEqual(self.power.tick(USER)['action'],'closed')
        record=self.store.read(USER)
        record.update(diskContract=1,diskId=self.disk_id,diskUniqueId=USER,filesystemUuid=INSTANCE,
                      generation=1,lifecycle='archived',bootstrapped=False,vmName=None)
        self.store.save(record)
        self.store.azure.responses[self.vm_id+observation_tests.VM_API]=(404,None)
        self.disk['managedBy']=None
        self.disk['properties']['diskState']='Unattached'
        self.previous=deepcopy(self.compute)
        self.calls.clear()
        self.initial_holds=len(self.accounts.reserve_calls)
        def recreated():
            self.compute=self.store.read(USER)['billingCompute']
            self.vm['tags']['billingInstanceId']=self.compute['instanceId']
            self.vm['properties']['vmId']=CONTROLLER
            self.deployment_id=self.root+'Microsoft.Resources/deployments/'+self.compute['deploymentName']
            self.deployment={'id':self.deployment_id,'properties':{'provisioningState':'Succeeded'}}
        self.before_send=recreated

    def test_restore_references_retained_disk_without_recreating_it_and_stays_unbootstrapped(self):
        self.assertEqual(self.launch()['action'],'continue')
        self.assertEqual(len(self.calls),1)
        method,path,body=self.calls[0]
        self.assertEqual(method,'PUT')
        resources={item['type']:item for item in body['properties']['template']['resources']}
        self.assertNotIn('Microsoft.Compute/disks',resources)
        vm=resources['Microsoft.Compute/virtualMachines']
        self.assertEqual(vm['properties']['storageProfile']['dataDisks'][0]['managedDisk']['id'],self.disk_id)
        self.assertEqual(vm['properties']['storageProfile']['dataDisks'][0]['deleteOption'],'Detach')
        script=base64.b64decode(vm['properties']['osProfile']['customData']).decode()
        self.assertIn(INSTANCE,script)
        self.assertIn('blkid -s UUID',script)
        self.assertNotIn('home.sh',script)
        self.assertNotIn('mkfs',script)
        self.assertNotIn('enable --now',script)
        record=self.store.read(USER)
        self.assertEqual(record['generation'],2)
        self.assertEqual(record['lifecycle'],'restoring')
        self.assertFalse(record['bootstrapped'])
        self.assertEqual(record['status'],'pending')
        self.assertEqual(record['billingComputeHistory'][0]['instanceId'],self.previous['instanceId'])
        self.assertEqual(record['billingCompute']['azureVmId'],CONTROLLER)
        self.assertEqual(record['billingCompute']['azureDiskUniqueId'],USER)
        self.assertNotEqual(record['billingCompute']['instanceId'],self.previous['instanceId'])
        self.assertEqual(len(self.accounts.reserve_calls),self.initial_holds+1)
        self.assertEqual(record['billingHistory'][0]['phase'],'closed')
        self.assertNotIn(OWNER,(self.store.root/(USER+'.json')).read_text())

    def test_lower_quota_restores_the_same_larger_disk_with_exact_observation_and_binding(self):
        self.registry.offer['disk_gib']=8
        self.assertEqual(self.launch()['action'],'continue')
        record=self.store.read(USER)
        self.assertEqual(record['billingCompute']['diskGiB'],16)
        retained=record['billingRegistration']['current']['retained_disk']
        self.assertEqual(retained,dict(disk_id=self.disk_id,disk_unique_id=USER,disk_gib=16))
        self.assertEqual(len(self.calls),1)
        resources=self.calls[0][2]['properties']['template']['resources']
        self.assertFalse(any(r['type']=='Microsoft.Compute/disks' for r in resources))
        self.assertEqual(self.accounts.disk_calls[0]['instance_id'],self.previous['instanceId'])
        self.assertEqual(self.accounts.disk_calls[-1]['instance_id'],record['billingCompute']['instanceId'])
        self.assertEqual(self.accounts.disk_calls[-1]['binding_revision'],record['billingRegistration']['current']['revision'])

    def test_lost_disk_evidence_does_not_replace_the_archived_instance_or_send_azure_requests(self):
        self.registry.offer['disk_gib']=8
        before=self.store.read(USER)
        self.accounts.disk_unavailable=True
        self.assertEqual(self.launch(),{'action':'wait'})
        self.assertEqual(self.store.read(USER),before)
        self.assertEqual(self.calls,[])
        self.accounts.disk_unavailable=False
        self.assertEqual(self.launch()['action'],'continue')

    def test_stale_ready_status_cannot_open_editor_before_restoration_is_finished(self):
        stale=self.store.read(USER)
        self.launch()
        stale.update(status='ready',bootstrapped=True,lifecycle='active')
        with self.assertRaises(Fault): self.store.save(stale)
        self.assertEqual(self.store.read(USER)['generation'],2)
        self.assertFalse(self.store.read(USER)['bootstrapped'])
        record=self.store.read(USER); record['status']='ready'
        self.assertFalse(Control.ready(self.store,record))
        record['bootstrapped']=True
        self.assertFalse(Control.ready(self.store,record))
        record.update(bootstrapped=False,lifecycle='active')
        self.assertFalse(Control.ready(self.store,record))

    def test_crash_after_restore_intent_reuses_generation_and_instance_before_registration(self):
        save=self.store.save_billing_restore
        def crash(record,expected):
            save(record,expected)
            raise RuntimeError('synthetic termination')
        self.store.save_billing_restore=crash
        with self.assertRaises(RuntimeError): self.launch()
        pending=self.store.read(USER)
        self.assertEqual(pending['generation'],2)
        self.assertEqual(self.calls,[])
        self.store.save_billing_restore=save
        self.restart()
        self.assertEqual(self.launch()['action'],'continue')
        record=self.store.read(USER)
        self.assertEqual(record['generation'],2)
        self.assertEqual(record['billingCompute']['instanceId'],pending['billingCompute']['instanceId'])
        self.assertEqual(len(record['billingComputeHistory']),1)
        self.assertEqual(len(self.calls),1)

    def test_lost_restore_response_does_not_repeat_deployment_or_allocate_another_generation(self):
        self.lost=True
        self.assertEqual(self.launch()['action'],'reconcile')
        record=self.store.read(USER)
        self.restart()
        self.assertEqual(self.power.tick(USER)['action'],'continue')
        current=self.store.read(USER)
        self.assertEqual(current['generation'],record['generation'])
        self.assertEqual(current['billingCompute']['instanceId'],record['billingCompute']['instanceId'])
        self.assertEqual(len(self.calls),1)

    def test_attached_shared_wrong_owner_or_replaced_disk_cannot_start_restore(self):
        for obj,key,value in ((self.disk,'managedBy',self.vm_id),
                              (self.disk,'managedByExtended',[self.vm_id]),
                              (self.disk['properties'],'diskState','Attached'),
                              (self.disk['properties'],'uniqueId',CONTROLLER),
                              (self.disk['tags'],'ownerId',CONTROLLER)):
            previous=deepcopy(obj.get(key)); obj[key]=value
            with self.assertRaises(BillingStateError): self.launch()
            if previous is None: obj.pop(key,None)
            else: obj[key]=previous
        self.assertEqual(self.calls,[])
        self.assertEqual(len(self.accounts.reserve_calls),self.initial_holds)
        self.assertEqual(self.store.read(USER)['generation'],1)

    def test_mutated_retention_record_cannot_adopt_a_replacement_even_if_provider_matches_it(self):
        record=self.store.read(USER); record['diskUniqueId']=CONTROLLER; self.store.save(record)
        self.disk['properties']['uniqueId']=CONTROLLER
        with self.assertRaises(BillingStateError): self.launch()
        self.assertEqual(self.calls,[])

    def test_disk_growth_waits_for_current_policy_before_restore(self):
        from workspace_billing import BillingUnavailable
        from unittest.mock import Mock
        self.accounts.storage_policy=Mock(side_effect=BillingUnavailable)
        self.registry.offer['disk_gib']=32
        self.assertEqual(self.launch(),{'action':'wait'})
        self.assertEqual(self.calls,[])
        self.assertEqual(self.store.read(USER)['generation'],1)
        self.assertEqual(self.store.read(USER)['operation']['phase'],'bound')

    def test_pending_billing_or_registration_prevents_a_new_incarnation(self):
        record=self.store.read(USER)
        billing=deepcopy(record['billing'])
        record['billing']['phase']='stopped'; record['billing']['stopped_at']=self.now
        self.store.save_billing_fields(record,{'billing','billingHistory'})
        self.assertEqual(self.launch(),{'action':'wait'})
        self.assertEqual(self.store.read(USER)['generation'],1)
        record['billing']=billing; self.store.save_billing_fields(record,{'billing','billingHistory'})
        self.registry.deny=True
        self.assertEqual(self.launch(),{'action':'denied'})
        self.assertEqual(self.calls,[])

    def test_stale_restore_write_cannot_advance_generation_twice(self):
        self.assertEqual(self.launch()['action'],'continue')
        record=self.store.read(USER)
        with self.assertRaises(Fault): self.store.save_billing_restore(record,self.previous)
        self.assertEqual(self.store.read(USER)['generation'],2)

    def test_restore_writer_cannot_admit_editor_before_activation(self):
        save=self.store.save_billing_restore
        archived=self.store.read(USER)
        for field,value in (('bootstrapped',True),('bootstrapped',0),
                            ('status','ready'),('lifecycle','active')):
            def premature(record,expected):
                changed=deepcopy(record); changed[field]=value
                save(changed,expected)
            self.store.save_billing_restore=premature
            try:
                with self.subTest(field=field,value=value), self.assertRaises(Fault):
                    self.launch()
                self.assertEqual(self.store.read(USER),archived)
                self.assertEqual(self.calls,[])
                self.assertEqual(len(self.accounts.reserve_calls),self.initial_holds)
            finally:
                self.store.save_billing_restore=save
        # A rejected readiness bypass must not corrupt the legitimate retry.
        self.assertEqual(self.launch()['action'],'continue')
        self.assertEqual(self.store.read(USER)['generation'],2)
        self.assertIs(self.store.read(USER)['bootstrapped'],False)

    def test_ordinary_writer_cannot_change_or_remove_captured_generation(self):
        record=self.store.read(USER)
        self.assertEqual(record['generation'],1)
        for generation in (None,True,0,2,'1'):
            changed=deepcopy(record); changed['generation']=generation
            with self.subTest(generation=generation), self.assertRaises(Fault):
                self.store.save(changed)
        self.assertEqual(self.store.read(USER)['generation'],1)

    def test_old_vm_or_incomplete_previous_deployment_prevents_replacement(self):
        self.store.azure.responses[self.vm_id+observation_tests.VM_API]=(200,self.vm)
        self.disk['managedBy']=self.vm_id
        self.disk['properties']['diskState']='Attached'
        self.assertEqual(self.launch(),{'action':'wait'})
        self.store.azure.responses[self.vm_id+observation_tests.VM_API]=(404,None)
        self.disk['managedBy']=None; self.disk['properties']['diskState']='Unattached'
        self.deployment['properties']['provisioningState']='Running'
        self.assertEqual(self.launch(),{'action':'wait'})
        self.assertEqual(self.calls,[])

    def test_restore_template_rejects_partial_binding_or_command_injection(self):
        for values in ({'existing_disk':self.disk_id},{'filesystem_uuid':INSTANCE},
                       {'existing_disk':self.disk_id,'filesystem_uuid':"x'; touch /tmp/x"},
                       {'existing_disk':self.disk_id+'/../other','filesystem_uuid':INSTANCE}):
            with self.assertRaises(ValueError): template(**values)
        rendered=template(existing_disk=self.disk_id,filesystem_uuid=INSTANCE)
        self.assertNotIn('Empty',json.dumps(rendered))


if __name__=='__main__': unittest.main()
