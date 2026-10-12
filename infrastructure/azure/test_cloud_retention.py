"""Real signed installations establish cleanup candidates; no files are removed."""
import base64
import hashlib
import json
import os
from pathlib import Path
import unittest
from unittest.mock import patch

import test_cloud_release as fixtures
from cloud_release_contract import ReleaseError
from cloud_release_generation import install_generation
from cloud_release_installer import directory
from cloud_release_retention import inspect_retention, observe_retention


class RetentionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls): fixtures.SignedReleaseTests.setUpClass()

    def setUp(self):
        self.f = fixtures.SignedReleaseTests(); self.f.setUp()
        self.addCleanup(self.f.tearDown)
        self.manifests = []
        for sequence in range(1, 4): self.install(sequence)

    def install(self, sequence):
        f = self.f; version = '0.2.'+str(sequence)
        office = f.component('office-viewer', version, {
            'package.json': json.dumps({'publisher':'editorlm','name':'office-open-xml-viewer','version':version}).encode(),
            'out/main.js': ('verified release '+str(sequence)).encode()}, 'vsix')
        manifest = {**f.manifest, 'sequence':sequence, 'releaseId':'retention-'+str(sequence), 'components':[office,f.python]}
        install_generation(f.sign(manifest), f.keyring, f.anchor['public'],
            {c['id']: f.base/(c['id']+'.archive') for c in manifest['components']},
            generation=1, state_dir=f.state, root=f.root, home=f.home, node=fixtures.NODE,
            channel='sandbox', base=fixtures.BASE, activity=lambda:False, health=lambda _:True)
        self.manifests.append(manifest)

    def inspect(self, **changes):
        f=self.f
        args=dict(root=f.root, home=f.home, state_dir=f.state, generation=1, node=fixtures.NODE,
                  channel='sandbox', base=fixtures.BASE)
        args.update(changes)
        return inspect_retention(f.sign(self.manifests[-1]), f.keyring, f.anchor['public'], **args)

    def journal(self): return self.f.state/'generations/1/transaction.json'

    def test_keeps_actual_current_and_previous_and_selects_only_older_signed_software(self):
        f=self.f
        before={str(p):p.read_bytes() for folder in (f.root,f.home,f.state) for p in folder.rglob('*')
                if p.is_file() and not p.is_symlink() and p.name!='install.lock'}
        result=self.inspect()
        self.assertEqual(result['status'],'selected');self.assertFalse(result['deletionAuthorized'])
        self.assertEqual(result['current']['releaseId'],'retention-3')
        self.assertEqual(result['previous']['releaseId'],'retention-2')
        older='/'.join(directory(self.manifests[0]['components'][0]))
        self.assertEqual([c['path'] for c in result['candidateDirectories']],[older])
        self.assertEqual(len(result['retainedDirectories']),3)  # shared Python plus two viewer versions
        self.assertTrue((f.root/older).is_dir());self.assertTrue(f.old.is_dir())
        for path,data in before.items():self.assertEqual(Path(path).read_bytes(),data)

    def test_missing_predecessor_defers_instead_of_using_highest_history_sequence(self):
        path=self.journal();value=json.loads(path.read_bytes());value.pop('previousInstallation');path.write_text(json.dumps(value))
        result=self.inspect()
        self.assertEqual(result['status'],'deferred');self.assertEqual(result['reason'],'predecessor_unverified')
        self.assertEqual(result['candidateDirectories'],[])

    def test_higher_historical_verification_cannot_replace_actual_predecessor(self):
        from cloud_release_installer import retain_verification
        f=self.f;manifest={**self.manifests[-1], 'sequence':4, 'releaseId':'verified-but-not-committed'}
        raw=f.sign(manifest)
        _,trust=fixtures.contract.verify_release(raw,f.keyring,f.anchor['public'],fixtures.NODE,channel='sandbox',base=fixtures.BASE)
        retain_verification(raw,f.keyring,manifest,trust,f.root,self.journal().parent)
        result=self.inspect()
        self.assertEqual(result['previous']['releaseId'],'retention-2')
        self.assertEqual(len(result['candidateDirectories']),1)

    def test_tampered_current_previous_or_candidate_bytes_refuse_selection(self):
        for manifest in self.manifests:
            path=self.f.root.joinpath(*directory(manifest['components'][0]))/'out/main.js'
            data=path.read_bytes();path.write_bytes(b'corrupt')
            try:
                with self.subTest(release=manifest['releaseId']),self.assertRaises(ValueError):self.inspect()
            finally:path.write_bytes(data)

    def test_forged_history_even_with_matching_filename_is_rejected(self):
        location=self.journal().parent/'verified-releases'
        original=next(location.glob('*.json'));value=json.loads(original.read_bytes())
        value['directories']['office-viewer']='../personal'
        raw=json.dumps(value,sort_keys=True,separators=(',',':')).encode()
        path=location/(hashlib.sha256(raw).hexdigest()+'.json');path.write_bytes(raw);path.chmod(0o600)
        with self.assertRaisesRegex(ReleaseError,'retention_history_binding_invalid'):self.inspect()

    def test_cross_generation_relative_scope_and_linked_history_are_rejected(self):
        with self.assertRaises(ValueError):self.inspect(generation=2)
        with self.assertRaisesRegex(ReleaseError,'retention_scope_invalid'):self.inspect(root=Path('relative'))
        path=next((self.journal().parent/'verified-releases').glob('*.json'))
        outside=self.f.base/'outside-receipt';path.rename(outside);path.symlink_to(outside)
        with self.assertRaisesRegex(ReleaseError,'linked_control_path'):self.inspect()

    def test_current_metadata_change_never_gets_overwritten_or_accepted(self):
        path=self.f.root/'asset-manifest.json';data=path.read_bytes()+b' '
        path.write_bytes(data)
        with self.assertRaisesRegex(ReleaseError,'retention_metadata_changed'):self.inspect()
        self.assertEqual(path.read_bytes(),data)

    def test_predecessor_must_have_exact_signed_history(self):
        path=self.journal();value=json.loads(path.read_bytes())
        value['previousInstallation']['trust']['manifestSha256']='a'*64
        path.write_text(json.dumps(value))
        with self.assertRaisesRegex(ReleaseError,'retention_history_identity_missing'):self.inspect()

    def observe(self, seconds, *, boot='01234567-89ab-cdef-0123-456789abcdef', healthy=True, window=60, **changes):
        f=self.f
        args=dict(root=f.root, home=f.home, state_dir=f.state, generation=1, node=fixtures.NODE,
                  channel='sandbox', base=fixtures.BASE, observation_seconds=window,
                  health=healthy if callable(healthy) else lambda:healthy)
        args.update(changes)
        with patch('cloud_release_retention.observation_clock', return_value=(boot,seconds*1000000000)):
            return observe_retention(f.sign(self.manifests[-1]), f.keyring, f.anchor['public'], **args)

    def observation_path(self): return self.journal().parent/'retention-observation.json'

    def test_observation_requires_whole_window_and_never_authorizes_deletion(self):
        before={str(p):p.read_bytes() for folder in (self.f.root,self.f.home) for p in folder.rglob('*')
                if p.is_file() and not p.is_symlink()}
        self.assertEqual(self.observe(100)['observation']['reason'],'observation_window_pending')
        self.assertEqual(self.observe(159)['observation']['status'],'deferred')
        result=self.observe(160)
        self.assertEqual(result['observation']['status'],'satisfied')
        self.assertFalse(result['deletionAuthorized'])
        self.assertFalse(result['references']['deletionAuthorized'])
        self.assertTrue(result['references']['requiresExclusiveActivityBarrier'])
        self.assertEqual(len(result['candidateDirectories']),1)
        for path,data in before.items():self.assertEqual(Path(path).read_bytes(),data)

    def test_reboot_clock_reversal_and_policy_change_restart_window(self):
        self.observe(100)
        self.assertEqual(self.observe(1000,boot='11234567-89ab-cdef-0123-456789abcdef')['observation']['elapsedSeconds'],0)
        self.assertEqual(self.observe(900,boot='11234567-89ab-cdef-0123-456789abcdef')['observation']['elapsedSeconds'],0)
        self.assertEqual(self.observe(1100,boot='11234567-89ab-cdef-0123-456789abcdef',window=120)['observation']['elapsedSeconds'],0)

    def test_unhealthy_unknown_and_probe_exception_restart_window(self):
        def failure():raise OSError('unavailable')
        for value in (False,None,1,'true',failure):
            with self.subTest(health=repr(value)):
                self.observe(100)
                self.assertEqual(self.observe(200,healthy=value)['observation']['reason'],'health_unverified')
                self.assertIsNone(json.loads(self.observation_path().read_bytes())['firstHealthyNs'])
                self.assertEqual(self.observe(300)['observation']['elapsedSeconds'],0)

    def test_changed_release_restarts_window_even_when_same_component_is_retained(self):
        self.observe(100)
        self.install(4)
        self.assertEqual(self.observe(1000)['observation']['elapsedSeconds'],0)

    def test_probe_cannot_change_accepted_metadata_or_preserve_old_window_after_failure(self):
        self.observe(100)
        path=self.f.root/'asset-manifest.json';original=path.read_bytes()
        def changed():path.write_bytes(original+b' ');return True
        with self.assertRaisesRegex(ReleaseError,'retention_metadata_changed'):self.observe(1000,healthy=changed)
        self.assertIsNone(json.loads(self.observation_path().read_bytes())['firstHealthyNs'])
        path.write_bytes(original)
        self.assertEqual(self.observe(2000)['observation']['elapsedSeconds'],0)

    def test_observation_receipt_tampering_and_symlink_are_rejected(self):
        self.observe(100)
        path=self.observation_path();original=path.read_bytes()
        for changes in ({'firstHealthyNs':True},{'firstHealthyNs':-1},{'lastObservedNs':False},
                        {'bootId':'bad'}, {'bindingSha256':'x'*64}, {'extra':True}):
            value=json.loads(original);value.update(changes);path.write_text(json.dumps(value))
            with self.subTest(changes=changes),self.assertRaisesRegex(ReleaseError,'retention_observation_invalid'):
                self.observe(200)
        path.write_bytes(original)
        outside=self.f.base/'outside-observation';path.rename(outside);path.symlink_to(outside)
        with self.assertRaisesRegex(ReleaseError,'linked_control_path'):self.observe(200)
        self.assertEqual(outside.read_bytes(),original)

    def test_bad_policy_and_missing_predecessor_cannot_start_observation(self):
        for value in (False,0,-1,1.5,2147483648):
            with self.subTest(window=value),self.assertRaisesRegex(ReleaseError,'retention_observation_policy_invalid'):
                self.observe(100,window=value)
        path=self.journal();value=json.loads(path.read_bytes());value.pop('previousInstallation');path.write_text(json.dumps(value))
        self.assertEqual(self.observe(100)['observation']['reason'],'predecessor_unverified')
        self.assertFalse(self.observation_path().exists())

    def test_changed_binding_and_hardlinked_receipt_cannot_reuse_elapsed_time(self):
        self.observe(100)
        path=self.observation_path();value=json.loads(path.read_bytes());value['bindingSha256']='a'*64
        path.write_text(json.dumps(value))
        self.assertEqual(self.observe(200)['observation']['elapsedSeconds'],0)
        (self.f.base/'linked-observation').hardlink_to(path)
        with self.assertRaisesRegex(ReleaseError,'retention_evidence_invalid'):self.observe(300)

    def test_interrupted_probe_leaves_reset_and_installation_lock_is_held(self):
        from cloud_release_installer import locked
        self.observe(100)
        def interrupted():
            with self.assertRaisesRegex(ReleaseError,'update_locked'):
                with locked(self.f.state):pass
            raise KeyboardInterrupt()
        with self.assertRaises(KeyboardInterrupt):self.observe(200,healthy=interrupted)
        self.assertIsNone(json.loads(self.observation_path().read_bytes())['firstHealthyNs'])
        self.assertEqual(self.observe(300)['observation']['elapsedSeconds'],0)

    def test_clock_change_during_probe_keeps_durable_reset(self):
        f=self.f;self.observe(100)
        boot='01234567-89ab-cdef-0123-456789abcdef'
        with patch('cloud_release_retention.observation_clock',side_effect=[(boot,200000000000),(boot,199000000000)]):
            with self.assertRaisesRegex(ReleaseError,'retention_observation_clock_invalid'):
                observe_retention(f.sign(self.manifests[-1]),f.keyring,f.anchor['public'],
                    root=f.root,home=f.home,state_dir=f.state,generation=1,node=fixtures.NODE,
                    channel='sandbox',base=fixtures.BASE,observation_seconds=60,health=lambda:True)
        self.assertIsNone(json.loads(self.observation_path().read_bytes())['firstHealthyNs'])

    @unittest.skipIf(os.name == 'nt','POSIX evidence permissions')
    def test_shared_observation_receipt_and_state_directory_are_rejected(self):
        self.observe(100)
        path=self.observation_path();path.chmod(0o644)
        with self.assertRaisesRegex(ReleaseError,'retention_evidence_permissions'):self.observe(200)
        path.chmod(0o600);self.f.state.chmod(0o755)
        with self.assertRaisesRegex(ReleaseError,'retention_evidence_permissions'):self.observe(200)

    def test_reference_probe_holds_locks_and_cannot_change_observed_metadata(self):
        from cloud_release_installer import locked
        self.observe(100)
        path=self.f.root/'asset-manifest.json';original=path.read_bytes()
        def changed(**arguments):
            with self.assertRaisesRegex(ReleaseError,'update_locked'):
                with locked(self.f.state):pass
            self.assertEqual(arguments['candidate_directories'],['/'.join(directory(self.manifests[0]['components'][0]))])
            path.write_bytes(original+b' ')
            return {'status':'clear','deletionAuthorized':False}
        with patch('cloud_release_references.inspect_references',side_effect=changed):
            with self.assertRaisesRegex(ReleaseError,'retention_metadata_changed'):self.observe(200)
        self.assertIsNone(json.loads(self.observation_path().read_bytes())['firstHealthyNs'])
        path.write_bytes(original)

    def test_completed_observation_survives_new_boot_only_after_fresh_health(self):
        self.observe(100);self.observe(160)
        original=self.observation_path().read_bytes()
        boot='11234567-89ab-cdef-0123-456789abcdef'
        result=self.observe(1,boot=boot)
        self.assertEqual(result['observation']['status'],'satisfied')
        self.assertEqual(self.observation_path().read_bytes(),original)
        self.assertEqual(self.observe(2,boot=boot,healthy=False)['observation']['reason'],'health_unverified')
        self.assertEqual(self.observe(3,boot=boot)['observation']['elapsedSeconds'],0)

    def test_completed_observation_does_not_survive_same_boot_clock_reversal(self):
        self.observe(100);self.observe(160)
        result=self.observe(120)
        self.assertEqual(result['observation']['status'],'deferred')
        self.assertEqual(result['observation']['elapsedSeconds'],0)


if __name__=='__main__':unittest.main()
