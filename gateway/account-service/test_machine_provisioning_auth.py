import hashlib
import hmac
import json
import unittest
from contextlib import contextmanager
from types import SimpleNamespace
from unittest.mock import Mock

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient

from auth_provider import AuthProvider
from machine_billing import MachineControllers
from machine_provisioning_auth import MachineProvisioningAuth, ProvisioningRejected, ProvisioningUnavailable
from machine_provisioning import MachineProvisioningService, register_machine_provisioning, configured_machine_provisioning, OWNER_HEADER
from machine_provisioning_proof import ProvisioningProof
from test_account_deployment import TARGET

CONTROLLER='ba000000-0000-4000-8000-000000000001'
USER='ba000000-0000-4000-8000-000000000002'
TOKEN='a'*43
OWNER='owner_access_'+'b'*40


class ProvisioningAuthenticationTests(unittest.TestCase):
    def setUp(self):
        self.requests=[]
        self.response=httpx.Response(200,json={'id':USER,'email':'owner@example.invalid','email_confirmed_at':'2026-10-09T00:00:00Z'})
        def send(request):
            self.requests.append(request)
            return self.response
        self.provider=AuthProvider(TARGET.supabase_origin+'/auth/v1','sb_publishable_fixture',TARGET.web_origin,
            USER,'fixture-oauth-secret',deployment=TARGET,transport=httpx.MockTransport(send))
        self.addCleanup(self.provider.close)
        self.controllers=MachineControllers(((hashlib.sha256(TOKEN.encode()).hexdigest(),CONTROLLER),))
        self.auth=MachineProvisioningAuth(self.controllers,self.provider,TARGET)

    def authenticate(self):
        return self.auth.authenticate('Bearer '+TOKEN,'Bearer '+OWNER)

    def test_actual_provider_verifies_owner_only_at_the_bound_new_target(self):
        identity=self.authenticate()
        self.assertEqual((identity.controller_id,identity.account_id),(CONTROLLER,USER))
        request=self.requests[0]
        self.assertEqual(str(request.url),TARGET.supabase_origin+'/auth/v1/user')
        self.assertEqual(request.headers['authorization'],'Bearer '+OWNER)
        self.assertNotIn(TOKEN,repr(identity))
        self.assertNotIn(OWNER,repr(identity))
        self.assertEqual(request.method,'GET')

    def test_bad_controller_and_malformed_owner_never_reach_auth(self):
        for controller,owner in [('Bearer '+'z'*43,'Bearer '+OWNER),('Bearer '+TOKEN,None),
                                 ('Bearer '+TOKEN,'Bearer forged'),('Bearer '+TOKEN,'Bearer '+OWNER+',other')]:
            with self.assertRaises(ProvisioningRejected): self.auth.authenticate(controller,owner)
        self.assertEqual(self.requests,[])

    def test_only_verified_provider_identity_can_be_used_not_claims_inside_a_token(self):
        other='ba000000-0000-4000-8000-000000000003'
        self.response=httpx.Response(200,json={'id':other,'email':'other@example.invalid','email_confirmed_at':'now'})
        self.assertEqual(self.authenticate().account_id,other)
        for user in [{'id':USER,'email':'owner@example.invalid'}, {'id':'invalid','email':'owner@example.invalid','email_confirmed_at':'now'}]:
            self.response=httpx.Response(200,json=user)
            with self.assertRaises(ProvisioningRejected): self.authenticate()

    def test_provider_denial_and_outage_are_distinct_without_credentials_in_errors(self):
        for status,error in [(401,ProvisioningRejected),(503,ProvisioningUnavailable)]:
            self.response=httpx.Response(status,json={'message':OWNER+TOKEN})
            with self.assertRaises(error) as caught: self.authenticate()
            self.assertNotIn(OWNER,str(caught.exception))
            self.assertNotIn(TOKEN,str(caught.exception))

    def test_old_or_mixed_auth_targets_cannot_back_provisioning(self):
        for attribute,value in [('auth_url','https://kggaqypblwbpttlovtns.supabase.co/auth/v1'),
                                ('web_origin','https://app.editorlm.com')]:
            previous=getattr(self.provider,attribute)
            setattr(self.provider,attribute,value)
            with self.assertRaises(ValueError): MachineProvisioningAuth(self.controllers,self.provider,TARGET)
            setattr(self.provider,attribute,previous)

    def gate(self):
        self.connection=Mock()
        self.allow=Mock(return_value=True)
        @contextmanager
        def transaction():
            yield SimpleNamespace(connection=self.connection,allow=self.allow)
        app=FastAPI()
        self.proof=ProvisioningProof(TARGET,'fixture-key','ab'*32,clock=lambda:12345)
        register_machine_provisioning(app,MachineProvisioningService(SimpleNamespace(ledger_unit='microcredits',transaction=transaction),self.auth,self.proof))
        self.headers={'Authorization':'Bearer '+TOKEN,OWNER_HEADER:'Bearer '+OWNER}
        return self.enterContext(TestClient(app))

    def binding(self):
        return {'operation_id':'ba000000-0000-4000-8000-000000000004','workspace_id':'ba000000-0000-4000-8000-000000000005',
                'instance_id':'ba000000-0000-4000-8000-000000000006','assignment_id':'ba000000-0000-4000-8000-000000000007',
                'resource':'standard','disk_gib':16,'expected_revision':0}

    def test_binding_database_arguments_use_verified_identities_only(self):
        client=self.gate()
        payload=self.binding()
        self.connection.execute.return_value.fetchone.return_value=(payload|{'account_id':USER,'controller_id':CONTROLLER,
            'target':'dedicated-test','revision':1},)
        reply=client.post('/internal/cloud-provisioning/bind',json=payload,headers=self.headers)
        self.assertEqual(reply.status_code,200)
        query,args=self.connection.execute.call_args.args
        self.assertIn('bind_machine_workspace',query)
        claims=json.loads(args[0])
        self.assertEqual((claims['controller_id'],claims['account_id']),(CONTROLLER,USER))
        self.assertEqual(claims['request'],payload)
        self.assertEqual((claims['action'],claims['issued_at'],claims['expires_at']),('bind',12345,12405))
        self.assertEqual(args[1],hmac.new(bytes.fromhex('ab'*32),args[0].encode(),hashlib.sha256).hexdigest())
        self.assertNotIn(OWNER,repr(args))
        self.assertNotIn(TOKEN,repr(args))
        self.assertEqual(len(self.requests),1)

    def test_unauthenticated_owner_or_auth_outage_never_reaches_registry(self):
        client=self.gate()
        for auth_status,expected in [(401,403),(503,503)]:
            self.response=httpx.Response(auth_status,json={'message':'synthetic private detail'})
            reply=client.post('/internal/cloud-provisioning/bind',json=self.binding(),headers=self.headers)
            self.assertEqual(reply.status_code,expected)
            self.assertNotIn('synthetic',reply.text)
        self.connection.execute.assert_not_called()

    def test_body_cannot_select_owner_controller_or_forge_scope_and_headers_cannot_be_ambiguous(self):
        client=self.gate()
        for change in ({'account_id':USER},{'controller_id':CONTROLLER},{'target':'production'},{'expected_revision':True}):
            self.assertEqual(client.post('/internal/cloud-provisioning/bind',json=self.binding()|change,headers=self.headers).status_code,400)
        for headers in ({'Authorization':'Bearer '+TOKEN},self.headers|{'Origin':TARGET.web_origin},self.headers|{'Cookie':'session=fake'},
                        list(self.headers.items())+[(OWNER_HEADER,'Bearer '+OWNER)],self.headers|{'Authorization':'Bearer '+'z'*43}):
            self.assertEqual(client.post('/internal/cloud-provisioning/bind',json=self.binding(),headers=headers).status_code,403)
        self.connection.execute.assert_not_called()
        self.assertEqual(self.requests,[])

    def test_provisioning_rate_limit_precedes_provider_and_database_work(self):
        client=self.gate()
        self.allow.return_value=False
        self.assertEqual(client.post('/internal/cloud-provisioning/offer',json={},headers=self.headers).status_code,429)
        self.connection.execute.assert_not_called()
        self.assertEqual(self.requests,[])

    def test_provisioning_configuration_is_explicit_and_partial_keys_fail(self):
        store=SimpleNamespace(ledger_unit='microcredits')
        self.assertIsNone(configured_machine_provisioning({},store,self.controllers,self.provider,TARGET))
        for configuration in ({'EDITORLM_MACHINE_PROVISIONING_KEY_ID':'fixture-key'},
                              {'EDITORLM_MACHINE_PROVISIONING_SIGNING_KEY':'ab'*32}):
            with self.assertRaises(ValueError):
                configured_machine_provisioning(configuration,store,self.controllers,self.provider,TARGET)
        configuration={'EDITORLM_MACHINE_PROVISIONING_KEY_ID':'fixture-key','EDITORLM_MACHINE_PROVISIONING_SIGNING_KEY':'ab'*32}
        service=configured_machine_provisioning(configuration,store,self.controllers,self.provider,TARGET)
        self.assertIs(service.auth.provider,self.provider)
        self.assertNotIn('ab'*32,repr(service.proof))

    def test_main_wires_only_the_matching_authenticated_provider_and_store(self):
        from test_account_deployment import environment,load_main
        from test_machine_billing import CONFIG
        from unittest.mock import patch
        with patch('web_app.create_app',return_value='app') as create:
            load_main(environment()|CONFIG|{'EDITORLM_MACHINE_PROVISIONING_KEY_ID':'fixture-key',
                                          'EDITORLM_MACHINE_PROVISIONING_SIGNING_KEY':'ab'*32})
        flow,_,gateway=create.call_args.args
        self.addCleanup(flow.provider.close)
        self.addCleanup(gateway.close)
        service=create.call_args.kwargs['machine_provisioning']
        self.assertIs(service.auth.provider,flow.provider)
        self.assertIs(service.store,flow.store)
        self.assertIs(service.auth.controllers,create.call_args.kwargs['machine_billing'].controllers)


if __name__=='__main__': unittest.main()
