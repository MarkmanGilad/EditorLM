from copy import deepcopy
from uuid import uuid4
import unittest

import test_machine_billing as boundary
from test_machine_billing import CONTROLLER, USER, intent


class DiskBoundaryTests(unittest.TestCase):
    setUp=boundary.MachineBoundaryTests.setUp

    def observation(self):
        value={key:intent()[key] for key in ('account_id','workspace_id','instance_id')}
        return value|dict(binding_revision=1,disk_gib=48,disk_unique_id=USER,
            disk_id='/subscriptions/'+CONTROLLER+'/resourceGroups/synthetic-test/providers/Microsoft.Compute/disks/editorlm-ws-'+value['workspace_id'][:8]+'-data')

    def test_disk_observation_uses_authenticated_controller_and_exact_receipt(self):
        value=self.observation()
        receipt=value|dict(controller_id=CONTROLLER,recorded_at='2026-10-11T12:00:00+00:00')
        self.connection.execute.return_value.fetchone.return_value=(receipt,)
        route='/internal/cloud-billing/observe-disk'
        reply=self.client.post(route,json=value,headers=self.headers)
        self.assertEqual(reply.status_code,200);self.assertEqual(reply.json(),receipt)
        statement,params=self.connection.execute.call_args.args
        self.assertIn('record_machine_disk_observation',statement)
        self.assertEqual(params,(CONTROLLER,*(value[k] for k in ('account_id','workspace_id','instance_id','binding_revision','disk_id','disk_unique_id','disk_gib'))))
        for change in ({'controller_id':CONTROLLER},{'binding_revision':True},{'disk_gib':0},
                       {'disk_unique_id':'not-a-uuid'},{'disk_id':value['disk_id']+'?api-version=x'},
                       {'disk_id':value['disk_id'].replace('Microsoft.Compute','MicrosoftXCompute')},
                       {'workspace_id':str(uuid4())}):
            self.connection.execute.reset_mock()
            self.assertEqual(self.client.post(route,json=value|change,headers=self.headers).status_code,400)
            self.connection.execute.assert_not_called()
        for headers in ({},self.headers|{'Origin':'https://test-account.editorlm.com'},self.headers|{'Cookie':'session=x'}):
            self.assertEqual(self.client.post(route,json=value,headers=headers).status_code,403)
        for field,bad in (('disk_unique_id',str(uuid4())),('controller_id',str(uuid4())),
                          ('disk_gib',True),('recorded_at','unknown')):
            changed=deepcopy(receipt);changed[field]=bad
            self.connection.execute.return_value.fetchone.return_value=(changed,)
            self.assertEqual(self.client.post(route,json=value,headers=self.headers).status_code,503)
        self.connection.execute.return_value.fetchone.return_value=({'error':'machine_access_disabled'},)
        self.assertEqual(self.client.post(route,json=value,headers=self.headers).status_code,402)
