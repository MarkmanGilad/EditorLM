from copy import deepcopy
import json
import unittest
from unittest.mock import Mock,patch
from uuid import uuid4

import test_workspace_closure_execution as preparation_tests
from test_workspace_billing import USER,CONTROLLER
from workspace_billing import BillingUnavailable,BillingConflict,BillingStateError
from workspace_billing_observer import VM_API,DISK_API
from workspace_closure_inventory import NIC_API
from workspace_closure_resources import ClosureResources
from workspace_closure_runner import ClosureRunner
from workspace_control import Azure,Coder,Fault,CODER


class ClosureRunnerTests(unittest.TestCase):
    def setUp(self):
        self.fixture=preparation_tests.ExecutionPreparationTests();self.fixture.setUp();self.addCleanup(self.fixture.doCleanups)
        self.f=self.fixture.fixture;self.inventory=self.f.fixture;self.obs=self.inventory.fixture
        self.c=self.f.c;self.preparation=self.fixture.subject
        self.c.verify.closure_receipt_identity.return_value=dict(userId=USER,email='owner@example.invalid',accountState='closing')
        self.obs.meter.tick(USER,failed_start=True)
        self.assertEqual(self.c.read(USER)['billing']['phase'],'closed')
        self.backend=ClosureResources(self.inventory.collector)
        self.runner=ClosureRunner(self.preparation,self.backend)
        self.deletes=[];self.lose_delete=False;self.lose_receipt=False;self.pending_delete=False
        self.receipts=[]
        def delete(resource,kind,request):
            self.deletes.append((resource,kind,request))
            self.assertEqual(self.c.read(USER)['operation']['kind'],'billing-closure')
            progress=json.loads(self.progress.read_text())
            self.assertEqual(next(r['state'] for r in progress['steps'] if r['resource']['id']==resource),'submitted')
            if self.pending_delete:raise RuntimeError('synthetic unavailable before an unknown outcome')
            api=VM_API if kind=='vm' else NIC_API if kind=='network' else DISK_API
            self.c.azure.responses[resource+api]=(404,None)
            if kind=='vm':
                self.obs.disk.pop('managedBy',None);self.obs.disk['properties']['diskState']='Unattached'
                self.inventory.os.pop('managedBy',None);self.inventory.nic['properties'].pop('virtualMachine',None)
            self.inventory.refresh_collection()
            if self.lose_delete:
                self.lose_delete=False;raise RuntimeError('synthetic deletion succeeded reply lost')
            return 202,{},None
        self.c.azure.delete_billing_resource=delete
        self.c.azure.read_delete_activity=Mock(return_value=None)
        def workspace(workspace_id,*,delete=False):
            self.assertEqual(workspace_id,self.obs.workspace['id'])
            if delete:
                self.deletes.append((workspace_id,'workspace',None))
                self.obs.workspace.update(deleted=True)
                self.obs.workspace['latest_build'].update(id=str(uuid4()),status='deleted',transition='delete')
                self.obs.workspace['latest_build']['job']['status']='succeeded'
                return 201,{},deepcopy(self.obs.workspace['latest_build'])
            return 200,{},deepcopy(self.obs.workspace)
        self.c.coder.closure_workspace=workspace
        def receipt(token,payload):
            self.assertEqual(token,self.f.token)
            self.receipts.append(deepcopy(payload))
            if self.lose_receipt:
                self.lose_receipt=False;raise BillingUnavailable('synthetic receipt response lost')
            return dict(recorded=True,account_id=USER,controller_id=CONTROLLER,
                action_id=payload['action_id'],inventory_id=payload['inventory_id'])
        self.f.client.record_closure_resources.side_effect=receipt
        self.progress=self.preparation.root/(USER+'-'+self.f.inventory_id+'.progress.json')

    def step(self):return self.runner.step(self.f.token,self.f.inventory_id)

    def complete(self):
        for _ in range(20):
            value=self.step()
            if value.get('recorded') is True:return value
        self.fail('closure failed to finish')

    def test_real_observations_verify_every_step_preserve_documents_and_record_once(self):
        original=self.f.path().read_bytes()
        receipt=self.complete()
        self.assertEqual([r[1] for r in self.deletes],['vm','os_disk','network','workspace'])
        self.assertEqual(self.c.read(USER)['lifecycle'],'closed')
        self.assertFalse(self.c.read(USER)['computeReserved'])
        self.assertEqual(self.f.path().read_bytes(),original)
        self.assertEqual(next(r['state'] for r in self.receipts[0]['results'] if r['kind']=='documents_disk'),'preserved')
        self.assertEqual(self.step(),receipt);self.assertEqual(len(self.receipts),1)
        self.assertNotIn(self.f.token,self.progress.read_text())

    def test_delete_documents_scope_removes_only_the_pinned_disk(self):
        self.fixture.authority['closure']['scope']='delete_documents'
        self.complete()
        self.assertEqual([r[1] for r in self.deletes],['vm','os_disk','network','documents_disk','workspace'])
        self.assertTrue(all(r['state']=='deleted' for r in self.receipts[0]['results']))

    def test_lost_delete_reply_is_reconciled_without_another_delete(self):
        self.lose_delete=True
        with self.assertRaises(BillingUnavailable):self.step()
        self.assertEqual(len(self.deletes),1)
        self.runner=ClosureRunner(self.preparation,self.backend)
        self.complete()
        self.assertEqual(len([r for r in self.deletes if r[1]=='vm']),1)

    def test_unknown_send_retains_fence_and_never_repeats_or_claims_completion(self):
        self.pending_delete=True
        with self.assertRaises(BillingUnavailable):self.step()
        for _ in range(3):self.assertEqual(self.step()['state'],'pending')
        self.assertEqual(len(self.deletes),1);self.assertEqual(self.receipts,[])
        self.assertEqual(self.c.read(USER)['operation']['kind'],'billing-closure')

    def test_lost_receipt_reply_uses_identical_payload_and_never_deletes_again(self):
        self.lose_receipt=True
        with self.assertRaises(BillingUnavailable):self.complete()
        count=len(self.deletes)
        self.complete()
        self.assertEqual(len(self.deletes),count)
        self.assertEqual(len(self.receipts),2);self.assertEqual(self.receipts[0],self.receipts[1])

    def failed_delete_log(self,change=None):
        from test_workspace_billing_azure_activity import event
        from workspace_billing_azure_activity import read_receipt
        first=self.deletes[0]
        value=event(first[2]);value.update(resourceId=first[0],eventTimestamp=self.f.now.isoformat())
        value['operationName']['value']='Microsoft.Compute/virtualMachines/delete'
        value['httpRequest']['method']='DELETE'
        if change:value.update(change)
        self.c.azure.read_delete_activity.side_effect=lambda resource,kind,request,since,until:read_receipt(
            lambda path:(200,{}, {'value':[value]}),self.backend.target,resource,request,since,until,
            action='microsoft.compute/virtualmachines/delete',method='DELETE')

    def test_confirmed_failed_delete_can_retry_on_later_manual_step_with_durable_evidence(self):
        self.pending_delete=True
        with self.assertRaises(BillingUnavailable):self.step()
        first=self.deletes[0];self.failed_delete_log()
        self.assertEqual(self.step()['state'],'working')
        row=json.loads(self.progress.read_text())['steps'][0]
        self.assertEqual(row['state'],'retryable')
        self.assertEqual(row['failedAttempts'][0]['terminal']['clientRequestId'],first[2])
        self.assertEqual(len(self.deletes),1)
        self.runner=ClosureRunner(self.preparation,self.backend);self.pending_delete=False
        self.complete()
        attempts=[r for r in self.deletes if r[1]=='vm']
        self.assertEqual(len(attempts),2);self.assertNotEqual(attempts[0][2],attempts[1][2])
        self.assertEqual(len(self.receipts),1)

    def test_unrelated_or_successful_log_never_authorizes_delete_resubmission(self):
        self.pending_delete=True
        with self.assertRaises(BillingUnavailable):self.step()
        for change in ({'httpRequest':{'method':'DELETE','clientRequestId':str(uuid4())}},
                       {'operationName':{'value':'Microsoft.Compute/virtualMachines/start/action'}},
                       {'status':{'value':'Succeeded'}}):
            self.failed_delete_log(change)
            self.assertEqual(self.step()['state'],'pending')
        self.assertEqual(len(self.deletes),1)

    def test_retry_requires_unchanged_physical_vm_and_current_consent(self):
        self.pending_delete=True
        with self.assertRaises(BillingUnavailable):self.step()
        self.failed_delete_log();self.step()
        original=self.obs.vm['properties']['vmId']
        self.obs.vm['properties']['vmId']=str(uuid4())
        with self.assertRaises(BillingStateError):self.step()
        self.obs.vm['properties']['vmId']=original
        self.fixture.authority['closure']['blockers']=['unsettled_work']
        with self.assertRaises(BillingConflict):self.step()
        self.assertEqual(len(self.deletes),1)

    def test_failed_evidence_write_does_not_dispatch_retry(self):
        self.pending_delete=True
        with self.assertRaises(BillingUnavailable):self.step()
        self.failed_delete_log()
        with patch.object(self.preparation,'_write',side_effect=OSError('synthetic evidence failure')):
            with self.assertRaises(OSError):self.step()
        self.assertEqual(len(self.deletes),1)
        self.assertEqual(json.loads(self.progress.read_text())['steps'][0]['state'],'submitted')

    def test_failed_journal_write_prevents_provider_mutation(self):
        with patch.object(self.preparation,'_write',side_effect=OSError('synthetic local failure')):
            with self.assertRaises(OSError):self.step()
        self.assertEqual(self.deletes,[])

    def test_replaced_disk_after_vm_deletion_blocks_progress(self):
        self.step();self.step()
        self.obs.disk['properties']['uniqueId']=str(uuid4())
        with self.assertRaises(BillingStateError):self.complete()
        self.assertEqual(self.receipts,[])
        self.assertNotIn('workspace',[r[1] for r in self.deletes])

    def test_new_blocker_prevents_the_next_write(self):
        self.step();self.step()
        self.fixture.authority['closure']['blockers']=['unsettled_work']
        with self.assertRaises(BillingConflict):self.step()
        self.assertEqual(len(self.deletes),1)

    def test_active_background_job_prevents_the_next_write(self):
        from concurrent.futures import Future
        self.step();self.step()
        self.c.jobs={USER:Future()}
        with self.assertRaises(BillingConflict):self.step()
        self.assertEqual(len(self.deletes),1)

    def fail_coder_build(self):
        for _ in range(10):
            self.step()
            if any(r[1]=='workspace' for r in self.deletes):break
        self.obs.workspace['deleted']=False
        self.obs.workspace['latest_build'].update(status='failed')
        self.obs.workspace['latest_build']['job']['status']='failed'

    def test_acknowledged_failed_coder_build_is_retained_before_a_manual_retry(self):
        self.fail_coder_build()
        operation=self.obs.workspace['latest_build']['id']
        self.assertEqual(self.step()['state'],'working')
        row=json.loads(self.progress.read_text())['steps'][-1]
        self.assertEqual(row['state'],'retryable')
        self.assertEqual(row['providerOperationId'],operation)
        self.assertEqual(row['failedAttempts'][0]['terminal'],{'provider':'coder','status':'Failed',
            'buildId':operation,'workspaceId':self.obs.workspace['id']})
        self.assertEqual(len([r for r in self.deletes if r[1]=='workspace']),1)
        self.assertEqual(self.receipts,[])
        self.runner=ClosureRunner(self.preparation,self.backend)
        self.complete()
        self.assertEqual(len([r for r in self.deletes if r[1]=='workspace']),2)
        self.assertNotEqual(self.obs.workspace['latest_build']['id'],operation)

    def test_coder_failure_without_saved_build_acknowledgement_cannot_be_retried(self):
        write=self.preparation._write
        def lose_ack(path,value,previous):
            if path==self.progress and value['steps'][-1]['providerOperationId'] is not None:
                raise OSError('synthetic lost build acknowledgement')
            return write(path,value,previous)
        with patch.object(self.preparation,'_write',side_effect=lose_ack):
            with self.assertRaises(OSError):self.complete()
        self.obs.workspace['deleted']=False
        self.obs.workspace['latest_build'].update(status='failed')
        self.obs.workspace['latest_build']['job']['status']='failed'
        for _ in range(2):self.assertEqual(self.step()['state'],'requires_attention')
        self.assertEqual(len([r for r in self.deletes if r[1]=='workspace']),1)
        self.assertEqual(self.receipts,[])

    def test_other_coder_build_failure_does_not_resolve_this_attempt(self):
        self.fail_coder_build()
        self.obs.workspace['latest_build']['id']=str(uuid4())
        self.assertEqual(self.step()['state'],'requires_attention')
        self.assertEqual(len([r for r in self.deletes if r[1]=='workspace']),1)

    def test_coder_build_changed_after_terminal_proof_prevents_retry(self):
        self.fail_coder_build();self.step()
        before=self.progress.read_bytes()
        self.obs.workspace['latest_build']['id']=str(uuid4())
        with self.assertRaises(BillingStateError):self.step()
        self.assertEqual(self.progress.read_bytes(),before)
        self.assertEqual(len([r for r in self.deletes if r[1]=='workspace']),1)

    def test_canceled_coder_build_requires_exact_saved_acknowledgement(self):
        self.fail_coder_build()
        self.obs.workspace['latest_build']['job']['status']='canceled'
        self.assertEqual(self.step()['state'],'working')
        row=json.loads(self.progress.read_text())['steps'][-1]
        self.assertEqual(row['failedAttempts'][0]['terminal']['status'],'Canceled')
        self.complete()
        self.assertEqual(len([r for r in self.deletes if r[1]=='workspace']),2)

    def test_other_coder_transition_cannot_be_retried_under_delete_failure_evidence(self):
        self.fail_coder_build();self.step()
        before=self.progress.read_bytes()
        self.obs.workspace['latest_build']['transition']='start'
        with self.assertRaises(BillingStateError):self.step()
        self.assertEqual(self.progress.read_bytes(),before)
        self.assertEqual(len([r for r in self.deletes if r[1]=='workspace']),1)

    def test_coder_terminal_evidence_must_be_saved_before_retry(self):
        self.fail_coder_build()
        with patch.object(self.preparation,'_write',side_effect=OSError('synthetic evidence save failure')):
            with self.assertRaises(OSError):self.step()
        self.assertEqual(json.loads(self.progress.read_text())['steps'][-1]['state'],'accepted')
        self.assertEqual(len([r for r in self.deletes if r[1]=='workspace']),1)

    def test_final_collection_rejects_new_associated_resource(self):
        for _ in range(10):
            self.step()
            if self.progress.exists() and all(r['state']=='done' for r in json.loads(self.progress.read_text())['steps']):break
        collect=self.inventory.collector._collection
        def extra():
            result=collect()
            rid=self.backend.target.scope+'/providers/Microsoft.Compute/disks/unexpected'
            result[rid.casefold()]={'id':rid,'name':'unexpected','type':'Microsoft.Compute/disks','tags':{'ownerId':USER}}
            return result
        with patch.object(self.inventory.collector,'_collection',side_effect=extra):
            with self.assertRaises(BillingStateError):self.step()
        self.assertEqual(self.receipts,[])
        self.assertNotEqual(self.c.read(USER)['lifecycle'],'closed')

    def test_provider_error_is_not_absence(self):
        self.step()
        vm_id=self.deletes[0][0]
        self.c.azure.responses[vm_id+VM_API]=(503,{'error':'synthetic unavailable'})
        with self.assertRaises(BillingStateError):self.step()
        self.assertEqual(len(self.deletes),1);self.assertEqual(self.receipts,[])

    def test_stale_ordinary_record_cannot_clear_closure_fence(self):
        stale=self.c.read(USER);self.step()
        stale['operation']=None;stale['lifecycle']='active';stale['status']='ready'
        self.c.save(stale)
        self.assertEqual(self.c.read(USER)['operation']['kind'],'billing-closure')
        self.assertEqual(self.c.read(USER)['lifecycle'],'closing')

    def test_restart_finishes_acknowledged_local_cleanup_without_owner_or_provider(self):
        with patch.object(self.runner,'_finish',side_effect=OSError('synthetic failure after durable receipt')):
            with self.assertRaises(OSError):self.complete()
        self.assertEqual(self.c.read(USER)['lifecycle'],'closing')
        self.assertTrue(json.loads(self.progress.read_text())['receipt']['recorded'])
        self.c.verify.reset_mock()
        self.c.verify.closure_authority.side_effect=Fault('account no longer active',403)
        with patch.object(self.backend,'observe',side_effect=AssertionError('no provider recovery calls')):
            restarted=ClosureRunner(self.preparation,self.backend)
            self.assertEqual(restarted.recover_recorded(),1)
            with patch.object(self.c,'_write_record',side_effect=AssertionError('already finished')):
                self.assertEqual(restarted.recover_recorded(),1)
        self.assertEqual(self.c.read(USER)['lifecycle'],'closed')
        self.assertFalse(self.c.read(USER)['computeReserved'])
        self.c.verify.closure_authority.assert_not_called()
        self.assertEqual(len(self.receipts),1)

    def test_offline_recovery_never_promotes_an_unacknowledged_payload(self):
        self.lose_receipt=True
        with self.assertRaises(BillingUnavailable):self.complete()
        record=self.c.read(USER);calls=len(self.deletes)
        self.assertEqual(self.runner.recover_recorded(),0)
        self.assertEqual(self.c.read(USER),record)
        self.assertEqual(len(self.deletes),calls);self.assertEqual(len(self.receipts),1)

    def deleted_identity(self):
        self.c.verify.closure_receipt_identity.return_value=dict(userId=USER,email='owner@example.invalid',accountState='deleted')
        self.c.verify.closure_authority.side_effect=Fault('cloud_access_unavailable',403)

    def test_deleted_owner_recovers_identical_committed_payload_without_provider_or_delete_authority(self):
        self.lose_receipt=True
        with self.assertRaises(BillingUnavailable):self.complete()
        original=json.loads(self.progress.read_text())['payload'];count=len(self.deletes)
        self.deleted_identity();self.c.verify.closure_authority.reset_mock()
        with (patch.object(self.backend,'observe',side_effect=AssertionError('no provider reads')),
              patch.object(self.backend,'complete',side_effect=AssertionError('no new resource proof'))):
            result=self.step()
            self.assertEqual(self.step(),result)
        self.assertEqual(self.receipts,[original,original])
        self.assertEqual(len(self.deletes),count)
        self.assertEqual(self.c.read(USER)['lifecycle'],'closed')
        self.c.verify.closure_authority.assert_not_called()

    def test_deleted_owner_without_completed_payload_cannot_continue_resource_work(self):
        self.step();before=self.c.read(USER);count=len(self.deletes)
        self.deleted_identity()
        with patch.object(self.backend,'observe',side_effect=AssertionError('no provider reads')):
            with self.assertRaises(BillingStateError):self.step()
        self.assertEqual(self.c.read(USER),before)
        self.assertEqual(len(self.deletes),count);self.assertEqual(self.receipts,[])

    def test_deleted_recovery_rejects_foreign_owner_email_and_inventory(self):
        self.lose_receipt=True
        with self.assertRaises(BillingUnavailable):self.complete()
        self.deleted_identity();original=deepcopy(self.c.verify.closure_receipt_identity.return_value)
        for changes in ({'userId':str(uuid4())},{'email':'foreign@example.invalid'}):
            self.c.verify.closure_receipt_identity.return_value=original|changes
            with self.assertRaises(BillingStateError):self.step()
        self.c.verify.closure_receipt_identity.return_value=original
        with self.assertRaises(BillingStateError):self.runner.step(self.f.token,str(uuid4()))
        self.assertEqual(len(self.receipts),1)
        self.assertEqual(self.c.read(USER)['lifecycle'],'closing')

    def test_deleted_recovery_requires_server_ack_and_retries_failed_local_ack_write(self):
        self.lose_receipt=True
        with self.assertRaises(BillingUnavailable):self.complete()
        self.deleted_identity();count=len(self.deletes)
        self.lose_receipt=True
        with self.assertRaises(BillingUnavailable):self.step()
        self.assertEqual(self.c.read(USER)['lifecycle'],'closing')
        self.assertIsNone(json.loads(self.progress.read_text())['receipt'])
        with patch.object(self.preparation,'_write',side_effect=OSError('synthetic ack failure')):
            with self.assertRaises(OSError):self.step()
        self.assertEqual(self.c.read(USER)['lifecycle'],'closing')
        self.step()
        self.assertEqual(self.c.read(USER)['lifecycle'],'closed')
        self.assertEqual(len(self.deletes),count)
        self.assertTrue(all(value==self.receipts[0] for value in self.receipts))

    def test_offline_recovery_rejects_a_receipt_for_another_action(self):
        with patch.object(self.runner,'_finish',side_effect=OSError('synthetic failure')):
            with self.assertRaises(OSError):self.complete()
        original=self.preparation._read(self.progress);changed=deepcopy(original)
        changed['receipt']['action_id']=str(uuid4())
        self.preparation._write(self.progress,changed,original)
        with self.assertRaises(BillingStateError):self.runner.recover_recorded()
        self.assertEqual(self.c.read(USER)['lifecycle'],'closing')


