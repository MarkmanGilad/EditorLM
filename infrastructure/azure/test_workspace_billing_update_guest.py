"""Actual cached release/readback with synthetic normal-wake and OS boundaries."""
from copy import deepcopy
import json
import os
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

from test_workspace_billing_bootstrap import USER
import test_workspace_billing_install as installation
from cloud_release_contract import ReleaseError, verify_failure_recovery
from cloud_release_download import download_release
from cloud_release_inspection import inventory_fingerprint
from workspace_billing_software import expectations
import workspace_billing_install as guest


class UpdateGuestTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):installation.PreparedInstallationTests.setUpClass()

    def setUp(self):
        self.p=installation.PreparedInstallationTests();self.addCleanup(self.p.doCleanups);self.p.setUp()
        self.p.install();self.f=self.p.f;self.i=self.p.i;self.s=self.p.s
        self.previous=deepcopy(self.p.expected);self.previous_trust=deepcopy(self.p.trust)
        self.manifest=deepcopy(self.f.manifest);self.manifest.update(sequence=2,releaseId='prepared-wake-release')
        self.manifest['failureRecovery']={'mode':'restore-verified-previous','previousReleases':[{
            'releaseId':self.previous['releaseId'],'sequence':1,'manifestSha256':self.previous_trust['manifestSha256']}]}
        self.raw=self.f.sign(self.manifest);self.delivery=self.i.assign(self.raw,self.f.keyring,self.manifest)
        _,_,_,self.trust=download_release(self.delivery,self.p.config,self.f.root/'.release-cache',
            generation=1,software_root=self.f.root,state=self.previous_trust,session=self.i.http)
        self.pointer=dict(self.trust,releaseId=self.manifest['releaseId'],
            manifestBlob='manifests/'+self.delivery['manifest']['sha256']+'.json',keyringBlobSha256=self.delivery['keyring']['sha256'])
        self.expected=expectations(self.manifest,self.trust,self.s.store.read(USER),'e'*64)
        if os.name=='nt':
            for item,component in zip(self.expected['components'],self.manifest['components']):
                item['inventory']=inventory_fingerprint(component['files'],posix=False)
        self.old_boot=str(uuid4());self.new_boot=str(uuid4());self.boot=Mock(return_value=self.new_boot)
        self.space=Mock(return_value=SimpleNamespace(free=10**12));self.i.http.reset_mock();self.i.health.reset_mock()
        self.personal=self.f.home/'work-added-before-wake.txt';self.personal.write_bytes(b'current personal work')
        self.before={str(p):p.read_bytes() for folder in (self.f.root,self.f.home,self.f.state)
            for p in folder.rglob('*') if p.is_file() and not p.is_symlink()}

    def preflight(self):
        return guest.preflight_prepared_release(self.pointer,self.p.config,self.expected,self.previous,self.old_boot,
            root=self.f.root,home=self.f.home,state=self.f.state,runtime=self.f.base/'update-runtime',
            activity=self.i.activity,identity=self.i.identity,boot=self.boot,free_space=self.space)

    def unchanged(self):
        for path,data in self.before.items():self.assertEqual(Path(path).read_bytes(),data)
        self.i.http.get.assert_not_called();self.i.health.assert_not_called()

    def test_normal_wake_revalidates_cache_and_old_install_without_mutation_or_download(self):
        with patch.object(guest,'download_release',side_effect=AssertionError('unexpected download')):
            result=self.preflight()
        self.assertEqual(result,dict(nonce='e'*64,generation=1,vmId=self.expected['vmId'],bootId=self.new_boot,
            releaseId=self.manifest['releaseId'],manifestSha256=self.trust['manifestSha256'],
            previousManifestSha256=self.previous_trust['manifestSha256'],activationState='prepared'))
        self.unchanged()

    def test_same_boot_activity_unknown_and_capacity_refuse_before_assignment(self):
        self.boot.return_value=self.old_boot
        with self.assertRaisesRegex(ReleaseError,'normal_wake'):self.preflight()
        self.boot.return_value=self.new_boot
        for value in (True,None):
            self.i.activity.return_value=value
            with self.assertRaisesRegex(ReleaseError,'activity_unknown_or_busy'):self.preflight()
        self.i.activity.return_value=False;self.space.return_value.free=0
        with self.assertRaisesRegex(ReleaseError,'disk_space_insufficient'):self.preflight()
        self.unchanged()

    def test_missing_cache_and_tampered_previous_software_refuse_without_trust_change(self):
        artifact=next(iter(self.p.paths.values()));saved=artifact.read_bytes();artifact.unlink()
        with self.assertRaisesRegex(ReleaseError,'release_cache_'):self.preflight()
        artifact.write_bytes(saved)
        from cloud_release_installer import directory
        area,folder=directory(self.s.core);code=self.f.root/area/folder/'out/src/gateway/serviceDeployment.js'
        saved=code.read_bytes();code.write_bytes(b'bad')
        with self.assertRaises(ValueError):self.preflight()
        code.write_bytes(saved);self.unchanged()

    def test_physical_identity_or_boot_change_refuses(self):
        self.i.identity.side_effect=ValueError('wrong physical disk')
        with self.assertRaisesRegex(ValueError,'wrong physical disk'):self.preflight()
        self.i.identity.side_effect=None;self.boot.side_effect=[self.new_boot,str(uuid4())]
        with self.assertRaisesRegex(ReleaseError,'binding_changed'):self.preflight()
        self.unchanged()

    def failed_install(self):
        self.i.health.return_value=False
        with self.assertRaisesRegex(ReleaseError,'health_unknown_or_failed'):
            guest.install_stopped_release(self.pointer,self.p.config,self.expected,prepared=True,
                root=self.f.root,home=self.f.home,state=self.f.state,runtime=self.f.base/'update-runtime',
                activity=self.i.activity,identity=self.i.identity,health=self.i.health,initialize=self.i.initialize)
        _,proof=verify_failure_recovery(self.raw,self.f.keyring,self.s.raw,self.f.keyring,self.f.anchor['public'],
            self.p.config['node'],channel='sandbox',base=self.p.config['base'],failed_state=self.trust,previous_state=self.previous_trust)
        self.recovered=deepcopy(self.previous);self.recovered['recovery']=proof
        self.i.health.return_value=True;self.i.health.reset_mock()

    def recover(self):
        return guest.recover_stopped_release(self.recovered,root=self.f.root,home=self.f.home,state=self.f.state,
            runtime=self.f.base/'update-runtime',activity=self.i.activity,identity=self.i.identity,health=self.i.health)

    def test_failed_update_restores_then_independently_inspects_without_opening_services(self):
        self.failed_install();floor=(self.f.state/'watermark.json').read_bytes()
        result=self.recover()
        self.assertEqual(result['activationState'],'restored')
        self.assertEqual(result['manifestSha256'],self.previous_trust['manifestSha256'])
        self.assertEqual(result['failedManifestSha256'],self.trust['manifestSha256'])
        self.assertEqual((self.f.state/'watermark.json').read_bytes(),floor)
        self.assertEqual(self.personal.read_bytes(),b'current personal work')
        self.i.health.assert_called_once();self.i.http.get.assert_not_called()

    def test_unknown_recovery_health_or_different_failure_cannot_claim_restoration(self):
        self.failed_install();self.i.health.return_value=None
        with self.assertRaisesRegex(ReleaseError,'recovery_health_unknown_or_failed'):self.recover()
        self.i.health.return_value=True;self.i.health.reset_mock()
        self.recovered['recovery']['failed']['releaseId']='different-failed-release'
        with self.assertRaisesRegex(ReleaseError,'transaction_mismatch'):self.recover()
        self.i.health.assert_not_called()
        self.assertEqual(self.personal.read_bytes(),b'current personal work')


if __name__=='__main__':unittest.main()
