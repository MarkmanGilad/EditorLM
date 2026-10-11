import errno
import os
from pathlib import Path
import stat
import tempfile
from types import SimpleNamespace
import unittest
from contextlib import ExitStack
from unittest.mock import Mock, patch

from workspace_billing_fence import NativeFences


def fixture():
    value=NativeFences.__new__(NativeFences)
    value.entries={(20,'claude'):(Path('/synthetic/fence.fifo'),7,1,10)}
    value.failed=False; value.closed=False; value.gid=1000; value.hosts={20}
    return value


class FenceTests(unittest.TestCase):
    def test_one_provider_writer_cannot_mask_another_providers_eof_or_veto(self):
        for failed_provider in ('claude','codex'):
            for failure in (b'',b'\x01'):
                value=fixture()
                value.entries[(20,'codex')]=(Path('/synthetic/codex.fifo'),8,1,11)
                bad_fd=7 if failed_provider=='claude' else 8
                def read(fd,size):
                    if fd==bad_fd: return failure
                    raise BlockingIOError(errno.EAGAIN,'live empty writer')
                with patch.object(value,'_same'),patch('workspace_billing_fence.os.read',side_effect=read):
                    self.assertFalse(value.quiet({20:['claude','codex']}))
        for required in ({20:True},{20:['claude','claude']},{20:['other']},{20:[{}]}):
            self.assertFalse(fixture().quiet(required))

    def test_creation_uses_root_owned_group_write_fifos_and_never_adopts_existing_paths(self):
        root=Path('/synthetic/fences'); hold='a'*64
        for collision in (False,True):
            created={}; descriptors={}; removed=[]; closed=[]; next_fd=[10]
            preserved=root/(hold+'-21-claude.fifo')
            if collision: created[preserved]=SimpleNamespace(st_mode=stat.S_IFIFO|0o620,st_uid=0,st_gid=1000,
                st_dev=1,st_ino=99,st_nlink=1)
            def lstat(path):
                return created.get(path) or SimpleNamespace(st_mode=stat.S_IFDIR|0o711,st_uid=0)
            def mkfifo(path,mode):
                if path in created: raise FileExistsError()
                created[path]=SimpleNamespace(st_mode=stat.S_IFIFO|mode,st_uid=0,st_gid=0,
                    st_dev=1,st_ino=len(created)+10,st_nlink=1)
            def chown(path,uid,gid): created[path].st_uid=uid; created[path].st_gid=gid
            def chmod(path,mode):
                if path==root: self.assertEqual(mode,0o711)
                else: created[path].st_mode=stat.S_IFIFO|mode
            def open_fd(path,flags):
                next_fd[0]+=1; descriptors[next_fd[0]]=created[path]; return next_fd[0]
            def unlink(path): removed.append(path); del created[path]
            with ExitStack() as stack:
                for name,value in [('name','posix'),('geteuid',lambda:0),('mkfifo',mkfifo),('chown',chown),
                        ('chmod',chmod),('open',open_fd),('fstat',lambda fd:descriptors[fd]),('close',closed.append),
                        ('O_NOFOLLOW',getattr(os,'O_NOFOLLOW',128)),('O_NONBLOCK',getattr(os,'O_NONBLOCK',256))]:
                    stack.enter_context(patch.object(os,name,value,create=True))
                stack.enter_context(patch.object(Path,'lstat',autospec=True,side_effect=lstat))
                stack.enter_context(patch.object(Path,'mkdir'))
                stack.enter_context(patch.object(Path,'unlink',autospec=True,side_effect=unlink))
                if collision:
                    with self.assertRaises(FileExistsError): NativeFences({20:'20',21:'21'},hold,1000,root=root)
                    self.assertEqual(set(created),{preserved}); self.assertNotIn(preserved,removed)
                else:
                    value=NativeFences({20:'20',21:'21'},hold,1000,root=root)
                    self.assertTrue(all(v.st_uid==0 and v.st_gid==1000 and stat.S_IMODE(v.st_mode)==0o620 for v in created.values()))
                    value.close(); self.assertEqual(created,{})
                self.assertEqual(set(closed),set(descriptors))

    def test_only_an_empty_pipe_with_live_required_writer_is_quiet(self):
        value=fixture()
        with patch.object(value,'_same'),patch('workspace_billing_fence.os.read',side_effect=BlockingIOError(errno.EAGAIN,'empty')):
            self.assertTrue(value.quiet({20:['claude']}))
        with patch.object(value,'_same'),patch('workspace_billing_fence.os.read',return_value=b''):
            self.assertFalse(value.quiet({20:['claude']}))
        self.assertTrue(value.failed)

    def test_veto_is_sticky_even_after_the_byte_was_read(self):
        value=fixture()
        with patch.object(value,'_same'),patch('workspace_billing_fence.os.read',return_value=b'\x01') as read:
            self.assertFalse(value.quiet({20:['claude']}))
            read.side_effect=BlockingIOError(errno.EAGAIN,'empty')
            self.assertFalse(value.quiet({20:['claude']})); self.assertEqual(read.call_count,1)

    def test_inactive_native_extension_may_have_no_writer_but_never_a_veto(self):
        value=fixture()
        with patch.object(value,'_same'),patch('workspace_billing_fence.os.read',return_value=b''):
            self.assertTrue(value.quiet({20:[]}))
        with patch.object(value,'_same'),patch('workspace_billing_fence.os.read',return_value=b'\x01'):
            self.assertFalse(value.quiet({20:[]}))
        value=fixture()
        with patch.object(value,'_same'),patch('workspace_billing_fence.os.read',side_effect=BlockingIOError(errno.EAGAIN,'unexpected writer')):
            self.assertFalse(value.quiet({20:[]}))

    def test_wrong_inventory_closed_pipe_or_read_error_cannot_commit(self):
        value=fixture()
        self.assertFalse(value.quiet({21:['claude']}))
        with patch.object(value,'_same'),patch('workspace_billing_fence.os.read',side_effect=OSError('bad descriptor')):
            self.assertFalse(value.quiet({20:['claude']}))
        value=fixture(); value.closed=True
        self.assertFalse(value.quiet({20:['claude']}))

    def test_named_fifo_and_open_handle_must_keep_root_owned_write_only_group_contract(self):
        value=fixture()
        valid={'st_mode':stat.S_IFIFO|0o620,'st_uid':0,'st_gid':1000,'st_nlink':1,'st_dev':1,'st_ino':10}
        for change in ({'st_mode':stat.S_IFREG|0o620},{'st_mode':stat.S_IFIFO|0o660},
                {'st_uid':1000},{'st_gid':1001},{'st_ino':11},{'st_nlink':2}):
            value.failed=False
            with patch.object(Path,'lstat',return_value=SimpleNamespace(**(valid|change))),\
                    patch('workspace_billing_fence.os.fstat',return_value=SimpleNamespace(**valid)),\
                    patch('workspace_billing_fence.os.read',side_effect=BlockingIOError(errno.EAGAIN,'empty')):
                self.assertFalse(value.quiet({20:['claude']}),change)

    def test_cleanup_never_removes_a_replaced_path_and_closes_the_owned_descriptor(self):
        value=fixture()
        with patch.object(Path,'lstat',return_value=SimpleNamespace(st_mode=stat.S_IFIFO|0o620,st_dev=1,st_ino=999)),\
                patch.object(Path,'unlink') as unlink,patch('workspace_billing_fence.os.close') as close:
            value.close(); value.close()
            unlink.assert_not_called(); close.assert_called_once_with(7)

    @unittest.skipUnless(os.name=='posix','Real FIFO kernel semantics require POSIX')
    def test_actual_kernel_distinguishes_empty_writer_veto_and_closed_writer(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'tripwire'; os.mkfifo(path,0o600)
            reader=os.open(path,os.O_RDONLY|os.O_NONBLOCK)
            writer=os.open(path,os.O_WRONLY|os.O_NONBLOCK)
            try:
                value=fixture(); value.entries={(20,'claude'):(path,reader,0,0)}
                with patch.object(value,'_same'):
                    self.assertTrue(value.quiet({20:['claude']}))
                    os.write(writer,b'\x01'); self.assertFalse(value.quiet({20:['claude']}))
                    value.failed=False; os.close(writer);writer=None
                    self.assertFalse(value.quiet({20:['claude']}))
            finally:
                if writer is not None:os.close(writer)
                os.close(reader)


if __name__=='__main__': unittest.main()
