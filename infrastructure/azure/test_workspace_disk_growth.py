from copy import deepcopy
from datetime import datetime,timezone
import unittest
from unittest.mock import Mock
from uuid import uuid4

import test_workspace_billing_power as power_tests
from test_workspace_billing import USER,INSTANCE,CONTROLLER
from test_workspace_registration import OWNER
from workspace_billing import BillingDenied, BillingUnavailable, BillingStateError
from workspace_billing_observer import VM_API
from workspace_control import Azure,Fault
from workspace_disk_growth import DISK_UPDATE_API,MAX_ATTEMPTS,RETRY_DELAY_US
from workspace_target import TARGETS


class DiskGrowthTests(unittest.TestCase):
    record_compute=power_tests.PowerTests.record_compute
    publish_vm=power_tests.PowerTests.publish_vm
    restart=power_tests.PowerTests.restart
    launch=power_tests.PowerTests.launch

    def setUp(self):
        power_tests.PowerTests.setUp(self)
        self.assertEqual(self.launch()['action'],'continue')
        self.now+=100
        self.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/deallocated'}]
        self.assertEqual(self.power.tick(USER)['action'],'closed')
        record=self.store.read(USER)
        record.update(diskContract=1,diskId=self.disk_id,diskUniqueId=USER,filesystemUuid=INSTANCE,
            generation=1,lifecycle='sleeping',bootstrapped=False)
        self.store._write_record(record)
        self.registry.offer['disk_gib']=48
        self.patch_calls=[];self.policy_calls=[];self.patch_lost=False;self.expand=True;self.patch_status=202
        self.policy_error=None;self.quota=48;self.after_policy=lambda:None;self.on_patch=lambda:None
        def policy(controller,user,workspace,instance,revision):
            self.policy_calls.append((controller,user,workspace,instance,revision))
            if self.policy_error:raise self.policy_error()
            current=self.registry.current
            result={k:current[k] for k in ('controller_id','account_id','workspace_id','instance_id','assignment_id')}
            result.update(binding_revision=revision,plan_id=USER,plan_revision=1,quota_gib=self.quota,
                registered_disk_gib=current['disk_gib'],observed_at=datetime.fromtimestamp(self.now/1e6,timezone.utc).isoformat(),
                warnings=dict(revision=1,first_percent=80,final_percent=95))
            self.after_policy()
            return result
        self.accounts.storage_policy=policy
        def grow(disk,size,request):
            saved=self.store.read(USER)
            self.assertEqual(saved['operation']['phase'],'submitted')
            self.assertEqual(saved['operation']['receipt']['disk_gib'],size)
            self.assertEqual(saved['billingCompute']['diskGiB'],16)
            self.assertEqual(saved['billingRegistration']['current']['disk_gib'],16)
            self.assertEqual(saved['billing']['phase'],'closed')
            self.patch_calls.append((disk,size,request));self.on_patch()
            if self.expand:self.disk['properties']['diskSizeGB']=size
            if self.patch_lost:raise TimeoutError('synthetic lost PATCH reply')
            return self.patch_status,{},{}
        self.store.azure.grow_billing_disk=grow
        self.calls.clear();self.holds=len(self.accounts.reserve_calls)

    def test_unchanged_stopped_machine_checks_offer_once_and_rechecks_before_start(self):
        self.registry.offer['disk_gib'] = 16
        initial_offers = self.registry.offers
        observations = []
        observe = self.power.observer._observe

        def record_observation(record, compute, proof):
            observations.append((record.get('operation') or {}).get('phase'))
            return observe(record, compute, proof)

        self.power.observer._observe = record_observation
        self.assertEqual(self.launch()['action'], 'continue')
        self.assertEqual(self.registry.offers - initial_offers, 1)
        self.assertIn('prepared', observations)
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(len(self.accounts.reserve_calls), self.holds + 1)
        self.assertEqual(self.patch_calls, [])

    def test_same_disk_expands_before_start_and_keeps_editor_gated(self):
        previous=self.store.read(USER)
        self.assertEqual(self.launch()['action'],'continue')
        current=self.store.read(USER)
        self.assertEqual(len(self.patch_calls),1);self.assertEqual(len(self.calls),1)
        self.assertEqual(self.calls[0][0],'POST')
        self.assertEqual(current['billingCompute']['diskGiB'],48)
        self.assertEqual(current['billingCompute']['instanceId'],previous['billingCompute']['instanceId'])
        self.assertEqual(current['diskUniqueId'],previous['diskUniqueId'])
        self.assertEqual(current['billingRegistration']['current']['revision'],2)
        self.assertEqual(current['billingDiskGrowth']['targetGiB'],48)
        self.assertIsNone(current['billingDiskGrowth']['receipt']);self.assertFalse(current['bootstrapped'])
        self.assertEqual(len(self.accounts.reserve_calls),self.holds+1)
        self.assertNotIn(OWNER,(self.store.root/(USER+'.json')).read_text())

    def test_lost_patch_reply_recovers_observation_without_sending_again(self):
        self.patch_lost=True
        self.assertEqual(self.launch(),{'action':'reconcile'})
        self.assertEqual(len(self.accounts.reserve_calls),self.holds)
        self.restart()
        self.assertEqual(self.power.tick(USER),{'action':'grown'})
        self.assertEqual(self.launch()['action'],'continue')
        self.assertEqual(len(self.patch_calls),1)

    def test_unproven_or_updating_disk_never_reissues_patch_or_starts(self):
        self.expand=False;self.patch_lost=True
        self.assertEqual(self.launch(),{'action':'reconcile'})
        for _ in range(2):self.assertEqual(self.power.tick(USER),{'action':'reconcile'})
        self.disk['properties'].update(diskSizeGB=48,provisioningState='Updating')
        self.assertEqual(self.power.tick(USER),{'action':'wait'})
        self.disk['properties']['provisioningState']='Succeeded'
        self.assertEqual(self.power.tick(USER),{'action':'grown'})
        self.assertEqual(len(self.patch_calls),1);self.assertEqual(self.calls,[])

    def test_lost_binding_response_replays_signed_intent_before_any_patch(self):
        self.registry.lose=True
        self.assertEqual(self.launch(),{'action':'wait'})
        operation=deepcopy(self.store.read(USER)['operation'])
        self.assertEqual(self.patch_calls,[])
        self.assertEqual(self.power.tick(USER),{'action':'wait'})
        self.restart()
        self.assertEqual(self.launch()['action'],'continue')
        self.assertEqual(self.registry.calls[-1],operation['intent'])
        self.assertEqual(len(self.registry.receipts),2)

    def test_current_policy_denial_or_lower_quota_prevents_patch(self):
        self.policy_error=BillingUnavailable
        self.assertEqual(self.launch(),{'action':'wait'})
        self.policy_error=BillingDenied
        self.assertEqual(self.launch(),{'action':'denied'})
        self.policy_error=None;self.quota=16
        self.assertEqual(self.launch(),{'action':'denied'})
        self.assertEqual(self.patch_calls,[]);self.assertEqual(self.calls,[])
        self.quota=48
        self.assertEqual(self.launch()['action'],'continue')

    def test_changed_physical_identity_or_running_machine_after_policy_prevents_send(self):
        self.after_policy=lambda:self.vm['properties']['instanceView'].update(statuses=[{'code':'PowerState/running'}])
        self.assertEqual(self.launch(),{'action':'wait'});self.assertEqual(self.patch_calls,[])
        self.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/deallocated'}]
        self.after_policy=lambda:self.disk['properties'].update(uniqueId=str(uuid4()))
        with self.assertRaises(BillingStateError):self.launch()
        self.assertEqual(self.patch_calls,[])

    def test_growth_never_happens_for_a_running_machine_or_smaller_offer(self):
        self.registry.offer['disk_gib']=8
        self.assertEqual(self.launch()['action'],'continue')
        self.registry.offer['disk_gib']=48
        self.assertEqual(self.launch()['action'],'continue')
        self.assertEqual(self.patch_calls,[]);self.assertEqual(self.store.read(USER)['billingCompute']['diskGiB'],16)

    def test_durable_write_failure_before_patch_and_after_observed_success_recovers(self):
        save=self.store.save_billing_disk_growth
        def fail(record,expected,**kw):
            if (record.get('operation') or {}).get('phase')=='submitted':raise OSError('synthetic before PATCH')
            return save(record,expected,**kw)
        self.store.save_billing_disk_growth=fail
        with self.assertRaises(OSError):self.launch()
        self.assertEqual(self.patch_calls,[])
        def fail_complete(record,expected,**kw):
            if record.get('operation') is None:raise OSError('synthetic after observation')
            return save(record,expected,**kw)
        self.store.save_billing_disk_growth=fail_complete
        with self.assertRaises(OSError):self.launch()
        self.assertEqual(len(self.patch_calls),1)
        self.store.save_billing_disk_growth=save
        self.assertEqual(self.power.tick(USER),{'action':'grown'})
        self.assertEqual(len(self.patch_calls),1)

    def test_stale_ordinary_and_financial_writers_cannot_clear_growth_fence(self):
        stale=self.store.read(USER);self.expand=False
        self.launch();pending=self.store.read(USER)
        self.store.save(stale)
        self.assertEqual(self.store.read(USER),pending)
        stale['billingCompute']['diskGiB']=99
        with self.assertRaises(Fault):self.store.save_billing_fields(stale,{'billingCompute'})

    def test_wrong_capacity_and_shared_or_foreign_disk_cannot_complete(self):
        self.expand=False;self.launch()
        for obj,key,value in ((self.disk['properties'],'diskSizeGB',49),(self.disk['properties'],'maxShares',2),
                (self.disk,'managedByExtended',[self.vm_id]),(self.disk['tags'],'ownerId',CONTROLLER)):
            old=deepcopy(obj.get(key));obj[key]=value
            with self.assertRaises(BillingStateError):self.power.tick(USER)
            if old is None:obj.pop(key,None)
            else:obj[key]=old
        self.assertEqual(self.calls,[]);self.assertEqual(len(self.patch_calls),1)

    def test_definite_rejection_keeps_receipt_and_does_not_blindly_retry(self):
        self.expand=False;self.patch_status=403
        self.assertEqual(self.launch(),{'action':'reconcile','reason':'disk_growth_rejected'})
        self.assertEqual(self.launch(),{'action':'reconcile','reason':'disk_growth_rejected'})
        self.assertEqual(self.store.read(USER)['operation']['responseCode'],403)
        self.assertEqual(len(self.patch_calls),1);self.assertEqual(self.calls,[])

    def test_owner_retry_after_definite_rejection_preserves_history_and_rechecks_rights(self):
        self.expand=False;self.patch_status=403
        self.launch();first=deepcopy(self.store.read(USER)['operation'])
        self.now+=RETRY_DELAY_US
        self.assertEqual(self.power.tick(USER),{'action':'reconcile','reason':'disk_growth_rejected'})
        self.registry.deny=True
        self.assertEqual(self.launch(),{'action':'denied'});self.assertEqual(len(self.patch_calls),1)
        self.registry.deny=False;self.patch_status=202;self.expand=True
        self.assertEqual(self.launch()['action'],'continue')
        last=self.store.read(USER)['billingDiskGrowthLast']
        self.assertEqual(last['id'],first['id']);self.assertEqual(last['receipt'],first['receipt'])
        self.assertEqual(last['attempts'],[{k:first[k] for k in ('requestId','responseCode','attemptAtUs')}])
        self.assertNotEqual(self.patch_calls[0][2],self.patch_calls[1][2])
        self.assertEqual(len(self.registry.receipts),2)

    def test_unacknowledged_attempt_never_retries_even_after_owner_returns(self):
        self.expand=False;self.patch_lost=True
        self.launch();first=self.store.read(USER)['operation']
        self.now+=10*RETRY_DELAY_US
        self.assertEqual(self.launch(),{'action':'reconcile'})
        self.assertEqual(self.store.read(USER)['operation'],first);self.assertEqual(len(self.patch_calls),1)

    def test_retry_limit_is_durable_and_cannot_be_reset_by_stale_writes(self):
        self.expand=False;self.patch_status=403
        self.launch();stale=self.store.read(USER)
        for _ in range(MAX_ATTEMPTS+2):
            self.now+=RETRY_DELAY_US
            self.launch()
        self.assertEqual(len(self.patch_calls),MAX_ATTEMPTS)
        current=self.store.read(USER)
        self.assertEqual(len(current['operation']['attempts']),MAX_ATTEMPTS-1)
        self.store.save(stale);self.assertEqual(self.store.read(USER),current)
        self.assertEqual(self.launch(),{'action':'reconcile','reason':'disk_growth_attempt_limit'})

    def test_changed_policy_after_retry_authorization_prevents_another_patch(self):
        self.expand=False;self.patch_status=403;self.launch()
        self.now+=RETRY_DELAY_US;self.quota=16
        self.assertEqual(self.launch(),{'action':'denied'})
        self.assertEqual(len(self.patch_calls),1)
        self.assertEqual(self.store.read(USER)['operation']['phase'],'bound')
        self.quota=48;self.patch_status=202;self.expand=True
        self.assertEqual(self.launch()['action'],'continue')
        self.assertEqual(len(self.patch_calls),2)

    def test_cooldown_uses_dispatch_time_after_slow_binding_not_initial_preparation(self):
        self.policy_error=BillingUnavailable
        self.assertEqual(self.launch(),{'action':'wait'})
        self.now+=10*RETRY_DELAY_US;self.policy_error=None;self.expand=False;self.patch_status=403
        self.launch();self.launch()
        self.assertEqual(len(self.patch_calls),1)
        self.now+=RETRY_DELAY_US
        self.launch();self.assertEqual(len(self.patch_calls),2)

    def test_detached_archived_disk_grows_before_same_disk_restore(self):
        record=self.store.read(USER);record.update(lifecycle='archived',vmName=None)
        self.store._write_record(record)
        self.store.azure.responses[self.vm_id+VM_API]=(404,None)
        self.disk['managedBy']=None;self.disk['properties']['diskState']='Unattached'
        def recreated():
            compute=self.store.read(USER)['billingCompute']
            self.vm['tags']['billingInstanceId']=compute['instanceId']
            self.vm['properties']['vmId']=CONTROLLER
            self.disk['managedBy']=self.vm_id;self.disk['properties']['diskState']='Attached'
            self.deployment_id=self.root+'Microsoft.Resources/deployments/'+compute['deploymentName']
            self.deployment={'id':self.deployment_id,'properties':{'provisioningState':'Succeeded'}}
        self.before_send=recreated
        self.assertEqual(self.launch()['action'],'continue')
        self.assertEqual(len(self.patch_calls),1);self.assertEqual(self.calls[0][0],'PUT')
        self.assertFalse(any(r['type']=='Microsoft.Compute/disks' for r in self.calls[0][2]['properties']['template']['resources']))
        current=self.store.read(USER)
        self.assertEqual(current['generation'],2);self.assertEqual(current['billingDiskGrowth']['diskBinding']['diskId'],self.disk_id)
        self.assertIsNone(current['billingDiskGrowth']['request'])

    def test_detached_disk_updating_remains_pending_until_same_disk_is_terminal(self):
        record=self.store.read(USER);record.update(lifecycle='archived',vmName=None)
        self.store._write_record(record)
        self.store.azure.responses[self.vm_id+VM_API]=(404,None)
        self.disk['managedBy']=None;self.disk['properties']['diskState']='Unattached'
        self.on_patch=lambda:self.disk['properties'].update(provisioningState='Updating')
        self.assertEqual(self.launch(),{'action':'wait'})
        self.assertEqual(self.power.tick(USER),{'action':'wait'})
        self.assertEqual(len(self.patch_calls),1);self.assertEqual(self.calls,[])
        self.disk['properties']['provisioningState']='Succeeded'
        self.assertEqual(self.power.tick(USER),{'action':'grown'})

    def archived_tier_fixture(self):
        self.store.configuration['billingMachineSizes']['large']='Standard_D4as_v5'
        self.registry.offer['resource']='large';self.restart()
        record=self.store.read(USER);record.update(lifecycle='archived',vmName=None)
        self.store._write_record(record)
        self.store.azure.responses[self.vm_id+VM_API]=(404,None)
        self.disk['managedBy']=None;self.disk['properties']['diskState']='Unattached'
        def recreated():
            compute=self.store.read(USER)['billingCompute']
            self.vm['tags']['billingInstanceId']=compute['instanceId']
            self.vm['properties']['vmId']=CONTROLLER
            self.vm['properties']['hardwareProfile']['vmSize']=compute['vmSize']
            self.disk['managedBy']=self.vm_id;self.disk['properties']['diskState']='Attached'
            self.deployment_id=self.root+'Microsoft.Resources/deployments/'+compute['deploymentName']
            self.deployment={'id':self.deployment_id,'properties':{'provisioningState':'Succeeded'}}
        self.before_send=recreated

    def test_archived_tier_and_disk_purchase_recovers_binding_and_growth_before_new_incarnation(self):
        self.archived_tier_fixture();previous=self.store.read(USER)['billingCompute']
        self.registry.lose=True;self.patch_lost=True
        self.assertEqual(self.launch(),{'action':'wait'})
        self.assertEqual(self.patch_calls,[])
        self.assertEqual(self.launch(),{'action':'reconcile'})
        self.restart();self.assertEqual(self.power.tick(USER),{'action':'grown'})
        grown=self.store.read(USER)
        self.assertEqual(grown['billingCompute']['resource'],'standard')
        self.assertEqual(grown['billingRegistration']['current']['resource'],'large')
        self.assertEqual(self.calls,[])
        self.accounts.disk_unavailable=True
        self.assertEqual(self.launch(),{'action':'wait'});self.assertEqual(self.calls,[])
        self.accounts.disk_unavailable=False
        self.assertEqual(self.launch()['action'],'continue')
        current=self.store.read(USER)
        self.assertEqual(current['billingCompute']['resource'],'large')
        self.assertNotEqual(current['billingCompute']['instanceId'],previous['instanceId'])
        self.assertEqual(current['billingComputeHistory'][-1]['resource'],'standard')
        self.assertEqual(current['generation'],2)
        self.assertEqual(current['billing']['current']['intent']['resource'],'large')
        self.assertEqual(len(self.patch_calls),1);self.assertEqual(len(self.calls),1)
        self.assertEqual(self.calls[0][0],'PUT')
        self.assertFalse(any(r['type']=='Microsoft.Compute/disks' for r in self.calls[0][2]['properties']['template']['resources']))
        self.assertEqual(current['diskUniqueId'],USER)
        self.assertEqual(current['billingDiskGrowth']['targetGiB'],48)
        self.assertIsNone(current['billingDiskGrowth']['receipt'])

    def test_archived_tier_disk_step_cannot_continue_if_the_old_vm_reappears(self):
        self.archived_tier_fixture();self.policy_error=BillingUnavailable
        self.assertEqual(self.launch(),{'action':'wait'})
        self.policy_error=None;self.publish_vm()
        self.disk['managedBy']=self.vm_id
        with self.assertRaises(BillingStateError):self.launch()
        self.assertEqual(self.patch_calls,[]);self.assertEqual(self.calls,[])

    def test_archived_disk_evidence_cannot_authorize_a_different_or_unfinished_binding(self):
        from workspace_disk_observation import publish_disk_observation
        self.archived_tier_fixture();self.patch_lost=True
        self.launch();self.assertEqual(self.power.tick(USER),{'action':'grown'})
        record=self.store.read(USER);proof=self.power.observer(record)
        for kind in ('running','pending','receipt','instance'):
            value=deepcopy(record);observed=deepcopy(proof)
            if kind=='running':observed['power']='running'
            elif kind=='pending':value['billing']['phase']='starting'
            elif kind=='receipt':value['billingDiskGrowthLast']['receipt']['operation_id']=str(uuid4())
            else:observed['instance_id']=str(uuid4())
            with self.assertRaises(BillingStateError):
                publish_disk_observation(self.accounts,CONTROLLER,value,observed)


class AzureGrowthAdapterTests(unittest.TestCase):
    def test_fixed_patch_only_changes_size_on_dedicated_personal_disk(self):
        azure=object.__new__(Azure);azure.target=TARGETS['dedicated-test'];azure.scope=azure.target.scope
        azure._management_request=Mock(return_value=(202,{},{}))
        disk=azure.scope+'/providers/Microsoft.Compute/disks/editorlm-ws-bc000000-data'
        self.assertEqual(azure.grow_billing_disk(disk,48,USER)[0],202)
        azure._management_request.assert_called_once_with('PATCH',disk+DISK_UPDATE_API,
            {'properties':{'diskSizeGB':48}},request_id=USER)
        for bad,size in ((disk+'-os',48),(disk.replace('bc000000','../disk'),48),(disk,True),(disk,0)):
            with self.assertRaises(Fault):azure.grow_billing_disk(bad,size,USER)
        self.assertEqual(azure._management_request.call_count,1)
