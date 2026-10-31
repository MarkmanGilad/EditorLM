import base64
from copy import deepcopy
import json
import os
from pathlib import Path
import re
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, Mock, patch

import test_workspace_billing_bootstrap as bootstrap_tests
import test_cloud_release as releases
from test_workspace_billing_bootstrap import USER, EMAIL, AGENT, CONTROLLER
from cloud_release_contract import ReleaseError, verify_release
from cloud_release_generation import install_generation
from cloud_release_inspection import inspect_installation, inventory_fingerprint
import cloud_release_inspection as inspection
from workspace_billing import BillingStateError
from workspace_billing_software import inspection_result


class SoftwareTests(unittest.TestCase):
    record_compute = bootstrap_tests.BootstrapTests.record_compute
    publish_vm = bootstrap_tests.BootstrapTests.publish_vm
    restart = bootstrap_tests.BootstrapTests.restart
    service = bootstrap_tests.BootstrapTests.service
    launch = bootstrap_tests.BootstrapTests.launch
    configure = bootstrap_tests.BootstrapTests.configure

    @classmethod
    def setUpClass(cls): releases.SignedReleaseTests.setUpClass()

    def setUp(self):
        bootstrap_tests.BootstrapTests.setUp(self)
        self.configure(); self.configure()
        self.f = releases.SignedReleaseTests(); self.f.setUp(); self.addCleanup(self.f.tearDown)
        f = self.f
        old = f.root / 'extensions/editorlm.editorlm-2.6.48-base'; old.mkdir()
        (old / 'package.json').write_text('{}')
        registry = f.root / 'extensions-manifest.json'
        registry.write_text(json.dumps(json.loads(registry.read_text()) + [
            {'id': 'editorlm.editorlm', 'version': '2.6.48', 'directory': old.name}]))
        (f.user_extensions / old.name).symlink_to(old, target_is_directory=True)
        f.user_registry.write_text(json.dumps(json.loads(f.user_registry.read_text()) + [
            {'identifier': {'id': 'editorlm.editorlm'}, 'version': '2.6.48', 'relativeLocation': old.name,
             'location': {'scheme': 'file', 'path': str(f.user_extensions / old.name)}}]))
        files = {'package.json': b'{"publisher":"editorlm","name":"editorlm","version":"2.6.48"}'}
        files.update({'out/src/gateway/' + name + '.js': ('synthetic credit ' + name).encode()
            for name in ('serviceDeployment', 'cloudAccountConnection', 'accountSnapshot', 'accountService')})
        files.update({name: b'synthetic native idle component' for name in (
            'out/src/core/cloudIdleSession.js', 'out/src/integrations/cloudIdleSession.js',
            'out/src/integrations/cloudClaudeActivity.js',
            'out/src/integrations/editorLmBridge.js')})
        self.core = f.component('editorlm-core', '2.6.48', files, 'tar'); self.core['buildId'] = 'credit-fixture-build'
        f.manifest['components'].append(self.core)
        self.raw = f.sign(f.manifest)
        self.release_configuration = {'trustAnchor': f.anchor['public'], 'base': releases.BASE, 'node': releases.NODE}
        self.install()
        self.inspected = []; self.bad_receipt = False; self.after_inspection = lambda: None
        def command(name, script):
            expected = json.loads(base64.b64decode(re.findall(r"base64.b64decode\('([^']+)'\)", script)[0]))
            self.assertIn('require_running=False', script)
            self.inspected.append(expected)
            fixture = deepcopy(expected)
            if os.name == 'nt':
                # Native Windows cannot attest Linux mode bits. Byte, path,
                # registration and signed trust checks still run for real.
                for component, signed in zip(fixture['components'], f.manifest['components']):
                    component['inventory'] = inventory_fingerprint(signed['files'], posix=False)
            result = inspect_installation(fixture, root=f.root, home=f.home, state=f.state)
            result.update({key: expected[key] for key in ('nonce', 'generation', 'vmId', 'releaseId')})
            result.update(manifestSha256=expected['trust']['manifestSha256'], activationState='stopped')
            if self.bad_receipt: result['nonce'] = 'old-nonce'
            self.after_inspection()
            return 'EDITORLM_RELEASE_INSPECTION=' + json.dumps(result)
        self.store.azure.command = Mock(side_effect=command)

    def install(self):
        f = self.f
        return install_generation(self.raw, f.keyring, f.anchor['public'],
            {c['id']: f.base / (c['id'] + '.archive') for c in f.manifest['components']},
            generation=1, state_dir=f.state, root=f.root, home=f.home, node=releases.NODE,
            channel='sandbox', base=releases.BASE, activity=lambda: False, health=lambda _: True)

    def verify(self):
        return self.provisioner.verify_software(USER, EMAIL, AGENT, self.release_configuration, self.raw, self.f.keyring)

    def cached_delivery(self, *, bad_install_receipt=False):
        inspect = self.store.azure.command.side_effect
        def install_script(expected, configuration, delivery, *, prepared):
            return '# fixture-install:' + expected['nonce'] + '\n'
        self.enterContext(patch('workspace_billing_software.installation_script', side_effect=install_script))
        def command(name, script):
            if not script.startswith('# fixture-install:'):
                return inspect(name, script)
            nonce = script.splitlines()[0].split(':', 1)[1]
            installed = 'EDITORLM_RELEASE_INSTALLED=' + ('wrong' if bad_install_receipt else nonce)
            if 'EDITORLM_INSPECTION' in script:
                return installed + '\n' + inspect(name, script)
            return installed
        self.store.azure.command = Mock(side_effect=command)

    def install_and_verify(self, *, prepared=True):
        return self.provisioner.install_software(USER, EMAIL, AGENT, self.release_configuration,
            self.raw, self.f.keyring, {'fixture': 'cached delivery'}, prepared=prepared)

    def test_cached_install_and_independent_byte_inspection_use_one_guest_dispatch(self):
        self.cached_delivery()
        self.assertEqual(self.install_and_verify(), {'action': 'activate'})
        self.store.azure.command.assert_called_once()
        record = self.store.read(USER)
        self.assertEqual(record['billingSoftware']['evidence']['filesVerified'], 12)
        self.assertEqual(record['billingSoftware']['evidence']['activationState'], 'stopped')
        self.assertFalse(record['bootstrapped'])
        for path, original in self.f.personal.items(): self.assertEqual(Path(path).read_bytes(), original)

    def test_normal_signed_delivery_used_by_warm_entry_also_uses_one_dispatch(self):
        self.cached_delivery()
        self.assertEqual(self.install_and_verify(prepared=False), {'action': 'activate'})
        self.store.azure.command.assert_called_once()

    def test_combined_cached_delivery_requires_both_receipts(self):
        self.cached_delivery(bad_install_receipt=True)
        with self.assertRaisesRegex(ReleaseError, 'release_installation_failed'): self.install_and_verify()
        self.assertNotIn('billingSoftware', self.store.read(USER))

    def test_combined_cached_delivery_rejects_stale_inspection_receipt(self):
        self.cached_delivery(); self.bad_receipt = True
        with self.assertRaisesRegex(ReleaseError, 'release_inspection_failed'): self.install_and_verify()
        self.assertNotIn('billingSoftware', self.store.read(USER))

    def test_combined_cached_delivery_cannot_commit_after_funding_is_lost(self):
        self.cached_delivery()
        denied = {'action': 'drain', 'allow_new_work': False}
        self.after_inspection = lambda: setattr(self.provisioner.power, 'tick', Mock(return_value=denied))
        self.assertEqual(self.install_and_verify(), denied)
        self.assertNotIn('billingSoftware', self.store.read(USER))

    def test_combined_cached_delivery_cannot_commit_after_vm_identity_changes(self):
        self.cached_delivery()
        self.after_inspection = lambda: self.vm['properties'].update(vmId=CONTROLLER)
        with self.assertRaises(BillingStateError): self.install_and_verify()
        self.assertNotIn('billingSoftware', self.store.read(USER))

    def test_signed_installation_and_exact_bytes_produce_evidence_without_opening_editor(self):
        self.assertEqual(self.verify(), {'action': 'activate'})
        record = self.store.read(USER)
        self.assertIsNone(record['operation']); self.assertFalse(record['bootstrapped'])
        self.assertEqual(record['status'], 'pending')
        self.assertEqual(record['billingSoftware']['evidence']['activationState'], 'stopped')
        self.assertEqual(record['billingSoftware']['evidence']['filesVerified'], 12)
        self.assertEqual(record['releaseTrust'], verify_release(self.raw, self.f.keyring, self.f.anchor['public'],
            releases.NODE, channel='sandbox', base=releases.BASE)[1])
        for path, original in self.f.personal.items(): self.assertEqual(Path(path).read_bytes(), original)

    def test_tampered_file_cannot_use_valid_installation_receipt_as_proof(self):
        from cloud_release_installer import directory
        area, folder = directory(self.core)
        path = self.f.root / area / folder / 'out/src/gateway/serviceDeployment.js'
        path.write_bytes(b'bad' + path.read_bytes()[3:])
        with self.assertRaisesRegex(ValueError, 'installed_release_unverified'): self.verify()
        record = self.store.read(USER)
        self.assertEqual(record['operation']['kind'], 'billing-software')
        self.assertNotIn('billingSoftware', record); self.assertFalse(record['bootstrapped'])

    def test_unsigned_release_and_signed_release_missing_credit_core_fail_before_guest_work(self):
        self.raw = json.dumps(self.f.manifest).encode()
        with self.assertRaises(ReleaseError): self.verify()
        other = deepcopy(self.f.manifest); other['components'] = other['components'][:2]
        self.raw = self.f.sign(other)
        with self.assertRaisesRegex(ReleaseError, 'credit_core_release_required'): self.verify()
        self.store.azure.command.assert_not_called()
        self.assertNotIn('releaseTrust', self.store.read(USER))

    def test_signed_credit_core_without_native_idle_contract_is_not_eligible(self):
        other = deepcopy(self.f.manifest)
        core = next(c for c in other['components'] if c['id'] == 'editorlm-core')
        core['files'] = [f for f in core['files'] if f['path'] != 'out/src/core/cloudIdleSession.js']
        self.raw = self.f.sign(other)
        with self.assertRaisesRegex(ReleaseError, 'credit_core_release_required'): self.verify()
        self.store.azure.command.assert_not_called()
        self.assertNotIn('releaseTrust', self.store.read(USER))

    def test_lost_receipt_retries_with_fresh_challenge_and_does_not_accept_a_stale_reply(self):
        self.bad_receipt = True
        with self.assertRaisesRegex(ReleaseError, 'release_inspection_failed'): self.verify()
        first = deepcopy(self.store.read(USER)['operation'])
        self.bad_receipt = False
        self.assertEqual(self.verify(), {'action': 'activate'})
        self.assertNotEqual(self.inspected[0]['nonce'], self.inspected[1]['nonce'])
        self.assertEqual(self.store.read(USER)['billingSoftware']['binding'], first['binding'])

    def test_physical_vm_change_after_guest_inspection_cannot_commit_readiness(self):
        self.after_inspection = lambda: self.vm['properties'].update(vmId=CONTROLLER)
        with self.assertRaises(BillingStateError): self.verify()
        self.assertNotIn('billingSoftware', self.store.read(USER))

    def test_stale_ordinary_save_preserves_trust_and_does_not_claim_ready(self):
        stale = self.store.read(USER); self.verify()
        trust = deepcopy(self.store.read(USER)['releaseTrust'])
        stale.update(releaseTrust={'highestSequence': 0}, bootstrapped=True, status='ready')
        self.store.save(stale)
        record = self.store.read(USER)
        self.assertEqual(record['releaseTrust'], trust)
        self.assertIn('billingSoftware', record); self.assertFalse(record['bootstrapped'])

    def test_failed_new_release_inspection_still_preserves_the_accepted_trust_floor(self):
        self.verify()
        self.f.manifest.update(sequence=2, releaseId='new-fixture')
        self.raw = self.f.sign(self.f.manifest)
        with self.assertRaises(ValueError): self.verify()
        self.assertEqual(self.store.read(USER)['releaseTrust']['highestSequence'], 2)
        self.f.manifest.update(sequence=1, releaseId='local-test-1')
        self.raw = self.f.sign(self.f.manifest)
        with self.assertRaisesRegex(ReleaseError, 'release_replay'): self.verify()


