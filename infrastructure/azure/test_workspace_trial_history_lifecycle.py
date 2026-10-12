"""Real configuration/journal files with synthetic Linux service calls only."""
import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

from test_workspace_trial_history import BINDING
from workspace_trial_history import start, advance, receipt
from workspace_trial_history_lifecycle import prepare, suspend, UNIT_BODY, ensure_runtime_dependency


class HistoryAdmissionTests(unittest.TestCase):
    def setUp(self):
        self.root=Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.runtime=self.root/'run';self.origin=self.root/'origin.json';self.unit=self.root/'history.service'
        self.boot=str(uuid4());self.state=None
        self.invoke=Mock(return_value=SimpleNamespace(returncode=0))
        self.disk=Mock(side_effect=lambda value:dict(value))
        self.clock=Mock(side_effect=[0,100]);self.sleep=Mock()
        self.enterContext(patch('workspace_trial_history_lifecycle.protected',side_effect=lambda path,**_:Path(path)))
        self.enterContext(patch('workspace_trial_history_lifecycle.os.fchmod',create=True))
        self.enterContext(patch('workspace_trial_history_lifecycle.os.O_NOFOLLOW',0,create=True))
        native_open=os.open
        def open_linux_bytes(path,flags,*args,**kwargs):
            # Windows CRT cannot fsync a read-only descriptor; production is
            # Linux. Keep real byte writes/fsync while adapting that syscall.
            if os.name=='nt' and flags&3==os.O_RDONLY:flags|=os.O_RDWR
            return native_open(path,flags|getattr(os,'O_BINARY',0),*args,**kwargs)
        self.enterContext(patch('workspace_trial_history_lifecycle.os.open',
            side_effect=open_linux_bytes))
        self.sync=self.enterContext(patch('workspace_trial_history_lifecycle.fsync_folder'))
        self.call=Mock(side_effect=self.control)

    def control(self,operation,**kwargs):
        self.assertEqual(operation,'resume');self.assertEqual(kwargs,{'timeout':2})
        config=json.loads((self.runtime/'config.json').read_bytes())
        if self.state is None:
            self.state=start(None,config['diskBinding'],self.boot,str(uuid4()),17,
                origin=config['origin'],continuity=config['continuity'])
        self.state=advance(self.state,action='resume')
        return receipt(self.state)

    def prepare(self,**kwargs):
        return prepare(BINDING,self.boot,runtime=self.runtime,origin_path=self.origin,unit_path=self.unit,
            inspect_disk=self.disk,invoke=self.invoke,call=self.call,clock=self.clock,sleep=self.sleep,**kwargs)

    def test_missing_origin_remains_incomplete_even_on_an_empty_new_monitor(self):
        value=self.prepare()
        self.assertFalse(value['completeHistory']);self.assertEqual(value['phase'],'watching')
        self.assertEqual(self.unit.read_bytes(),UNIT_BODY.encode())
        self.disk.assert_called_once_with(BINDING)
        self.assertEqual([c.args[0] for c in self.invoke.call_args_list],
            [['systemctl','daemon-reload'],['systemctl','start','editorlm-trial-history.service']])

    def test_origin_is_bound_before_service_start_and_replay_keeps_the_monitor(self):
        self.origin.write_text(json.dumps(BINDING))
        def service(command,**kwargs):
            self.assertEqual(json.loads((self.runtime/'config.json').read_bytes())['origin'],BINDING)
            self.assertTrue(self.unit.exists());return SimpleNamespace(returncode=0)
        self.invoke.side_effect=service
        first=self.prepare();second=self.prepare()
        self.assertTrue(first['completeHistory']);self.assertEqual(first,second)

    def test_lost_ready_reply_reuses_the_same_monitor_state(self):
        self.clock=Mock(return_value=0)
        lost=True
        def control(*args,**kwargs):
            nonlocal lost
            value=self.control(*args,**kwargs)
            if lost:lost=False;raise OSError('synthetic lost root-socket reply')
            return value
        self.call.side_effect=control
        value=self.prepare()
        self.assertEqual(value,receipt(self.state));self.assertEqual(self.call.call_count,2)
        self.assertEqual(value['sequence'],1)

    def test_mount_failure_never_writes_config_or_starts_services(self):
        self.disk.side_effect=ValueError('synthetic wrong filesystem')
        with self.assertRaises(ValueError):self.prepare()
        self.assertFalse(self.runtime.exists());self.assertFalse(self.invoke.called)

    def test_foreign_origin_and_changed_config_are_not_adopted(self):
        self.origin.write_text(json.dumps(dict(BINDING,diskUniqueId=str(uuid4()))))
        with self.assertRaises(ValueError):self.prepare()
        self.assertFalse(self.invoke.called)
        self.origin.unlink();self.runtime.joinpath('config.json').write_text('{broken')
        with self.assertRaises(ValueError):self.prepare()
        self.assertEqual(self.runtime.joinpath('config.json').read_bytes(),b'{broken')
        self.assertFalse(self.invoke.called)

    def test_failed_configuration_durability_does_not_start_and_retry_preserves_config(self):
        def sync(path):
            if path==self.runtime:raise OSError('synthetic lost directory acknowledgement')
        self.sync.side_effect=sync
        with self.assertRaises(OSError):self.prepare()
        saved=self.runtime.joinpath('config.json').read_bytes();self.assertFalse(self.invoke.called)
        self.sync.side_effect=None;self.prepare()
        self.assertEqual(self.runtime.joinpath('config.json').read_bytes(),saved)

    def test_failed_service_start_or_unresponsive_monitor_cannot_acknowledge_admission(self):
        self.invoke.return_value.returncode=1
        with self.assertRaises(ValueError):self.prepare()
        self.assertFalse(self.call.called)
        self.invoke.return_value.returncode=0;self.call.side_effect=OSError('synthetic unavailable monitor')
        with self.assertRaises(ValueError):self.prepare()

    def test_foreign_boot_or_sealed_receipt_is_not_ready_for_admission(self):
        self.prepare();good=receipt(self.state)
        for change in ({'bootId':str(uuid4())},{'phase':'sealed','sealedFor':'a'*64}):
            self.clock=Mock(side_effect=[0,100]);self.call.side_effect=None;self.call.return_value=good|change
            with self.subTest(change=change),self.assertRaises(ValueError):self.prepare()


