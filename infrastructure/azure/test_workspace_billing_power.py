from copy import deepcopy
import unittest
from unittest.mock import Mock, patch

from test_workspace_billing import USER, INSTANCE, HOUR_US
import test_workspace_billing_observer as observations
from test_workspace_registration import OWNER
from workspace_billing import BillingStateError
from workspace_billing_power import BillingPower
from workspace_control import Fault, sync_record_directory
from workspace_billing_observer import DEPLOYMENT_API


class PowerTests(unittest.TestCase):
    record_compute=observations.ObservationTests.record_compute
    publish_vm=observations.ObservationTests.publish_vm

    def setUp(self):
        observations.ObservationTests.setUp(self)
        self.store.configuration.update(
            imageVersionId=self.root+'Microsoft.Compute/galleries/editorlmTestGallery/images/editorlmWorkspace/versions/2.6.48',
            sshPublicKey='ssh-ed25519 '+'a'*44)
        self.accounts.provisioning_offer=self.registry.provisioning_offer
        self.accounts.bind_workspace=self.registry.bind_workspace
        self.calls=[]
        self.response=202
        self.lost=False
        self.materialize=True
        self.before_send=lambda:None
        read=self.store.azure.call
        def transport(method,path,body=None):
            if method=='GET': return read(method,path)
            record=self.store.read(USER)
            self.assertEqual(record['operation']['phase'],'submitted')
            self.assertEqual(record['billing']['phase'],'starting')
            self.assertEqual(record['billing']['current']['receipt']['state'],'reserved')
            self.before_send()
            self.calls.append((method,path,deepcopy(body)))
            if self.materialize:
                self.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/running'}]
                self.publish_vm()
            if self.lost: raise RuntimeError('synthetic lost Azure response')
            return self.response,{},{}
        self.store.azure.call=transport
        self.restart()

    def restart(self):
        self.power=BillingPower(self.store,self.accounts,clock=lambda:self.now)

    def launch(self):
        return self.power.launch(USER,OWNER)

    def test_no_compute_dispatch_until_idle_policy_is_verified_and_saved(self):
        self.accounts.idle_unavailable=True
        self.assertEqual(self.launch(),{'action':'wait'})
        self.assertEqual(self.calls,[])
        self.assertNotIn('billingIdlePolicy',self.store.read(USER))
        self.assertEqual(self.store.read(USER)['operation']['phase'],'prepared')
        self.accounts.idle_unavailable=False
        def verified_before_provider():
            self.assertEqual(self.store.read(USER)['billingIdlePolicy']['revision'],1)
        self.before_send=verified_before_provider
        self.restart()
        self.assertEqual(self.launch()['action'],'continue')
        self.assertEqual(len(self.calls),1)

    def test_create_is_reserved_and_durable_before_dispatch_then_measured_until_stop(self):
        self.assertEqual(self.launch()['action'],'continue')
        self.assertEqual(len(self.calls),1)
        method,path,body=self.calls[0]
        self.assertEqual(method,'PUT')
        self.assertTrue(path.startswith(self.store.azure.scope+'/providers/Microsoft.Resources/deployments/editorlm-billing-'))
        resources={value['type']:value for value in body['properties']['template']['resources']}
        self.assertEqual(resources['Microsoft.Compute/virtualMachines']['tags']['billingInstanceId'],self.compute['instanceId'])
        self.assertEqual(resources['Microsoft.Compute/disks']['properties']['diskSizeGB'],16)
        record=self.store.read(USER)
        self.assertIsNone(record['operation'])
        self.assertEqual(record['billingPowerLast']['result'],'running')
        self.assertNotIn(OWNER,(self.store.root/(USER+'.json')).read_text())
        self.now+=HOUR_US//4
        self.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/deallocated'}]
        self.assertEqual(self.power.tick(USER)['action'],'closed')
        self.assertEqual(self.accounts.finish_calls[-1][2:],(HOUR_US//4,False))

    def test_first_launch_builds_and_persists_compute_intent_from_authenticated_offer(self):
        record=self.store.read(USER); record.pop('billingCompute')
        self.store.save_billing_fields(record,{'billingCompute'})
        def selected():
            self.compute=self.store.read(USER)['billingCompute']
            self.vm['tags']['billingInstanceId']=self.compute['instanceId']
            self.deployment_id=self.root+'Microsoft.Resources/deployments/'+self.compute['deploymentName']
            self.deployment['id']=self.deployment_id
        self.before_send=selected
        self.assertEqual(self.launch()['action'],'continue')
        self.assertEqual(self.store.read(USER)['billingCompute']['vmSize'],'Standard_D2as_v5')
        self.assertEqual(self.registry.offers,2)

    def test_wake_uses_start_on_the_same_pinned_machine_and_another_reserved_cycle(self):
        self.launch()
        first=self.store.read(USER)['billing']['cycle_id']
        self.now+=100
        self.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/deallocated'}]
        self.assertEqual(self.power.tick(USER)['action'],'closed')
        self.assertEqual(self.launch()['action'],'continue')
        self.assertEqual(self.calls[-1],('POST',self.vm_id+'/start?api-version=2024-03-01',None))
        record=self.store.read(USER)
        self.assertNotEqual(record['billing']['cycle_id'],first)
        self.assertEqual(record['billingCompute']['azureVmId'],INSTANCE)
        self.assertEqual(len(self.accounts.reserve_calls),2)

    def test_lost_create_response_is_observed_after_restart_without_another_put(self):
        self.lost=True
        self.assertEqual(self.launch(),{'action':'reconcile'})
        operation=deepcopy(self.store.read(USER)['operation'])
        self.assertEqual(operation['phase'],'submitted')
        self.restart()
        self.assertEqual(self.power.tick(USER)['action'],'continue')
        self.assertEqual(len(self.calls),1)
        self.assertEqual(self.store.read(USER)['billingPowerLast']['id'],operation['id'])

    def test_crash_after_prepared_intent_rechecks_admission_before_sending(self):
        save=self.store.save_billing_power
        def crash(record,expected):
            save(record,expected)
            if (record.get('operation') or {}).get('phase')=='prepared': raise RuntimeError('synthetic termination')
        self.store.save_billing_power=crash
        with self.assertRaises(RuntimeError): self.launch()
        self.assertEqual(self.calls,[])
        operation=deepcopy(self.store.read(USER)['operation'])
        self.store.save_billing_power=save
        self.accounts.admission_denied=True
        self.restart()
        self.assertEqual(self.power.tick(USER)['action'],'closed')
        self.assertEqual(self.calls,[])
        self.assertEqual(self.accounts.finish_calls[-1][2:],(0,True))
        self.assertEqual(self.store.read(USER)['billingPowerLast']['id'],operation['id'])

    def test_crash_after_submitted_intent_does_not_blindly_repeat_ambiguous_request(self):
        save=self.store.save_billing_power
        def crash(record,expected):
            save(record,expected)
            if (record.get('operation') or {}).get('phase')=='submitted': raise RuntimeError('synthetic termination')
        self.store.save_billing_power=crash
        with self.assertRaises(RuntimeError): self.launch()
        self.store.save_billing_power=save
        self.restart()
        self.assertEqual(self.power.tick(USER),{'action':'reconcile'})
        self.assertEqual(self.calls,[])
        self.assertIsNotNone(self.store.read(USER)['billing']['current'])

    def test_late_provider_completion_recovers_after_unknown_response_and_does_not_double_dispatch(self):
        self.response=503; self.materialize=False
        self.assertEqual(self.launch(),{'action':'reconcile'})
        self.restart()
        self.assertEqual(self.launch(),{'action':'reconcile'})
        self.assertEqual(len(self.calls),1)
        self.publish_vm()
        self.assertEqual(self.power.tick(USER)['action'],'continue')
        self.assertEqual(len(self.calls),1)

    def test_confirmed_provider_refusal_releases_only_after_verified_nonrunning_state(self):
        self.response=403; self.materialize=False
        self.assertEqual(self.launch()['action'],'closed')
        self.assertEqual(self.accounts.finish_calls[-1][2:],(0,True))
        self.assertEqual(self.store.read(USER)['billingPowerLast']['result'],'rejected')
        self.assertIsNone(self.store.read(USER)['operation'])

    def failed_create(self, state='Failed'):
        self.lost=True; self.materialize=False
        self.assertEqual(self.launch(),{'action':'reconcile'})
        failure=deepcopy(self.deployment)
        failure['properties']['provisioningState']=state
        self.store.azure.responses[self.deployment_id+DEPLOYMENT_API]=(200,failure)

    def test_terminal_failed_create_releases_once_after_lost_response_and_restart(self):
        for state in ('Failed','Canceled'):
            with self.subTest(state=state):
                # Each case owns an independent controller record and ledger.
                if state=='Canceled': self.setUp()
                self.failed_create(state); self.restart()
                self.assertEqual(self.power.tick(USER),{'action':'closed'})
                self.assertEqual(self.accounts.finish_calls[-1][2:],(0,True))
                last=self.store.read(USER)['billingPowerLast']
                self.assertEqual((last['result'],last['deploymentState']),('rejected',state))
                self.assertIsNone(self.store.read(USER)['operation'])
                self.assertEqual(self.power.tick(USER),{'action':'wait'})
                self.assertEqual(len(self.accounts.finish_calls),1)
                self.assertEqual(len(self.calls),1)

    def test_failed_deployment_without_terminal_coder_evidence_keeps_its_hold(self):
        self.failed_create()
        self.workspace['latest_build']['job']['status']='running'
        self.assertEqual(self.power.tick(USER),{'action':'reconcile'})
        self.assertEqual(self.accounts.finish_calls,[])
        self.assertIsNotNone(self.store.read(USER)['operation'])

    def test_successful_deployment_with_absent_vm_is_not_a_failed_start_receipt(self):
        self.failed_create('Succeeded')
        self.assertEqual(self.power.tick(USER),{'action':'reconcile'})
        self.assertEqual(self.accounts.finish_calls,[])

    def test_failed_deployment_never_releases_a_running_machine(self):
        self.failed_create()
        failure=deepcopy(self.store.azure.responses[self.deployment_id+DEPLOYMENT_API])
        self.publish_vm()
        self.store.azure.responses[self.deployment_id+DEPLOYMENT_API]=failure
        self.assertEqual(self.power.tick(USER)['action'],'continue')
        self.assertEqual(self.accounts.finish_calls,[])
        self.assertEqual(self.store.read(USER)['billingPowerLast']['result'],'running')
        self.now+=HOUR_US//4
        self.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/deallocated'}]
        self.assertEqual(self.power.tick(USER)['action'],'closed')
        self.assertEqual(self.accounts.finish_calls[-1][2:],(HOUR_US//4,False))

    def test_prior_create_failure_cannot_resolve_an_ambiguous_start(self):
        self.launch()
        self.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/deallocated'}]
        self.assertEqual(self.power.tick(USER)['action'],'closed')
        self.lost=True; self.materialize=False
        self.assertEqual(self.launch(),{'action':'reconcile'})
        self.deployment['properties']['provisioningState']='Failed'
        finishes=len(self.accounts.finish_calls)
        self.assertEqual(self.power.tick(USER),{'action':'reconcile'})
        self.assertEqual(len(self.accounts.finish_calls),finishes)
        self.assertEqual(self.store.read(USER)['operation']['action'],'start')

    def test_clean_failed_create_retries_with_new_instance_deployment_and_reservation(self):
        self.failed_create(); self.assertEqual(self.power.tick(USER)['action'],'closed')
        old=deepcopy(self.store.read(USER)['billingCompute'])
        self.lost=False; self.materialize=True
        def selected():
            self.compute=self.store.read(USER)['billingCompute']
            self.vm['tags']['billingInstanceId']=self.compute['instanceId']
            self.deployment_id=self.root+'Microsoft.Resources/deployments/'+self.compute['deploymentName']
            self.deployment['id']=self.deployment_id
        self.before_send=selected
        self.assertEqual(self.launch()['action'],'continue')
        current=self.store.read(USER)
        self.assertNotEqual(current['billingCompute']['instanceId'],old['instanceId'])
        self.assertEqual(current['billingComputeHistory'],[old])
        self.assertEqual(len(self.calls),2)
        self.assertNotEqual(self.calls[0][1],self.calls[1][1])
        self.assertEqual(len(self.accounts.reserve_calls),2)
        self.assertNotEqual(self.accounts.reserve_calls[0]['instance_id'],self.accounts.reserve_calls[1]['instance_id'])

    def test_failed_create_with_orphan_disk_releases_funds_but_cannot_overwrite_storage(self):
        self.failed_create()
        self.store.azure.responses[self.disk_id+'?api-version=2024-03-02']=(200,self.disk)
        self.assertEqual(self.power.tick(USER)['action'],'closed')
        previous=deepcopy(self.store.read(USER)['billingCompute'])
        with self.assertRaisesRegex(BillingStateError,'existing_resource'): self.launch()
        self.assertEqual(self.store.read(USER)['billingCompute'],previous)
        self.assertEqual(len(self.accounts.reserve_calls),1)
        self.assertEqual(len(self.calls),1)

    def test_crash_after_retry_intent_commit_resumes_same_new_instance(self):
        self.failed_create(); self.assertEqual(self.power.tick(USER)['action'],'closed')
        save=self.store.save_billing_create_retry
        def crash(record,expected):
            save(record,expected)
            raise RuntimeError('synthetic retry commit interruption')
        self.store.save_billing_create_retry=crash
        with self.assertRaises(RuntimeError): self.launch()
        pending=deepcopy(self.store.read(USER)['billingCompute'])
        self.assertEqual(len(self.calls),1)
        self.assertEqual(len(self.accounts.reserve_calls),1)
        self.store.save_billing_create_retry=save
        self.lost=False; self.materialize=True
        def selected():
            self.compute=self.store.read(USER)['billingCompute']
            self.vm['tags']['billingInstanceId']=self.compute['instanceId']
            self.deployment_id=self.root+'Microsoft.Resources/deployments/'+self.compute['deploymentName']
            self.deployment['id']=self.deployment_id
        self.before_send=selected
        self.restart()
        self.assertEqual(self.launch()['action'],'continue')
        current=self.store.read(USER)
        self.assertEqual(current['billingCompute']['instanceId'],pending['instanceId'])
        self.assertEqual(len(current['billingComputeHistory']),1)
        self.assertEqual(len(self.calls),2)
        self.assertEqual(len(self.accounts.reserve_calls),2)

    def test_retry_intent_writer_rejects_concurrent_lifecycle_owner(self):
        self.failed_create(); self.assertEqual(self.power.tick(USER)['action'],'closed')
        before=deepcopy(self.store.read(USER)['billingCompute'])
        save=self.store.save_billing_create_retry
        def competing(record,expected):
            current=self.store.read(USER); current['operation']={'kind':'archive'}
            self.store.save(current)
            save(record,expected)
        self.store.save_billing_create_retry=competing
        with self.assertRaises(Fault): self.launch()
        current=self.store.read(USER)
        self.assertEqual(current['billingCompute'],before)
        self.assertNotIn('billingComputeHistory',current)
        self.assertEqual(current['operation'],{'kind':'archive'})
        self.assertEqual(len(self.calls),1)

    def test_crash_after_terminal_receipt_finishes_finances_before_another_launch(self):
        self.response=403; self.materialize=False
        save=self.store.save_billing_power
        def crash(record,expected):
            save(record,expected)
            if record.get('billingPowerLast'): raise RuntimeError('synthetic termination')
        self.store.save_billing_power=crash
        with self.assertRaises(RuntimeError): self.launch()
        self.store.save_billing_power=save
        self.restart()
        self.assertEqual(self.launch()['action'],'closed')
        self.assertEqual(len(self.calls),1)
        self.assertEqual(self.accounts.finish_calls[-1][2:],(0,True))

    def test_stale_ordinary_writer_and_foreign_lifecycle_operation_cannot_clear_power_intent(self):
        stale=self.store.read(USER)
        self.response=503; self.materialize=False; self.launch()
        operation=deepcopy(self.store.read(USER)['operation'])
        stale['operation']={'kind':'archive'}; self.store.save(stale)
        self.assertEqual(self.store.read(USER)['operation'],operation)
        record=self.store.read(USER); record['operation']=None
        with self.assertRaises(Fault): self.store.save_billing_power(record,None)
        self.assertEqual(self.store.read(USER)['operation'],operation)

    def test_other_lifecycle_work_does_not_suspend_existing_machine_metering(self):
        self.launch()
        record=self.store.read(USER); record['operation']={'kind':'update','phase':'downloading'}
        self.store.save(record)
        self.now+=HOUR_US
        self.assertEqual(self.power.tick(USER)['action'],'continue')
        self.assertEqual(len(self.accounts.reserve_calls),2)
        self.assertEqual(len(self.calls),1)
        self.assertEqual(self.store.read(USER)['operation'],record['operation'])

    def test_existing_storage_cannot_be_overwritten_by_fresh_deployment(self):
        self.store.azure.responses[self.disk_id+'?api-version=2024-03-02']=(200,self.disk)
        with self.assertRaisesRegex(BillingStateError,'existing_resource'): self.launch()
        self.assertEqual(self.calls,[])
        self.assertEqual(self.accounts.reserve_calls,[])

    def test_retained_workspace_never_uses_fresh_empty_disk_template(self):
        record=self.store.read(USER); record.update(diskId=self.disk_id,diskUniqueId=USER,filesystemUuid=INSTANCE); self.store.save(record)
        with self.assertRaisesRegex(BillingStateError,'billing_machine_evidence_invalid'): self.launch()
        self.assertEqual(self.calls,[])
        self.assertEqual(self.accounts.reserve_calls,[])

    def test_image_from_old_target_or_missing_sku_cannot_dispatch(self):
        self.store.configuration['imageVersionId']=self.store.configuration['imageVersionId'].replace('editorlmTestGallery','editorlmGallery')
        with self.assertRaises(BillingStateError): self.launch()
        self.assertEqual(self.calls,[])
        self.assertEqual(self.accounts.reserve_calls,[])

    def test_altered_request_is_rejected_before_recovery_can_send_it(self):
        save=self.store.save_billing_power
        def crash(record,expected):
            save(record,expected)
            if (record.get('operation') or {}).get('phase')=='prepared': raise RuntimeError('synthetic termination')
        self.store.save_billing_power=crash
        with self.assertRaises(RuntimeError): self.launch()
        self.store.save_billing_power=save
        record=self.store.read(USER); expected=deepcopy(record['operation'])
        record['operation']['request']['path']+='/foreign'
        save(record,expected)
        with self.assertRaises(BillingStateError): self.power.tick(USER)
        self.assertEqual(self.calls,[])

    def test_posix_record_commit_syncs_directory_and_closes_descriptor_on_failure(self):
        operating=Mock(name='record-os'); operating.name='posix'; operating.O_RDONLY=0; operating.O_DIRECTORY=65536
        operating.open.return_value=17
        with patch('workspace_control.os',operating):
            sync_record_directory(self.store.root)
            operating.open.assert_called_once_with(self.store.root,65536)
            operating.fsync.assert_called_once_with(17); operating.close.assert_called_once_with(17)
            operating.close.reset_mock(); operating.fsync.side_effect=OSError('synthetic sync failure')
            with self.assertRaises(OSError): sync_record_directory(self.store.root)
            operating.close.assert_called_once_with(17)

    def test_failed_directory_sync_prevents_provider_dispatch(self):
        with patch('workspace_control.sync_record_directory',side_effect=OSError('synthetic sync failure')):
            with self.assertRaises(OSError): self.launch()
        self.assertEqual(self.calls,[])


if __name__=='__main__': unittest.main()