class StoppedGuestTests(unittest.TestCase):
    def test_inspection_requires_stopped_services_before_and_after_hashing(self):
        expected = {'vmId': USER, 'diskBinding': {'filesystemUuid': 'filesystem'}, 'generation': 1,
                    'nonce': 'nonce', 'trust': {'manifestSha256': 'a' * 64}, 'releaseId': 'fixture'}
        for state in ('inactive', 'active', 'failed', 'activating', ''):
            system = MagicMock(); system.stat.return_value = SimpleNamespace(st_uid=0, st_mode=0o700)
            response = Mock(status=200); response.read.return_value = USER.encode()
            http = Mock(); http.getresponse.return_value = response
            commands = []
            def run(args, **kw):
                commands.append(args)
                return SimpleNamespace(returncode=0, stdout='filesystem' if args[0] == 'findmnt' else state)
            with patch.object(inspection.os, 'geteuid', return_value=0, create=True), \
                    patch.object(inspection, 'unlinked', return_value=system), \
                    patch.object(inspection, 'read_json', return_value=expected['diskBinding']), \
                    patch.object(inspection, 'inspect_installation', return_value={'componentsVerified': 3, 'filesVerified': 8}) as inspect, \
                    patch.object(inspection.http.client, 'HTTPConnection', return_value=http), \
                    patch.object(inspection.subprocess, 'run', side_effect=run):
                if state == 'inactive':
                    self.assertEqual(inspection.inspect_guest(expected, require_running=False)['activationState'], 'stopped')
                    self.assertEqual(sum(args[0] == 'systemctl' for args in commands), 4)
                else:
                    with self.assertRaises(ValueError): inspection.inspect_guest(expected, require_running=False)
                    inspect.assert_not_called()


if __name__ == '__main__': unittest.main()