class HistoryStopTests(unittest.TestCase):
    def setUp(self):
        self.boot=str(uuid4());self.seal='a'*64;self.active=True;self.lost_stop=False
        self.value=start(None,BINDING,self.boot,str(uuid4()),17,origin=BINDING)
        self.quiet=Mock(return_value=True);self.journal=Mock()
        self.journal.read.side_effect=lambda:self.value
        self.call=Mock(side_effect=self.control);self.invoke=Mock(side_effect=self.service)
        self.after_stop=lambda:None

    def control(self,operation,*,seal):
        self.assertEqual(operation,'seal')
        self.value=advance(self.value,action='seal',seal=seal)
        return receipt(self.value)

    def service(self,command,**kwargs):
        if command[1]=='show':return SimpleNamespace(returncode=0,stdout='active' if self.active else 'inactive')
        self.assertEqual(command,['systemctl','stop','editorlm-trial-history.service'])
        self.active=False;self.after_stop()
        if self.lost_stop:self.lost_stop=False;raise OSError('synthetic lost stop acknowledgement')
        return SimpleNamespace(returncode=0)

    def suspend(self,**kwargs):
        return suspend(BINDING,self.boot,self.seal,inspect_disk=lambda value:value,quiet=self.quiet,
            call=self.call,invoke=self.invoke,journal=self.journal,current_boot=lambda:self.boot,**kwargs)

    def test_seal_is_followed_by_monitor_stop_and_matching_durable_read(self):
        result=self.suspend()
        self.assertEqual(result,receipt(self.value));self.assertFalse(self.active)
        self.assertTrue(result['completeHistory']);self.assertEqual(result['sealedFor'],self.seal)
        self.assertEqual(self.quiet.call_count,3)

    def test_lost_stop_reply_recovers_same_seal_without_restarting_monitor(self):
        self.lost_stop=True
        with self.assertRaises(OSError):self.suspend()
        value=receipt(self.value);self.assertFalse(self.active)
        self.assertEqual(self.suspend(),value);self.call.assert_called_once()

    def test_inactive_process_without_exact_seal_is_never_complete_evidence(self):
        self.active=False
        with self.assertRaises(ValueError):self.suspend()
        self.value=advance(self.value,action='seal',seal='b'*64)
        with self.assertRaises(ValueError):self.suspend()
        self.call.assert_not_called()

    def test_thawed_or_unknown_work_cannot_produce_seal(self):
        for state in (False,None):
            self.quiet.return_value=state
            with self.assertRaises(ValueError):self.suspend()
        self.call.assert_not_called();self.invoke.assert_not_called()

    def test_activity_or_gap_before_final_read_invalidates_the_stop_receipt(self):
        def changed():self.value=advance(self.value,gap=True)
        self.after_stop=changed
        with self.assertRaises(ValueError):self.suspend()
        self.assertFalse(self.value['completeHistory'])

    def test_thaw_after_monitor_stop_is_not_a_quiescent_receipt(self):
        self.quiet.side_effect=[True,True,False]
        with self.assertRaises(ValueError):self.suspend()

    def test_existing_incomplete_history_is_preserved_as_incomplete(self):
        self.value=advance(self.value,gap=True)
        self.assertFalse(self.suspend()['completeHistory'])





