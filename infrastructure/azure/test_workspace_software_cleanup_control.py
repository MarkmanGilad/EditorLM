"""Fenced cleanup with real credit admission/assignment and synthetic guest I/O."""
from copy import deepcopy
import base64
import json
import re
import unittest
from unittest.mock import Mock,patch
import test_workspace_software_retention_control as observation
from test_workspace_billing_bootstrap import USER
from workspace_software_cleanup_control import BillingSoftwareCleanup,KIND
from cloud_release_contract import ReleaseError

BOOT='99999999-9999-4999-8999-999999999999'

class CleanupControlTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):observation.RetentionTests.setUpClass()
    def setUp(self):
        self.f=observation.RetentionTests();self.addCleanup(self.f.doCleanups);self.f.setUp()
        self.c=self.f.c;self.p=self.f.s.provisioner
        self.f.worker.observe(USER)
        record=self.c.read(USER);record.update(bootstrapped=False,status='pending',lifecycle='starting')
        record.pop('billingAdmission',None);self.c._write_record(record)
        self.before=self.c.read(USER)
        self.c.configuration['softwareCleanupEnabled']=True
        self.worker=BillingSoftwareCleanup(self.c,self.p,self.f.release)
        self.requests=[];self.after=lambda:None;self.alter=lambda result:None;self.lose=False
        def command(name,script):
            payload=json.loads(base64.b64decode(re.findall(r"base64.b64decode\('([^']+)'\)",script)[0]))
            self.requests.append(payload);expected=payload['expected'];request=payload['cleanupRequest']
            self.assertEqual(payload['delivery'],{})
            self.assertEqual(self.c.read(USER)['operation']['kind'],KIND)
            result={k:expected[k] for k in ('nonce','generation','vmId','releaseId')}
            result.update(manifestSha256=expected['trust']['manifestSha256'],bootId=BOOT,
                action='cleanup_cycle',admissionGranted=False,
                details={'phase':'complete','directoriesRemoved':1,'operationId':request['operationId'],'receipt':'c'*64+'.json'})
            self.alter(result);self.after()
            if self.lose:self.lose=False;raise TimeoutError('lost completed response')
            return 'EDITORLM_RELEASE_CLEANUP_CYCLE='+json.dumps(result)
        self.c.azure.command=Mock(side_effect=command)
    def test_cleanup_publishes_external_receipt_before_releasing_operation(self):
        self.assertIsNone(self.worker.begin(USER))
        record=self.c.read(USER);self.assertIsNone(record['operation'])
        self.assertFalse(record['bootstrapped']);self.assertNotIn('billingAdmission',record)
        self.assertEqual(record['releaseTrust'],self.before['releaseTrust'])
        saved=record['billingSoftwareCleanupLast'];path=self.worker.evidence.root/USER/saved['receipt']
        evidence=json.loads(path.read_bytes());self.assertEqual(evidence['result']['details']['operationId'],saved['operationId'])
        self.assertEqual(evidence['result']['details']['directoriesRemoved'],1)
        self.assertEqual(len(self.requests),1)
    def test_lost_completed_reply_resumes_same_operation_nonce_and_evidence(self):
        self.lose=True
        with self.assertRaises(TimeoutError):self.worker.begin(USER)
        op=deepcopy(self.c.read(USER)['operation']);self.assertEqual(op['kind'],KIND)
        self.assertIsNone(self.worker.resume(USER))
        self.assertEqual(self.requests[0]['cleanupRequest'],self.requests[1]['cleanupRequest'])
        self.assertEqual(self.requests[0]['expected'],self.requests[1]['expected'])
        self.assertEqual(self.c.read(USER)['billingSoftwareCleanupLast']['operationId'],op['id'])
    def test_disabled_active_or_busy_never_claims_cleanup(self):
        self.c.configuration['softwareCleanupEnabled']=False;self.assertIsNone(self.worker.begin(USER))
        self.c.configuration['softwareCleanupEnabled']=True
        for changes in ({'bootstrapped':True},{'operation':{'kind':'billing-idle'}}):
            self.c._write_record(dict(self.before,**changes));self.assertIsNone(self.worker.begin(USER))
        self.assertEqual(self.requests,[])
    def test_stale_export_does_not_block_entry_before_claiming_operation(self):
        record=self.c.read(USER);record['billingActivation']['evidence']['bootId']=BOOT;self.c._write_record(record)
        self.assertIsNone(self.worker.begin(USER));self.assertIsNone(self.c.read(USER)['operation'])
        self.assertEqual(self.requests,[])
    def test_wrong_nonce_boot_or_operation_receipt_keeps_fence(self):
        for change in (lambda r:r.update(nonce='0'*64),lambda r:r.update(bootId=self.before['billingActivation']['evidence']['bootId']),
                       lambda r:r['details'].update(operationId='0'*32),lambda r:r['details'].update(directoriesRemoved=True)):
            self.c._write_record(self.before);self.alter=change
            with self.assertRaisesRegex(ReleaseError,'receipt_invalid'):self.worker.begin(USER)
            self.assertEqual(self.c.read(USER)['operation']['kind'],KIND)
            self.assertNotIn('billingSoftwareCleanupLast',self.c.read(USER))
    def test_failed_external_readback_keeps_operation_and_closed_admission(self):
        with patch.object(self.worker.evidence,'save',side_effect=OSError('disk failure')):
            with self.assertRaises(OSError):self.worker.begin(USER)
        self.assertEqual(self.c.read(USER)['operation']['kind'],KIND)
        self.assertIsNone(self.worker.resume(USER));self.assertIsNone(self.c.read(USER)['operation'])
    def test_background_and_entry_retry_cannot_issue_two_commands(self):
        def concurrent():self.assertEqual(self.worker.resume(USER),{'action':'wait'})
        self.after=concurrent
        self.assertIsNone(self.worker.begin(USER));self.assertEqual(len(self.requests),1)
    def test_verified_pre_mutation_deferral_unfences_without_claiming_deletion(self):
        def defer(result):
            result['bootId']=self.before['billingActivation']['evidence']['bootId']
            result['details']={'phase':'deferred','directoriesRemoved':0,
                'operationId':result['details']['operationId'],'reason':'retention_cleanup_requires_new_boot'}
        self.alter=defer
        self.assertIsNone(self.worker.begin(USER));self.assertIsNone(self.c.read(USER)['operation'])
        self.assertFalse(self.c.read(USER)['bootstrapped'])

    def test_disabled_policy_still_allows_exact_inflight_recovery(self):
        self.lose=True
        with self.assertRaises(TimeoutError):self.worker.begin(USER)
        self.c.configuration['softwareCleanupEnabled']=False
        self.c.configuration.pop('softwareRetention')
        self.c.configuration['updateActivationTestUsers']=[]
        self.assertIsNone(self.worker.resume(USER))
        self.assertIsNone(self.c.read(USER)['operation'])

    def test_unexpected_deallocation_preserves_fence_without_background_wake(self):
        self.lose=True
        with self.assertRaises(TimeoutError):self.worker.begin(USER)
        op=deepcopy(self.c.read(USER)['operation'])
        self.f.s.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/deallocated'}]
        self.assertEqual(self.worker.resume(USER),{'action':'wait'})
        self.assertEqual(self.c.read(USER)['operation'],op)
        self.assertEqual(len(self.requests),1)

    def stop_with_pending_cleanup(self):
        self.lose=True
        with self.assertRaises(TimeoutError):self.worker.begin(USER)
        self.f.s.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/deallocated'}]
        return deepcopy(self.c.read(USER)['operation'])

    def test_owner_wakes_same_machine_and_recovers_original_cleanup(self):
        from test_workspace_registration import OWNER
        op=self.stop_with_pending_cleanup();before=self.c.read(USER)
        self.assertIsNone(self.worker.resume(USER,owner_token=OWNER))
        after=self.c.read(USER)
        self.assertIsNone(after['operation']);self.assertNotIn('billingSoftwareCleanupWake',after)
        self.assertEqual(after['billingCompute'],before['billingCompute'])
        self.assertEqual(after['generation'],before['generation'])
        self.assertEqual(after['billingSoftwareCleanupLast']['operationId'],op['id'])
        self.assertNotEqual(after['billing']['cycle_id'],before['billing']['cycle_id'])
        self.assertFalse(after['bootstrapped']);self.assertNotIn('billingAdmission',after)
        self.assertEqual(self.requests[0]['cleanupRequest'],self.requests[1]['cleanupRequest'])

    def test_unknown_owner_cannot_wake_pending_cleanup(self):
        self.stop_with_pending_cleanup();before=self.c.read(USER)
        self.c.verify.identity.return_value=(BOOT,'other@example.com')
        with self.assertRaisesRegex(ReleaseError,'owner_invalid'):self.worker.resume(USER,owner_token='not-the-owner')
        self.assertEqual(self.c.read(USER)['operation'],before['operation'])
        self.assertEqual(self.f.s.vm['properties']['instanceView']['statuses'],[{'code':'PowerState/deallocated'}])
        self.assertEqual(len(self.requests),1)

    def test_lost_start_reply_is_observed_without_repeating_start(self):
        from test_workspace_registration import OWNER
        op=self.stop_with_pending_cleanup();calls=len(self.f.s.calls)
        self.f.s.lost=True
        self.assertEqual(self.worker.resume(USER,owner_token=OWNER),{'action':'wait'})
        current=self.c.read(USER)
        self.assertEqual(current['operation']['kind'],'billing-power')
        self.assertEqual(current['operation']['phase'],'submitted')
        self.assertEqual(current['billingSoftwareCleanupWake']['cleanup'],op)
        self.f.s.lost=False
        self.assertIsNone(self.worker.resume(USER))
        self.assertEqual(len(self.f.s.calls),calls+1)
        self.assertEqual(self.c.read(USER)['billingSoftwareCleanupLast']['operationId'],op['id'])

    def test_denied_credits_leave_original_cleanup_and_machine_stopped(self):
        from test_workspace_registration import OWNER
        op=self.stop_with_pending_cleanup();calls=len(self.f.s.calls)
        self.f.s.accounts.admission_denied=True
        self.assertEqual(self.worker.resume(USER,owner_token=OWNER),{'action':'denied'})
        self.assertEqual(self.c.read(USER)['operation'],op)
        self.assertNotIn('billingSoftwareCleanupWake',self.c.read(USER))
        self.assertEqual(len(self.f.s.calls),calls);self.assertEqual(len(self.requests),1)

    def test_power_completion_never_persists_an_empty_operation_slot(self):
        from test_workspace_registration import OWNER
        op=self.stop_with_pending_cleanup();writes=[];write=self.c._write_record
        def tracked(record):
            writes.append(deepcopy(record));return write(record)
        with patch.object(self.c,'_write_record',side_effect=tracked):
            self.assertIsNone(self.worker.resume(USER,owner_token=OWNER))
        child=[i for i,r in enumerate(writes) if r.get('billingSoftwareCleanupWake') is not None]
        self.assertTrue(child)
        restored=writes[max(child)+1]
        self.assertEqual(restored['operation'],op)
        self.assertNotIn('billingSoftwareCleanupWake',restored)
        self.assertTrue(all(r.get('operation') is not None or r.get('billingSoftwareCleanupLast') is not None for r in writes))

    def test_corrupt_exported_observation_prevents_owner_wake(self):
        from test_workspace_registration import OWNER
        op=self.stop_with_pending_cleanup();calls=len(self.f.s.calls)
        path=self.worker.evidence.root/USER/op['observationReceipt'];path.write_bytes(b'{}')
        with self.assertRaisesRegex(ReleaseError,'cleanup_evidence_invalid'):self.worker.resume(USER,owner_token=OWNER)
        self.assertEqual(len(self.f.s.calls),calls)
        self.assertEqual(self.c.read(USER)['operation'],op)

    def test_corrupt_cleanup_parent_blocks_prepared_start_before_dispatch(self):
        from test_workspace_registration import OWNER
        self.stop_with_pending_cleanup();calls=len(self.f.s.calls)
        self.f.s.accounts.idle_unavailable=True
        self.assertEqual(self.worker.resume(USER,owner_token=OWNER),{'action':'wait'})
        record=self.c.read(USER);self.assertEqual(record['operation']['phase'],'prepared')
        record['billingSoftwareCleanupWake']['vmId']=BOOT;self.c._write_record(record)
        self.f.s.accounts.idle_unavailable=False
        with self.assertRaisesRegex(ReleaseError,'cleanup_wake_invalid'):self.p.power.tick(USER)
        self.assertEqual(len(self.f.s.calls),calls)

    def test_new_coordinator_resumes_persisted_owner_intent_and_same_cleanup(self):
        from test_workspace_registration import OWNER
        op=self.stop_with_pending_cleanup()
        self.f.s.accounts.idle_unavailable=True
        self.assertEqual(self.worker.resume(USER,owner_token=OWNER),{'action':'wait'})
        self.assertEqual(self.c.read(USER)['operation']['phase'],'prepared')
        replacement=BillingSoftwareCleanup(self.c,self.p,self.f.release)
        self.f.s.accounts.idle_unavailable=False
        self.assertIsNone(replacement.resume(USER))
        self.assertEqual(self.c.read(USER)['billingSoftwareCleanupLast']['operationId'],op['id'])
        self.assertNotIn('billingSoftwareCleanupWake',self.c.read(USER))

    def test_generic_power_store_cannot_clear_or_replace_cleanup_child(self):
        from test_workspace_registration import OWNER
        from workspace_control import Fault
        self.stop_with_pending_cleanup();self.f.s.accounts.idle_unavailable=True
        self.assertEqual(self.worker.resume(USER,owner_token=OWNER),{'action':'wait'})
        original=self.c.read(USER);op=deepcopy(original['operation'])
        for proposed in (None,dict(op,id=BOOT)):
            record=deepcopy(original);record['operation']=proposed
            with self.assertRaises(Fault):self.c.save_billing_power(record,op)
            self.assertEqual(self.c.read(USER)['operation'],op)

    def test_changed_generation_cannot_receive_historical_cleanup_result(self):
        def changed():
            record=self.c.read(USER);record['generation']+=1;self.c._write_record(record)
        self.after=changed
        with self.assertRaisesRegex(ReleaseError,'controller_changed'):self.worker.begin(USER)
        self.assertNotIn('billingSoftwareCleanupLast',self.c.read(USER))
        self.assertEqual(self.c.read(USER)['operation']['kind'],KIND)

if __name__=='__main__':unittest.main()
