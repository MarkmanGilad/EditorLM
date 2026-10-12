"""Reference evidence blocks cleanup; no fixture authorizes/removes software."""
import mmap
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

from cloud_release_contract import ReleaseError
import cloud_release_references as refs


class ReferenceTests(unittest.TestCase):
    def setUp(self):
        self.temporary=tempfile.TemporaryDirectory();self.addCleanup(self.temporary.cleanup)
        self.base=Path(self.temporary.name);self.root=self.base/'software';self.home=self.base/'home'
        for path in (self.root/'bin',self.root/'runtime',self.root/'extensions',
                     self.home/'.local/share/code-server/extensions'):
            path.mkdir(parents=True)
        self.old=self.root/'extensions/old';self.old.mkdir()
        self.file=self.old/'module.js';self.file.write_bytes(b'synthetic software')
        self.proc=self.base/'proc';self.task=self.proc/'123/task/123';self.task.mkdir(parents=True)
        (self.task/'fd').mkdir();(self.task/'maps').write_text('')
        self.stat()
        self.basefile=self.base/'base-executable';self.basefile.write_bytes(b'base')
        for name,target in (('exe',self.basefile),('cwd',self.base),('root',self.base)):
            (self.task/name).symlink_to(target,target_is_directory=target.is_dir())

    def stat(self, state='S', flags=0, start=100):
        fields=[state]+['0']*19;fields[6]=str(flags);fields[19]=str(start)
        (self.task/'stat').write_text('123 (synthetic task) '+' '.join(fields))

    def inspect(self, **changes):
        args=dict(root=self.root,home=self.home,candidate_directories=['extensions/old'])
        args.update(changes)
        with patch.object(refs,'native_proc',return_value=self.proc):
            return refs.inspect_references(**args)

    def test_clear_snapshot_never_authorizes_deletion_and_preserves_bytes(self):
        result=self.inspect()
        self.assertEqual(result['status'],'clear');self.assertEqual(result['tasksInspected'],1)
        self.assertFalse(result['deletionAuthorized']);self.assertTrue(result['requiresExclusiveActivityBarrier'])
        self.assertTrue(result['processSnapshotOnly']);self.assertEqual(self.file.read_bytes(),b'synthetic software')

    def test_external_managed_alias_to_candidate_or_parent_blocks(self):
        alias=self.home/'.local/share/code-server/extensions/retained-alias'
        for target in (self.old,self.old.parent,self.file):
            alias.symlink_to(target,target_is_directory=target.is_dir())
            self.assertEqual(self.inspect()['reason'],'managed_link_in_use')
            alias.unlink()

    def test_internal_signed_candidate_link_does_not_hold_itself_forever(self):
        (self.old/'internal.js').symlink_to(self.file)
        self.assertEqual(self.inspect()['status'],'clear')

    def test_executable_cwd_root_and_open_file_references_block(self):
        for name in ('exe','cwd','root'):
            path=self.task/name;target=path.readlink();path.unlink();path.symlink_to(self.old,target_is_directory=True)
            with self.subTest(reference=name):self.assertEqual(self.inspect()['reason'],'process_reference_in_use')
            path.unlink();path.symlink_to(target,target_is_directory=target.is_dir())
        (self.task/'fd/4').symlink_to(self.file)
        self.assertEqual(self.inspect()['reason'],'process_reference_in_use')

    def test_file_mapping_detected_by_device_inode_without_using_path_text(self):
        info=self.file.stat()
        device=format(os.major(info.st_dev),'x')+':'+format(os.minor(info.st_dev),'x') if os.name!='nt' else '0:1'
        (self.task/'maps').write_text('1000-2000 r--p 00000000 '+device+' '+str(info.st_ino)+' /other-namespace/name\n')
        # Windows cannot construct POSIX dev_t. Exercise the same comparison.
        with patch.object(refs.os,'makedev',return_value=info.st_dev,create=True):
            self.assertEqual(self.inspect()['reason'],'process_mapping_in_use')

    def test_candidate_hardlink_and_unknown_file_type_block(self):
        (self.base/'alias').hardlink_to(self.file)
        self.assertEqual(self.inspect()['reason'],'candidate_hardlink_present')

    def test_missing_process_details_are_unknown_not_idle(self):
        (self.task/'exe').unlink()
        self.assertEqual(self.inspect()['reason'],'reference_inspection_unknown')

    def test_zombie_and_kernel_thread_do_not_require_missing_user_address_space(self):
        (self.task/'exe').unlink()
        for state,flags in (('Z',0),('S',0x00200000)):
            self.stat(state=state,flags=flags)
            self.assertEqual(self.inspect()['status'],'clear')

    def test_pid_reuse_or_process_population_change_defers(self):
        with patch.object(refs,'process_identity',side_effect=[('S',0,1),('S',0,2)]):
            self.assertEqual(self.inspect()['reason'],'process_inventory_changed')
        with patch.object(refs,'numeric_children',side_effect=[{'123'},{'123'},{'123'},{'123','456'}]):
            self.assertEqual(self.inspect()['reason'],'process_inventory_changed')

    def test_fd_rebinding_or_access_denied_defers(self):
        with patch.object(refs,'process_fds',side_effect=[{'4':('a',(1,2))},{'4':('b',(1,3))}]):
            self.assertEqual(self.inspect()['reason'],'process_inventory_changed')
        with patch.object(refs,'process_fds',side_effect=PermissionError()):
            self.assertEqual(self.inspect()['reason'],'reference_inspection_unknown')

    def test_limits_and_malformed_maps_defer(self):
        with patch.object(refs,'MAX_ENTRIES',1):
            self.assertEqual(self.inspect()['reason'],'reference_inspection_limit')
        (self.task/'maps').write_text('invalid')
        self.assertEqual(self.inspect()['reason'],'process_maps_unknown')
        with patch.object(refs,'MAX_MAP_BYTES',1):
            self.assertEqual(self.inspect()['reason'],'reference_inspection_limit')

    def test_scope_escape_duplicates_and_linked_candidate_rejected(self):
        for names in (['../home'],['extensions/old/module.js'],['Documents/project'],['runtime'],
                      ['extensions/old','extensions/old']):
            with self.subTest(paths=names),self.assertRaises(ReleaseError):self.inspect(candidate_directories=names)
        (self.root/'extensions/linked').symlink_to(self.old,target_is_directory=True)
        with self.assertRaisesRegex(ReleaseError,'linked_control_path'):
            self.inspect(candidate_directories=['extensions/linked'])

    def test_broken_managed_link_defers_without_following_unbounded_tree(self):
        (self.root/'bin/broken').symlink_to(self.base/'absent')
        self.assertEqual(self.inspect()['reason'],'reference_inspection_unknown')

    def test_non_linux_guard_stays_closed(self):
        with patch.object(refs.sys,'platform','win32'):
            result=refs.inspect_references(root=self.root,home=self.home,candidate_directories=['extensions/old'])
        self.assertEqual(result['reason'],'reference_inspection_requires_linux_root')

    @unittest.skipUnless(sys.platform=='linux','Actual Linux process descriptors')
    def test_actual_process_open_descriptor_detected_without_reading_contents(self):
        proc=Path('/proc/self/task')/str(os.getpid())
        identities=refs.candidate_inventory([self.old],refs.Budget())
        with self.file.open('rb'):
            with self.assertRaisesRegex(refs.Deferred,'process_reference_in_use'):
                refs.process_fds(proc,[self.old],identities,refs.Budget())
        refs.process_fds(proc,[self.old],identities,refs.Budget())

    @unittest.skipUnless(sys.platform=='linux','Actual Linux memory mapping')
    def test_actual_process_mapping_detected(self):
        identities=refs.candidate_inventory([self.old],refs.Budget())
        with self.file.open('rb') as stream,mmap.mmap(stream.fileno(),0,access=mmap.ACCESS_READ):
            with self.assertRaisesRegex(refs.Deferred,'process_mapping_in_use'):
                refs.process_maps(Path('/proc/self'),identities,refs.Budget())


if __name__=='__main__':unittest.main()
