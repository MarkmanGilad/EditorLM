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
        self.identity = Mock(); self.initialize = Mock(); self.guest_calls = 0
        self.lost = False; self.bad_nonce = False
        self.original_command = s.store.azure.command.side_effect
        self.before = {str(p): p.read_bytes() for p in f.home.rglob('*') if p.is_file() and not p.is_symlink()}
        def command(name, script):
            if 'EDITORLM_SIGNED_INSTALL' not in script:
                return self.original_command(name, script)
            self.guest_calls += 1
            payload = json.loads(base64.b64decode(re.findall(r"base64.b64decode\('([^']+)'\)", script)[0]))
            expected = deepcopy(payload['expected'])
            if os.name == 'nt':
                for entry, component in zip(expected['components'], f.manifest['components']):
                    entry['inventory'] = inventory_fingerprint(component['files'], posix=False)
            install_stopped_release(payload['delivery'], dict(payload['configuration'], node=software.releases.NODE, channel='sandbox'),
                expected, root=f.root, home=f.home, state=f.state, runtime=f.base / 'runtime-control',
                activity=self.activity, identity=self.identity, health=self.health, initialize=self.initialize, session=self.http)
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
        self.assertEqual(len(self.s.inspected), 1)
        self.health.assert_called_once(); self.initialize.assert_not_called()
        self.assertFalse(self.s.store.read(USER)['bootstrapped'])
        self.assertEqual(self.s.store.read(USER)['status'], 'pending')
        self.assertNotIn('sig=fixture', (self.s.store.root / (USER + '.json')).read_text(encoding='utf-8'))
        self.personal_unchanged()

    def test_health_failure_rolls_back_and_same_assignment_retries_without_touching_user_files(self):
        self.health.return_value = False
        with self.assertRaisesRegex(ReleaseError, 'health_unknown_or_failed'): self.install()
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
        self.assertEqual(self.s.inspected, [])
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


class IsolatedHealthTests(unittest.TestCase):
    def test_authenticated_installer_dispatch_has_valid_python_and_hashes_current_overlay_sources(self):
        script = installation_script({'nonce': 'fixture'}, {'trustAnchor': 'fixture', 'base': {}}, {})
        source = script.split("<<'EDITORLM_SIGNED_INSTALL'\n", 1)[1].rsplit('\nEDITORLM_SIGNED_INSTALL', 1)[0]
        compile(source, '<signed-install-dispatch>', 'exec')
        payload = json.loads(base64.b64decode(re.findall(r"base64.b64decode\('([^']+)'\)", script)[0]))
        folder = Path(guest.__file__).parent
        for name, digest in payload['hashes'].items():
            path = folder / ('workspace-profile.py' if name == 'profile.py' else name)
            self.assertEqual(hashlib.sha256(path.read_text(encoding='utf-8').encode()).hexdigest(), digest)
        self.assertIn('/usr/bin/python3 -I -B', script)

    def test_probe_uses_disposable_profile_private_socket_and_always_reaps_children(self):
        for status in ('alive', 'bad', 'admission-changed'):
            with self.subTest(status=status), tempfile.TemporaryDirectory() as folder:
                temporary = tempfile.TemporaryDirectory
                process = Mock(pid=424242); process.poll.return_value = None
                response = Mock(status=200); response.read.return_value = json.dumps({'status': status}).encode()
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
                        self.assertEqual(guest.isolated_health(None), status == 'alive')
                    args, kw = start.call_args
                    self.assertIn('--socket', args[0]); self.assertNotIn('--bind-addr', args[0])
                    self.assertIn('--disable-extensions', args[0])
                    self.assertNotIn('/srv/editorlm/user', kw['env'].values())
                    self.assertTrue(kw['start_new_session'])
                    self.assertGreaterEqual(kill.call_count, 2)
                    process.wait.assert_called_once_with(timeout=5)
                self.assertEqual(list(Path(folder).iterdir()), [])


if __name__ == '__main__': unittest.main()
