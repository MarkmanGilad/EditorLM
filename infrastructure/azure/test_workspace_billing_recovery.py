"""Real signed restoration followed by the existing funded editor admission."""
from copy import deepcopy
import hashlib
import json
import os
from unittest.mock import Mock
from uuid import uuid4
import unittest

import test_workspace_billing_activation as fixtures
from test_workspace_billing_bootstrap import USER, EMAIL
from cloud_release_contract import verify_release, verify_failure_recovery, ReleaseError
from cloud_release_generation import install_generation, recover_generation
from cloud_release_inspection import inspect_installation, inventory_fingerprint
from workspace_billing import admission_current
from workspace_billing_recovery import installed_trust
from workspace_billing_release import BillingRelease
from workspace_billing_software import expectations


class RecoveryAdmissionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):fixtures.ActivationTests.setUpClass()

    def setUp(self):
        self.a=fixtures.ActivationTests();self.a.setUp();self.addCleanup(self.a.doCleanups)
        self.s=self.a.s;self.f=self.s.f;self.c=self.s.store
        record=self.c.read(USER);self.previous=deepcopy(record['releaseTrust'])
        failed=deepcopy(self.f.manifest);failed.update(sequence=2,releaseId='failed-before-admission')
        failed['failureRecovery']={'mode':'restore-verified-previous','previousReleases':[{
            'releaseId':self.f.manifest['releaseId'],'sequence':1,'manifestSha256':self.previous['manifestSha256']}]}
        raw=self.f.sign(failed)
        config=self.s.release_configuration
        _,floor=verify_release(raw,self.f.keyring,config['trustAnchor'],config['node'],channel='sandbox',base=config['base'],state=self.previous)
        with self.assertRaisesRegex(ReleaseError,'health_unknown_or_failed'):
            install_generation(raw,self.f.keyring,config['trustAnchor'],
                {item['id']:self.f.base/(item['id']+'.archive') for item in failed['components']},
                generation=record['generation'],state_dir=self.f.state,root=self.f.root,home=self.f.home,
                node=config['node'],channel='sandbox',base=config['base'],activity=self.a.closed,health=lambda _:False)
        recover_generation(generation=record['generation'],state_dir=self.f.state,root=self.f.root,home=self.f.home,
                           activity=self.a.closed,health=lambda:True)
        _,proof=verify_failure_recovery(raw,self.f.keyring,self.s.raw,self.f.keyring,config['trustAnchor'],config['node'],
            channel='sandbox',base=config['base'],failed_state=floor,previous_state=self.previous)
        expected=expectations(self.f.manifest,self.previous,record,'d'*64)
        if os.name=='nt':
            for item,component in zip(expected['components'],self.f.manifest['components']):
                item['inventory']=inventory_fingerprint(component['files'],posix=False)
        counts=inspect_installation(expected,root=self.f.root,home=self.f.home,state=self.f.state,recovery=proof)
        evidence={key:expected[key] for key in ('nonce','generation','vmId','releaseId')}
        evidence.update(counts,manifestSha256=self.previous['manifestSha256'],failedManifestSha256=floor['manifestSha256'],activationState='restored')
        self.objects={}
        def assignment(raw,trust,release_id):
            name='manifests/'+hashlib.sha256(raw).hexdigest()+'.json';self.objects[name]=raw
            ring_hash=hashlib.sha256(self.f.keyring).hexdigest();self.objects['keyrings/'+ring_hash+'.json']=self.f.keyring
            return {'schemaVersion':1,'trust':trust,'pointer':dict(trust,releaseId=release_id,manifestBlob=name,keyringBlobSha256=ring_hash)}
        old=assignment(self.s.raw,self.previous,self.f.manifest['releaseId'])
        selected=assignment(raw,floor,failed['releaseId'])
        record.update(billingEntry=True,releaseTrust=floor,billingRelease=selected,billingRecovery={
            'schemaVersion':1,'updateId':str(uuid4()),'binding':deepcopy(record['billingSoftware']['binding']),
            'previousRelease':old,'proof':proof,'evidence':evidence,'verifiedAtUs':self.s.now})
        # The future update coordinator owns this private scoped write. This
        # fixture supplies actual verified signature/file evidence, not a guest
        # phase report; no public route can create a recovery receipt.
        self.c._write_record(record)
        self.before=deepcopy(record)
        self.storage=Mock();self.storage.read.side_effect=lambda name:self.objects[name]
        self.releases=BillingRelease(self.c,config,storage=self.storage)

    def test_recovered_release_is_reverified_and_admitted_without_lowering_floor(self):
        selected=self.releases.select(USER)
        self.assertEqual(selected['trust'],self.previous)
        self.assertEqual(self.c.read(USER)['releaseTrust'],self.before['releaseTrust'])
        with self.assertRaisesRegex(ReleaseError,'requires_existing_software'):self.releases.delivery(USER,selected)
        self.storage.read_link.assert_not_called()
        self.assertEqual(self.a.advance(),{'action':'ready'})
        after=self.c.read(USER)
        self.assertEqual(after['releaseTrust'],self.before['releaseTrust'])
        self.assertEqual(after['billingActivation']['trust'],self.previous)
        self.assertTrue(admission_current(after,self.s.now))
        self.assertTrue(self.s.provisioner.ready(USER,EMAIL))
        self.assertTrue(all(self.a.services.values()))
        self.assertEqual(json.loads(self.a.permit.read_bytes())['recovery'],self.before['billingRecovery']['proof'])
        for path,data in self.f.personal.items():self.assertEqual(fixtures.Path(path).read_bytes(),data)

    def test_corrupt_recovery_binding_cannot_admit_or_select_old_release(self):
        for field,value in (('schemaVersion',True),('binding',{}),('evidence',{}),('proof',{})):
            record=deepcopy(self.before);record['billingRecovery'][field]=value;self.c._write_record(record)
            self.assertIsNone(installed_trust(record));self.assertFalse(admission_current(record,self.s.now))
            with self.assertRaises(ReleaseError):self.releases.select(USER)
            with self.assertRaises(ReleaseError):self.a.advance()
            self.assertFalse(self.a.permit.exists());self.assertFalse(any(self.a.services.values()))

    def test_tampered_restored_software_and_missing_health_never_open_guest(self):
        health=self.f.state/'generations/1/recovery-health.json';saved=health.read_bytes();health.unlink()
        with self.assertRaises((ValueError,FileNotFoundError)):self.a.advance()
        self.assertFalse(self.a.permit.exists());self.assertFalse(any(self.a.services.values()))
        health.write_bytes(saved)
        from cloud_release_installer import directory
        area,folder=directory(self.s.core)
        (self.f.root/area/folder/'out/src/gateway/serviceDeployment.js').write_bytes(b'tampered')
        with self.assertRaises(ValueError):self.a.advance()
        self.assertFalse(self.a.permit.exists());self.assertFalse(any(self.a.services.values()))
        self.assertEqual(self.c.read(USER)['releaseTrust'],self.before['releaseTrust'])

    def test_recovery_authority_never_bypasses_financial_admission_denial(self):
        self.s.accounts.admission_denied=True
        result=self.a.advance()
        self.assertEqual(result['action'],'drain')
        self.assertFalse(self.a.permit.exists());self.assertFalse(any(self.a.services.values()))
        self.assertFalse(admission_current(self.c.read(USER),self.s.now))
        self.assertEqual(self.c.read(USER)['releaseTrust'],self.before['releaseTrust'])

    def test_recovery_changed_during_guest_work_cannot_commit_admission(self):
        def changed():
            record=self.c.read(USER);record['billingRecovery']['updateId']=str(uuid4());self.c._write_record(record)
        self.a.after_guest=changed
        with self.assertRaisesRegex(ReleaseError,'activation_binding_changed'):self.a.advance()
        self.assertFalse(admission_current(self.c.read(USER),self.s.now))
        self.assertEqual(self.c.read(USER)['releaseTrust'],self.before['releaseTrust'])

    def test_stale_ordinary_save_cannot_erase_the_recovery_receipt(self):
        stale=deepcopy(self.before);stale.pop('billingRecovery')
        self.c.save(stale)
        self.assertEqual(self.c.read(USER)['billingRecovery'],self.before['billingRecovery'])


if __name__=='__main__':unittest.main()
