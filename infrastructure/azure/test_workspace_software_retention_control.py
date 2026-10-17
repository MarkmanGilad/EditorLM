"""Controller retention evidence with real signed assignments and admission."""
from copy import deepcopy
import base64
import hashlib
import json
import re
import os
import tempfile
from pathlib import Path
import unittest
from unittest.mock import Mock,patch
import test_workspace_billing_updates as fixtures
from test_workspace_billing_bootstrap import USER
from cloud_release_contract import ReleaseError
from workspace_software_retention_control import BillingRetention,FIELD,policy,RetentionEvidence
from workspace_billing_release import BillingRelease

class RetentionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):fixtures.PreparationTests.setUpClass()
    def setUp(self):
        self.f=fixtures.PreparationTests();self.addCleanup(self.f.doCleanups);self.f.setUp()
        self.c=self.f.c;self.s=self.f.s
        self.c.configuration.update(updateActivationTestUsers=[USER],softwareRetention={'observationSeconds':600,'sampleSeconds':60})
        self.release=BillingRelease(self.c,self.s.release_configuration,storage=self.f.storage)
        self.worker=BillingRetention(self.c,self.s.provisioner,self.release)
        self.commands=[];self.after=lambda:None;self.alter=lambda value:None
        def command(name,script):
            self.commands.append(script)
            payload=json.loads(base64.b64decode(re.findall(r"base64.b64decode\('([^']+)'\)",script)[0]))
            self.assertEqual(payload['delivery'],{})
            expected=payload['expected'];result={k:expected[k] for k in ('nonce','generation','vmId','releaseId')}
            result.update(manifestSha256=expected['trust']['manifestSha256'],
                bootId=self.c.read(USER)['billingActivation']['evidence']['bootId'],action='observe',admissionGranted=False,
                details={'observation':{'status':'satisfied','reason':None,'elapsedSeconds':601,
                    'requiredSeconds':600,'checksArePointInTime':True},'selectionSha256':'a'*64,'observationRecordSha256':'b'*64})
            self.alter(result);self.after()
            return 'EDITORLM_RELEASE_OBSERVE='+json.dumps(result)
        self.c.azure.command=Mock(side_effect=command)
    def test_durable_receipt_outside_workspace_read_back_before_publication(self):
        before=self.c.read(USER)
        self.assertEqual(self.worker.observe(USER),{'action':'observed','status':'satisfied'})
        current=self.c.read(USER);receipt=current.pop(FIELD)['receipt'];self.assertEqual(current,before)
        path=self.worker.evidence.root/USER/receipt;raw=path.read_bytes()
        self.assertEqual(hashlib.sha256(raw).hexdigest()+'.json',receipt)
        saved=json.loads(raw)
        self.assertEqual(saved['userId'],USER);self.assertEqual(saved['workspaceId'],before['workspaceId'])
        self.assertEqual(saved['instanceId'],before['billingCompute']['instanceId'])
        self.assertEqual(saved['result']['generation'],before['generation'])
        self.assertEqual(saved['policy'],self.c.configuration['softwareRetention'])
        self.assertEqual(self.worker.observe(USER),{'action':'current'});self.assertEqual(len(self.commands),1)
        self.f.storage.read_link.assert_not_called()
    def test_unconfigured_or_unassigned_never_contacts_vm(self):
        self.c.configuration.pop('softwareRetention')
        self.assertEqual(self.worker.observe(USER),{'action':'disabled'})
        self.c.configuration['softwareRetention']={'observationSeconds':60,'sampleSeconds':60}
        self.c.configuration['updateActivationTestUsers']=[]
        self.assertEqual(self.worker.observe(USER),{'action':'disabled'})
        self.assertEqual(self.commands,[]);self.assertNotIn(FIELD,self.c.read(USER))
    def test_sleeping_or_busy_does_not_wake_or_observe(self):
        original=self.c.read(USER)
        for changes in ({'lifecycle':'sleeping'},{'operation':{'kind':'billing-idle'}},{'bootstrapped':False}):
            self.c._write_record(dict(original,**changes))
            self.assertEqual(self.worker.observe(USER),{'action':'deferred'})
        self.assertEqual(self.commands,[])
    def test_wrong_boot_nonce_or_false_health_claim_cannot_publish(self):
        original=self.c.read(USER)
        for change in (lambda r:r.update(nonce='0'*64),lambda r:r.update(bootId='00000000-0000-0000-0000-000000000000'),
                       lambda r:r.update(admissionGranted=0),lambda r:r.update(generation=True),
                       lambda r:r['details']['observation'].update(elapsedSeconds=1),
                       lambda r:r['details'].update(observationRecordSha256=None)):
            self.c._write_record(original);self.alter=change
            with self.assertRaisesRegex(ReleaseError,'retention_receipt_invalid'):self.worker.observe(USER)
            self.assertIsNone(self.c.read(USER)[FIELD]['receipt'])
        self.assertFalse(self.worker.evidence.root.exists())
    def test_lost_response_is_rate_limited_without_changing_user_admission(self):
        before=self.c.read(USER);self.c.azure.command.side_effect=TimeoutError
        with self.assertRaises(TimeoutError):self.worker.observe(USER)
        after=self.c.read(USER);self.assertIsNone(after.pop(FIELD)['receipt']);self.assertEqual(after,before)
        self.assertEqual(self.worker.observe(USER),{'action':'current'});self.assertEqual(self.c.azure.command.call_count,1)
    def test_changed_generation_keeps_only_historical_evidence(self):
        def race():
            record=self.c.read(USER);record['generation']+=1;self.c._write_record(record)
        self.after=race
        with self.assertRaisesRegex(ReleaseError,'retention_record_changed'):self.worker.observe(USER)
        self.assertIsNone(self.c.read(USER)[FIELD]['receipt'])
        files=list((self.worker.evidence.root/USER).glob('*.json'));self.assertEqual(len(files),1)
        self.assertEqual(json.loads(files[0].read_bytes())['result']['generation'],1)
    def test_failed_readback_cannot_publish_receipt_pointer(self):
        with patch('workspace_software_retention_control.private_document',return_value=b'corrupt'):
            with self.assertRaisesRegex(ReleaseError,'readback_failed'):self.worker.observe(USER)
        self.assertIsNone(self.c.read(USER)[FIELD]['receipt'])
    def test_unverified_predecessor_is_recorded_as_deferred(self):
        def alter(result):
            result['details'].update(observation={'status':'deferred','reason':'predecessor_unverified'},observationRecordSha256=None)
        self.alter=alter
        self.assertEqual(self.worker.observe(USER),{'action':'observed','status':'deferred'})

class RetentionEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.folder=Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.store=RetentionEvidence(self.folder/'external')
    def test_existing_receipt_is_read_back_without_replacement(self):
        name=self.store.save(USER,{'synthetic':True})
        with patch('workspace_software_retention_control.codex.atomic',side_effect=AssertionError('unexpected write')):
            self.assertEqual(self.store.save(USER,{'synthetic':True}),name)
        path=self.store.root/USER/name;path.write_bytes(b'corruption')
        with self.assertRaisesRegex(ReleaseError,'conflict'):self.store.save(USER,{'synthetic':True})
    @unittest.skipIf(os.name=='nt','POSIX ownership and link guard checked on Linux')
    def test_linked_or_public_evidence_folder_is_rejected(self):
        other=self.folder/'other';other.mkdir(mode=0o700)
        self.store.root.symlink_to(other,target_is_directory=True)
        with self.assertRaises(ValueError):self.store.save(USER,{'synthetic':True})
        self.store.root.unlink();self.store.root.mkdir(mode=0o755)
        self.store.root.chmod(0o755)  # Exercise public permissions even under umask 077.
        with self.assertRaises(ValueError):self.store.save(USER,{'synthetic':True})
        self.assertEqual(list(other.iterdir()),[])

class RetentionPolicyTests(unittest.TestCase):
    def test_explicit_bounded_policy_has_no_default_or_old_target(self):
        self.assertIsNone(policy({}))
        good={'deploymentTarget':'dedicated-test','softwareRetention':{'observationSeconds':600,'sampleSeconds':60}}
        self.assertEqual(policy(good),good['softwareRetention'])
        for changes in ({'observationSeconds':True},{'sampleSeconds':1},{'sampleSeconds':86401},{'observationSeconds':0},{'allowDelete':True}):
            value=deepcopy(good);value['softwareRetention'].update(changes)
            with self.assertRaisesRegex(ReleaseError,'retention_policy_invalid'):policy(value)
        good['deploymentTarget']='production'
        with self.assertRaisesRegex(ReleaseError,'retention_policy_invalid'):policy(good)

if __name__=='__main__':unittest.main()
