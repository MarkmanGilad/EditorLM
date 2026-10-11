"""Coverage gaps and disappearing user activity must never prove emptiness."""
from copy import deepcopy
from contextlib import nullcontext
import json
import os
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

from test_workspace_billing import USER, WORKSPACE, INSTANCE
from workspace_target import TARGETS
from workspace_trial_history import start, advance, receipt, validate, checked_receipt
from workspace_trial_history_guest import (events, Collector, Watcher, Journal, CREATE, DELETE, MOVED_FROM,
    MOVED_TO, ATTRIB, MOVE_SELF, OVERFLOW, IGNORED, ISDIR)

BINDING=dict(userId=USER,workspaceId=WORKSPACE,diskUniqueId=INSTANCE,filesystemUuid=USER,
    diskId=TARGETS['dedicated-test'].scope+'/providers/Microsoft.Compute/disks/editorlm-ws-'+WORKSPACE[:8]+'-data')


def event(watch,mask,name=b''):
    encoded=name+b'\0' if name else b''
    encoded+=b'\0'*((-len(encoded))%4)
    return struct.pack('=iIII',watch,mask,0,len(encoded))+encoded


class MemoryJournal:
    def __init__(self): self.value=None; self.lost=False; self.writes=[]
    def begin(self,boot,monitor,inode,**kwargs):
        self.value=start(self.value,BINDING,boot,monitor,inode,**kwargs)
        if self.lost:self.value=advance(self.value,gap=True)
        self.writes.append(deepcopy(self.value)); return receipt(self.value)
    def change(self,**kwargs):
        self.value=advance(self.value,**kwargs)
        if self.lost:self.value=advance(self.value,gap=True)
        self.writes.append(deepcopy(self.value)); return receipt(self.value)
    def gap(self): self.lost=True


