import base64
from contextlib import redirect_stdout
from copy import deepcopy
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from workspace_bootstrap import initial_script, finish_script
from workspace_rebuild import disk_binding_script, disk_binding_result
from workspace_target import TARGETS

USER='bf000000-0000-4000-8000-000000000001'
WORKSPACE='bf000000-0000-4000-8000-000000000002'
DISK='bf000000-0000-4000-8000-000000000003'
FS='bf000000-0000-4000-8000-000000000004'
RECORD={'userId':USER,'workspaceId':WORKSPACE,'diskUniqueId':DISK,'filesystemUuid':FS,
        'diskId':TARGETS['dedicated-test'].scope+'/providers/Microsoft.Compute/disks/editorlm-ws-'+WORKSPACE[:8]+'-data'}
ROOT='/srv/editorlm/.editorlm-system'
BINDING=ROOT+'/disk-binding.json'
ORIGIN=ROOT+'/trial-history-origin.json'
DOCUMENTS='/srv/editorlm/user/Documents'


class Guest:
    """Execute generated Python with synthetic guest filesystem/syscalls only."""
    def __init__(self):
        self.files={}; self.links=set(); self.metadata={}; self.events=[]; self.handles={}; self.serial=10
        self.mount={'UUID':FS,'FSTYPE':'ext4','SOURCE':'/dev/sdc'}
        self.fail_sync=False
        guest=self
        class GuestPath:
            def __init__(self,value): self.value=str(value)
            def __str__(self): return self.value
            def __truediv__(self,value): return GuestPath(self.value+'/'+str(value))
            @property
            def parent(self): return GuestPath(str(PurePosixPath(self.value).parent))
            def is_symlink(self): return self.value in guest.links
            def exists(self): return self.value in guest.files
            def is_dir(self): return self.value==DOCUMENTS
            def mkdir(self,**kwargs): guest.events.append(('mkdir',self.value))
            def stat(self):
                directory=self.value in (ROOT, '/srv/editorlm', '/srv/editorlm/user',DOCUMENTS)
                result={'st_uid':1000 if self.value=='/srv/editorlm/user' else 0,
                        'st_gid':1000 if self.value=='/srv/editorlm/user' else 0,
                        'st_nlink':1,'st_mode':(stat.S_IFDIR|0o700) if directory else (stat.S_IFREG|0o600)}
                if not directory and self.value not in guest.files: raise FileNotFoundError(self.value)
                result.update(guest.metadata.get(self.value,{}))
                return SimpleNamespace(**result)
            def read_text(self): return guest.files[self.value]
            def iterdir(self): return iter([GuestPath(name) for name in guest.files if str(PurePosixPath(name).parent)==self.value])
        self.Path=GuestPath
        class Temporary(io.StringIO):
            def __init__(self,**kwargs):
                super().__init__(); guest.serial+=1
                self.name=ROOT+'/.disk-binding-'+str(guest.serial)
                self.number=guest.open(self.name,1)
            def fileno(self): return self.number
            def flush(self): guest.files[self.name]=self.getvalue()
            def __exit__(self,*args):
                self.flush(); guest.close(self.number); self.close()
        self.modules={
            'pathlib':SimpleNamespace(Path=GuestPath),
            'pwd':SimpleNamespace(getpwnam=lambda _:SimpleNamespace(pw_uid=1000,pw_gid=1000)),
            'subprocess':SimpleNamespace(check_output=lambda args,**kw:self.mount[args[3]]),
            'tempfile':SimpleNamespace(NamedTemporaryFile=Temporary),
            'fcntl':SimpleNamespace(LOCK_EX=1,flock=lambda fd,mode:self.events.append(('lock',fd))),
            'os':SimpleNamespace(O_RDWR=1,O_CREAT=2,O_NOFOLLOW=4,O_RDONLY=8,O_DIRECTORY=16,
                open=self.open,close=self.close,fsync=self.sync,fchmod=lambda fd,mode:self.events.append(('chmod',fd,mode)),
                replace=self.replace,unlink=lambda path:self.files.pop(str(path)),
                path=SimpleNamespace(realpath=lambda path:'/dev/sdc' if path=='/dev/disk/azure/scsi1/lun0' else path)),
        }

    def open(self,path,flags,*args):
        path=str(path); self.serial+=1; self.handles[self.serial]=path
        if args: self.files.setdefault(path,'')
        self.events.append(('open',path))
        return self.serial
    def close(self,number): self.handles.pop(number); self.events.append(('close',number))
    def sync(self,number):
        self.events.append(('sync',self.handles[number]))
        if self.fail_sync and self.handles[number]==ROOT: raise OSError('synthetic fsync failure')
    def replace(self,old,new):
        self.files[str(new)]=self.files.pop(str(old)); self.events.append(('replace',str(new)))
    def execute(self,script):
        source=script.split("python3 - <<'EDITORLM_DISK'\n",1)[1].split('\nEDITORLM_DISK\n',1)[0]
        self.output=io.StringIO()
        with patch.dict('sys.modules',self.modules),redirect_stdout(self.output):
            exec(compile(source,'<generated-disk-binding>','exec'),{})
        return self.output.getvalue()


