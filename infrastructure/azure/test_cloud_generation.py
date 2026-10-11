"""A new OS generation must reinstall software without resetting persistent trust."""
import json
import unittest
from unittest.mock import Mock, patch

import test_cloud_release as fixtures
from cloud_release_contract import ReleaseError
from cloud_release_generation import install_generation, recover_generation


class GenerationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fixtures.SignedReleaseTests.setUpClass()

    def setUp(self):
        self.f = fixtures.SignedReleaseTests()
        self.f.setUp()

    def tearDown(self):
        self.f.tearDown()

    def install(self, generation, manifest=None, **changes):
        f = self.f
        args = dict(generation=generation, state_dir=f.state, root=f.root, home=f.home,
                    node=fixtures.NODE, channel='sandbox', base=fixtures.BASE,
                    activity=lambda: False, health=lambda _: True)
        args.update(changes)
        return install_generation(f.sign(manifest or f.manifest), f.keyring, f.anchor['public'],
                                  {'office-viewer': f.base/'office-viewer.archive',
                                   'python-runtime': f.base/'python-runtime.archive'}, **args)

    def test_new_generation_reinstalls_same_release_and_preserves_personal_files(self):
        self.assertTrue(self.install(1)['changed'])
        self.assertFalse(self.install(1)['changed'])
        # Even with the exact same paths/release, a new machine cannot reuse
        # the previous generation's "complete" receipt as installation proof.
        self.assertTrue(self.install(2)['changed'])
        self.assertEqual(json.loads((self.f.state/'watermark.json').read_bytes())['highestSequence'], 1)
        for name, data in self.f.personal.items():
            self.assertEqual(fixtures.Path(name).read_bytes(), data)
        with self.assertRaisesRegex(ReleaseError, 'generation_replay'):
            self.install(1)

    def test_new_generation_cannot_reset_sequence_or_substitute_manifest(self):
        self.install(1, {**self.f.manifest, 'sequence': 3})
        with self.assertRaisesRegex(ReleaseError, 'release_replay'):
            self.install(2)
        with self.assertRaisesRegex(ReleaseError, 'sequence_conflict'):
            self.install(2, {**self.f.manifest, 'sequence': 3, 'releaseId': 'other-release'})

    def test_unresolved_old_journal_cannot_be_applied_to_new_os(self):
        self.install(1)
        path = self.f.state/'generations/1/transaction.json'
        journal = json.loads(path.read_bytes()); journal['phase'] = 'needs_recovery'
        path.write_text(json.dumps(journal))
        with self.assertRaisesRegex(ReleaseError, 'previous_generation_recovery_required'):
            self.install(2)

    def test_failed_health_retains_highwater_and_allows_same_generation_recovery(self):
        with self.assertRaisesRegex(ReleaseError, 'health_unknown_or_failed'):
            self.install(1, {**self.f.manifest, 'sequence': 5}, health=lambda _: False)
        self.assertEqual(json.loads((self.f.state/'watermark.json').read_bytes())['highestSequence'], 5)
        with self.assertRaisesRegex(ReleaseError, 'release_replay'):
            self.install(2)

    def crash_activation(self):
        class Interrupted(BaseException): pass
        with self.assertRaises(Interrupted):
            self.install(1, health=lambda _: (_ for _ in ()).throw(Interrupted()))

    def recover(self, **changes):
        options = dict(generation=1, state_dir=self.f.state, root=self.f.root, home=self.f.home,
                       activity=lambda: False, health=lambda: True)
        options.update(changes)
        return recover_generation(**options)

    def test_interrupted_activation_restores_before_health_and_keeps_personal_state(self):
        self.crash_activation()
        watermark = (self.f.state / 'watermark.json').read_bytes()
        def healthy():
            self.f.unchanged()
            return True
        result = self.recover(health=healthy)
        self.assertTrue(result['healthVerified']); self.assertFalse(result['userDataRestored'])
        self.assertEqual(result['phase'], 'rolled_back')
        self.assertEqual((self.f.state / 'watermark.json').read_bytes(), watermark)
        receipt = json.loads((self.f.state / 'generations/1/recovery-health.json').read_bytes())
        self.assertEqual(receipt['phase'], 'verified')

    def test_failed_or_unknown_recovery_health_stays_pending_and_is_rechecked(self):
        self.crash_activation()
        receipt = self.f.state / 'generations/1/recovery-health.json'
        for probe in [lambda: False, lambda: None, lambda: (_ for _ in ()).throw(RuntimeError('private detail'))]:
            with self.assertRaisesRegex(ReleaseError, '^recovery_health_unknown_or_failed$'):
                self.recover(health=probe)
            self.assertEqual(json.loads(receipt.read_bytes())['phase'], 'pending')
            self.f.unchanged()
        check = Mock(return_value=True)
        self.assertTrue(self.recover(health=check)['healthVerified'])
        self.assertTrue(self.recover(health=check)['healthVerified'])
        self.assertEqual(check.call_count, 2)

    def test_wrong_generation_busy_state_and_trust_conflict_do_not_restore(self):
        self.crash_activation()
        path = self.f.state / 'generations/1/transaction.json'; before = path.read_bytes()
        health = Mock(return_value=True)
        for changes, message in [({'generation': 2}, 'recovery_generation_mismatch'),
                                 ({'activity': lambda: True}, 'activity_unknown_or_busy'),
                                 ({'health': None}, 'recovery_health_required')]:
            with self.assertRaisesRegex(ReleaseError, message): self.recover(**changes)
            self.assertEqual(path.read_bytes(), before)
        state_path = self.f.state / 'generations/1/release-state.json'
        state = json.loads(state_path.read_bytes()); state['manifestSha256'] = '0' * 64
        state_path.write_text(json.dumps(state))
        with self.assertRaisesRegex(ReleaseError, 'recovery_trust_mismatch'): self.recover(health=health)
        health.assert_not_called(); self.assertEqual(path.read_bytes(), before)

    def test_recovery_does_not_overwrite_parallel_metadata_or_rollback_complete_release(self):
        self.install(1)
        health = Mock(return_value=True)
        self.assertEqual(self.recover(health=health), {'recovered': False, 'healthVerified': False})
        health.assert_not_called()
        path = self.f.state / 'generations/1/transaction.json'
        journal = json.loads(path.read_bytes()); journal['phase'] = 'needs_recovery'; path.write_text(json.dumps(journal))
        self.f.user_registry.write_bytes(b'[]')
        with self.assertRaisesRegex(ReleaseError, 'concurrent_metadata_change'): self.recover(health=health)
        health.assert_not_called(); self.assertEqual(self.f.user_registry.read_bytes(), b'[]')

    def test_completed_install_recovery_requires_positive_scoped_authority_without_state_mutation(self):
        self.install(1);health=Mock(return_value=True)
        paths=[self.f.state/'watermark.json',self.f.state/'generations/1/transaction.json',self.f.state/'generations/1/release-state.json']
        before={p:p.read_bytes() for p in paths}
        for authority in (False,lambda journal,watermark:False,lambda journal,watermark:None):
            with self.subTest(authority=authority),self.assertRaisesRegex(ReleaseError,'recovery_completed_not_authorized'):
                self.recover(health=health,completed_authority=authority)
            for path,data in before.items():self.assertEqual(path.read_bytes(),data)
        health.assert_not_called()

    def test_recovery_health_cannot_silently_change_protected_settings(self):
        self.crash_activation()
        def changed():
            (self.f.home / '.codex/auth.json').write_text('changed by probe')
            return True
        with self.assertRaisesRegex(ReleaseError, 'protected_settings_changed'): self.recover(health=changed)
        receipt = json.loads((self.f.state / 'generations/1/recovery-health.json').read_bytes())
        self.assertEqual(receipt['phase'], 'pending')

    def test_recovery_health_cannot_certify_concurrent_software_metadata(self):
        self.crash_activation()
        def changed():
            self.f.user_registry.write_bytes(b'[]')
            return True
        with self.assertRaisesRegex(ReleaseError, 'recovery_metadata_changed'): self.recover(health=changed)
        self.assertEqual(self.f.user_registry.read_bytes(), b'[]')
        with self.assertRaisesRegex(ReleaseError, 'recovery_metadata_changed'): self.recover()

    def test_recovery_finishes_interrupted_final_state_write_without_lowering_trust(self):
        self.crash_activation(); self.recover()
        path = self.f.state / 'generations/1/release-state.json'
        state = json.loads(path.read_bytes()); state['phase'] = 'accepted'; path.write_text(json.dumps(state))
        self.assertTrue(self.recover()['healthVerified'])
        final = json.loads(path.read_bytes())
        self.assertEqual(final, {**state, 'phase': 'rolled_back'})


if __name__ == '__main__': unittest.main()
