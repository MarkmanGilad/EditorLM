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

    def test_new_journal_names_only_the_actual_completed_predecessor(self):
        self.install(1)
        current = self.f.state/'generations/1'
        first = json.loads((current/'release-state.json').read_bytes())
        self.assertIsNone(json.loads((current/'transaction.json').read_bytes())['previousInstallation'])
        second = {**self.f.manifest, 'sequence': 2, 'releaseId': 'second-completed'}
        self.install(1, second)
        previous = json.loads((current/'transaction.json').read_bytes())['previousInstallation']
        self.assertEqual(previous, {'releaseId': first['releaseId'], 'trust': {
            key: first[key] for key in ('highestSequence','manifestSha256','keyringVersion','keyringSha256')}})
        before = (current/'transaction.json').read_bytes()
        self.assertFalse(self.install(1, second)['changed'])
        self.assertEqual((current/'transaction.json').read_bytes(), before)
        third = {**self.f.manifest, 'sequence': 3, 'releaseId': 'third-completed'}
        self.install(1, third)
        previous = json.loads((current/'transaction.json').read_bytes())['previousInstallation']
        self.assertEqual(previous['releaseId'], 'second-completed')
        self.assertEqual(previous['trust']['highestSequence'], 2)

    def test_same_version_pin_is_journaled_and_failure_restores_exact_profile(self):
        import hashlib
        self.install(1)
        path = self.f.user_registry
        rows = json.loads(path.read_bytes())
        row = next(item for item in rows if item['identifier']['id'] == 'editorlm.office-open-xml-viewer')
        row['metadata'] = {'pinned': False, 'userPreference': 'keep'}
        unrelated = {'identifier': {'id': 'user.unrelated'}, 'version': '7.0.0', 'metadata': {'pinned': False}}
        rows.append(unrelated); path.write_text(json.dumps(rows)); before = path.read_bytes()
        failed = {**self.f.manifest, 'sequence': 2, 'releaseId': 'pin-transaction-fails'}
        with self.assertRaises(ReleaseError): self.install(1, failed, health=lambda _: False)
        self.assertEqual(path.read_bytes(), before)
        successful = {**self.f.manifest, 'sequence': 3, 'releaseId': 'pin-transaction-succeeds'}
        self.install(1, successful)
        current = json.loads(path.read_bytes())
        pinned = next(item for item in current if item['identifier']['id'] == 'editorlm.office-open-xml-viewer')
        self.assertEqual(pinned['metadata'], {'pinned': True, 'userPreference': 'keep'})
        self.assertEqual(current[-1], unrelated)
        journal = json.loads((self.f.state/'generations/1/transaction.json').read_bytes())
        self.assertEqual(journal['afterMetadata'][str(path)], hashlib.sha256(path.read_bytes()).hexdigest())
        self.assertIn(journal['afterMetadata'][str(path)], journal['allowedMetadata'][str(path)])

    def test_failed_attempt_does_not_become_retention_predecessor(self):
        self.install(1)
        failed = {**self.f.manifest, 'sequence': 2, 'releaseId': 'failed-update'}
        with self.assertRaises(ReleaseError): self.install(1, failed, health=lambda _: False)
        current = self.f.state/'generations/1'
        failure_journal = json.loads((current/'transaction.json').read_bytes())
        self.assertEqual(failure_journal['previousInstallation']['releaseId'], self.f.manifest['releaseId'])
        self.assertEqual(failure_journal['phase'], 'rolled_back')
        # No inference from the higher watermark or a failed transaction.
        self.install(1, {**self.f.manifest, 'sequence': 3, 'releaseId': 'after-recovery'})
        self.assertIsNone(json.loads((current/'transaction.json').read_bytes())['previousInstallation'])
        for name, data in self.f.personal.items(): self.assertEqual(fixtures.Path(name).read_bytes(), data)

    def test_unbound_or_missing_prior_journal_cannot_supply_cleanup_identity(self):
        from cloud_release_installer import previous_installation
        self.install(1)
        current = self.f.state/'generations/1'
        state = json.loads((current/'release-state.json').read_bytes())
        journal = json.loads((current/'transaction.json').read_bytes())
        metadata = [self.f.root/'asset-manifest.json', self.f.root/'extensions-manifest.json', self.f.user_registry]
        for change in ({'root': str(self.f.base)}, {'home': str(self.f.base)},
                       {'phase': 'applying'}, {'releaseId': 'unrelated'}, {'afterMetadata': {}}):
            with self.subTest(change=change):
                self.assertIsNone(previous_installation(state, {**journal, **change}, self.f.root, self.f.home, metadata))
        self.assertIsNone(previous_installation(state, None, self.f.root, self.f.home, metadata))
        # An ordinary metadata change is not erased or retroactively trusted.
        self.f.user_registry.write_text(self.f.user_registry.read_text()+' ')
        self.assertIsNone(previous_installation(state, journal, self.f.root, self.f.home, metadata))

    def test_verified_history_survives_journal_replacement_and_preserves_signed_bytes(self):
        import base64,hashlib
        from cloud_release_contract import verify_release
        self.install(1)
        history=self.f.state/'generations/1/verified-releases'
        first={p.name:p.read_bytes() for p in history.iterdir()}
        self.assertEqual(len(first),1)
        manifest={**self.f.manifest,'sequence':2,'releaseId':'second-verified-release'}
        self.install(1,manifest)
        self.assertEqual(len(list(history.iterdir())),2)
        self.assertEqual(json.loads((self.f.state/'generations/1/transaction.json').read_bytes())['releaseId'],manifest['releaseId'])
        for name,raw in first.items():self.assertEqual((history/name).read_bytes(),raw)
        for path in history.iterdir():
            raw=path.read_bytes();record=json.loads(raw)
            self.assertEqual(path.stem,hashlib.sha256(raw).hexdigest())
            checked,trust=verify_release(base64.b64decode(record['manifest']),base64.b64decode(record['keyring']),
                self.f.anchor['public'],fixtures.NODE,channel='sandbox',base=fixtures.BASE,state=record['trust'])
            self.assertEqual(record['trust'],trust);self.assertEqual(record['releaseId'],checked['releaseId'])
            self.assertEqual(record['kind'],'software-verification-history')
            self.assertEqual(record['transactionDirectory'],str(self.f.state/'generations/1'))
            self.assertEqual(set(record['directories']),{c['id'] for c in checked['components']})
            self.assertNotIn('home',record);self.assertNotIn('beforeMetadata',record)
            self.assertNotIn(b'private-test-only',raw);self.assertNotIn(b'working document',raw)
        for name,data in self.f.personal.items():self.assertEqual(fixtures.Path(name).read_bytes(),data)

    def test_failed_health_creates_no_verified_history(self):
        with self.assertRaisesRegex(ReleaseError,'health_unknown_or_failed'):
            self.install(1,health=lambda _:False)
        self.assertFalse((self.f.state/'generations/1/verified-releases').exists())
        self.f.unchanged()

    def test_unchanged_install_does_not_rewrite_or_invent_historical_evidence(self):
        self.install(1);history=self.f.state/'generations/1/verified-releases'
        before={p.name:(p.read_bytes(),p.stat().st_mtime_ns) for p in history.iterdir()}
        self.assertFalse(self.install(1)['changed'])
        self.assertEqual(before,{p.name:(p.read_bytes(),p.stat().st_mtime_ns) for p in history.iterdir()})
        # An existing generation predating this history contract is not backfilled.
        for p in history.iterdir():p.unlink()
        history.rmdir()
        self.assertFalse(self.install(1)['changed']);self.assertFalse(history.exists())

    def test_linked_history_path_refuses_installation_without_touching_target(self):
        current=self.f.state/'generations/1';current.mkdir(parents=True)
        target=self.f.base/'unrelated';target.mkdir();(target/'keep').write_text('unchanged')
        (current/'verified-releases').symlink_to(target,target_is_directory=True)
        with self.assertRaisesRegex(ReleaseError,'linked_control_path'):self.install(1)
        self.assertEqual(list(p.name for p in target.iterdir()),['keep'])
        self.assertEqual((target/'keep').read_text(),'unchanged');self.f.unchanged()

    def test_verified_history_failure_rolls_back_and_a_later_retry_can_complete(self):
        with patch('cloud_release_installer.os.link',side_effect=OSError('synthetic history publication failure')):
            with self.assertRaises(OSError):self.install(1)
        self.f.unchanged()
        history=self.f.state/'generations/1/verified-releases'
        self.assertEqual(list(history.iterdir()),[])
        self.assertTrue(self.install(1)['changed'])
        self.assertEqual(len(list(history.iterdir())),1)

    def test_history_storage_shortage_restores_software_and_preserves_personal_files(self):
        with patch('cloud_release_installer.shutil.disk_usage',return_value=Mock(free=0)):
            with self.assertRaisesRegex(ReleaseError,'verification_history_space_insufficient'):self.install(1)
        self.f.unchanged()
        self.assertEqual(list((self.f.state/'generations/1/verified-releases').iterdir()),[])

    def test_failed_commit_retains_history_without_claiming_current_installation(self):
        from cloud_release_installer import save_json
        def interrupted(path,value):
            if path.name=='release-state.json' and value.get('phase')=='complete':
                raise OSError('synthetic final commit failure')
            save_json(path,value)
        with patch('cloud_release_installer.save_json',side_effect=interrupted):
            with self.assertRaises(OSError):self.install(1)
        self.f.unchanged()
        current=self.f.state/'generations/1';history=current/'verified-releases'
        records={p.name:p.read_bytes() for p in history.iterdir()}
        self.assertEqual(len(records),1)
        self.assertEqual(json.loads((current/'transaction.json').read_bytes())['phase'],'rolled_back')
        for raw in records.values():
            record=json.loads(raw)
            self.assertEqual(record['kind'],'software-verification-history')
            self.assertNotIn('phase',record);self.assertNotIn('admitted',record)
        self.assertTrue(self.install(1)['changed'])
        self.assertEqual(records,{p.name:p.read_bytes() for p in history.iterdir()})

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