class DiskBindingTests(unittest.TestCase):
    def test_seed_opens_an_initialized_english_project_and_preserves_the_next_selection(self):
        from workspace_billing_activation_guest import FIRST_PROJECT
        core = Path(__file__).resolve().parents[2]
        if not (core/'out/src/project/projectInitializer.js').is_file():
            self.skipTest('requires the compiled workspace extension')
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            documents = home/'Documents'
            documents.mkdir()
            profile = home/'.local/share/code-server'
            profile.mkdir(parents=True)
            settings = profile/'coder.json'
            settings.write_text('{"theme":"saved"}')
            def seed():
                subprocess.run(['node', '-e', FIRST_PROJECT, str(home), str(core)], check=True, timeout=60)
            seed()
            first = documents/'project1'
            self.assertEqual(json.loads(settings.read_text()), {'theme':'saved', 'query':{'folder':str(first)}})
            self.assertTrue((first/'sources').is_dir() and (first/'work').is_dir())
            self.assertTrue((first/'.editorlm/PROJECT_MAP.md').is_file())
            languages = (first/'.editorlm/PROJECT_SETTINGS.md').read_text(encoding='utf-8')
            self.assertIn('conversation_language: en', languages)
            self.assertIn('artifact_language: en', languages)
            renamed = documents/'Renamed'
            first.rename(renamed)
            settings.write_text(json.dumps({'query':{'folder':str(renamed)}}))
            seed()
            self.assertFalse(first.exists())
            self.assertEqual(json.loads(settings.read_text())['query']['folder'], str(renamed))

    def test_first_project_is_requested_only_when_a_new_personal_disk_is_bound(self):
        marker = ROOT + '/first-project-pending.json'
        guest = Guest()
        guest.execute(disk_binding_script(RECORD, first_project=True))
        self.assertEqual(json.loads(guest.files.pop(marker)), RECORD)
        guest.execute(disk_binding_script(RECORD, first_project=True))
        guest.execute(disk_binding_script(RECORD, restore=True))
        self.assertNotIn(marker, guest.files)
        with self.assertRaises(ValueError):
            disk_binding_script(RECORD, restore=True, first_project=True)

    def test_trial_origin_precedes_first_binding_and_is_not_recreated_for_existing_data(self):
        guest=Guest();script=disk_binding_script(RECORD,trial_origin=True)
        guest.execute(script)
        self.assertEqual(json.loads(guest.files[ORIGIN]),RECORD)
        self.assertLess(guest.events.index(('replace',ORIGIN)),guest.events.index(('replace',BINDING)))
        self.assertLess(guest.events.index(('sync',ORIGIN)),guest.events.index(('replace',BINDING)))
        guest.execute(script)
        self.assertEqual(guest.events.count(('replace',ORIGIN)),1)
        del guest.files[ORIGIN]
        guest.execute(script)
        self.assertNotIn(ORIGIN,guest.files,'An existing disk cannot acquire invented initial history')

    def test_origin_durability_failure_never_emits_a_binding_receipt(self):
        guest=Guest();guest.fail_sync=True;script=disk_binding_script(RECORD,trial_origin=True)
        with self.assertRaises(OSError):guest.execute(script)
        self.assertEqual(guest.output.getvalue(),'');self.assertNotIn(BINDING,guest.files)
        guest.fail_sync=False;guest.execute(script)
        self.assertEqual(json.loads(guest.files[ORIGIN]),json.loads(guest.files[BINDING]))
        self.assertEqual(guest.events.count(('replace',ORIGIN)),1)

    def test_origin_is_never_rebound_to_another_disk_or_added_on_restore(self):
        guest=Guest();guest.files[ORIGIN]=json.dumps(dict(RECORD,diskUniqueId=USER))
        with self.assertRaises(AssertionError):guest.execute(disk_binding_script(RECORD,trial_origin=True))
        self.assertNotIn(BINDING,guest.files)
        with self.assertRaises(ValueError):disk_binding_script(RECORD,restore=True,trial_origin=True)

    def test_fresh_capture_is_atomic_durable_and_replay_does_not_rewrite(self):
        guest=Guest(); script=disk_binding_script(RECORD)
        first=guest.execute(script)
        self.assertEqual(disk_binding_result(first,RECORD),RECORD)
        self.assertEqual(json.loads(guest.files[BINDING]),RECORD)
        self.assertEqual(guest.execute(script),first)
        self.assertEqual(guest.events.count(('replace',BINDING)),1)
        self.assertIn(('sync',BINDING),guest.events)
        self.assertIn(('sync',ROOT),guest.events)
        self.assertIn(('sync','/srv/editorlm'),guest.events)
        self.assertEqual(guest.handles,{})

    def test_restore_keeps_existing_documents_and_requires_full_original_binding(self):
        guest=Guest(); guest.files[BINDING]=json.dumps(RECORD)
        guest.files[DOCUMENTS+'/source.pdf']='source bytes'
        output=guest.execute(disk_binding_script(RECORD,restore=True))
        self.assertEqual(disk_binding_result(output,RECORD,restore=True),RECORD)
        self.assertEqual(guest.files[DOCUMENTS+'/source.pdf'],'source bytes')
        self.assertNotIn(('replace',BINDING),guest.events)

    def test_wrong_mount_or_filesystem_fails_before_any_guest_write(self):
        for field,value in [('SOURCE','/dev/sdd'),('FSTYPE','xfs'),('UUID',USER),('UUID','invalid')]:
            guest=Guest(); guest.mount[field]=value
            with self.subTest(field=field,value=value),self.assertRaises((AssertionError,ValueError)):
                guest.execute(disk_binding_script(RECORD,restore=True))
            self.assertEqual(guest.events,[])
            self.assertEqual(guest.files,{})

    def test_fresh_nonempty_documents_are_not_adopted(self):
        guest=Guest(); guest.files[DOCUMENTS+'/source.pdf']='original'
        with self.assertRaises(AssertionError): guest.execute(disk_binding_script(RECORD))
        self.assertNotIn(BINDING,guest.files)
        self.assertEqual(guest.files[DOCUMENTS+'/source.pdf'],'original')
        self.assertEqual(guest.handles,{})

    def test_missing_foreign_or_changed_binding_is_never_overwritten_on_restore(self):
        for value in [None,{**RECORD,'userId':WORKSPACE},{**RECORD,'workspaceId':USER},
                      {**RECORD,'diskUniqueId':USER},{**RECORD,'filesystemUuid':USER}]:
            guest=Guest()
            if value is not None: guest.files[BINDING]=json.dumps(value)
            before=deepcopy(guest.files)
            with self.subTest(value=value),self.assertRaises((AssertionError,FileNotFoundError)):
                guest.execute(disk_binding_script(RECORD,restore=True))
            self.assertEqual(guest.files.get(BINDING),before.get(BINDING))
            self.assertNotIn(('replace',BINDING),guest.events)
            self.assertEqual(guest.handles,{})

    def test_symlinks_permissions_owner_and_hard_links_fail_closed(self):
        for path in [ROOT,'/srv/editorlm','/srv/editorlm/user',DOCUMENTS,BINDING]:
            guest=Guest(); guest.files[BINDING]=json.dumps(RECORD); guest.links.add(path)
            with self.subTest(path=path),self.assertRaises(AssertionError):
                guest.execute(disk_binding_script(RECORD,restore=True))
        for field,value in [('st_uid',1000),('st_nlink',2),('st_mode',stat.S_IFREG|0o644)]:
            guest=Guest(); guest.files[BINDING]=json.dumps(RECORD); guest.metadata[BINDING]={field:value}
            with self.subTest(field=field),self.assertRaises(AssertionError):
                guest.execute(disk_binding_script(RECORD,restore=True))
            self.assertEqual(guest.handles,{})

    def test_failed_directory_sync_emits_no_receipt_and_retry_finishes_durability(self):
        guest=Guest(); guest.fail_sync=True
        with self.assertRaises(OSError): guest.execute(disk_binding_script(RECORD))
        self.assertEqual(guest.output.getvalue(),''); self.assertEqual(guest.handles,{})
        self.assertIn(BINDING,guest.files)
        guest.fail_sync=False
        self.assertEqual(disk_binding_result(guest.execute(disk_binding_script(RECORD)),RECORD),RECORD)
        self.assertEqual(guest.events.count(('replace',BINDING)),1)
        self.assertEqual(guest.events.count(('sync',ROOT)),2)

    def test_controller_rejects_partial_foreign_duplicate_or_malformed_receipts(self):
        valid='EDITORLM_DISK_BINDING='+json.dumps(RECORD)
        for output in ['',valid+'\n'+valid,'EDITORLM_DISK_BINDING={}',
                       'EDITORLM_DISK_BINDING='+json.dumps({**RECORD,'filesystemUuid':USER}),
                       'EDITORLM_DISK_BINDING='+json.dumps({**RECORD,'diskUniqueId':USER}),
                       'EDITORLM_DISK_BINDING=not json']:
            with self.subTest(output=output),self.assertRaises(ValueError):
                disk_binding_result(output,RECORD,restore=True)

    def test_inputs_cannot_select_other_target_disk_or_inject_guest_code(self):
        for key,value in [('userId',None),('workspaceId','bad'),('diskUniqueId',"x\nEDITORLM_DISK\ntouch /tmp/x"),
                          ('filesystemUuid','x'),('diskId',RECORD['diskId']+'/../other'),
                          ('diskId',RECORD['diskId'].replace(TARGETS['dedicated-test'].scope,TARGETS['production'].scope))]:
            with self.subTest(key=key),self.assertRaises(ValueError):
                disk_binding_script({**RECORD,key:value},restore=True)


