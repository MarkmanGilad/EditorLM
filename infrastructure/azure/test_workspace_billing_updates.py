"""Real credit activation plus signed maintenance leases; no live providers."""
import base64
from copy import deepcopy
import hashlib
import json
import time
import unittest
from unittest.mock import Mock

import test_workspace_billing_activation as activation
from test_workspace_billing_bootstrap import USER, EMAIL
from test_workspace_billing import INSTANCE
from workspace_billing_updates import preparation_services
from workspace_control import Control
from workspace_http import Fault


class PreparationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):activation.ActivationTests.setUpClass()

    def setUp(self):
        self.a=activation.ActivationTests();self.addCleanup(self.a.doCleanups);self.a.setUp()
        self.assertEqual(self.a.advance(),{'action':'ready'})
        self.s=self.a.s;self.c=self.s.store;self.f=self.s.f
        from types import MethodType,SimpleNamespace
        import threading
        self.c.verified_workspace=MethodType(Control.verified_workspace,self.c)
        from workspace_control import Azure
        for method in ('vm','owned_vm','power'):
            setattr(self.c.azure,method,MethodType(getattr(Azure,method),self.c.azure))
        self.c.workspace_name='integration-workspace'
        self.c.jobs={};self.c.lifecycle_manager=SimpleNamespace(jobs={})
        self.c.transfers=SimpleNamespace(lock=threading.RLock(),records=lambda:[])
        self.now=time.time();self.objects={};self.storage=Mock()
        self.storage.read.side_effect=lambda name:self.objects[name]
        self.storage.read_link.side_effect=lambda name,seconds:'https://steditorlmtestc05ec920.blob.core.windows.net/releases/'+name+'?sp=r&spr=https&sr=b&sig=fixture'
        initial=self.publish(self.f.manifest)
        record=self.c.read(USER);record['billingEntry']=True
        record['billingRelease']={'schemaVersion':1,'pointer':initial,'trust':record['releaseTrust']}
        self.c._write_record(record);self.c.configuration['updateTestUsers']=[USER]
        self.updates,self.broker=preparation_services(self.c,self.s.release_configuration,storage=self.storage,clock=lambda:self.now)
        self.identity=self.updates.enroll(USER)

    def publish(self,manifest):
        raw=self.f.sign(manifest);ring=self.f.keyring
        pointer={'releaseId':manifest['releaseId'],'highestSequence':manifest['sequence'],
                 'manifestSha256':hashlib.sha256(base64.b64decode(json.loads(raw)['payload'])).hexdigest(),
                 'manifestBlob':'manifests/'+hashlib.sha256(raw).hexdigest()+'.json',
                 'keyringBlobSha256':hashlib.sha256(ring).hexdigest()}
        self.objects['channels/sandbox.json']=json.dumps(pointer).encode()
        self.objects[pointer['manifestBlob']]=raw
        self.objects['keyrings/'+pointer['keyringBlobSha256']+'.json']=ring
        return pointer

    def candidate(self):
        manifest=deepcopy(self.f.manifest);manifest.update(sequence=2,releaseId='credit-update-2')
        self.publish(manifest)
        return self.broker.poll(self.identity,{})

    def test_current_signed_release_needs_no_assignment_or_download_links(self):
        self.assertEqual(self.broker.poll(self.identity,{}),{'schemaVersion':1,'status':'current','releaseId':self.f.manifest['releaseId']})
        self.assertIsNone(self.c.read(USER)['billingMaintenance']['operation'])
        self.storage.read_link.assert_not_called()

    def test_replacement_opt_in_disables_the_old_preparation_identity(self):
        self.c.configuration['replacementTestUsers'] = [USER]
        before = self.c.read(USER)
        with self.assertRaises(Fault): self.updates.enroll(USER)
        with self.assertRaises(Fault): self.broker.poll(self.identity, {})
        self.assertEqual(self.c.read(USER), before)
        self.storage.read_link.assert_not_called()

    def test_preparation_leases_do_not_occupy_financial_operation_or_close_editor(self):
        before=self.c.read(USER);reply=self.candidate();ticket=reply['ticket']
        self.assertEqual(reply['status'],'assigned')
        for n,phase in enumerate(('downloading','prepared'),1):
            self.assertEqual(self.updates.report(ticket,{'reportNumber':n,'phase':phase,'manifestSha256':reply['manifestSha256']}),{'accepted':True,'independentlyVerified':False})
        after=self.c.read(USER)
        self.assertIsNone(after['operation'])
        self.assertEqual(after['billingMaintenance']['operation']['phase'],'prepared')
        self.assertTrue(Control.ready(self.c,after))
        for key in ('billingRelease','billingSoftware','billingActivation','releaseTrust','billingFunding','billingCompute'):
            self.assertEqual(after[key],before[key])
        self.assertNotIn(ticket,json.dumps(after));self.assertNotIn(self.identity,json.dumps(after))
        self.assertTrue(self.a.permit.exists());self.assertTrue(all(self.a.services.values()))
        for path,data in self.f.personal.items():self.assertEqual(__import__('pathlib').Path(path).read_bytes(),data)
        delivery=self.broker.delivery(ticket)
        self.assertEqual(delivery['manifestSha256'],reply['manifestSha256'])

    def test_project_transfer_activity_does_not_block_immutable_preparation(self):
        self.c.transfers.records=lambda:[{'senderUserId':USER,'status':'awaiting_upload'}]
        self.c.jobs[USER]=Mock(done=Mock(return_value=False))
        self.assertEqual(self.candidate()['status'],'assigned')
        self.assertTrue(Control.ready(self.c,self.c.read(USER)))
        self.assertTrue(self.a.permit.exists())

    def test_guest_cannot_activate_or_claim_completed_update(self):
        reply=self.candidate();ticket=reply['ticket']
        for n,phase in enumerate(('downloading','prepared'),1):
            self.updates.report(ticket,{'reportNumber':n,'phase':phase,'manifestSha256':reply['manifestSha256']})
        before=self.c.read(USER)
        for phase in ('applying','complete','rolled_back'):
            with self.subTest(phase=phase),self.assertRaisesRegex(Fault,'activation_unavailable'):
                self.updates.report(ticket,{'reportNumber':3,'phase':phase,'manifestSha256':reply['manifestSha256']})
            self.assertEqual(self.c.read(USER),before)
        forged=self.updates.c.read(USER);forged['operation']['phase']='applying';forged['operation']['activationStarted']=True
        with self.assertRaisesRegex(Fault,'activation_unavailable'):self.updates.c.save(forged)
        self.assertEqual(self.c.read(USER),before)

    def test_stale_ordinary_record_cannot_erase_preparation_or_restore_rotated_identity(self):
        stale=self.c.read(USER);self.candidate();pending=deepcopy(self.c.read(USER)['billingMaintenance'])
        self.c.save(stale)
        self.assertEqual(self.c.read(USER)['billingMaintenance'],pending)
        replacement=self.updates.enroll(USER)
        with self.assertRaises(Fault):self.broker.poll(self.identity,{})
        self.assertNotEqual(replacement,self.identity)
        rotated=deepcopy(self.c.read(USER)['billingMaintenance'])
        self.c.save(stale);self.assertEqual(self.c.read(USER)['billingMaintenance'],rotated)

    def test_pending_financial_operation_blocks_maintenance_without_changing_its_intent(self):
        reply=self.candidate();before=self.c.read(USER)
        before['operation']={'kind':'billing-idle','sentinel':'preserve'};self.c._write_record(before)
        for action in (lambda:self.broker.poll(self.identity,{'ticket':reply['ticket']}),
                       lambda:self.broker.delivery(reply['ticket']),lambda:self.updates.enroll(USER)):
            with self.assertRaisesRegex(Fault,'operation_pending'):action()
            self.assertEqual(self.c.read(USER),before)

    def test_replaced_generation_rejects_old_identity_and_archives_its_journal_on_enrollment(self):
        self.candidate();before=self.c.read(USER);old=deepcopy(before['billingMaintenance'])
        replacement=deepcopy(before);replacement['generation']=2
        for field in ('billingSoftware','billingBootstrap','billingActivation'):
            replacement[field]['binding']['generation']=2
        # Native ownership is still checked by enrollment; the fixture uses the
        # same synthetic VM to isolate generation-bound credential rejection.
        self.c._write_record(replacement)
        with self.assertRaises(Fault):self.broker.poll(self.identity,{})
        self.updates.enroll(USER)
        after=self.c.read(USER)
        self.assertEqual(after['billingMaintenanceHistory'],[old])
        self.assertIsNone(after['billingMaintenance']['operation'])
        self.assertEqual(after['billingMaintenance']['binding']['generation'],2)

    def test_unapproved_account_and_incompatible_signed_core_get_no_links(self):
        self.c.configuration['updateTestUsers']=[]
        with self.assertRaises(Fault):self.broker.poll(self.identity,{})
        with self.assertRaises(Fault):self.updates.enroll(USER)
        self.c.configuration['updateTestUsers']=[USER]
        manifest=deepcopy(self.f.manifest);manifest.update(sequence=2,releaseId='without-credit-core')
        manifest['components']=[item for item in manifest['components'] if item['id']!='editorlm-core']
        self.publish(manifest)
        with self.assertRaisesRegex(ValueError,'credit_core_release_required'):self.broker.poll(self.identity,{})
        self.storage.read_link.assert_not_called()
        self.assertIsNone(self.c.read(USER)['billingMaintenance']['operation'])

    def test_lost_assignment_write_reply_retains_complete_signed_lease(self):
        from unittest.mock import patch
        original=self.c._write_record
        calls=[]
        def lost(record):
            original(record);calls.append(deepcopy(record))
            raise OSError('synthetic lost durable write acknowledgement')
        with patch.object(self.c,'_write_record',side_effect=lost):
            with self.assertRaises(OSError):self.candidate()
        self.assertEqual(len(calls),1)
        op=self.c.read(USER)['billingMaintenance']['operation']
        self.assertEqual(op['releasePointer']['releaseId'],'credit-update-2')
        self.assertEqual(op['releaseTrust']['manifestSha256'],op['manifestSha256'])
        recovered=self.broker.poll(self.identity,{})
        self.assertEqual(recovered['phase'],'issued')
        self.assertEqual(self.broker.delivery(recovered['ticket'])['manifestSha256'],op['manifestSha256'])
        self.assertIsNone(self.c.read(USER)['operation'])

    def test_corrupt_maintenance_record_is_refused_intact(self):
        original=self.c.read(USER)
        for key,value in (('schemaVersion',True),('binding',{'generation':1,'instanceId':'invalid'})):
            record=deepcopy(original);record['billingMaintenance'][key]=value
            self.c._write_record(record)
            with self.assertRaisesRegex(Fault,'maintenance_state_invalid'):self.broker.poll(self.identity,{})
            self.assertEqual(self.c.read(USER),record)

    def test_projection_cannot_overwrite_a_concurrently_changed_journal(self):
        stale=self.updates.c.read(USER);self.candidate();before=self.c.read(USER)
        with self.assertRaisesRegex(Fault,'record_stale'):self.updates.c.save(stale)
        self.assertEqual(self.c.read(USER),before)


if __name__=='__main__':unittest.main()