class TrialHistoryTests(unittest.TestCase):
    def initial(self,**kwargs):
        return start(None,BINDING,str(uuid4()),str(uuid4()),17,**kwargs)

    def test_missing_origin_never_initializes_complete_history_from_empty_directory(self):
        self.assertFalse(self.initial()['completeHistory'])
        self.assertFalse(self.initial(origin=BINDING|{'diskUniqueId':str(uuid4())})['completeHistory'])
        self.assertTrue(self.initial(origin=BINDING)['completeHistory'])

    def test_created_and_deleted_folder_or_file_remain_positive_without_names(self):
        for masks in ((CREATE|ISDIR,DELETE|ISDIR),(MOVED_TO|ISDIR,MOVED_FROM|ISDIR),(CREATE,DELETE)):
            facts=events(b''.join(event(1,mask,b'private-name') for mask in masks),1,2)
            result=advance(self.initial(origin=BINDING),**facts)
            result=advance(result)
            self.assertTrue(result['projectCreated'] or result['sourceAdded'])
            self.assertNotIn('private-name',str(receipt(result)))
            self.assertTrue(result['completeHistory'])

    def test_overflow_ignored_watch_root_change_and_parent_rename_leave_permanent_gap(self):
        for raw in (event(-1,OVERFLOW),event(1,IGNORED),event(1,MOVE_SELF),
                    event(2,MOVED_FROM|ISDIR,b'Documents')+event(2,MOVED_TO|ISDIR,b'Documents'),event(1,ATTRIB)):
            result=advance(self.initial(origin=BINDING),**events(raw,1,2))
            result=advance(result)
            self.assertFalse(result['completeHistory'])

    def test_unrelated_profile_events_do_not_invent_document_activity(self):
        self.assertEqual(events(event(2,CREATE|ISDIR,b'.cache'),1,2),dict(project=False,source=False,gap=False))

    def test_malformed_kernel_buffer_is_not_an_empty_observation(self):
        for raw in (b'x',struct.pack('=iIII',1,CREATE,0,4097),
                    struct.pack('=iIII',1,CREATE,0,4)+b'bad!',event(4,CREATE,b'a'),event(1,CREATE,b'../x')):
            with self.assertRaises(ValueError):events(raw,1,2)

    def test_unexplained_restart_loses_coverage_even_when_current_files_are_empty(self):
        previous=self.initial(origin=BINDING)
        current=start(previous,BINDING,str(uuid4()),str(uuid4()),17,origin=BINDING)
        self.assertFalse(current['completeHistory'])
        self.assertGreater(current['sequence'],previous['sequence'])

    def test_clean_shutdown_continuity_requires_exact_seal_and_same_documents_inode(self):
        previous=advance(self.initial(origin=BINDING),action='seal',seal='a'*64)
        proof=receipt(previous)
        good=start(previous,BINDING,str(uuid4()),str(uuid4()),17,continuity=proof)
        self.assertTrue(good['completeHistory'])
        for kwargs in ({'continuity':None},{'continuity':proof|{'sequence':proof['sequence']+1}}):
            self.assertFalse(start(previous,BINDING,str(uuid4()),str(uuid4()),17,**kwargs)['completeHistory'])
        self.assertFalse(start(previous,BINDING,str(uuid4()),str(uuid4()),18,continuity=proof)['completeHistory'])

    def test_resume_before_crash_invalidates_prior_seal_continuity(self):
        sealed=advance(self.initial(origin=BINDING),action='seal',seal='a'*64)
        running=advance(sealed,action='resume')
        self.assertIsNone(running['sealedFor'])
        self.assertFalse(start(running,BINDING,str(uuid4()),str(uuid4()),17,continuity=receipt(sealed))['completeHistory'])

    def test_activity_after_seal_cannot_reuse_that_frozen_receipt(self):
        sealed=advance(self.initial(origin=BINDING),action='seal',seal='a'*64)
        current=advance(sealed,source=True)
        self.assertEqual(current['phase'],'watching')
        self.assertTrue(current['sourceAdded'])
        self.assertFalse(current['completeHistory'])
        self.assertNotEqual(receipt(current)['evidenceSha256'],receipt(sealed)['evidenceSha256'])

    def test_gap_survives_later_clean_stop_restart_and_origin_replay(self):
        lost=advance(self.initial(origin=BINDING),gap=True)
        sealed=advance(lost,action='seal',seal='a'*64)
        restarted=start(sealed,BINDING,str(uuid4()),str(uuid4()),17,origin=BINDING,continuity=receipt(sealed))
        self.assertFalse(restarted['completeHistory'])

    def test_wrong_disk_and_non_boolean_flags_never_replace_saved_state(self):
        value=self.initial(origin=BINDING)
        with self.assertRaises(ValueError):validate(value,BINDING|{'diskUniqueId':str(uuid4())})
        with self.assertRaises(ValueError):advance(value,gap=0)
        with self.assertRaises(ValueError):validate(value|{'completeHistory':1},BINDING)

    def collector(self):
        store=MemoryJournal(); watch=Mock(identity=((1,2),(1,17)))
        watch.initial.return_value=dict(project=False,source=False,gap=False)
        watch.drain.return_value=dict(project=False,source=False,gap=False)
        quiet=Mock(return_value=True)
        collector=Collector(store,watch,str(uuid4()),str(uuid4()),origin=BINDING,quiescent=quiet)
        return collector,store,watch,quiet

    def test_collector_drains_activity_before_sealing_and_requires_quiescence(self):
        collector,store,watch,quiet=self.collector()
        watch.drain.side_effect=[dict(project=True,source=False,gap=False),dict(project=False,source=False,gap=False)]
        result=collector.seal('b'*64)
        self.assertTrue(result['projectCreated']);self.assertEqual(result['phase'],'sealed')
        self.assertEqual(quiet.call_count,3)
        watch.drain.side_effect=None; quiet.return_value=False
        with self.assertRaises(ValueError):collector.seal('b'*64)
        result=collector.snapshot()
        self.assertFalse(result['completeHistory']);self.assertTrue(store.lost)

    def test_collector_failure_or_work_racing_seal_cannot_report_complete_empty(self):
        collector,store,watch,quiet=self.collector()
        watch.drain.side_effect=OSError('synthetic closed descriptor')
        result=collector.snapshot()
        self.assertFalse(result['completeHistory']);self.assertTrue(store.lost)
        collector,store,watch,quiet=self.collector()
        quiet.side_effect=[True,True,False]
        with self.assertRaises(ValueError):collector.seal('c'*64)
        self.assertFalse(store.value['completeHistory'])

    def test_resume_is_durable_before_the_caller_can_thaw(self):
        collector,store,watch,quiet=self.collector()
        collector.seal('c'*64)
        result=collector.resume()
        self.assertEqual((result['phase'],store.writes[-1]['phase']),('watching','watching'))
        self.assertIsNone(store.writes[-1]['sealedFor'])

    def test_bounded_drain_does_not_spin_forever_or_claim_complete_coverage(self):
        watcher=object.__new__(Watcher);watcher.fd=9;watcher.documents_watch=1;watcher.parent_watch=2
        watcher.identity=((1,2),(1,17));watcher.identities=lambda:watcher.identity
        with patch('workspace_trial_history_guest.os.read',return_value=event(2,CREATE,b'.cache')) as read:
            self.assertTrue(watcher.drain()['gap'])
        self.assertEqual(read.call_count,64)

    def test_unknown_quiescence_invalidates_a_saved_seal(self):
        collector,store,watch,quiet=self.collector();collector.seal('a'*64)
        quiet.side_effect=OSError('synthetic unavailable systemd')
        self.assertFalse(collector.snapshot()['completeHistory'])
        self.assertTrue(store.lost)

    def test_receipt_has_closed_types_and_disk_identity_without_document_names(self):
        value=receipt(self.initial(origin=BINDING))
        self.assertEqual(checked_receipt(value,BINDING),value)
        for change in ({'sequence':True},{'evidenceSha256':'bad'},{'privateNames':['source.pdf']},
                       {'sourceAdded':0},{'diskBinding':BINDING|{'diskUniqueId':str(uuid4())}}):
            with self.assertRaises(ValueError):checked_receipt(value|change,BINDING)


