import base64
from contextlib import closing
import importlib.util
import json
from pathlib import Path
import tempfile
import types
import sys
import sqlite3
import unittest
from unittest.mock import Mock, patch

spec=importlib.util.spec_from_file_location('local_reset',Path(__file__).with_name('reset-cloud-test-user-local.py'))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
UID='77000000-0000-4000-8000-000000000001'
OWNER='77000000-0000-4000-8000-000000000002'
WID='77000000-0000-4000-8000-000000000003'


class LocalTests(unittest.TestCase):
    def control(self):
        fake=types.ModuleType('workspace_control');fake.Coder=Mock;fake.Azure=Mock;fake.checked_uuid=m.r.uuid
        spec=importlib.util.spec_from_file_location('control_fixture',Path(__file__).with_name('cloud-test-reset-control.py'))
        module=importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules,{'workspace_control':fake}):spec.loader.exec_module(module)
        return module

    def old_receipt(self):
        plan=dict(account=OWNER,email=m.r.EMAIL,operator=UID,resources=[{'id':'old-disk'}],coderUser=WID)
        return dict(plan=plan,review=m.r.fingerprint(plan),state='complete',deletedResources=['old-disk'],coderDeletionStarted=True)

    def test_historical_scope_comes_only_from_complete_matching_receipts(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);value=self.old_receipt();path=root/(OWNER+'.json')
            path.write_text(json.dumps(value))
            self.assertEqual(m.previous_accounts(root,m.r.EMAIL,UID,UID),[OWNER])
            value['state']='blocked';path.write_text(json.dumps(value))
            with self.assertRaisesRegex(m.r.Refused,'historical_reset_incomplete'):
                m.previous_accounts(root,m.r.EMAIL,UID,UID)
            value['state']='complete';value['plan']['email']='another@example.invalid';path.write_text(json.dumps(value))
            self.assertEqual(m.previous_accounts(root,m.r.EMAIL,UID,UID),[])

    def test_modified_history_receipt_does_not_expand_deletion_scope(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);value=self.old_receipt();value['plan']['account']=WID
            (root/(WID+'.json')).write_text(json.dumps(value))
            with self.assertRaisesRegex(m.r.Refused,'historical_receipt_invalid'):
                m.previous_accounts(root,m.r.EMAIL,UID,UID)

    def test_cloud_history_requires_absent_binding_and_completed_identity_proof(self):
        control=self.control()
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);records=root/'records';proofs=root/'proofs';records.mkdir();proofs.mkdir()
            proof=dict(account=OWNER,email=m.r.EMAIL,workspace=WID,coderUser=UID,workspaceAbsent=True,userAbsent=True)
            (proofs/(OWNER+'.json')).write_text(json.dumps(proof))
            with patch.object(control,'ROOT',records),patch.object(control,'PROOFS',proofs):
                control.verified_history([OWNER],m.r.EMAIL)
                (records/(OWNER+'.json')).write_text('{}')
                with self.assertRaisesRegex(RuntimeError,'historical_workspace_still_bound'):
                    control.verified_history([OWNER],m.r.EMAIL)

    def ocr_fixture(self, root, state='completed'):
        config=root/'config.json'
        config.write_text(json.dumps(dict(stateDirectory=str(root),accounts=[UID,OWNER],accountPageLimits={UID:1000,OWNER:2000})))
        with closing(sqlite3.connect(root/'trial.sqlite')) as db, db:
            db.execute('create table trial_pages(owner text,state text)');db.executemany('insert into trial_pages values(?,?)',[(UID,state),(OWNER,'reserved')])
            db.execute('create table trial_consent(owner text)');db.executemany('insert into trial_consent values(?)',[(UID,),(OWNER,)])
        with closing(sqlite3.connect(root/'jobs.sqlite')) as db, db:
            db.execute('create table jobs(owner text,state text)');db.executemany('insert into jobs values(?,?)',[(UID,'acknowledged'),(OWNER,'running')])
        return config

    def test_ocr_purge_preserves_another_account_and_retries_reload(self):
        control=self.control()
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);config=self.ocr_fixture(root)
            with patch.object(control,'OCR_STATE',root),patch.object(control,'OCR_CONFIG',config), \
                 patch.object(control.os,'fchmod',create=True),patch.object(control.os,'fchown',create=True), \
                 patch.object(control.subprocess,'run',return_value=types.SimpleNamespace(returncode=0)):
                control.ocr_account_data([UID],delete=True);control.ocr_account_data([UID],delete=True)
            self.assertEqual(json.loads(config.read_text())['accounts'],[OWNER])
            self.assertEqual(json.loads(config.read_text())['accountPageLimits'],{OWNER:2000})
            for filename,table in [('jobs.sqlite','jobs'),('trial.sqlite','trial_pages'),('trial.sqlite','trial_consent')]:
                with closing(sqlite3.connect(root/filename)) as db:
                    self.assertEqual(db.execute(f'select owner from {table}').fetchall(),[(OWNER,)])

    def test_pending_ocr_blocks_all_ocr_deletion(self):
        control=self.control()
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);config=self.ocr_fixture(root,'reserved');before=config.read_bytes()
            with patch.object(control,'OCR_STATE',root),patch.object(control,'OCR_CONFIG',config):
                with self.assertRaisesRegex(RuntimeError,'ocr_work_unsettled'):
                    control.ocr_account_data([UID],delete=True)
            self.assertEqual(config.read_bytes(),before)
            with closing(sqlite3.connect(root/'jobs.sqlite')) as db:
                self.assertEqual(db.execute('select count(*) from jobs').fetchone()[0],2)

    def test_coder_soft_delete_requires_absence_from_a_complete_live_member_list(self):
        fake=types.ModuleType('workspace_control');fake.Coder=Mock;fake.Azure=Mock;fake.checked_uuid=m.r.uuid
        control_spec=importlib.util.spec_from_file_location('control_fixture',Path(__file__).with_name('cloud-test-reset-control.py'))
        control=importlib.util.module_from_spec(control_spec)
        with patch.dict(sys.modules,{'workspace_control':fake}):control_spec.loader.exec_module(control)
        coder=Mock();coder.call.return_value={'count':1,'users':[{'id':UID}]}
        self.assertTrue(control.user_absent(coder,OWNER))
        self.assertFalse(control.user_absent(coder,UID))
        coder.call.return_value={'count':2,'users':[{'id':UID}]}
        with self.assertRaises(RuntimeError):control.user_absent(coder,OWNER)
    def backend(self):
        b=m.LocalBackend.__new__(m.LocalBackend)
        b.uid=UID;b.email='markman.gilad@gmail.com';b.env={};b.azpython=Path('fake-azure-python')
        b.arm_token='SECRET_ARM_TOKEN';b.config={'authAdminKey':'SECRET_AUTH_KEY'}
        b.meta={'owner':{'id':OWNER,'email':b.email,'login_type':'oidc','roles':[]},
                'workspace':{'id':WID},'workspaces':[{'id':WID}],'active':True,'stable':True}
        return b

    def test_remote_script_contains_only_code_and_identities_not_credentials(self):
        backend=self.backend()
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);(root/'scripts').mkdir();(root/'scripts/cloud-test-reset-control.py').write_text('# fixture')
            def child(args,**kwargs):
                script_path=Path(args[args.index('--scripts')+1][1:])
                script=script_path.read_text()
                self.assertNotIn(backend.arm_token,script);self.assertNotIn(backend.config['authAdminKey'],script)
                capsule=base64.b64encode(json.dumps({'ok':True,'result':{'safe':True}}).encode()).decode()
                return json.dumps({'value':[{'message':'EDITORLM_LOCAL_RESET:'+capsule}]})
            with patch.object(m,'ROOT',root),patch.object(m,'child',side_effect=child):
                self.assertEqual(backend.remote('metadata'),{'safe':True})
            self.assertEqual(list((root/'.test-runtime').glob('*.sh')),[])

    def test_coder_routes_cannot_select_another_member_or_execute_general_commands(self):
        backend=self.backend();backend.remote=Mock()
        for route in ('/users/'+UID,'/workspaces/'+UID):
            self.assertEqual(backend.coder_status('GET',route),(404,None))
        with self.assertRaises(m.r.Refused):backend.coder_status('DELETE','/users/'+UID)
        backend.remote.assert_not_called()

    def test_control_proof_is_required_for_destructive_coder_success(self):
        backend=self.backend();backend.remote=Mock(return_value={'userAbsent':False})
        with self.assertRaises(m.r.Refused):backend.coder_status('DELETE','/users/'+OWNER)
        self.assertIsNotNone(backend.meta['owner'])


if __name__=='__main__':unittest.main()
