import ast
import base64
from copy import deepcopy
import json
import unittest

import test_workspace_warm_pool_assignment as journal
from test_workspace_billing import USER, WORKSPACE
from workspace_billing import BillingStateError
from workspace_warm_pool_assignment import disk_request
from workspace_warm_pool_guest_assignment import script,receipt,expected_receipt,PREFIX


class GuestAssignmentTests(unittest.TestCase):
    def setUp(self):
        self.f=journal.AssignmentTests('runTest');self.f.setUp();self.addCleanup(self.f.doCleanups)
        self.operation=self.f.until_attached()
        self.record=self.f.c.read(USER);self.config=self.f.c.configuration

    def source(self,record=None,operation=None):
        rendered=script(self.config,record or self.record,operation or self.operation)
        source=rendered.split("<<'EDITORLM_WARM_HOME_SCRIPT'\n",1)[1].rsplit('EDITORLM_WARM_HOME_SCRIPT',1)[0]
        tree=ast.parse(source)
        encoded=tree.body[1].value.args[0].args[0].value
        return source,json.loads(base64.b64decode(encoded))

    def test_fresh_home_is_fenced_and_bound_before_execution_without_credentials(self):
        source,payload=self.source()
        self.assertIn('bash /opt/editorlm/provision/home.sh',payload['home'])
        self.assertEqual(payload['azureVmId'],self.operation['binding']['azureVmId'])
        self.assertEqual(payload['workspaceId'],WORKSPACE)
        self.assertEqual(payload['diskUniqueId'],USER)
        self.assertLess(source.index('os.replace(temporary,journal)'),source.index("subprocess.run(['bash','-s']"))
        self.assertLess(source.index('fenced()'),source.index("subprocess.run(['bash','-s']"))
        self.assertIn("assert not os.path.lexists(path)",source)
        self.assertNotIn('agentToken',payload)
        self.assertEqual(payload['receipt'],expected_receipt(self.operation))

    def test_retained_disk_never_renders_format_or_fresh_initializer(self):
        record=deepcopy(self.record)
        record.update(diskId=self.f.f.disk_id,diskUniqueId=USER,filesystemUuid=WORKSPACE,diskContract=1,lifecycle='restoring')
        operation=deepcopy(self.operation);operation['diskRequest']=disk_request(self.config,record)
        source,payload=self.source(record,operation)
        self.assertNotIn('home.sh',payload['home'])
        self.assertNotIn('mkfs',payload['home'])
        self.assertIn(WORKSPACE,payload['home'])
        self.assertIn('blkid -s UUID',payload['home'])
        compile(source,'warm-retained-home','exec')

    def test_only_attachment_verified_stage_can_render_guest_mutation(self):
        operation=deepcopy(self.operation);operation['phase']='attach-submitted'
        with self.assertRaises(BillingStateError):script(self.config,self.record,operation)
        operation=deepcopy(self.operation);operation['diskUniqueId']=True
        with self.assertRaises(BillingStateError):script(self.config,self.record,operation)

    def test_receipt_rejects_wrong_vm_disk_replay_duplicates_and_boolean_schema(self):
        value=expected_receipt(self.operation)
        self.assertEqual(receipt(PREFIX+json.dumps(value),self.operation),value)
        for key,changed in [('azureVmId',USER),('diskUniqueId',WORKSPACE),('assignmentId',USER),('schemaVersion',True)]:
            invalid=dict(value,**{key:changed})
            with self.subTest(key=key),self.assertRaises(BillingStateError):receipt(PREFIX+json.dumps(invalid),self.operation)
        with self.assertRaises(BillingStateError):receipt((PREFIX+json.dumps(value)+'\n')*2,self.operation)
        raw=json.dumps(value).replace('"schemaVersion": 1','"schemaVersion": 1, "schemaVersion": 1')
        with self.assertRaises(BillingStateError):receipt(PREFIX+raw,self.operation)


if __name__=='__main__':unittest.main()
