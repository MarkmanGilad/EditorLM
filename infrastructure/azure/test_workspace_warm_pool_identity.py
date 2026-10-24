"""Live IMDS casing regression; physical identity must still match exactly."""
import io
import json
import os
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import test_workspace_warm_pool_contract as fixture
import test_workspace_warm_pool_guest_assignment as assignment_fixture
from workspace_target import target
from workspace_warm_pool_guest import readiness_script
from workspace_warm_pool_identity import matches_identity


class WarmIdentityTests(unittest.TestCase):
    def setUp(self):
        f=fixture.WarmContractTests('runTest');f.setUp()
        self.f=f
        scope=target(f.config)
        self.expected=dict(subscriptionId=scope.scope.split('/')[2],resourceGroupName=scope.scope.split('/')[4],
            location=scope.location,name=f.intent['vmName'],vmId=fixture.SLOT)

    def test_provider_case_variants_preserve_pinned_identity(self):
        actual=dict(self.expected,location='IsraelCentral',resourceGroupName=self.expected['resourceGroupName'].upper(),
                    name=self.expected['name'].upper(),extra='ignored provider field')
        self.assertTrue(matches_identity(actual,self.expected))
        for key in self.expected:
            with self.subTest(key=key):
                self.assertFalse(matches_identity(actual|{key:'different'},self.expected))
                self.assertFalse(matches_identity(actual|{key:None},self.expected))
                self.assertFalse(matches_identity(actual|{key:self.expected[key]+' '},self.expected))
        self.assertFalse(matches_identity(actual|{'location':'İsraelCentral'},self.expected))
        self.assertFalse(matches_identity(actual,{}))

    def check_generated(self,source,expected):
        # Execute the actual generated root/IMDS preamble, stopping before any
        # filesystem guard, home creation or service operation is reached.
        prefix=source.split('\ndef protected(',1)[0]
        for change,accepted in (({'location':'IsraelCentral'},True),({'vmId':self.f.config['billingControllerId']},False),
                                ({'subscriptionId':'0066c9e7-0000-4000-8000-000000000000'},False),
                                ({'resourceGroupName':'another-group'},False)):
            actual=expected|change
            modules={'fcntl':SimpleNamespace()} if os.name=='nt' else {}
            with patch.dict('sys.modules',modules),patch('os.geteuid',return_value=0,create=True),patch('urllib.request.build_opener') as opener:
                opener.return_value.open.side_effect=lambda *a,**kw:io.BytesIO(json.dumps({'compute':actual}).encode())
                if accepted:exec(compile(prefix,'<generated-imds>','exec'),{})
                else:
                    with self.assertRaises(AssertionError):exec(compile(prefix,'<generated-imds>','exec'),{})

    def test_generated_readiness_accepts_live_region_spelling_and_rejects_foreign_vm(self):
        rendered=readiness_script(self.f.config,self.f.intent,fixture.SLOT,'a'*64)
        source=rendered.split("<<'EDITORLM_WARM_PROBE'\n",1)[1].rsplit('EDITORLM_WARM_PROBE',1)[0]
        self.check_generated(source,self.expected)

    def test_generated_assignment_keeps_the_same_identity_boundary(self):
        f=assignment_fixture.GuestAssignmentTests('runTest');f.setUp();self.addCleanup(f.doCleanups)
        source,payload=f.source()
        expected={k:payload[v] for k,v in (('subscriptionId','subscription'),('resourceGroupName','group'),
            ('location','location'),('name','vmName'),('vmId','azureVmId'))}
        self.check_generated(source,expected)


if __name__=='__main__':unittest.main()
