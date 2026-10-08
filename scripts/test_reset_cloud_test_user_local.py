import base64
import importlib.util
import json
from pathlib import Path
import tempfile
import types
import sys
import unittest
from unittest.mock import Mock, patch

spec=importlib.util.spec_from_file_location('local_reset',Path(__file__).with_name('reset-cloud-test-user-local.py'))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
UID='77000000-0000-4000-8000-000000000001'
OWNER='77000000-0000-4000-8000-000000000002'
WID='77000000-0000-4000-8000-000000000003'


class LocalTests(unittest.TestCase):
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
