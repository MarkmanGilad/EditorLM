"""Archive execution against real local journals and synthetic ARM responses."""
from copy import deepcopy
from concurrent.futures import Future
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

import test_workspace_billing_archive as preparation
from test_workspace_billing import USER, INSTANCE, CONTROLLER, HOUR_US
from test_workspace_registration import OWNER
from workspace_billing import BillingStateError, BillingUnavailable
from workspace_billing_archive_runner import ArchiveRunner
from workspace_billing_observer import VM_API, DISK_API
from workspace_closure_inventory import NIC_API


class ArchiveRunnerTests(unittest.TestCase):
    def setUp(self):
        self.fixture=preparation.ArchivePreparationTests()
        self.fixture.setUp(); self.addCleanup(self.fixture.doCleanups)
        self.c=self.fixture.c; self.f=self.fixture.f; self.inventory=self.fixture.fixture
        self.runner=ArchiveRunner(self.fixture.archive)
        self.fixture.due()
        self.deletes=[]; self.lost_reply=False; self.pending=False; self.implicit=False
        self.c.azure.delete_billing_resource=self.delete
        self.c.azure.read_delete_activity=Mock(return_value=None)

    def delete(self,resource,kind,request):
        record=self.c.read(USER)
        self.assertEqual(record['operation']['kind'],'billing-archive')
        row=next(r for r in record['billingArchive']['steps'] if r['resource']['id']==resource)
        self.assertEqual((row['state'],row['requestId']),('submitted',request))
        self.assertIn(kind,{'vm','os_disk','network'})
        self.deletes.append((resource,kind,request))
        if self.pending: return 202,{},None
        api=VM_API if kind=='vm' else NIC_API if kind=='network' else DISK_API
        self.c.azure.responses[resource+api]=(404,None)
        if kind=='vm':
            self.f.disk.pop('managedBy',None); self.f.disk['properties']['diskState']='Unattached'
            self.inventory.os.pop('managedBy',None)
            self.inventory.nic['properties'].pop('virtualMachine',None)
            if self.implicit:
                self.c.azure.responses[self.inventory.os_id+DISK_API]=(404,None)
                self.c.azure.responses[self.inventory.nic_id+NIC_API]=(404,None)
        self.inventory.refresh_collection()
        if self.lost_reply:
            self.lost_reply=False; raise RuntimeError('synthetic response lost after deletion')
        return 202,{},None

    def step(self): return self.runner.step(USER)

    def complete(self):
        for _ in range(16):
            value=self.step()
            if value['action']=='archived': return value
        self.fail('archive did not complete')

    def test_compute_deleted_documents_and_workspace_preserved_and_capacity_released(self):
        before=self.c.read(USER)
        self.assertEqual(self.step(),{'action':'archiving'})
        self.assertEqual(self.deletes,[])
        self.complete()
        after=self.c.read(USER)
        self.assertEqual([r[1] for r in self.deletes],['vm','os_disk','network'])
        for key in ('workspaceId','coderOwnerId','diskId','diskUniqueId','filesystemUuid','diskContract','billing'):
            self.assertEqual(after.get(key),before.get(key))
        self.assertIsNone(after['vmName']); self.assertFalse(after['computeReserved'])
        self.assertTrue(after['billingArchive']['completion'])
        self.assertTrue(all(call.args[0]=='GET' for call in self.c.coder.call.call_args_list))
        saved=deepcopy(after); self.complete()
        self.assertEqual(self.c.read(USER),saved)

    def test_provider_implicit_deletion_does_not_require_extra_delete_calls(self):
        self.implicit=True; self.complete()
        self.assertEqual([r[1] for r in self.deletes],['vm'])

    def test_lost_delete_response_resumes_without_duplicate_delete(self):
        self.step(); self.lost_reply=True
        with self.assertRaises(BillingUnavailable): self.step()
        self.runner=ArchiveRunner(self.fixture.archive)
        self.complete()
        self.assertEqual(len([r for r in self.deletes if r[1]=='vm']),1)

    def test_unknown_outcome_never_repeats_or_releases_capacity(self):
        self.pending=True; self.step(); self.step()
        for _ in range(3): self.assertEqual(self.step()['state'],'pending')
        self.assertEqual(len(self.deletes),1)
        self.assertEqual(self.c.read(USER)['lifecycle'],'archiving')
        self.assertIsNone(self.c.read(USER)['billingArchive']['completion'])

    def test_stale_save_meter_and_tracker_cannot_clear_archive_fence(self):
        old=self.c.read(USER); self.step(); current=self.c.read(USER)
        old.update(operation=None,lifecycle='active',bootstrapped=True)
        self.c.save(old)
        self.assertEqual(self.fixture.power.tick(USER),{'action':'archiving'})
        self.assertIsNone(self.fixture.tracker.observe(USER))
        self.assertEqual(self.c.read(USER),current)
        self.complete(); current=self.c.read(USER)
        self.c.save(old)
        self.assertEqual(self.fixture.power.tick(USER),{'action':'archived'})
        self.assertEqual(self.c.read(USER),current)

    def test_owner_return_before_claim_cancels_candidate_but_after_claim_preserves_fence(self):
        import hashlib
        from workspace_billing_entry import BillingEntry
        entry=object.__new__(BillingEntry);entry.c=self.c;entry.p=Mock(power=self.fixture.power)
        record=self.c.read(USER)
        record.update(email='archive@example.com',key='x'*43,bridgeKeyHash=hashlib.sha256(('x'*43).encode()).hexdigest())
        self.c._write_record(record)
        entry.request(USER,record['email'])
        self.assertNotIn('billingDeallocation',self.c.read(USER))
        self.assertEqual(self.step()['action'],'wait')
        self.fixture.due();self.step()
        before=self.c.read(USER)
        entry.request(USER,record['email'])
        after=self.c.read(USER)
        for key in ('operation','billingArchive','billingDeallocation','lifecycle'):
            self.assertEqual(after[key],before[key])
        self.assertFalse(entry.reserve(USER,record['email']))
        self.complete()

    def test_competing_job_prevents_claim_and_start_waits_for_archive(self):
        self.c.jobs[USER]=Future()
        self.assertEqual(self.step(),{'action':'wait'})
        self.c.jobs[USER].set_result(None)
        # A conflicting observation reset eligibility; establish the period anew.
        self.fixture.tracker.observe(USER); self.fixture.due(); self.step()
        with patch.object(self.fixture.power.observer,'__call__',side_effect=AssertionError('unexpected provider')):
            self.assertEqual(self.fixture.power.launch(USER,OWNER),{'action':'wait'})
        self.assertEqual(self.deletes,[])

    def test_failed_claim_or_intent_write_sends_nothing(self):
        with patch.object(self.c,'_write_record',side_effect=OSError('synthetic write failure')):
            with self.assertRaises(OSError): self.step()
        self.assertEqual(self.deletes,[])
        self.step()
        with patch.object(self.c,'_write_record',side_effect=OSError('synthetic write failure')):
            with self.assertRaises(OSError): self.step()
        self.assertEqual(self.deletes,[])
        self.assertEqual(self.c.read(USER)['billingArchive']['steps'][0]['state'],'pending')

    def test_failure_after_dispatch_retains_intent_and_recovers_without_resend(self):
        self.step(); write=self.c._write_record
        def fail_ack(record):
            if record['billingArchive']['steps'][0]['state']=='accepted': raise OSError('synthetic ack write failure')
            return write(record)
        with patch.object(self.c,'_write_record',side_effect=fail_ack):
            with self.assertRaises(OSError): self.step()
        self.assertEqual(self.c.read(USER)['billingArchive']['steps'][0]['state'],'submitted')
        self.complete(); self.assertEqual(len([r for r in self.deletes if r[1]=='vm']),1)

    def test_changed_implicitly_deleted_disk_or_nic_blocks_vm_delete(self):
        self.step()
        for item,key in ((self.inventory.os,'uniqueId'),(self.inventory.nic,'resourceGuid'),(self.f.disk,'uniqueId')):
            previous=item['properties'][key]; item['properties'][key]=str(uuid4())
            with self.assertRaises(BillingStateError): self.step()
            item['properties'][key]=previous
        self.assertEqual(self.deletes,[])

    def test_new_running_observation_prevents_deletion_after_claim(self):
        self.step()
        self.f.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/running'}]
        with self.assertRaises(BillingStateError):self.step()
        self.assertEqual(self.deletes,[])
        self.assertEqual(self.c.read(USER)['operation']['kind'],'billing-archive')

    def test_provider_time_elapsed_during_candidate_reads_does_not_reject_valid_plan(self):
        def clock():
            self.f.now+=1
            return self.f.now
        self.fixture.power.meter.clock=clock
        self.complete()
        plan=self.c.read(USER)['billingArchive']['plan']
        self.assertGreater(plan['observedAtUs'],plan['deallocation']['lastObservedUs'])

    def test_missing_retained_disk_prevents_completion(self):
        self.step(); self.step()
        self.c.azure.responses[self.f.disk_id+DISK_API]=(404,None)
        self.inventory.refresh_collection()
        with self.assertRaises(BillingStateError): self.complete()
        self.assertEqual(self.c.read(USER)['lifecycle'],'archiving')

    def test_completion_save_failure_can_resume_without_provider_deletes(self):
        self.step()
        for _ in range(12):
            if all(r['state']=='done' for r in self.c.read(USER)['billingArchive']['steps']): break
            self.step()
        count=len(self.deletes); write=self.c._write_record
        def fail_finish(record):
            if record['lifecycle']=='archived': raise OSError('synthetic final write failure')
            return write(record)
        with patch.object(self.c,'_write_record',side_effect=fail_finish):
            with self.assertRaises(OSError): self.step()
        self.assertTrue(self.c.read(USER)['billingArchive']['completion'])
        self.runner=ArchiveRunner(self.fixture.archive); self.complete()
        self.assertEqual(len(self.deletes),count)

    def test_correlated_terminal_failure_is_recorded_before_new_attempt(self):
        from datetime import datetime, timezone
        from test_workspace_billing_azure_activity import event
        from workspace_billing_azure_activity import read_receipt
        self.pending=True; self.step(); self.step()
        resource,kind,request=self.deletes[0]
        value=event(request)
        value.update(resourceId=resource,eventTimestamp=datetime.fromtimestamp(self.f.now/1_000_000,timezone.utc).isoformat())
        value['operationName']['value']='Microsoft.Compute/virtualMachines/delete'
        value['httpRequest']['method']='DELETE'
        self.c.azure.read_delete_activity.side_effect=lambda rid,kind,request,since,until:read_receipt(
            lambda path:(200,{}, {'value':[value]}),self.fixture.archive.inventory.target,rid,request,since,until,
            action='microsoft.compute/virtualmachines/delete',method='DELETE')
        self.assertEqual(self.step()['state'],'working')
        row=self.c.read(USER)['billingArchive']['steps'][0]
        self.assertEqual(row['state'],'retryable')
        self.assertEqual(row['failedAttempts'][0]['requestId'],request)
        self.assertEqual(len(self.deletes),1)
        self.pending=False; self.complete()
        self.assertEqual(len([r for r in self.deletes if r[1]=='vm']),2)
        self.assertNotEqual(self.deletes[0][2],self.deletes[1][2])

    def test_lifecycle_uses_existing_worker_and_resumes_fenced_archive_after_restart(self):
        from workspace_billing_lifecycle import BillingLifecycle
        from workspace_control import Fault
        from test_workspace_billing_identity import configuration
        identity=configuration()
        self.c.configuration.update({k:identity[k] for k in ('accountDeployment','publishableKey')})
        self.c.configuration.update(idleEnabled=True,billingIdlePolicy={'revision':1,'warningMs':1800000,'disconnectMs':2700000})
        lifecycle=BillingLifecycle(self.c,Fault,self.fixture.power)
        self.addCleanup(lifecycle.executor.shutdown,wait=True)
        lifecycle.deallocation=self.fixture.tracker
        lifecycle.archive=self.fixture.archive
        lifecycle.archive_runner=self.runner
        lifecycle._submit=Mock(return_value=True)
        self.f.now-=HOUR_US; self.fixture.monotonic-=HOUR_US*1000
        lifecycle.tick(); lifecycle._submit.assert_called_once_with(USER,lifecycle.retain_trial)
        lifecycle._submit.reset_mock()
        self.f.now+=HOUR_US; self.fixture.monotonic+=HOUR_US*1000
        lifecycle.tick(); lifecycle._submit.assert_called_once_with(USER,self.runner.step)
        self.step()
        restarted=BillingLifecycle(self.c,Fault,self.fixture.power)
        self.addCleanup(restarted.executor.shutdown,wait=True)
        restarted._submit=Mock(return_value=True)
        restarted.tick()
        restarted._submit.assert_called_once_with(USER,restarted.archive_runner.step)
        self.runner=restarted.archive_runner
        self.complete()

    def test_real_archive_then_restore_keeps_disk_and_creates_new_metered_incarnation(self):
        import base64
        from workspace_rebuild import disk_binding
        from workspace_trial_history import start,advance,receipt
        from workspace_trial_history_control import stop_record,continuity
        previous=self.c.read(USER);disk=disk_binding(previous,restore=True)
        watched=advance(start(None,disk,USER,str(uuid4()),17,origin=disk),action='seal',seal='a'*64)
        stopped=dict(kind='billing-idle',id=str(uuid4()),ticket='a'*64,phase='submitted',
            binding=dict(instanceId=previous['billingCompute']['instanceId'],cycleId=previous['billing']['cycle_id'],
                vmId=previous['billingCompute']['azureVmId'],generation=previous['generation'],bootId=USER))
        previous['billingTrialHistoryStop']=stop_record(previous,stopped,receipt(watched))
        previous['billingIdleLast']=dict(operation=stopped,outcome='deallocated',observedAtUs=self.f.now)
        self.c._write_record(previous)
        self.complete(); archived=self.c.read(USER)
        self.assertEqual(continuity(archived),receipt(watched))
        self.c.configuration.update(imageVersionId=self.f.root+'Microsoft.Compute/galleries/editorlmTestGallery/images/editorlmWorkspace/versions/2.6.48',
            sshPublicKey='ssh-ed25519 '+'a'*44)
        self.f.accounts.provisioning_offer=self.f.registry.provisioning_offer
        self.f.accounts.bind_workspace=self.f.registry.bind_workspace
        read=self.c.azure.call; calls=[]
        def transport(method,path,body=None):
            if method=='GET':return read(method,path)
            record=self.c.read(USER)
            self.assertEqual(record['operation']['phase'],'submitted')
            self.assertEqual(record['billing']['current']['receipt']['state'],'reserved')
            self.assertEqual(method,'PUT'); calls.append(deepcopy(body))
            compute=record['billingCompute']
            self.f.vm['tags']['billingInstanceId']=compute['instanceId']
            self.f.vm['properties']['vmId']=CONTROLLER
            self.f.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/running'}]
            self.f.disk['managedBy']=self.f.vm_id; self.f.disk['properties']['diskState']='Attached'
            self.f.deployment_id=self.f.root+'Microsoft.Resources/deployments/'+compute['deploymentName']
            self.f.deployment={'id':self.f.deployment_id,'properties':{'provisioningState':'Succeeded'}}
            self.f.publish_vm()
            self.inventory.os['managedBy']=self.f.vm_id
            self.inventory.os['properties']['uniqueId']=str(uuid4())
            self.inventory.nic['properties']['virtualMachine']={'id':self.f.vm_id}
            self.inventory.nic['properties']['resourceGuid']=str(uuid4())
            self.c.azure.responses[self.inventory.os_id+DISK_API]=(200,self.inventory.os)
            self.c.azure.responses[self.inventory.nic_id+NIC_API]=(200,self.inventory.nic)
            self.inventory.refresh_collection()
            return 202,{},{}
        self.c.azure.call=transport
        self.assertEqual(self.fixture.power.launch(USER,OWNER)['action'],'continue')
        current=self.c.read(USER)
        self.assertEqual(current['generation'],2)
        self.assertEqual(current['lifecycle'],'restoring')
        self.assertFalse(current['bootstrapped'])
        self.assertNotEqual(current['billingCompute']['instanceId'],archived['billingCompute']['instanceId'])
        self.assertEqual(current['billingArchive'],archived['billingArchive'])
        self.assertEqual(current['billingTrialHistoryStop'],archived['billingTrialHistoryStop'])
        resumed=start(watched,disk_binding(current,restore=True),str(uuid4()),str(uuid4()),17,
            continuity=continuity(current))
        self.assertTrue(resumed['completeHistory'])
        for field in ('workspaceId','diskId','diskUniqueId','filesystemUuid'):
            self.assertEqual(current[field],archived[field])
        self.assertEqual(len(calls),1)
        resources={r['type']:r for r in calls[0]['properties']['template']['resources']}
        self.assertNotIn('Microsoft.Compute/disks',resources)
        vm=resources['Microsoft.Compute/virtualMachines']
        self.assertEqual(vm['properties']['storageProfile']['dataDisks'][0]['managedDisk']['id'],self.f.disk_id)
        script=base64.b64decode(vm['properties']['osProfile']['customData']).decode()
        self.assertIn(INSTANCE,script); self.assertNotIn('mkfs',script)
        # A later archive must pin the new incarnation and retain the original
        # completed journal as history, without changing the document identity.
        self.f.now+=HOUR_US//4
        self.f.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/deallocated'}]
        self.assertEqual(self.fixture.power.tick(USER)['action'],'closed')
        current=self.c.read(USER);current.update(lifecycle='sleeping',bootstrapped=False)
        self.c._write_record(current)
        self.fixture.tracker.observe(USER);self.fixture.due();self.complete()
        again=self.c.read(USER)
        self.assertEqual(again['billingArchiveHistory'],[archived['billingArchive']])
        self.assertNotEqual(again['billingArchive']['id'],archived['billingArchive']['id'])
        self.assertEqual(again['billingArchive']['plan']['context']['generation'],2)
        self.assertEqual(again['diskUniqueId'],archived['diskUniqueId'])
        # The later synthetic stop bypassed the guest protocol. Reusing an old
        # controller receipt cannot make the now-watching disk history complete.
        self.assertFalse(start(resumed,disk,str(uuid4()),str(uuid4()),17,
            continuity=continuity(again))['completeHistory'])


if __name__=='__main__': unittest.main()