class PortableStorageTests(unittest.TestCase):
    """Real temporary file IO; POSIX ownership/locking still needs Linux QA."""
    def setUp(self):
        folder=self.enterContext(tempfile.TemporaryDirectory())
        self.store=object.__new__(Journal);self.store.root=Path(folder);self.store.binding=BINDING
        self.store.locked=lambda:nullcontext()
        self.enterContext(patch('workspace_trial_history_guest.protected',side_effect=lambda path,**_:Path(path)))
        self.enterContext(patch('workspace_trial_history_guest.os.fchmod',create=True))
        self.enterContext(patch('workspace_trial_history_guest.os.O_NOFOLLOW',0,create=True))
        # Linux descriptors preserve bytes. Match that behavior in this Windows
        # harness instead of translating marker newlines into CRLF.
        native_open=os.open
        self.enterContext(patch('workspace_trial_history_guest.os.open',
            side_effect=lambda path,flags,*args,**kwargs:
                native_open(path,flags|getattr(os,'O_BINARY',0),*args,**kwargs)))
        self.sync=self.enterContext(patch('workspace_trial_history_guest.fsync_folder'))

    def begin(self,**kwargs):return self.store.begin(str(uuid4()),str(uuid4()),17,**kwargs)

    def test_lost_history_file_cannot_reuse_virgin_disk_origin(self):
        self.assertTrue(self.begin(origin=BINDING)['completeHistory'])
        (self.store.root/'history.json').unlink()
        self.assertFalse(self.begin(origin=BINDING)['completeHistory'])

    def test_crash_after_started_marker_before_initial_history_cannot_claim_full_coverage(self):
        with patch.object(self.store,'write',side_effect=OSError('synthetic crash')):
            with self.assertRaises(OSError):self.begin(origin=BINDING)
        self.assertEqual((self.store.root/'started').read_bytes(),b'started\n')
        self.assertFalse(self.begin(origin=BINDING)['completeHistory'])

    def test_sticky_gap_cannot_be_cleared_by_old_valid_state_write(self):
        self.begin(origin=BINDING);old=self.store.read()
        self.store.gap();self.store.write(old)
        self.assertFalse(self.store.read()['completeHistory'])
        self.assertEqual((self.store.root/'gap').read_bytes(),b'incomplete\n')

    def test_failed_directory_ack_after_atomic_replace_does_not_restore_empty_history(self):
        self.begin(origin=BINDING)
        self.sync.side_effect=OSError('synthetic lost durability acknowledgement')
        with self.assertRaises(OSError):self.store.change(project=True)
        self.sync.side_effect=None
        self.assertTrue(self.store.read()['projectCreated'])
        self.assertTrue(self.store.change()['projectCreated'])

    def test_corrupt_or_foreign_state_is_preserved_and_never_reinitialized(self):
        self.begin(origin=BINDING);path=self.store.root/'history.json'
        old=path.read_text();value=json.loads(old);value['diskBinding']['diskUniqueId']=str(uuid4())
        path.write_text(json.dumps(value));before=path.read_bytes()
        with self.assertRaises(ValueError):self.begin(origin=BINDING)
        self.assertEqual(path.read_bytes(),before)
        path.write_text('{broken');before=path.read_bytes()
        with self.assertRaises(ValueError):self.begin(origin=BINDING)
        self.assertEqual(path.read_bytes(),before)


class LocalProtocolTests(unittest.TestCase):
    def test_unknown_or_ambiguous_commands_never_reach_collector(self):
        from workspace_trial_history_service import dispatch,read_message
        collector=Mock()
        for value in ({'schemaVersion':True,'operation':'snapshot'},{'schemaVersion':1,'operation':[]},
                      {'schemaVersion':1,'operation':'reset'},{'schemaVersion':1,'operation':'seal'},
                      {'schemaVersion':1,'operation':'snapshot','completeHistory':True}):
            with self.assertRaises(ValueError):dispatch(collector,value)
        self.assertFalse(collector.mock_calls)
        for raw in (b'{"operation":"snapshot","operation":"resume"}\n',b'{}\n{}\n',b'x'*1025):
            connection=Mock();connection.recv.return_value=raw
            with self.assertRaises(ValueError):read_message(connection,1024)

    def test_fragmented_message_and_seal_dispatch_preserve_exact_intent(self):
        from workspace_trial_history_service import dispatch,read_message
        raw=json.dumps(dict(schemaVersion=1,operation='seal',seal='a'*64)).encode()+b'\n'
        connection=Mock();connection.recv.side_effect=[raw[:10],raw[10:]]
        collector=Mock();value=read_message(connection,1024)
        self.assertEqual(dispatch(collector,value),collector.seal.return_value)
        collector.seal.assert_called_once_with('a'*64)


if __name__=='__main__':unittest.main()
