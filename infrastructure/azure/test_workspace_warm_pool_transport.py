from copy import deepcopy
import unittest
from unittest.mock import Mock

import test_workspace_warm_pool_contract as fixtures
from workspace_control import Azure, Fault
from workspace_warm_pool_contract import observe_standby


class WarmTransportTests(unittest.TestCase):
    def setUp(self):
        self.f=fixtures.WarmContractTests('runTest');self.f.setUp()
        self.azure=Azure(self.f.config);self.addCleanup(self.azure.http.session.close)
        self.http=Mock();self.azure.http=self.http
        self.http.call.side_effect=[(200,{},dict(access_token='synthetic-token')),(202,{},None)]
        self.proof=observe_standby(self.f.config,self.f.intent,self.f.vm,now_us=101)
        self.binding=dict(userId=fixtures.USER,workspaceId=fixtures.USER,instanceId=fixtures.USER,cycleId=fixtures.USER)

    def send(self,configuration=None,observation=None):
        return self.azure.attach_warm_disk(configuration or self.f.config,self.f.intent,observation or self.proof,
            self.binding,now_us=102,request_id=fixtures.SLOT)

    def test_conditional_patch_carries_exact_etag_and_correlation_id(self):
        self.assertEqual(self.send()[0],202)
        call=self.http.call.call_args
        self.assertEqual(call.args[0],'PATCH')
        self.assertTrue(call.args[1].startswith('https://management.azure.com'+self.azure.scope+'/providers/'))
        self.assertEqual(call.kwargs['headers'],{'Authorization':'Bearer synthetic-token',
            'x-ms-client-request-id':fixtures.SLOT,'If-Match':self.proof['etag']})
        disks=call.kwargs['body']['properties']['storageProfile']['dataDisks']
        self.assertEqual(len(disks),1);self.assertEqual(disks[0]['deleteOption'],'Detach')
        self.assertEqual(disks[0]['name'],'editorlm-ws-'+fixtures.USER[:8]+'-data')

    def test_old_target_and_wildcard_or_header_injection_fail_before_authentication(self):
        for etag in ('*','', '\nX-Header: value'):
            with self.subTest(etag=etag),self.assertRaises((Fault,ValueError)):
                self.send(observation=dict(self.proof,etag=etag))
        config=deepcopy(self.f.config);config['deploymentTarget']='production'
        with self.assertRaises((Fault,ValueError)):self.send(configuration=config)
        self.http.call.assert_not_called()


if __name__=='__main__':unittest.main()
