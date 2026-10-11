from copy import deepcopy
from contextlib import contextmanager
from pathlib import PurePosixPath
import json
import stat
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from uuid import uuid4

from workspace_filesystem_growth import GIB, geometry, grow, request, superblock
import workspace_filesystem_growth as guest


class FilesystemGrowthTests(unittest.TestCase):
    def setUp(self):
        self.owner,self.workspace,self.disk,self.fs,self.instance,self.operation=[str(uuid4()) for _ in range(6)]
        self.value=dict(schemaVersion=1,operationId=self.operation,instanceId=self.instance,generation=2,targetGiB=48,
            diskBinding=dict(userId=self.owner,workspaceId=self.workspace,diskUniqueId=self.disk,filesystemUuid=self.fs,
                diskId='/subscriptions/'+str(uuid4())+'/resourceGroups/synthetic-test/providers/Microsoft.Compute/disks/editorlm-ws-'+self.workspace[:8]+'-data'))
        self.current=dict(filesystemUuid=self.fs,blockSize=4096,blockCount=16*GIB//4096,deviceBytes=48*GIB,deviceNumber=2048)
        self.saved=None;self.calls=[]

    def resize(self,blocks):
        self.assertEqual(self.saved['state'],'submitted')
        self.assertEqual(self.saved['request'],self.value)
        self.calls.append(blocks);self.current['blockCount']=blocks

    def run_growth(self,**changes):
        args=dict(previous=self.saved,inspect=lambda:deepcopy(self.current),resize=self.resize,
            save=lambda value:setattr(self,'saved',deepcopy(value)))
        args.update(changes)
        return grow(self.value,**args)

    def test_intent_precedes_one_resize_and_completed_reply_replays_without_a_command(self):
        first=self.run_growth()
        self.assertEqual(self.calls,[48*GIB//4096])
        self.assertEqual(first['filesystemBytes'],str(48*GIB))
        self.assertEqual(first['filesystemUuid'],self.fs)
        self.assertEqual(self.run_growth(),first)
        self.assertEqual(len(self.calls),1)

    def test_completed_resize_with_lost_reply_is_recovered_from_the_same_filesystem(self):
        def lost(blocks):self.resize(blocks);raise TimeoutError('synthetic lost reply')
        with self.assertRaises(TimeoutError):self.run_growth(resize=lost)
        self.assertEqual(self.saved['state'],'submitted')
        result=self.run_growth()
        self.assertEqual(result['filesystemBytes'],str(48*GIB));self.assertEqual(len(self.calls),1)

    def test_unknown_outcome_is_not_resent_and_unsaved_intent_cannot_dispatch(self):
        def lost(blocks):self.calls.append(blocks);raise TimeoutError()
        with self.assertRaises(TimeoutError):self.run_growth(resize=lost)
        with self.assertRaisesRegex(ValueError,'reconciliation_required'):self.run_growth()
        self.assertEqual(len(self.calls),1)
        self.saved=None;self.calls.clear()
        def failed_save(value):raise OSError('synthetic journal unavailable')
        with self.assertRaises(OSError):self.run_growth(save=failed_save)
        self.assertEqual(self.calls,[])

    def test_wrong_disk_geometry_never_writes_or_resizes_and_existing_full_filesystem_is_untouched(self):
        original=deepcopy(self.current)
        for change in ({'filesystemUuid':str(uuid4())},{'deviceBytes':16*GIB},
                       {'deviceBytes':64*GIB},{'blockCount':True},{'blockSize':123},
                       {'blockCount':49*GIB//4096},{'deviceNumber':0}):
            self.current=original|change
            with self.assertRaises(ValueError):self.run_growth()
            self.assertIsNone(self.saved);self.assertEqual(self.calls,[])
        self.current=original|{'blockCount':48*GIB//4096}
        self.run_growth();self.assertEqual(self.calls,[])

    def test_changed_request_or_changed_device_after_dispatch_is_not_accepted(self):
        first=self.run_growth();self.value['operationId']=str(uuid4())
        with self.assertRaises(ValueError):self.run_growth()
        self.value['operationId']=first['operationId'];self.saved=None;self.calls.clear()
        self.current['blockCount']=16*GIB//4096
        def replaced(blocks):self.resize(blocks);self.current['deviceNumber']+=1
        with self.assertRaises(ValueError):self.run_growth(resize=replaced)
        self.assertEqual(self.saved['state'],'submitted')

    def test_maximum_contract_size_preserves_exact_bytes_and_malformed_request_cannot_dispatch(self):
        self.value['targetGiB']=2147483647;self.current['deviceBytes']=self.value['targetGiB']*GIB
        result=self.run_growth();self.assertEqual(result['filesystemBytes'],str(2147483647*GIB))
        for change in ({'targetGiB':True},{'targetGiB':2147483648},{'generation':0},
                       {'operationId':'../other'},{'extra':'value'}):
            with self.assertRaises(ValueError):request(self.value|change)

    def test_ext4_header_parser_rejects_unclean_duplicate_and_unbounded_data(self):
        header=f'Filesystem UUID: {self.fs}\nFilesystem state: clean\nBlock count: 4194304\nBlock size: 4096\n'
        self.assertEqual(superblock(header),dict(filesystemUuid=self.fs,blockSize=4096,blockCount=4194304))
        for invalid in (header.replace('clean','clean with errors'),header+'Block count: 9\n',
                        header.replace('4194304','1e6'),header.replace(self.fs,'not-a-uuid'),header+'x'*131073):
            with self.assertRaises(ValueError):superblock(invalid)

    def test_root_entry_verifies_mount_and_binding_and_retains_the_lock_in_the_fixed_resize_child(self):
        files={};calls=[];metadata=deepcopy(self.value['diskBinding'])
        mounted=dict(target='/srv/editorlm',fstype='ext4',uuid=self.fs,source='/dev/synthetic-disk')
        class Path(PurePosixPath):
            def stat(inner):return SimpleNamespace(st_mode=stat.S_IFBLK|0o600,st_uid=0,st_rdev=2048,st_dev=2048)
            def exists(inner):return str(inner) in files
            def is_symlink(inner):return False
        def read(path):
            return deepcopy(metadata if str(path).endswith('/disk-binding.json') else files[str(path)])
        @contextmanager
        def lock(path):
            self.assertEqual(str(path),'/srv/editorlm/.editorlm-system/filesystem-growth')
            yield 77
        def output(args,**kwargs):
            self.assertEqual(kwargs['env']['LC_ALL'],'C');calls.append(args)
            if args[0]=='/usr/bin/findmnt':return json.dumps({'filesystems':[mounted]})
            if args[0]=='/usr/sbin/blockdev':return str(self.current['deviceBytes'])
            self.assertEqual(args,['/usr/sbin/dumpe2fs','-h',guest.DEVICE])
            return f"Filesystem UUID: {self.fs}\nFilesystem state: clean\nBlock count: {self.current['blockCount']}\nBlock size: 4096\n"
        def resize(args,**kwargs):
            self.assertEqual(args,['/usr/sbin/resize2fs',guest.DEVICE,str(48*GIB//4096)])
            self.assertEqual(kwargs['pass_fds'],(77,));self.assertNotIn('shell',kwargs)
            self.assertEqual(next(iter(files.values()))['state'],'submitted')
            self.current['blockCount']=int(args[2]);calls.append(args)
        fake_os=SimpleNamespace(name='posix',geteuid=lambda:0,environ={},X_OK=1,access=lambda *args:True,
            path=SimpleNamespace(realpath=lambda p:'/dev/synthetic-disk' if p==guest.DEVICE else str(p)))
        with patch.object(guest,'os',fake_os),patch.object(guest,'Path',Path),\
                patch.object(guest,'MOUNT',Path('/srv/editorlm')),patch.object(guest,'SYSTEM',Path('/srv/editorlm/.editorlm-system')),\
                patch.object(guest,'protected',lambda *args,**kwargs:None),patch.object(guest,'read_json',read),\
                patch.object(guest,'atomic',lambda p,v:files.update({str(p):deepcopy(v)})),patch.object(guest,'locked',lock),\
                patch.object(guest.subprocess,'check_output',output),patch.object(guest.subprocess,'run',resize):
            first=guest.grow_guest(self.value)
            self.assertEqual(first['filesystemBytes'],str(48*GIB))
            self.assertEqual(guest.grow_guest(self.value),first)
            self.assertEqual(sum(args[0]=='/usr/sbin/resize2fs' for args in calls),1)
            before=deepcopy(files);mounted['source']='/dev/foreign'
            with self.assertRaises(ValueError):guest.grow_guest(self.value)
            self.assertEqual(files,before)
            mounted['source']='/dev/synthetic-disk';metadata['userId']=str(uuid4())
            with self.assertRaises(ValueError):guest.grow_guest(self.value)
            self.assertEqual(files,before)


if __name__=='__main__':unittest.main()
