"""Signed synthetic releases exercise cleanup crashes and preserve personal data."""
import base64
from contextlib import contextmanager
import json
from pathlib import Path
import unittest
from unittest.mock import patch

from cloud_release_contract import ReleaseError
from cloud_release_installer import directory
import cloud_release_cleanup as cleanup
import test_cloud_retention as retention_fixtures
import test_cloud_release as fixtures


class CleanupTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):retention_fixtures.RetentionTests.setUpClass()

    def setUp(self):
        self.r=retention_fixtures.RetentionTests();self.r.setUp();self.addCleanup(self.r.doCleanups)
        self.f=self.r.f;self.held=True
        self.r.observe(100);self.r.observe(160)
        self.old=self.f.root.joinpath(*directory(self.r.manifests[0]['components'][0]))
        self.personal={str(p):p.read_bytes() for p in self.f.home.rglob('*') if p.is_file() and not p.is_symlink()}
        self.args=dict(root=self.f.root,home=self.f.home,state_dir=self.f.state,generation=1,
            node=fixtures.NODE,channel='sandbox',base=fixtures.BASE,activity_barrier=self.barrier,health=lambda:True)
        self.raw=self.f.sign(self.r.manifests[-1]);self.ring=self.f.keyring;self.anchor=self.f.anchor['public']
        self.addCleanup(patch.stopall)
        patch('cloud_release_cleanup.observation_clock',return_value=('01234567-89ab-cdef-0123-456789abcdef',200000000000)).start()
        # Unit transaction fixtures supply the separately tested reference guard.
        patch('cloud_release_cleanup.inspect_references',return_value={'status':'clear','deletionAuthorized':False}).start()

    @contextmanager
    def barrier(self):yield lambda:self.held

    def run_cleanup(self,**changes):
        args=dict(self.args,observation_seconds=60);args.update(changes)
        return cleanup.cleanup_release(self.raw,self.ring,self.anchor,**args)

    def recover(self,**changes):
        args=dict(self.args);args.update(changes)
        return cleanup.recover_cleanup(self.raw,self.ring,self.anchor,**args)

    def record(self):return json.loads((self.r.journal().parent/'cleanup-current.json').read_bytes())
    def quarantine(self):return self.f.root/self.record()['targets'][0]['quarantine']

    def assert_preserved(self):
        for name,data in self.personal.items():self.assertEqual(Path(name).read_bytes(),data)
        for manifest in self.r.manifests[-2:]:
            for component in manifest['components']:
                self.assertTrue(cleanup.verify_tree(component,self.f.root.joinpath(*directory(component))))

    def committed_crash(self):
        with patch('cloud_release_cleanup.forward',side_effect=KeyboardInterrupt):
            with self.assertRaises(KeyboardInterrupt):self.run_cleanup()
        self.assertEqual(self.record()['phase'],'committed')

    def test_success_keeps_current_previous_and_user_data_and_filters_rollback_metadata(self):
        watermark=(self.f.state/'watermark.json').read_bytes()
        result=self.run_cleanup()
        self.assertEqual(result['phase'],'complete');self.assertEqual(result['directoriesRemoved'],1)
        self.assertFalse(self.old.exists());self.assertFalse(self.quarantine().exists());self.assert_preserved()
        self.assertEqual((self.f.state/'watermark.json').read_bytes(),watermark)
        self.assertEqual(self.r.inspect()['candidateDirectories'],[])
        journal=json.loads(self.r.journal().read_bytes());name=str(self.f.root/'asset-manifest.json')
        before=base64.b64decode(journal['beforeMetadata'][name]['data'])
        prefix=self.old.relative_to(self.f.root).as_posix()+'/'
        self.assertFalse(any(row['path'].startswith(prefix) for row in json.loads(before)))
        self.assertEqual(self.run_cleanup()['directoriesRemoved'],0)
        self.assertEqual(self.recover()['phase'],'complete')

    def test_precommit_crash_restores_files_and_exact_metadata(self):
        asset=(self.f.root/'asset-manifest.json').read_bytes();journal=self.r.journal().read_bytes()
        atomic=cleanup.codex.atomic
        def crash(path,*args,**kwargs):
            if Path(path)==self.f.root/'asset-manifest.json':raise KeyboardInterrupt()
            return atomic(path,*args,**kwargs)
        with patch.object(cleanup.codex,'atomic',side_effect=crash):
            with self.assertRaises(KeyboardInterrupt):self.run_cleanup()
        self.assertFalse(self.old.exists());self.assertTrue(self.quarantine().exists())
        self.assertEqual(self.recover()['phase'],'rolled_back')
        self.assertTrue(self.old.exists());self.assertFalse(self.quarantine().exists())
        self.assertEqual((self.f.root/'asset-manifest.json').read_bytes(),asset)
        self.assertEqual(self.r.journal().read_bytes(),journal);self.assert_preserved()

    def test_half_written_metadata_recovers_to_original(self):
        asset=(self.f.root/'asset-manifest.json').read_bytes();journal=self.r.journal().read_bytes()
        atomic=cleanup.codex.atomic
        def crash(path,*args,**kwargs):
            if Path(path)==self.r.journal():raise KeyboardInterrupt()
            return atomic(path,*args,**kwargs)
        with patch.object(cleanup.codex,'atomic',side_effect=crash):
            with self.assertRaises(KeyboardInterrupt):self.run_cleanup()
        self.assertEqual(self.recover()['phase'],'rolled_back')
        self.assertEqual((self.f.root/'asset-manifest.json').read_bytes(),asset)
        self.assertEqual(self.r.journal().read_bytes(),journal)

    def test_committed_recovery_finishes_removal_without_rolling_back_current_release(self):
        self.committed_crash();journal=self.r.journal().read_bytes()
        self.assertEqual(self.recover()['phase'],'complete')
        self.assertEqual(self.r.journal().read_bytes(),journal)
        self.assertFalse(self.old.exists());self.assertFalse(self.quarantine().exists());self.assert_preserved()

    def test_partial_file_purge_resumes_from_signed_remaining_entries(self):
        original=Path.unlink;count=0
        def interrupt(path,*args,**kwargs):
            nonlocal count
            if any(part.startswith('.cleanup-') for part in path.parts):
                count+=1
                if count==2:raise KeyboardInterrupt()
            return original(path,*args,**kwargs)
        with patch.object(Path,'unlink',interrupt):
            with self.assertRaises(KeyboardInterrupt):self.run_cleanup()
        self.assertEqual(self.record()['phase'],'committed')
        self.assertEqual(self.recover()['phase'],'complete');self.assert_preserved()

    def test_unexpected_quarantine_content_is_never_removed(self):
        self.committed_crash();extra=self.quarantine()/'unexpected-user-file';extra.write_bytes(b'preserve')
        with self.assertRaisesRegex(ReleaseError,'cleanup_unexpected_file'):self.recover()
        self.assertEqual(extra.read_bytes(),b'preserve');self.assert_preserved()

    def test_changed_metadata_is_never_overwritten_by_recovery(self):
        self.committed_crash();path=self.f.root/'asset-manifest.json';data=path.read_bytes()+b' '
        path.write_bytes(data)
        with self.assertRaisesRegex(ReleaseError,'cleanup_concurrent_metadata_change'):self.recover()
        self.assertEqual(path.read_bytes(),data);self.assertTrue(self.quarantine().exists())

    def test_reappeared_original_is_never_deleted(self):
        self.committed_crash();self.old.mkdir();(self.old/'new').write_bytes(b'new')
        with self.assertRaisesRegex(ReleaseError,'cleanup_original_reappeared'):self.recover()
        self.assertEqual((self.old/'new').read_bytes(),b'new')

    def test_busy_unhealthy_or_referenced_software_cannot_start_cleanup(self):
        self.held=False
        with self.assertRaisesRegex(ReleaseError,'cleanup_activity_barrier_lost'):self.run_cleanup()
        self.held=True
        with self.assertRaisesRegex(ReleaseError,'cleanup_health_unverified'):self.run_cleanup(health=lambda:False)
        with patch('cloud_release_cleanup.inspect_references',return_value={'status':'deferred'}):
            with self.assertRaisesRegex(ReleaseError,'cleanup_references_unverified'):self.run_cleanup()
        self.assertFalse((self.r.journal().parent/'cleanup-current.json').exists());self.assertTrue(self.old.exists())

    def test_completed_observation_survives_normal_wake_but_changed_policy_cannot_reuse_it(self):
        with self.assertRaisesRegex(ReleaseError,'cleanup_observation_unverified'):self.run_cleanup(observation_seconds=30)
        with patch('cloud_release_cleanup.observation_clock',return_value=('11234567-89ab-cdef-0123-456789abcdef',1000000000)):
            self.assertEqual(self.run_cleanup()['phase'],'complete')

    def test_unobserved_time_and_incomplete_previous_boot_do_not_satisfy_window(self):
        self.r.observe(200,healthy=False);self.r.observe(201)
        for boot,now in [('01234567-89ab-cdef-0123-456789abcdef',1000000000000),
                         ('11234567-89ab-cdef-0123-456789abcdef',1000000000000)]:
            with patch('cloud_release_cleanup.observation_clock',return_value=(boot,now)):
                with self.assertRaisesRegex(ReleaseError,'cleanup_observation_unverified'):self.run_cleanup()

    def test_interrupted_cleanup_blocks_update_before_watermark_advances(self):
        self.committed_crash();before=(self.f.state/'watermark.json').read_bytes()
        with self.assertRaisesRegex(ReleaseError,'cleanup_recovery_required'):self.r.install(4)
        self.assertEqual((self.f.state/'watermark.json').read_bytes(),before)
        self.recover();self.r.install(4)
        self.assertEqual(json.loads((self.f.state/'watermark.json').read_bytes())['highestSequence'],4)

    def test_corrupt_remaining_file_or_hardlink_blocks_purge(self):
        self.committed_crash();path=self.quarantine()/'out/main.js';path.write_bytes(b'changed')
        with self.assertRaisesRegex(ReleaseError,'cleanup_file_changed'):self.recover()
        self.assertTrue(path.exists())

    def test_previous_release_rollback_still_works_after_cleanup(self):
        from cloud_release_generation import recover_generation
        self.run_cleanup()
        result=recover_generation(generation=1,state_dir=self.f.state,root=self.f.root,home=self.f.home,
            activity=lambda:False,health=lambda:True,completed_authority=lambda *args:True)
        self.assertTrue(result['healthVerified']);self.assertFalse(self.old.exists())
        previous=self.r.manifests[-2]['components'][0]
        self.assertTrue(cleanup.verify_tree(previous,self.f.root.joinpath(*directory(previous))))
        for name,data in self.f.personal.items():self.assertEqual(Path(name).read_bytes(),data)
        self.assertEqual(json.loads((self.f.state/'watermark.json').read_bytes())['highestSequence'],3)

    def test_insufficient_journal_space_cannot_move_files(self):
        from types import SimpleNamespace
        with patch('cloud_release_cleanup.shutil.disk_usage',return_value=SimpleNamespace(free=0)):
            with self.assertRaisesRegex(ReleaseError,'cleanup_state_space_insufficient'):self.run_cleanup()
        self.assertTrue(self.old.exists());self.assertFalse((self.r.journal().parent/'cleanup-current.json').exists())

    def test_target_tampering_cannot_redirect_recovery_to_personal_data(self):
        self.committed_crash();path=self.r.journal().parent/'cleanup-current.json'
        value=self.record();value['targets'][0]['path']='../home/Documents'
        path.write_text(json.dumps(value))
        with self.assertRaises(ReleaseError):self.recover()
        self.assert_preserved()

    def test_changed_retained_software_during_reference_probe_stops_before_purge(self):
        current=self.f.root.joinpath(*directory(self.r.manifests[-1]['components'][0]))/'out/main.js'
        count=0
        def changed(**arguments):
            nonlocal count
            count+=1
            if count==2:current.write_bytes(b'concurrent change')
            return {'status':'clear'}
        with patch('cloud_release_cleanup.inspect_references',side_effect=changed):
            with self.assertRaises(ValueError):self.run_cleanup()
        self.assertEqual(current.read_bytes(),b'concurrent change')
        self.assertTrue((self.quarantine()/'out/main.js').exists())

    def test_malformed_observation_cannot_start_mutation(self):
        path=self.r.observation_path();value=json.loads(path.read_bytes());value['schemaVersion']=True
        path.write_text(json.dumps(value))
        with self.assertRaisesRegex(ReleaseError,'cleanup_observation_unverified'):self.run_cleanup()
        self.assertTrue(self.old.exists());self.assertFalse((self.r.journal().parent/'cleanup-current.json').exists())

    def test_unreadable_quarantine_fails_before_any_file_is_removed(self):
        self.committed_crash();quarantine=self.quarantine();original=cleanup.os.walk
        def inaccessible(path,*args,**kwargs):
            if Path(path)==quarantine:
                kwargs['onerror'](PermissionError('synthetic access failure'))
            return original(path,*args,**kwargs)
        with patch.object(cleanup.os,'walk',side_effect=inaccessible):
            with self.assertRaises(PermissionError):self.recover()
        self.assertTrue((quarantine/'out/main.js').exists());self.assertTrue((quarantine/'package.json').exists())


if __name__=='__main__':unittest.main()
