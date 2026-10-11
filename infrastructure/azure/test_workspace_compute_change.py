from copy import deepcopy
from types import MethodType
import unittest
from unittest.mock import Mock

import test_workspace_disk_growth as disk_tests
from test_workspace_billing import USER, INSTANCE, CONTROLLER
from test_workspace_registration import OWNER
from workspace_billing import BillingDenied, BillingStateError
from workspace_compute_change import ComputeChange, RETRY_DELAY_US, VM_UPDATE_API
from workspace_control import Azure, Control, Fault
from workspace_target import target


class ComputeChangeTests(unittest.TestCase):
    record_compute=disk_tests.DiskGrowthTests.record_compute
    publish_vm=disk_tests.DiskGrowthTests.publish_vm
    restart=disk_tests.DiskGrowthTests.restart
    launch=disk_tests.DiskGrowthTests.launch

    def setUp(self):
        disk_tests.DiskGrowthTests.setUp(self)
        self.store.save_billing_compute_change=MethodType(Control.save_billing_compute_change,self.store)
        self.store.configuration['billingMachineSizes']['large']='Standard_D4as_v5'
        self.registry.offer.update(resource='large',disk_gib=16)
        self.quota=16
        self.resize_calls=[];self.resize_status=202;self.resize_apply=True;self.resize_lost=False
        self.on_resize=lambda:None
        def grow(disk,size,request):
            saved=self.store.read(USER)
            self.assertEqual(saved['operation']['disk']['phase'],'submitted')
            self.assertEqual(saved['operation']['receipt']['disk_gib'],size)
            self.assertEqual(saved['billingCompute']['diskGiB'],16)
            self.assertEqual(saved['billing']['phase'],'closed')
            self.patch_calls.append((disk,size,request));self.on_patch()
            if self.expand:self.disk['properties']['diskSizeGB']=size
            if self.patch_lost:raise RuntimeError('synthetic lost expansion reply')
            return self.patch_status,{},{}
        self.store.azure.grow_billing_disk=grow
        def resize(name,size,request):
            saved=self.store.read(USER)
            self.assertEqual(saved['operation']['vm']['phase'],'submitted')
            self.assertEqual(saved['billingCompute']['resource'],'standard')
            self.assertEqual(saved['billingRegistration']['current']['resource'],'standard')
            self.assertEqual(saved['billing']['phase'],'closed')
            self.assertEqual(saved['operation']['receipt']['resource'],'large')
            self.resize_calls.append((name,size,request));self.on_resize()
            if self.resize_apply:self.vm['properties']['hardwareProfile']['vmSize']=size
            if self.resize_lost:raise RuntimeError('synthetic lost resize reply')
            return self.resize_status,{},{}
        self.store.azure.resize_billing_vm=resize
        self.restart()

    def test_new_tier_is_physically_verified_before_the_next_hour_is_reserved(self):
        previous=deepcopy(self.store.read(USER))
        self.assertEqual(self.launch()['action'],'continue')
        final=self.store.read(USER)
        self.assertEqual(final['billingCompute']['resource'],'large')
        self.assertEqual(final['billingCompute']['vmSize'],'Standard_D4as_v5')
        for key in ('instanceId','azureVmId','azureDiskUniqueId','diskGiB'):
            self.assertEqual(final['billingCompute'][key],previous['billingCompute'][key])
        self.assertEqual(final['generation'],previous['generation'])
        self.assertEqual(final['billing']['current']['intent']['resource'],'large')
        self.assertEqual(len(self.resize_calls),1);self.assertEqual(self.patch_calls,[])
        self.assertEqual(final['billingComputeChangeLast']['vm']['phase'],'applied')
        self.assertNotIn(OWNER,(self.store.root/(USER+'.json')).read_text())

    def test_combined_purchase_expands_the_same_disk_before_resizing_and_keeps_filesystem_gate(self):
        self.registry.offer['disk_gib']=48;self.quota=48
        self.assertEqual(self.launch()['action'],'continue')
        final=self.store.read(USER)
        self.assertEqual(final['billingCompute']['diskGiB'],48)
        self.assertEqual(len(self.patch_calls),1);self.assertEqual(len(self.resize_calls),1)
        self.assertNotEqual(self.patch_calls[0][2],self.resize_calls[0][2])
        self.assertEqual(final['billingDiskGrowth']['targetGiB'],48)
        self.assertIsNone(final['billingDiskGrowth']['receipt'])
        self.assertFalse(final['bootstrapped'])
        self.assertEqual(final['billingRegistration']['current']['disk_gib'],48)

    def test_lost_vm_reply_is_recovered_after_restart_without_resend_or_new_hold(self):
        self.resize_lost=True
        self.assertEqual(self.launch(),{'action':'reconcile'})
        count=len(self.accounts.reserve_calls)
        self.restart()
        self.assertEqual(self.power.tick(USER),{'action':'configured'})
        self.assertEqual(len(self.resize_calls),1)
        self.assertEqual(len(self.accounts.reserve_calls),count)
        self.assertEqual(self.launch()['action'],'continue')
        self.assertEqual(len(self.resize_calls),1)

    def test_lost_disk_reply_can_observe_but_background_does_not_authorize_the_vm_step(self):
        self.registry.offer['disk_gib']=48;self.quota=48;self.patch_lost=True
        self.assertEqual(self.launch(),{'action':'reconcile'})
        self.restart()
        self.assertEqual(self.power.tick(USER),{'action':'wait'})
        self.assertEqual(self.resize_calls,[])
        self.assertEqual(self.store.read(USER)['operation']['disk']['phase'],'applied')
        self.registry.deny=True
        self.assertEqual(self.launch(),{'action':'denied'})
        self.assertEqual(self.resize_calls,[])
        self.registry.deny=False
        self.assertEqual(self.launch()['action'],'continue')
        self.assertEqual(len(self.patch_calls),1);self.assertEqual(len(self.resize_calls),1)

    def test_uncertain_vm_outcome_never_repeats_or_starts_old_tier(self):
        self.resize_apply=False;self.resize_lost=True
        self.launch();reserved=len(self.accounts.reserve_calls)
        self.restart()
        self.assertEqual(self.launch(),{'action':'reconcile'})
        self.assertEqual(self.power.tick(USER),{'action':'reconcile'})
        self.assertEqual(len(self.resize_calls),1)
        self.assertEqual(len(self.accounts.reserve_calls),reserved)
        self.assertEqual(self.calls,[])

    def test_definite_rejection_requires_owner_delay_and_current_rights(self):
        self.resize_apply=False;self.resize_status=403
        self.assertEqual(self.launch(),{'action':'reconcile'})
        first=deepcopy(self.store.read(USER)['operation']['vm'])
        self.now+=RETRY_DELAY_US
        self.assertEqual(self.power.tick(USER),{'action':'wait'})
        self.policy_error=BillingDenied
        self.assertEqual(self.launch(),{'action':'denied'})
        self.assertEqual(len(self.resize_calls),1)
        self.policy_error=None;self.resize_apply=True;self.resize_status=202
        self.assertEqual(self.launch()['action'],'continue')
        last=self.store.read(USER)['billingComputeChangeLast']['vm']
        self.assertNotEqual(last['requestId'],first['requestId'])
        self.assertEqual(last['attempts'],[{k:first[k] for k in ('requestId','responseCode','attemptAtUs')}])

    def test_stale_writers_and_forged_completion_cannot_bypass_physical_proof(self):
        stale=self.store.read(USER);self.resize_apply=False
        self.launch();pending=self.store.read(USER)
        self.store.save(stale)
        self.assertEqual(self.store.read(USER),pending)
        stale['billingCompute']['resource']='large'
        with self.assertRaises(Fault):self.store.save_billing_fields(stale,{'billingCompute'})
        proposed=deepcopy(pending);proposed['operation']['vm']['phase']='applied'
        with self.assertRaises(Fault):self.store.save_billing_compute_change(proposed,pending['operation'])
        self.assertEqual(self.store.read(USER),pending)

    def test_replaced_vm_or_disk_cannot_complete_the_pinned_operation(self):
        self.resize_apply=False;self.launch()
        for obj,key,value in ((self.vm['properties'],'vmId',CONTROLLER),(self.disk['properties'],'uniqueId',INSTANCE),
                              (self.vm['properties']['hardwareProfile'],'vmSize','Standard_D8as_v5')):
            original=obj[key];obj[key]=value
            with self.assertRaises(BillingStateError):self.power.tick(USER)
            obj[key]=original
        self.assertEqual(len(self.resize_calls),1);self.assertEqual(self.calls,[])

    def test_presave_failure_does_not_send_and_postsave_failure_never_blindly_retries(self):
        save=self.store.save_billing_compute_change
        def before(record,expected,**kw):
            if (record.get('operation') or {}).get('vm',{}).get('phase')=='submitted':raise OSError('synthetic before save')
            return save(record,expected,**kw)
        self.store.save_billing_compute_change=before
        with self.assertRaises(OSError):self.launch()
        self.assertEqual(self.resize_calls,[])
        def after(record,expected,**kw):
            result=save(record,expected,**kw)
            if (record.get('operation') or {}).get('vm',{}).get('phase')=='submitted':raise OSError('synthetic after save')
            return result
        self.store.save_billing_compute_change=after
        with self.assertRaises(OSError):self.launch()
        self.store.save_billing_compute_change=save;self.restart()
        self.assertEqual(self.launch(),{'action':'reconcile'})
        self.assertEqual(self.resize_calls,[])

    def test_provider_adapter_changes_only_hardware_profile_in_dedicated_scope(self):
        azure=Azure.__new__(Azure);azure.target=target({'deploymentTarget':'dedicated-test'})
        azure.scope=azure.target.scope;azure._management_request=Mock(return_value=(202,{},{}))
        name=self.store.read(USER)['vmName']
        self.assertEqual(azure.resize_billing_vm(name,'Standard_D4as_v5',INSTANCE),(202,{},{}))
        azure._management_request.assert_called_once_with('PATCH',azure.scope+'/providers/Microsoft.Compute/virtualMachines/'+name+VM_UPDATE_API,
            {'properties':{'hardwareProfile':{'vmSize':'Standard_D4as_v5'}}},request_id=INSTANCE)
        for bad in ('../other','Standard_D4as_v5\n',''):
            with self.assertRaises(Fault):azure.resize_billing_vm(name,bad,INSTANCE)

    def test_reduced_quota_retains_original_disk_and_publishes_its_evidence_before_bind(self):
        self.registry.offer['disk_gib']=8;self.quota=8
        self.assertEqual(self.launch()['action'],'continue')
        final=self.store.read(USER)
        self.assertEqual(final['billingCompute']['diskGiB'],16)
        self.assertEqual(final['billingRegistration']['current']['retained_disk']['disk_gib'],16)
        self.assertTrue(self.accounts.disk_calls)
        self.assertEqual(self.patch_calls,[])

    def test_plan_change_during_disk_expansion_prevents_the_vm_step(self):
        self.registry.offer['disk_gib']=48;self.quota=48
        self.on_patch=lambda:self.registry.offer.update(resource='standard')
        self.assertEqual(self.launch(),{'action':'denied'})
        self.assertEqual(len(self.patch_calls),1);self.assertEqual(self.resize_calls,[])
        self.assertEqual(self.store.read(USER)['operation']['disk']['phase'],'applied')
        self.assertEqual(self.calls,[])

    def test_applied_disk_cannot_revert_before_dispatching_vm(self):
        self.registry.offer['disk_gib']=48;self.quota=48;self.patch_lost=True
        self.launch();self.assertEqual(self.power.tick(USER),{'action':'wait'})
        self.disk['properties']['diskSizeGB']=16
        with self.assertRaises(BillingStateError):self.launch()
        self.assertEqual(self.resize_calls,[])

    def test_running_vm_never_receives_a_tier_patch(self):
        self.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/running'}]
        self.assertIsNone(ComputeChange(self.power).prepare(USER,OWNER))
        self.assertEqual(self.resize_calls,[]);self.assertEqual(self.patch_calls,[])

    def test_storage_status_reports_combined_pending_change_without_claiming_completion(self):
        from workspace_storage_status import project
        self.registry.offer['disk_gib']=48;self.quota=48;self.expand=False
        self.launch()
        result=project(self.store.read(USER),self.registry.offer,USER,CONTROLLER,self.store.configuration)
        self.assertEqual(result['state'],'expanding');self.assertEqual(result['expansionGiB'],48)
        self.assertEqual(len(self.patch_calls),1);self.assertEqual(self.resize_calls,[])


if __name__=='__main__':unittest.main()