class BootstrapTargetTests(unittest.TestCase):
    def setUp(self):
        self.folder=Path(self.enterContext(tempfile.TemporaryDirectory()))
        data=b'local fixture only'; (self.folder/'workspace-overlay.tar.gz').write_bytes(data)
        self.digest=hashlib.sha256(data).hexdigest()
        (self.folder/'install-workspace-overlay.sh').write_text('python3 - "$ARCHIVE" <<\'PY\'\nprint("fixture")\nPY\n'
            '/opt/editorlm/code-server/lib/node /opt/editorlm/provision/cloud-folder-picker.cjs /opt/editorlm/code-server/lib/vscode /opt/editorlm\n'
            '# Coder is fixed\n')
        self.target=TARGETS['dedicated-test'].control_origin
    def initial(self,**kwargs): return initial_script(self.folder,self.digest,'a'*43,control_origin=self.target,**kwargs)

    def test_browser_pair_prepared_only_in_fenced_dedicated_bootstrap(self):
        for key in ('disk_record','restore_record'):
            script=self.initial(**{key:RECORD},defer_signed_release=True)
            self.assertLess(script.index('systemctl stop editorlm-editor editorlm-agent'),
                            script.index("python3 - <<'EDITORLM_BOOTSTRAP_BROWSER'"))
            self.assertNotIn('/opt/editorlm/provision/cloud-folder-picker.cjs',script)
            self.assertLess(script.index("'--install','/opt/editorlm'"),script.index("'--verify','/opt/editorlm'"))
            self.assertIn("str(root/'install-cloud-idle-browser.cjs')",script)
            self.assertNotIn('/opt/editorlm/provision/install-cloud-idle-browser.cjs',script)
            self.assertNotIn('install-cloud-idle-browser.cjs',self.initial(**{key:RECORD}))
        legacy=initial_script(self.folder,self.digest,'a'*43)
        self.assertNotIn('install-cloud-idle-browser.cjs',legacy)

    def test_fresh_and_restore_validate_disk_before_installing_or_executing_assets(self):
        for restore in [False,True]:
            script=self.initial(**({'restore_record':RECORD} if restore else {'disk_record':RECORD}))
            self.assertLess(script.index('systemctl stop editorlm-editor editorlm-agent'),script.index("python3 - <<'EDITORLM_DISK'"))
            self.assertLess(script.index('EDITORLM_DISK_BINDING='),script.index('ARCHIVE='))
            self.assertIn(self.target+'/api/editorlm/workspace/assets',script)
            self.assertNotIn('https://cloud.editorlm.com',script)
            self.assertNotIn('mkfs',script)
            self.assertNotIn('enable --now',script)
            if restore:
                self.assertIn('signed_release_restore_required',script)
                self.assertLess(script.index('signed_release_restore_required'),script.index('profile.py'))

    def test_target_mixing_and_unsupported_account_bootstrap_are_rejected(self):
        with self.assertRaises(ValueError): self.initial(disk_record=RECORD,restore_record=RECORD)
        with self.assertRaises(ValueError): initial_script(self.folder,self.digest,'a'*43,disk_record=RECORD)
        with self.assertRaisesRegex(ValueError,'workspace_account_bootstrap_pending'):
            finish_script('A'*512,control_origin=self.target)
        with self.assertRaises(ValueError): finish_script('A'*512,account_bridge=False)
        for origin in ['http://test-cloud.editorlm.com','https://test-cloud.editorlm.com/','https://other.editorlm.com']:
            with self.assertRaises(ValueError): finish_script('A'*512,control_origin=origin,account_bridge=False)

    def test_new_target_guard_and_agent_url_never_contain_old_callback(self):
        script=finish_script('A'*512,control_origin=self.target,account_bridge=False)
        self.assertIn('CODER_AGENT_URL='+self.target,script)
        self.assertIn("assert not (folder/'account-bridge.json').exists()",script)
        encoded=re.findall(r"printf '%s' '([A-Za-z0-9+/=]+)' \| base64 -d",script)
        self.assertGreaterEqual(len(encoded),2)
        guard=base64.b64decode(encoded[0]).decode()
        self.assertIn(self.target+'/api/editorlm/workspace/idle-ready',guard)
        self.assertNotIn('https://cloud.editorlm.com',guard)

    def marker(self,script):
        found=re.findall(r"path\.read_text\(\)\)==json\.loads\(base64\.b64decode\('([A-Za-z0-9+/=]+)'\)\)",script)
        self.assertTrue(found)
        values={base64.b64decode(v).decode() for v in found}
        self.assertEqual(len(values),1)
        return json.loads(values.pop())

    def test_standby_and_entry_share_one_overlay_marker_independent_of_grant(self):
        from workspace_bootstrap import warm_overlay_script
        entry=self.initial(restore_record=RECORD,defer_signed_release=True)
        warm=warm_overlay_script(self.folder,self.digest,'b'*43,control_origin=self.target)
        marker=self.marker(entry)
        self.assertEqual(marker,self.marker(warm))
        self.assertEqual(marker['overlaySha256'],self.digest)
        # Entry keeps the complete steps as the fallback, after disk binding.
        self.assertLess(entry.index('EDITORLM_DISK_BINDING='),entry.index('EDITORLM_OVERLAY_CHECK'))
        self.assertLess(entry.index('EDITORLM_OVERLAY_PREPARED'),entry.index('/api/editorlm/workspace/assets'))
        self.assertLess(entry.index('/api/editorlm/workspace/assets'),entry.index('openssl genpkey'))
        # The standby gets only user-independent steps and no fence changes.
        for absent in ('/srv/editorlm','EDITORLM_DISK','admission','openssl','systemctl stop'):
            self.assertNotIn(absent,warm)
        self.assertIn('EDITORLM_WARM_OVERLAY=failed',warm)
        self.assertIn('b'*43,warm)
        changed=initial_script(self.folder,self.digest,'c'*43,control_origin=self.target,
                               restore_record=RECORD,defer_signed_release=True)
        self.assertEqual(self.marker(changed),marker)
        self.assertNotIn('EDITORLM_OVERLAY_CHECK',self.initial(restore_record=RECORD))
        self.assertNotIn('EDITORLM_OVERLAY_CHECK',initial_script(self.folder,self.digest,'a'*43))
        with self.assertRaises(ValueError):
            warm_overlay_script(self.folder,self.digest,'b'*43,control_origin='https://cloud.editorlm.com')

    def test_prepared_overlay_check_requires_exact_marker_and_every_file_hash(self):
        from workspace_bootstrap import prepared_overlay_check, OVERLAY_MARKER
        root=Path(self.enterContext(tempfile.TemporaryDirectory()))
        (root/'extensions').mkdir()
        (root/'extensions/a.js').write_bytes(b'overlay file')
        entry={'path':'extensions/a.js','sha256':hashlib.sha256(b'overlay file').hexdigest()}
        (root/'overlay-manifest.json').write_text(json.dumps([entry]))
        (root/'asset-manifest.json').write_text(json.dumps([{'path':'base.js','sha256':'0'*64},entry]))
        marker={'schemaVersion':1,'overlaySha256':self.digest,'stepsSha256':'1'*64,'state':'prepared'}
        source=prepared_overlay_check(marker).split("<<'EDITORLM_OVERLAY_CHECK'\n",1)[1].rsplit('EDITORLM_OVERLAY_CHECK',1)[0]
        # Ownership/mode bits are not portable to this host; the rest is exact.
        source=source.replace(" and value.st_uid==0 and value.st_mode&0o022==0","")
        source=source.replace(OVERLAY_MARKER,(root/'marker.json').as_posix()).replace("'/opt/editorlm'",repr(root.as_posix()))
        units=root/'units';units.mkdir();(root/'provision').mkdir()
        for name in ('editor','agent'):
            (root/'provision'/(name+'.service')).write_text(name)
            (units/('editorlm-'+name+'.service')).write_text(name)
        source=source.replace("'/etc/systemd/system/editorlm-'",repr(units.as_posix()+'/editorlm-'))
        coder=root/'coder.py';coder.write_text("print('Coder v2.36.7+abc')")
        source=source.replace("['/usr/local/bin/coder','version']",repr([sys.executable,coder.as_posix()]))
        def run():
            return subprocess.run([sys.executable,'-I','-B','-'],input=source,text=True,capture_output=True).returncode
        self.assertEqual(run(),1)
        (root/'marker.json').write_text(json.dumps(marker))
        self.assertEqual(run(),0)
        (root/'marker.json').write_text(json.dumps(marker|{'stepsSha256':'2'*64}))
        self.assertEqual(run(),1)
        (root/'marker.json').write_text(json.dumps(marker))
        (root/'extensions/a.js').write_bytes(b'changed')
        self.assertEqual(run(),1)
        (root/'extensions/a.js').write_bytes(b'overlay file')
        (root/'units/editorlm-agent.service').write_text('changed')
        self.assertEqual(run(),1)
        (root/'units/editorlm-agent.service').write_text('agent')
        coder.write_text("print('Coder v2.30.0')")
        self.assertEqual(run(),1)
        coder.write_text("print('Coder v2.36.7+abc')")
        self.assertEqual(run(),0)
        (root/'asset-manifest.json').write_text(json.dumps([{'path':'base.js','sha256':'0'*64}]))
        self.assertEqual(run(),1)

    def test_real_installer_yields_a_skippable_user_independent_region(self):
        from workspace_bootstrap import warm_overlay_script, _overlay_region, _defer_overlay_steps
        installer=Path(__file__).with_name('install-workspace-overlay.sh')
        (self.folder/'install-workspace-overlay.sh').write_bytes(installer.read_bytes())
        entry=self.initial(restore_record=RECORD,defer_signed_release=True)
        warm=warm_overlay_script(self.folder,self.digest,'b'*43,control_origin=self.target)
        self.assertIn('EDITORLM_OVERLAY_PREPARED',entry)
        self.assertEqual(self.marker(entry),self.marker(warm))
        region=_overlay_region(_defer_overlay_steps(initial_script(self.folder,self.digest,'a'*43,control_origin=self.target)),
                               self.digest,'a'*43)[2]
        for step in ('retire-local-ocr.py --overlay','cloud-codex-login.cjs','cloud-claude-login.cjs',
                     'cloud-agent-update.cjs','editorlm-editor.service','daemon-reload','/usr/local/bin/coder'):
            self.assertIn(step,region)
        self.assertNotIn('/srv/editorlm',region)

    def test_generated_scripts_have_valid_bash_and_embedded_python_syntax(self):
        bash=Path('C:/Program Files/Git/bin/bash.exe')
        if not bash.is_file(): self.skipTest('Existing Git Bash unavailable; no installation attempted')
        scripts=[self.initial(disk_record=RECORD),self.initial(disk_record=RECORD,defer_signed_release=True),self.initial(restore_record=RECORD),
                 self.initial(restore_record=RECORD,defer_signed_release=True),
                 __import__('workspace_bootstrap').warm_overlay_script(self.folder,self.digest,'b'*43,control_origin=self.target),
                 finish_script('A'*512,control_origin=self.target,account_bridge=False)]
        for script in scripts:
            checked=subprocess.run([str(bash),'--noprofile','--norc','-n'],input=script,text=True,capture_output=True)
            self.assertEqual(checked.returncode,0,checked.stderr)
            for source in re.findall(r"python3(?: -[^\n]*)? - <<'([A-Z_]+)'\n(.*?)\n\1",script,re.S):
                compile(source[1],'<generated-guest>','exec')


if __name__=='__main__': unittest.main()
