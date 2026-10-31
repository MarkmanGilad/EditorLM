"""Real signed downloads/installation with synthetic HTTP, Azure and Linux gates."""
import base64
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from urllib.parse import urlsplit

import test_workspace_billing_software as software
from test_workspace_billing_bootstrap import USER, EMAIL, AGENT
from cloud_release_contract import ReleaseError
from cloud_release_download import ORIGIN
from cloud_release_inspection import inventory_fingerprint
from cloud_release_installer import directory
from workspace_billing_install import install_stopped_release
from workspace_billing_software import installation_script
import workspace_billing_install as guest


class InstallationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls): software.SoftwareTests.setUpClass()

    def setUp(self):
        self.s = software.SoftwareTests()
        self.addCleanup(self.s.doCleanups)
        # Retain the actual controller, filesystem and signed fixtures, but
        # start before installation rather than pre-installing the fixture.
        with patch.object(software.SoftwareTests, 'install', return_value=None):
            self.s.setUp()
        s = self.s; f = s.f
        self.objects = {}; self.http = Mock(); self.http.get.side_effect = self.response
        self.delivery = self.assign(s.raw, f.keyring, f.manifest)
        self.health = Mock(return_value=True); self.activity = Mock(return_value=False)
        self.identity = Mock(); self.initialize = Mock(); self.runtime_profile = Mock(); self.guest_calls = 0
        self.lost = False; self.bad_nonce = False
        self.original_command = s.store.azure.command.side_effect
        self.before = {str(p): p.read_bytes() for p in f.home.rglob('*') if p.is_file() and not p.is_symlink()}
        def command(name, script):
            installation, separator, inspection = script.partition('\nEDITORLM_SIGNED_INSTALL\n')
            if separator and inspection.strip():
                # Execute both shell stages in order; installation failure must
                # prevent the independent inspector, just as set -e does live.
                return command(name, installation + separator) + '\n' + command(name, inspection)
            if 'EDITORLM_SIGNED_INSTALL' not in script:
                return self.original_command(name, script)
            self.guest_calls += 1
            payload = json.loads(base64.b64decode(re.findall(r"base64.b64decode\('([^']+)'\)", script)[0]))
            expected = deepcopy(payload['expected'])
            if os.name == 'nt':
                for entry, component in zip(expected['components'], f.manifest['components']):
                    entry['inventory'] = inventory_fingerprint(component['files'], posix=False)
            def native_install(delivery, configuration, actual_expected, **native):
                self.assertEqual(actual_expected, payload['expected'])
                self.assertEqual(native['native_adapters'], Path(guest.__file__).parent)
                return install_stopped_release(delivery, dict(configuration, node=software.releases.NODE),
                    expected, root=f.root, home=f.home, state=f.state, runtime=f.base / 'runtime-control',
                    activity=self.activity, identity=self.identity, health=self.health, initialize=self.initialize,
                    session=self.http, prepared=native['prepared'])
            with patch.object(guest, 'install_stopped_release', side_effect=native_install), \
                    patch.object(guest, 'maintain_runtime_profile', self.runtime_profile):
                guest.install_guest(payload)
            if self.lost:
                self.lost = False; raise TimeoutError('synthetic lost ARM reply')
            return 'EDITORLM_RELEASE_INSTALLED=' + ('old' if self.bad_nonce else payload['expected']['nonce'])
        s.store.azure.command = Mock(side_effect=command)

    def assign(self, raw, ring, manifest):
        def entry(prefix, value):
            sha = hashlib.sha256(value).hexdigest()
            path = '/releases/' + prefix + '/' + sha + ('.json' if prefix != 'artifacts' else '')
            self.objects[path] = value
            return {'url': 'https://' + ORIGIN + path + '?sp=r&spr=https&sr=b&sig=fixture', 'sha256': sha}
        return {'schemaVersion': 1, 'releaseId': manifest['releaseId'], 'generation': 1,
                'expiresAt': time.time() + 300,
                'manifestSha256': hashlib.sha256(base64.b64decode(json.loads(raw)['payload'])).hexdigest(),
                'manifest': entry('manifests', raw), 'keyring': entry('keyrings', ring),
                'artifacts': {c['id']: dict(entry('artifacts', (self.s.f.base / (c['id'] + '.archive')).read_bytes()),
                                          bytes=c['artifact']['bytes']) for c in manifest['components']}}

    def response(self, url, **kw):
        self.assertFalse(kw['allow_redirects'])
        r = Mock(status_code=200, headers={})
        r.iter_content.return_value = [self.objects[urlsplit(url).path]]
        cm = Mock(); cm.__enter__ = Mock(return_value=r); cm.__exit__ = Mock(return_value=False)
        return cm

    def install(self):
        s = self.s
        return s.provisioner.install_software(USER, EMAIL, AGENT, s.release_configuration, s.raw, s.f.keyring, self.delivery)

    def personal_unchanged(self):
        for name, data in self.before.items():
            if not name.endswith('extensions.json'): self.assertEqual(Path(name).read_bytes(), data)

    def test_signed_delivery_is_installed_then_independently_inspected_with_admission_closed(self):
        self.assertEqual(self.install(), {'action': 'activate'})
        self.assertEqual(self.guest_calls, 1)
        self.s.store.azure.command.assert_called_once()
        self.assertEqual(len(self.s.inspected), 1)
        self.health.assert_called_once(); self.initialize.assert_not_called()
        self.runtime_profile.assert_called_once()
        self.assertFalse(self.s.store.read(USER)['bootstrapped'])
        self.assertEqual(self.s.store.read(USER)['status'], 'pending')
        self.assertNotIn('sig=fixture', (self.s.store.root / (USER + '.json')).read_text(encoding='utf-8'))
        self.personal_unchanged()

    def test_health_failure_rolls_back_and_same_assignment_retries_without_touching_user_files(self):
        self.health.return_value = False
        with self.assertRaisesRegex(ReleaseError, 'health_unknown_or_failed'): self.install()
        self.runtime_profile.assert_not_called()
        self.assertNotIn('billingSoftware', self.s.store.read(USER))
        self.assertEqual(json.loads((self.s.f.state / 'watermark.json').read_bytes())['highestSequence'], 1)
        self.assertEqual(json.loads((self.s.f.state / 'generations/1/transaction.json').read_bytes())['phase'], 'rolled_back')
        self.personal_unchanged()
        # The test's untouched Codex registration is intentionally absent from
        # the fixture release. Retry within one generation needs no restoration.
        self.health.return_value = True
        self.assertEqual(self.install(), {'action': 'activate'})

    def test_lost_reply_reuses_complete_installation_and_fresh_controller_challenge(self):
        self.lost = True
        with self.assertRaises(TimeoutError): self.install()
        self.assertEqual(self.install(), {'action': 'activate'})
        self.assertEqual(self.guest_calls, 2); self.health.assert_called_once()
        self.personal_unchanged()

    def test_wrong_receipt_and_unknown_activity_never_commit_software_readiness(self):
        self.activity.return_value = None
        with self.assertRaisesRegex(ReleaseError, 'activity_unknown_or_busy'): self.install()
        self.http.get.assert_not_called(); self.health.assert_not_called()
        self.activity.return_value = False; self.bad_nonce = True
        with self.assertRaisesRegex(ReleaseError, 'release_installation_failed'): self.install()
        # The read-only inspector may already have run in the same dispatch;
        # an invalid installation receipt still cannot commit readiness.
        self.assertEqual(len(self.s.inspected), 1)
        self.assertNotIn('billingSoftware', self.s.store.read(USER))

    def test_tampered_download_never_initializes_profile_or_installs(self):
        self.objects[urlsplit(self.delivery['artifacts']['editorlm-core']['url']).path] += b'bad'
        with self.assertRaisesRegex(ReleaseError, 'release_download_oversize'): self.install()
        self.initialize.assert_not_called(); self.health.assert_not_called()
        self.assertFalse((self.s.f.state / 'watermark.json').exists())
        self.personal_unchanged()

    def test_only_a_fresh_profile_is_initialized_after_signed_delivery(self):
        registry = self.s.f.user_registry
        original = registry.read_bytes(); registry.unlink()
        self.initialize.side_effect = lambda: registry.write_bytes(original)
        self.assertEqual(self.install(), {'action': 'activate'})
        self.initialize.assert_called_once()
        registry.unlink(); self.initialize.reset_mock()
        with self.assertRaisesRegex(ReleaseError, 'restore_profile_missing'): self.install()
        self.initialize.assert_not_called()

    def test_retained_profile_requires_a_complete_signed_assignment_on_a_new_os(self):
        self.install()
        self.delivery['generation'] = 2
        expected = deepcopy(self.s.inspected[-1]); expected['generation'] = 2
        f = self.s.f
        with self.assertRaisesRegex(ReleaseError, 'restore_release_incomplete'):
            install_stopped_release(self.delivery, dict(self.s.release_configuration, channel='sandbox'), expected,
                root=f.root, home=f.home, state=f.state, runtime=f.base / 'runtime-control',
                activity=self.activity, identity=self.identity, health=self.health, initialize=self.initialize, session=self.http)
        self.initialize.assert_not_called()
        self.assertEqual(json.loads((f.state / 'watermark.json').read_bytes())['generation'], 1)
        self.personal_unchanged()

    def test_real_os_replacement_recreates_retained_managed_links(self):
        # This fixture release deliberately has no Codex payload. Remove its
        # synthetic registry row before the first install; real restoration
        # requires every retained managed component in the signed assignment.
        f = self.s.f
        f.user_registry.write_text(json.dumps([r for r in json.loads(f.user_registry.read_bytes())
                                              if r['identifier']['id'] != 'openai.chatgpt']), encoding='utf-8')
        root_metadata = {name: (f.root / name).read_bytes() for name in ('asset-manifest.json', 'extensions-manifest.json')}
        self.install()
        for component in f.manifest['components']:
            area, name = directory(component)
            path = f.root / area / name
            self.assertTrue(path.resolve().is_relative_to(f.base.resolve()))
            shutil.rmtree(path)
        # Restore only the baked image metadata. The home and trust disk are
        # kept byte for byte, including dangling signed extension symlinks.
        for name, data in root_metadata.items(): (f.root / name).write_bytes(data)
        self.delivery['generation'] = 2
        # Drive the same trusted guest API with the current physical generation;
        # controller creation/physical-disk replacement has its own tests.
        expected = deepcopy(self.s.inspected[-1]); expected['generation'] = 2
        if os.name == 'nt':
            for entry, component in zip(expected['components'], f.manifest['components']):
                entry['inventory'] = inventory_fingerprint(component['files'], posix=False)
        install_stopped_release(self.delivery, dict(self.s.release_configuration, channel='sandbox'), expected,
            root=f.root, home=f.home, state=f.state, runtime=f.base / 'runtime-control',
            activity=self.activity, identity=self.identity, health=self.health, initialize=self.initialize, session=self.http)
        self.initialize.assert_not_called()
        self.assertEqual(json.loads((f.state / 'watermark.json').read_bytes())['generation'], 2)
        self.personal_unchanged()


class PreparedInstallationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):InstallationTests.setUpClass()

    def setUp(self):
        self.i=InstallationTests();self.addCleanup(self.i.doCleanups);self.i.setUp()
        self.s=self.i.s;self.f=self.s.f
        from cloud_release_download import download_release
        from workspace_billing_software import expectations
        self.config=dict(self.s.release_configuration,channel='sandbox')
        _,_,self.paths,self.trust=download_release(self.i.delivery,self.config,self.f.root/'.release-cache',
            generation=1,software_root=self.f.root,session=self.i.http)
        self.pointer={'releaseId':self.f.manifest['releaseId'],'highestSequence':self.f.manifest['sequence'],
            'manifestSha256':self.i.delivery['manifestSha256'],
            'manifestBlob':'manifests/'+self.i.delivery['manifest']['sha256']+'.json',
            'keyringBlobSha256':self.i.delivery['keyring']['sha256']}
        self.expected=expectations(self.f.manifest,self.trust,self.s.store.read(USER),'b'*64)
        if os.name=='nt':
            for entry,component in zip(self.expected['components'],self.f.manifest['components']):
                entry['inventory']=inventory_fingerprint(component['files'],posix=False)
        self.i.http.reset_mock()

    def install(self):
        with patch.object(guest,'download_release',side_effect=AssertionError('offline path attempted network')):
            return install_stopped_release(self.pointer,self.config,self.expected,prepared=True,
                root=self.f.root,home=self.f.home,state=self.f.state,runtime=self.f.base/'prepared-runtime',
                activity=self.i.activity,identity=self.i.identity,health=self.i.health,initialize=self.i.initialize)

    def controller_install(self, *, prepared=True):
        return self.s.provisioner.install_software(USER, EMAIL, AGENT, self.s.release_configuration,
            self.s.raw, self.f.keyring, self.pointer if prepared else self.i.delivery, prepared=prepared)

    def test_controller_prepared_install_reaches_guest_and_independent_inspection(self):
        with patch.object(guest,'download_release',side_effect=AssertionError('prepared guest attempted network')):
            self.assertEqual(self.controller_install(), {'action':'activate'})
        self.assertEqual(self.i.guest_calls,1)
        self.assertEqual(len(self.s.inspected),1)
        self.assertEqual(self.s.store.read(USER)['billingSoftware']['trust'],self.trust)
        self.assertFalse(self.s.store.read(USER)['bootstrapped'])
        self.i.http.get.assert_not_called();self.i.personal_unchanged()

    def test_prepared_retry_retains_mode_after_lost_guest_reply(self):
        self.i.lost=True
        with self.assertRaises(TimeoutError):self.controller_install()
        record=self.s.store.read(USER)
        self.assertIs(record['operation']['prepared'],True)
        self.assertNotIn('billingSoftware',record)
        with self.assertRaisesRegex(ReleaseError,'bootstrap_release_changed'):
            self.controller_install(prepared=False)
        self.assertEqual(self.i.guest_calls,1)
        with patch.object(guest,'download_release',side_effect=AssertionError('prepared retry attempted network')):
            self.assertEqual(self.controller_install(),{'action':'activate'})
        self.i.health.assert_called_once();self.i.http.get.assert_not_called();self.i.personal_unchanged()

    def test_missing_prepared_cache_cannot_commit_or_fall_back_to_download(self):
        next(iter(self.paths.values())).unlink()
        with self.assertRaisesRegex(ReleaseError,'release_cache_'):self.controller_install()
        self.assertNotIn('billingSoftware',self.s.store.read(USER))
        self.assertIs(self.s.store.read(USER)['operation']['prepared'],True)
        self.i.http.get.assert_not_called();self.i.health.assert_not_called()
        self.i.personal_unchanged()

    def test_prepared_install_uses_only_reverified_local_bytes_after_grant_expiry(self):
        self.pointer.update({key:self.trust[key] for key in ('keyringVersion','keyringSha256')})
        self.i.delivery['expiresAt']=0
        result=self.install()
        self.assertEqual(result['activationState'],'stopped')
        self.assertEqual(result['releaseId'],self.pointer['releaseId'])
        self.i.http.get.assert_not_called();self.i.health.assert_called_once()
        self.i.initialize.assert_not_called();self.i.personal_unchanged()
        self.assertEqual(json.loads((self.f.state/'watermark.json').read_bytes()),dict(self.trust,generation=1))

    def test_missing_or_tampered_cache_never_starts_installation_or_download(self):
        files=list(self.paths.values())+[self.f.root/'.release-cache'/(self.i.delivery['manifest']['sha256']+'.json')]
        before={str(p):p.read_bytes() for p in self.f.root.rglob('*') if p.is_file()}
        for path in files:
            data=path.read_bytes()
            for missing in (False,True):
                with self.subTest(path=path.name,missing=missing):
                    if missing:path.unlink()
                    else:path.write_bytes(bytes([data[0]^1])+data[1:])
                    with self.assertRaisesRegex(ReleaseError,'release_cache_'):self.install()
                    path.write_bytes(data)
                    self.assertFalse((self.f.state/'watermark.json').exists())
                    self.i.health.assert_not_called();self.i.initialize.assert_not_called()
        self.i.http.get.assert_not_called();self.i.personal_unchanged()
        for path,data in before.items():self.assertEqual(Path(path).read_bytes(),data)

    def test_existing_replay_floor_and_controller_assignment_are_both_enforced(self):
        from cloud_release_installer import save_json
        for key,value in (('releaseId','different'),('manifestSha256','a'*64),('highestSequence',2)):
            original=self.pointer[key];self.pointer[key]=value
            with self.assertRaisesRegex(ReleaseError,'release_assignment_mismatch'):self.install()
            self.pointer[key]=original
            self.assertFalse((self.f.state/'watermark.json').exists())
        for key,value in (('keyringVersion',True),('keyringVersion',2),('keyringSha256','a'*64)):
            self.pointer[key]=value
            with self.assertRaisesRegex(ReleaseError,'release_assignment_'):self.install()
            self.pointer.pop(key)
        watermark=self.f.state/'watermark.json'
        watermark.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
        save_json(watermark,dict(self.trust,highestSequence=2,generation=1))
        before=watermark.read_bytes()
        with self.assertRaises(ReleaseError):self.install()
        self.assertEqual(watermark.read_bytes(),before)
        self.i.health.assert_not_called();self.i.personal_unchanged()

    def test_activity_or_identity_failure_leaves_prepared_release_unapplied(self):
        for activity in (True,None):
            self.i.activity.return_value=activity
            with self.assertRaisesRegex(ReleaseError,'activity_unknown_or_busy'):self.install()
        self.i.activity.return_value=False
        self.i.identity.side_effect=ValueError('physical identity changed')
        with self.assertRaisesRegex(ValueError,'physical identity changed'):self.install()
        self.assertFalse((self.f.state/'watermark.json').exists())
        self.i.http.get.assert_not_called();self.i.health.assert_not_called();self.i.personal_unchanged()

    def test_second_release_updates_existing_core_and_preserves_new_personal_work(self):
        from cloud_release_installer import archive_files
        from cloud_release_download import download_release
        from workspace_billing_software import expectations
        self.install()
        previous_expected=deepcopy(self.expected)
        old_area,old_folder=directory(self.s.core)
        old_path=self.f.root/old_area/old_folder/'out/src/gateway/serviceDeployment.js'
        old_bytes=old_path.read_bytes()
        personal=self.f.home/'new-work-after-first-release.txt';personal.write_bytes(b'preserve new user work')
        files={name:data for name,(data,_) in archive_files(self.s.core,self.f.base/'editorlm-core.archive').items()}
        files['package.json']=b'{"publisher":"editorlm","name":"editorlm","version":"2.6.49"}'
        files['out/src/gateway/serviceDeployment.js']=b'synthetic updated credit deployment'
        core=self.f.component('editorlm-core','2.6.49',files,'tar');core['buildId']='credit-fixture-update'
        manifest=deepcopy(self.f.manifest);manifest.update(sequence=2,releaseId='prepared-second-release')
        manifest['failureRecovery']={'mode':'restore-verified-previous','previousReleases':[{'releaseId':self.f.manifest['releaseId'],
            'sequence':1,'manifestSha256':self.trust['manifestSha256']}]}
        manifest['components']=[core if item['id']=='editorlm-core' else item for item in manifest['components']]
        raw=self.f.sign(manifest);delivery=self.i.assign(raw,self.f.keyring,manifest)
        _,_,_,trust=download_release(delivery,self.config,self.f.root/'.release-cache',generation=1,
            software_root=self.f.root,state=self.trust,session=self.i.http)
        self.pointer={'releaseId':manifest['releaseId'],'highestSequence':2,'manifestSha256':delivery['manifestSha256'],
            'manifestBlob':'manifests/'+delivery['manifest']['sha256']+'.json','keyringBlobSha256':delivery['keyring']['sha256']}
        self.expected=expectations(manifest,trust,self.s.store.read(USER),'c'*64)
        if os.name=='nt':
            for entry,component in zip(self.expected['components'],manifest['components']):
                entry['inventory']=inventory_fingerprint(component['files'],posix=False)
        self.i.http.reset_mock();self.i.health.return_value=False
        with self.assertRaisesRegex(ReleaseError,'health_unknown_or_failed'):self.install()
        self.assertEqual(old_path.read_bytes(),old_bytes)
        self.assertEqual(personal.read_bytes(),b'preserve new user work')
        from cloud_release_contract import verify_failure_recovery
        from cloud_release_generation import recover_generation
        from cloud_release_inspection import inspect_installation
        _,proof=verify_failure_recovery(raw,self.f.keyring,self.s.raw,self.f.keyring,self.f.anchor['public'],
            software.releases.NODE,channel='sandbox',base=software.releases.BASE,failed_state=trust,previous_state=self.trust)
        def attest(recovery=proof):
            return inspect_installation(previous_expected,root=self.f.root,home=self.f.home,state=self.f.state,recovery=recovery)
        with self.assertRaises((ValueError,FileNotFoundError)):attest()
        recovered=recover_generation(generation=1,state_dir=self.f.state,root=self.f.root,home=self.f.home,
            activity=self.i.activity,health=lambda:True)
        self.assertTrue(recovered['healthVerified'])
        watermark=(self.f.state/'watermark.json').read_bytes()
        self.assertEqual(attest()['componentsVerified'],len(self.f.manifest['components']))
        self.assertEqual((self.f.state/'watermark.json').read_bytes(),watermark)
        with self.assertRaises(ValueError):attest(None)
        changed=deepcopy(proof);changed['failed']['releaseId']='unrelated-failure'
        with self.assertRaises(ValueError):attest(changed)
        metadata=self.f.root/'asset-manifest.json';saved_metadata=metadata.read_bytes()
        metadata.write_bytes(b'[]')
        with self.assertRaises(ValueError):attest()
        metadata.write_bytes(saved_metadata)
        old_path.write_bytes(b'tampered restored code')
        with self.assertRaises(ValueError):attest()
        old_path.write_bytes(old_bytes)
        self.i.health.return_value=True
        self.assertEqual(self.install()['releaseId'],'prepared-second-release')
        with self.assertRaises(ValueError):attest()  # Completed new software is not a recovered old release.
        area,folder=directory(core)
        self.assertEqual((self.f.root/area/folder/'out/src/gateway/serviceDeployment.js').read_bytes(),files['out/src/gateway/serviceDeployment.js'])
        self.assertEqual(personal.read_bytes(),b'preserve new user work')
        self.assertEqual(json.loads((self.f.state/'watermark.json').read_bytes())['highestSequence'],2)
        self.i.http.get.assert_not_called();self.i.personal_unchanged()

    def test_failed_offline_health_restores_software_and_retries_same_cache(self):
        self.i.health.return_value=False
        before={str(p):p.read_bytes() for p in self.f.root.rglob('*') if p.is_file()}
        with self.assertRaisesRegex(ReleaseError,'health_unknown_or_failed'):self.install()
        self.assertEqual(json.loads((self.f.state/'generations/1/transaction.json').read_bytes())['phase'],'rolled_back')
        for path,data in before.items():self.assertEqual(Path(path).read_bytes(),data)
        self.i.personal_unchanged();self.i.health.return_value=True
        self.assertEqual(self.install()['activationState'],'stopped')
        self.i.http.get.assert_not_called();self.i.personal_unchanged()


