"""No provider calls: HTTP authentication, signed scope and commit visibility."""
from contextlib import contextmanager
import hashlib
import hmac
import json
from types import SimpleNamespace
import unittest
from unittest.mock import Mock

from fastapi import FastAPI
from fastapi.testclient import TestClient

from machine_billing import MachineControllers
from machine_provisioning_proof import ProvisioningProof
from test_account_deployment import TARGET
from test_machine_provisioning_auth import CONTROLLER, USER, TOKEN
from trial_resource_routes import TrialResourceService, register_trial_resources, SCOPE

WORKSPACE = 'ba000000-0000-4000-8000-000000000005'
INSTANCE = 'ba000000-0000-4000-8000-000000000006'
ACTION = 'ba000000-0000-4000-8000-000000000008'
REQUEST = 'ba000000-0000-4000-8000-000000000009'


class TrialResourceTests(unittest.TestCase):
    def setUp(self):
        self.payload = dict(account_id=USER, workspace_id=WORKSPACE, instance_id=INSTANCE, binding_revision=1, operation='status')
        self.connection = Mock(); self.allow = Mock(return_value=True); self.fail_commit = False
        @contextmanager
        def transaction():
            yield SimpleNamespace(connection=self.connection, allow=self.allow)
            if self.fail_commit and self.connection.execute.call_count: raise RuntimeError('synthetic secret commit failure')
        controllers = MachineControllers(((hashlib.sha256(TOKEN.encode()).hexdigest(), CONTROLLER),))
        self.proof = ProvisioningProof(TARGET, 'fixture-key', 'ab'*32, clock=lambda: 12345)
        self.service = TrialResourceService(SimpleNamespace(ledger_unit='microcredits', transaction=transaction), controllers, self.proof)
        self.app = FastAPI(); register_trial_resources(self.app, self.service)
        self.client = self.enterContext(TestClient(self.app))
        self.path = '/internal/cloud-billing/trial-resources'
        self.headers = {'Authorization': 'Bearer '+TOKEN}

    def result(self, value, payload=None):
        payload = payload or self.payload
        self.connection.execute.return_value.fetchone.return_value = (
            {key: payload[key] for key in SCOPE} | {'controller_id': CONTROLLER, 'result': value},)

    def test_signed_purpose_scope_and_body_hash_are_distinct_from_owner_provisioning(self):
        self.result({'state':'protected','blockers':['trial_active']})
        reply = self.client.post(self.path, json=self.payload, headers=self.headers)
        self.assertEqual(reply.status_code, 200)
        statement, args = self.connection.execute.call_args.args
        self.assertIn('trial_resource_operation', statement)
        claims = json.loads(args[0])
        self.assertEqual(claims['action'], 'trial-resource')
        self.assertEqual((claims['controller_id'], claims['account_id']), (CONTROLLER, USER))
        self.assertEqual(claims['expires_at']-claims['issued_at'], 60)
        self.assertEqual(claims['request'], {key:value for key,value in self.payload.items() if key != 'account_id'})
        self.assertIsNone(args[2])
        self.assertEqual(args[1], hmac.new(bytes.fromhex('ab'*32), args[0].encode(), hashlib.sha256).hexdigest())

    def test_browser_foreign_or_ambiguous_headers_never_reach_sql(self):
        for headers in ({}, {'Authorization':'Bearer '+'z'*43}, self.headers | {'Origin':TARGET.web_origin},
                        self.headers | {'Cookie':'session=fake'}, self.headers | {'X-EditorLM-Owner-Authorization':'Bearer user'},
                        list(self.headers.items())+[('Authorization','Bearer '+TOKEN)]):
            self.assertEqual(self.client.post(self.path, json=self.payload, headers=headers).status_code, 403)
        self.connection.execute.assert_not_called()

    def test_abort_receipt_is_exact_and_not_visible_before_commit(self):
        payload = self.payload | dict(operation='abort', action_id=ACTION, case_id=REQUEST,
                                      inventory_id=WORKSPACE, plan_sha256='a'*64)
        result = {k:payload[k] for k in ('action_id','case_id','inventory_id','plan_sha256')} | {'aborted':True}
        self.result(result, payload)
        self.assertEqual(self.client.post(self.path,json=payload,headers=self.headers).status_code,200)
        for change in ({'action_id':REQUEST}, {'case_id':ACTION}, {'aborted':1}, {'plan_sha256':'b'*64}):
            self.result(result | change, payload)
            self.assertEqual(self.client.post(self.path,json=payload,headers=self.headers).status_code,503)
        self.connection.reset_mock(); self.result(result,payload); self.fail_commit=True
        self.assertEqual(self.client.post(self.path,json=payload,headers=self.headers).status_code,503)

    def test_non_dispatch_receipt_is_bound_to_attempt_resource_and_evidence(self):
        payload = self.payload | dict(operation='unsent',action_id=ACTION,request_id=REQUEST,
            resource_id=WORKSPACE,plan_sha256='c'*64,evidence_sha256='d'*64)
        result = {k:payload[k] for k in ('action_id','request_id','resource_id','plan_sha256','evidence_sha256')} | {'recorded':True}
        self.result(result,payload)
        self.assertEqual(self.client.post(self.path,json=payload,headers=self.headers).status_code,200)
        for change in ({'request_id':ACTION},{'resource_id':INSTANCE},{'evidence_sha256':'f'*64},{'recorded':1}):
            self.result(result|change,payload)
            self.assertEqual(self.client.post(self.path,json=payload,headers=self.headers).status_code,503)

    def test_closed_fields_and_duplicate_keys_reject_before_database(self):
        for change in ({'controller_id':CONTROLLER}, {'binding_revision':True}, {'operation':'delete-now'},
                       {'account_id':'invalid'}, {'observed_at':'caller-clock'}):
            self.assertEqual(self.client.post(self.path,json=self.payload|change,headers=self.headers).status_code,400)
        raw = json.dumps(self.payload)[:-1]+',"operation":"begin"}'
        self.assertEqual(self.client.post(self.path,content=raw,headers=self.headers|{'Content-Type':'application/json'}).status_code,400)
        self.connection.execute.assert_not_called()

    def test_history_requires_typed_closed_evidence_and_exact_committed_receipt(self):
        payload=self.payload|dict(operation='history',history_id=ACTION,project_created=False,source_added=False,
            complete_history=True,observed_at='2026-10-11T00:00:00.000000Z',evidence_sha256='a'*64)
        for change in ({'project_created':0},{'source_added':None},{'complete_history':'true'},
                       {'history_id':'invalid'},{'files':['private.pdf']},{'observed_at':'2026-10-11'}):
            self.assertEqual(self.client.post(self.path,json=payload|change,headers=self.headers).status_code,400)
        self.connection.execute.assert_not_called()
        result={k:payload[k] for k in ('history_id','project_created','source_added','complete_history','observed_at','evidence_sha256')}|{'recorded':True}
        self.result(result,payload)
        self.assertEqual(self.client.post(self.path,json=payload,headers=self.headers).status_code,200)
        for change in ({'project_created':0},{'complete_history':False},{'history_id':REQUEST},{'evidence_sha256':'b'*64}):
            self.result(result|change,payload)
            self.assertEqual(self.client.post(self.path,json=payload,headers=self.headers).status_code,503)
        self.result(result,payload); self.fail_commit=True
        self.assertEqual(self.client.post(self.path,json=payload,headers=self.headers).status_code,503)

    def test_resources_are_hashed_outside_small_signed_envelope(self):
        payload = self.payload | dict(operation='inventory', inventory_id=ACTION,
            resources=[dict(kind='workspace',id=WORKSPACE)], evidence_sha256='b'*64, observed_at='2026-10-11T00:00:00.000000Z')
        self.result(dict(id=ACTION, manifest_sha256='c'*64, expires_at='2026-10-11T00:10:00Z'), payload)
        self.assertEqual(self.client.post(self.path,json=payload,headers=self.headers).status_code,200)
        args = self.connection.execute.call_args.args[1]
        request = json.loads(args[0])['request']
        self.assertNotIn('resources',request)
        self.assertEqual(request['document_sha256'], hashlib.sha256(args[2].encode()).hexdigest())
        self.assertEqual(json.loads(args[2]),payload['resources'])

    def test_foreign_response_or_commit_failure_never_exposes_a_send_permission(self):
        payload = self.payload | dict(operation='claim', action_id=ACTION, request_id=REQUEST, resource_id=WORKSPACE)
        permit = dict(send_allowed=True,action_id=ACTION,request_id=REQUEST,resource_id=WORKSPACE,plan_sha256='c'*64,valid_for_seconds=30)
        for change in ({'request_id':ACTION}, {'valid_for_seconds':True}, {'plan_sha256':'bad'}):
            self.result(permit|change,payload)
            self.assertEqual(self.client.post(self.path,json=payload,headers=self.headers).status_code,503)
        self.connection.reset_mock(); self.result(permit,payload); self.fail_commit=True
        reply=self.client.post(self.path,json=payload,headers=self.headers)
        self.assertEqual(reply.status_code,503)
        self.assertEqual(reply.json(),{'error':'trial_resource_unavailable'})
        self.connection.execute.assert_called_once()


if __name__ == '__main__': unittest.main()