class ClosureProviderRouteTests(unittest.TestCase):
    def test_azure_delete_is_limited_to_exact_new_target_resource_kind(self):
        azure=Azure({'deploymentTarget':'dedicated-test'})
        self.addCleanup(azure.http.session.close)
        azure._management_request=Mock(return_value=(202,{},None))
        request=str(uuid4())
        resource=azure.scope+'/providers/Microsoft.Compute/virtualMachines/editorlm-ws-bc000000'
        self.assertEqual(azure.delete_billing_resource(resource,'vm',request),(202,{},None))
        azure._management_request.assert_called_once_with('DELETE',resource+'?api-version=2024-03-01',request_id=request)
        for path,kind in ((resource,'network'),(resource+'/child','vm'),(resource+'?api-version=other','vm'),
                          (resource.replace(azure.scope,'/subscriptions/foreign/resourceGroups/foreign'),'vm')):
            with self.assertRaises(Fault):azure.delete_billing_resource(path,kind,request)
        self.assertEqual(azure._management_request.call_count,1)
        old=Azure();self.addCleanup(old.http.session.close);old._management_request=Mock()
        with self.assertRaises(Fault):old.delete_billing_resource(resource,'vm',request)
        old._management_request.assert_not_called()

    def test_coder_delete_uses_fixed_local_transition_and_keeps_404_observable(self):
        coder=Coder({'deploymentTarget':'dedicated-test'},token='private-token')
        self.addCleanup(coder.http.session.close)
        coder.http.call=Mock(return_value=(404,{},None));workspace=str(uuid4())
        self.assertEqual(coder.closure_workspace(workspace),(404,{},None))
        coder.closure_workspace(workspace,delete=True)
        coder.http.call.assert_called_with('POST',CODER+'/workspaces/'+workspace+'/builds',
            headers={'Coder-Session-Token':'private-token'},body={'transition':'delete'})
        with self.assertRaises(Fault):coder.closure_workspace(workspace+'/../other',delete=True)
        coder.workspace_name='my-workspace'
        with self.assertRaises(Fault):coder.closure_workspace(workspace,delete=True)
        self.assertEqual(coder.http.call.call_count,2)


if __name__=='__main__':unittest.main()