@unittest.skipUnless(os.name=='posix' and os.geteuid()==0,'native root dependency files')
class HistoryDependencyTests(unittest.TestCase):
    def test_missing_dependency_is_added_exactly_and_replay_preserves_inode(self):
        with tempfile.TemporaryDirectory(dir='/root') as temporary:
            root=Path(temporary);source=root/'source.py';source.write_bytes(b'# protected fixture\n');source.chmod(0o600)
            folder=root/'provision';folder.mkdir(mode=0o755)
            target=ensure_runtime_dependency(folder=folder,source=source)
            self.assertEqual(target.read_bytes(),source.read_bytes())
            self.assertEqual(target.stat().st_mode&0o077,0)
            inode=target.stat().st_ino
            ensure_runtime_dependency(folder=folder,source=source)
            self.assertEqual(target.stat().st_ino,inode)
            target.chmod(0o644) # An already-packaged protected overlay file.
            ensure_runtime_dependency(folder=folder,source=source)
            self.assertEqual(target.stat().st_ino,inode)

    def test_conflicting_or_unprotected_dependency_is_never_replaced(self):
        with tempfile.TemporaryDirectory(dir='/root') as temporary:
            root=Path(temporary);source=root/'source.py';source.write_bytes(b'# protected fixture\n');source.chmod(0o600)
            for case in ('different','symlink','hardlink','writable'):
                with self.subTest(case=case):
                    folder=root/case;folder.mkdir(mode=0o755);target=folder/'workspace_http.py'
                    if case=='symlink':target.symlink_to(source)
                    elif case=='hardlink':os.link(source,target)
                    else:target.write_bytes(b'# different\n' if case=='different' else source.read_bytes())
                    if case=='writable':target.chmod(0o666)
                    before=target.read_bytes()
                    with self.assertRaises(ValueError):ensure_runtime_dependency(folder=folder,source=source)
                    self.assertEqual(target.read_bytes(),before)
                    if case=='hardlink':target.unlink()


if __name__=='__main__':unittest.main()