class IsolatedHealthTests(unittest.TestCase):
    def test_authenticated_installer_dispatch_has_valid_python_and_hashes_current_overlay_sources(self):
        script = installation_script({'nonce': 'fixture'}, {'trustAnchor': 'fixture', 'base': {}}, {})
        source = script.split("<<'EDITORLM_SIGNED_INSTALL'\n", 1)[1].rsplit('\nEDITORLM_SIGNED_INSTALL', 1)[0]
        compile(source, '<signed-install-dispatch>', 'exec')
        payload = json.loads(base64.b64decode(re.findall(r"base64.b64decode\('([^']+)'\)", script)[0]))
        folder = Path(guest.__file__).parent
        from workspace_installer_delivery import source_file
        from cloud_release_contract import ACTIVITY_HELPERS
        self.assertTrue(set().union(*ACTIVITY_HELPERS.values()) <= set(payload['hashes']))
        for name, digest in payload['hashes'].items():
            path = source_file(folder, name)
            self.assertEqual(hashlib.sha256(path.read_text(encoding='utf-8').encode()).hexdigest(), digest)
        self.assertIn('/usr/bin/python3 -I -B', script)

    def test_probe_uses_disposable_profile_private_socket_and_always_reaps_children(self):
        for status in ('alive', 'expired', 'bad', 'bad-heartbeat', 'bad-http', 'admission-changed'):
            with self.subTest(status=status), tempfile.TemporaryDirectory() as folder:
                temporary = tempfile.TemporaryDirectory
                process = Mock(pid=424242); process.poll.return_value = None
                response = Mock(status=503 if status == 'bad-http' else 200)
                response.read.return_value = json.dumps({
                    'status': 'expired' if status in {'bad-heartbeat', 'bad-http'} else status,
                    'lastHeartbeat': True if status == 'bad-heartbeat' else 0}).encode()
                connection = Mock(); connection.getresponse.return_value = response
                admission = Mock(return_value=False)
                if status == 'admission-changed': admission.side_effect = [False, ValueError('changed')]
                with patch.dict(sys.modules, {'pwd': SimpleNamespace(getpwnam=lambda _: SimpleNamespace(pw_uid=1000,pw_gid=1000,pw_dir='/srv/editorlm/user'))}), \
                        patch.object(guest, 'closed_admission', admission), \
                        patch.object(guest.os, 'chown', create=True), \
                        patch.object(guest.os, 'killpg', create=True) as kill, \
                        patch.object(signal, 'SIGKILL', 9, create=True), \
                        patch.object(guest.socket, 'AF_UNIX', 1, create=True), \
                        patch.object(guest.tempfile, 'TemporaryDirectory', side_effect=lambda **kw: temporary(dir=folder)), \
                        patch.object(guest.subprocess, 'Popen', return_value=process) as start, \
                        patch.object(guest.http.client, 'HTTPConnection', return_value=connection), \
                        patch.object(guest.socket, 'socket', return_value=Mock()), \
                        patch.object(guest.time, 'monotonic', side_effect=[0, 1, 46]), \
                        patch.object(guest.time, 'sleep'):
                    if status == 'admission-changed':
                        with self.assertRaisesRegex(ValueError, 'changed'): guest.isolated_health(None)
                    else:
                        self.assertEqual(guest.isolated_health(None), status in {'alive', 'expired'})
                    args, kw = start.call_args
                    self.assertEqual(args[0][0], '/usr/sbin/runuser')
                    self.assertEqual(kw['env']['PATH'], '/usr/bin:/bin')
                    self.assertIn('--socket', args[0]); self.assertNotIn('--bind-addr', args[0])
                    self.assertNotIn('--disable-extensions', args[0])
                    extension_dir = Path(args[0][args[0].index('--extensions-dir') + 1])
                    self.assertEqual(extension_dir.name, 'extensions')
                    self.assertTrue(extension_dir.is_relative_to(Path(folder)))
                    self.assertNotIn('/opt/editorlm/extensions', args[0])
                    self.assertNotIn('/srv/editorlm/user', kw['env'].values())
                    self.assertTrue(kw['start_new_session'])
                    self.assertGreaterEqual(kill.call_count, 2)
                    process.wait.assert_called_once_with(timeout=5)
                self.assertEqual(list(Path(folder).iterdir()), [])


if __name__ == '__main__': unittest.main()
