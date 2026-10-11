from contextlib import contextmanager
import hashlib
import json
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from account_deployment import AccountDeployment, LEGACY_PROJECT
from machine_billing import machine_configuration, MachineBillingService, register_machine_billing, validate_request
from web_app import SafeRequests
from test_account_deployment import TARGET, environment, load_main

CONTROLLER = 'ba000000-0000-4000-8000-000000000001'
USER = 'ba000000-0000-4000-8000-000000000002'
TOKEN = 'a'*43
CONFIG = {'EDITORLM_MACHINE_CONTROLLERS':json.dumps([{'controller_id':CONTROLLER,
          'token_sha256':hashlib.sha256(TOKEN.encode()).hexdigest()}])}


def intent():
    return {'id':'ba000000-0000-4000-8000-000000000003','account_id':USER,
            'workspace_id':'ba000000-0000-4000-8000-000000000004','instance_id':'ba000000-0000-4000-8000-000000000005',
            'cycle_id':'ba000000-0000-4000-8000-000000000006','hour_number':0,'resource':'standard'}


class MachineBoundaryTests(unittest.TestCase):
    def test_warning_policy_is_controller_scoped_and_cannot_supply_private_or_malformed_fields(self):
        payload={k:intent()[k] for k in ('account_id','workspace_id','instance_id')}
        value=dict(payload,controller_id=CONTROLLER,revision=2,effective_at='2026-10-11T01:00:00Z',
            observed_at='2026-10-11T02:00:00Z',definition=dict(monthly_percent=80,remaining_minutes=120,inactive_minutes=60))
        route='/internal/cloud-billing/credit-warning-policy'
        self.connection.execute.return_value.fetchone.return_value=(value,)
        self.assertEqual(self.client.post(route,json=payload,headers=self.headers).json(),value)
        self.assertIn('editorlm_web.machine_credit_warning_policy',self.connection.execute.call_args.args[0])
        for change in (dict(controller_id=USER),dict(private='not allowed'),dict(revision=True),
                dict(definition=value['definition']|dict(inactive_minutes=True)),dict(definition=value['definition']|dict(monthly_percent=101))):
            self.connection.execute.return_value.fetchone.return_value=(value|change,)
            self.assertEqual(self.client.post(route,json=payload,headers=self.headers).status_code,503)
        self.assertEqual(self.client.post(route,json=payload).status_code,403)

    def test_grace_policy_returns_only_the_bound_versioned_duration(self):
        payload={k:intent()[k] for k in ('account_id','workspace_id','instance_id')}
        value=dict(payload,controller_id=CONTROLLER,revision=2,effective_at='2026-10-11T01:00:00Z',
            observed_at='2026-10-11T02:00:00Z',definition={'grace_minutes':75})
        route='/internal/cloud-billing/grace-policy'
        self.connection.execute.return_value.fetchone.return_value=(value,)
        self.assertEqual(self.client.post(route,json=payload,headers=self.headers).json(),value)
        self.assertIn('editorlm_web.machine_grace_policy',self.connection.execute.call_args.args[0])
        for definition in ({'grace_minutes':True},{'grace_minutes':0},{'grace_minutes':35791395},
                {'grace_minutes':75,'private':'unexpected'},{'warning_minutes':30,'disconnect_minutes':45}):
            self.connection.execute.return_value.fetchone.return_value=(value|{'definition':definition},)
            self.assertEqual(self.client.post(route,json=payload,headers=self.headers).status_code,503)

    def test_idle_policy_requires_controller_scope_and_closed_current_response(self):
        payload = {k:intent()[k] for k in ('account_id','workspace_id','instance_id')}
        value = dict(payload,controller_id=CONTROLLER,revision=2,effective_at='2026-10-11T01:00:00Z',
            observed_at='2026-10-11T02:00:00Z',definition={'warning_minutes':20,'disconnect_minutes':40})
        route = '/internal/cloud-billing/idle-policy'
        self.connection.execute.return_value.fetchone.return_value = (value,)
        self.assertEqual(self.client.post(route,json=payload,headers=self.headers).json(),value)
        query,args = self.connection.execute.call_args.args
        self.assertIn('editorlm_web.machine_idle_policy',query)
        self.assertEqual(args,(CONTROLLER,*payload.values()))
        for changes in ({'controller_id':USER},{'revision':True},{'account_id':CONTROLLER},
                {'effective_at':'2026-10-12T00:00:00Z'},{'definition':{'warning_minutes':40,'disconnect_minutes':40}},
                {'definition':{'warning_minutes':True,'disconnect_minutes':40}},{'private':'extra'}):
            self.connection.execute.return_value.fetchone.return_value = (value|changes,)
            self.assertEqual(self.client.post(route,json=payload,headers=self.headers).status_code,503)
        self.connection.execute.reset_mock()
        for headers in ({},self.headers|{'Origin':TARGET.web_origin},self.headers|{'Cookie':'x=y'}):
            self.assertEqual(self.client.post(route,json=payload,headers=headers).status_code,403)
        self.assertEqual(self.client.post(route,json=payload|{'revision':1},headers=self.headers).status_code,400)
        self.connection.execute.assert_not_called()

    def setUp(self):
        self.controllers = machine_configuration(CONFIG,TARGET)
        self.connection = Mock()
        self.connection.execute.return_value.fetchone.return_value = ({'state':'reserved','balance_unit':'microcredits'},)
        self.allow = Mock(return_value=True)
        @contextmanager
        def transaction():
            yield SimpleNamespace(connection=self.connection,allow=self.allow)
        self.store = SimpleNamespace(ledger_unit='microcredits',transaction=transaction)
        self.service = MachineBillingService(self.store,self.controllers)
        app = FastAPI()
        app.add_middleware(SafeRequests,origin=TARGET.web_origin)
        register_machine_billing(app,self.service)
        self.client = TestClient(app,base_url=TARGET.web_origin)
        self.addCleanup(self.client.close)
        self.headers = {'Authorization':'Bearer '+TOKEN}

    def test_configuration_is_disabled_by_absence_and_rejects_legacy_or_ambiguous_credentials(self):
        self.assertIsNone(machine_configuration({},TARGET))
        legacy = AccountDeployment('legacy',LEGACY_PROJECT,'https://app.editorlm.com','tokens')
        with self.assertRaises(ValueError): machine_configuration(CONFIG,legacy)
        for raw in ['[]','{}','null','not-json',json.dumps(json.loads(CONFIG['EDITORLM_MACHINE_CONTROLLERS'])*2)]:
            with self.assertRaises(ValueError): machine_configuration({'EDITORLM_MACHINE_CONTROLLERS':raw},TARGET)
        self.assertNotIn(hashlib.sha256(TOKEN.encode()).hexdigest(),repr(self.controllers))

    def test_storage_policy_scope_and_response_are_strict_without_capacity_admission(self):
        payload={k:intent()[k] for k in ('account_id','workspace_id','instance_id')}|{'binding_revision':1}
        result=payload|dict(controller_id=CONTROLLER,assignment_id=USER,plan_id=USER,plan_revision=1,
            quota_gib=16,registered_disk_gib=48,observed_at='2026-10-11T12:00:00+00:00',
            warnings=dict(revision=1,first_percent=80,final_percent=95))
        route='/internal/cloud-billing/storage-policy'
        self.connection.execute.return_value.fetchone.return_value=(result,)
        self.assertEqual(self.client.post(route,json=payload,headers=self.headers).json(),result)
        self.assertEqual(self.connection.execute.call_args.args[1],(CONTROLLER,USER,payload['workspace_id'],payload['instance_id'],1))
        for change in ({'controller_id':USER},{'binding_revision':True},{'binding_revision':0},{'binding_revision':1.0}):
            self.assertEqual(self.client.post(route,json=payload|change,headers=self.headers).status_code,400)
        for change in ({'controller_id':USER},{'binding_revision':True},{'quota_gib':True},
                {'quota_gib':0},{'registered_disk_gib':1.5},{'assignment_id':'bad'},{'observed_at':'bad'},{'extra':1},
                {'warnings':None},{'warnings':dict(revision=1,first_percent=True,final_percent=95)},
                {'warnings':dict(revision=1,first_percent=80,final_percent=80)}):
            self.connection.execute.return_value.fetchone.return_value=(result|change,)
            self.assertEqual(self.client.post(route,json=payload,headers=self.headers).status_code,503)

    def test_authenticated_controller_is_taken_from_credentials_not_request_body(self):
        response = self.client.post('/internal/cloud-billing/reserve',json=intent(),headers=self.headers)
        self.assertEqual(response.status_code,200)
        query,args = self.connection.execute.call_args.args
        self.assertIn('editorlm_web.reserve_machine_credit_hour',query)
        self.assertEqual(args[0],CONTROLLER)
        self.assertEqual(args[1:],validate_request('reserve',intent()))
        self.assertEqual(self.client.post('/internal/cloud-billing/reserve',json=intent()|{'controller_id':USER},headers=self.headers).status_code,400)

    def test_invalid_credentials_duplicate_headers_browser_origins_and_cookies_never_reach_database(self):
        for headers in [{},{'Authorization':'Bearer '+'b'*43},self.headers|{'Origin':TARGET.web_origin},
                        self.headers|{'Cookie':'session=anything'}, [('Authorization','Bearer '+TOKEN),('Authorization','Bearer '+TOKEN)]]:
            with self.subTest(headers=headers):
                self.assertEqual(self.client.post('/internal/cloud-billing/reserve',json=intent(),headers=headers).status_code,403)
        self.connection.execute.assert_not_called()

    def test_strict_body_rejects_ambiguous_numeric_identity_and_duplicate_fields(self):
        for change in [{'hour_number':True},{'hour_number':1.0},{'hour_number':-1},{'resource':'/etc/passwd'},
                       {'id':'not-a-uuid'},{'account_id':None}]:
            self.assertEqual(self.client.post('/internal/cloud-billing/reserve',json=intent()|change,headers=self.headers).status_code,400)
        body=json.dumps(intent())[:-1]+',"hour_number":1}'
        response=self.client.post('/internal/cloud-billing/reserve',content=body,headers=self.headers|{'Content-Type':'application/json'})
        self.assertEqual(response.status_code,400)
        self.connection.execute.assert_not_called()

    def test_finish_duration_is_exact_bounded_and_cannot_release_used_time(self):
        base={'account_id':USER,'id':intent()['id'],'microseconds':'3600000000','release':False}
        self.assertEqual(self.client.post('/internal/cloud-billing/finish',json=base,headers=self.headers).status_code,200)
        self.assertEqual(self.connection.execute.call_args.args[1],(CONTROLLER,USER,intent()['id'],3600000000,False))
        for change in [{'microseconds':3600000000},{'microseconds':'3600000001'},{'microseconds':'01'},
                       {'microseconds':'1e3'},{'release':True},{'release':0}]:
            self.assertEqual(self.client.post('/internal/cloud-billing/finish',json=base|change,headers=self.headers).status_code,400)

    def test_confirmed_denial_and_service_failure_have_different_status_without_private_details(self):
        self.connection.execute.return_value.fetchone.return_value=({'error':'allowance_exhausted'},)
        denied=self.client.post('/internal/cloud-billing/reserve',json=intent(),headers=self.headers)
        self.assertEqual(denied.status_code,402)
        self.connection.execute.side_effect=RuntimeError('synthetic-private-database-password')
        failed=self.client.post('/internal/cloud-billing/reserve',json=intent(),headers=self.headers)
        self.assertEqual(failed.status_code,503)
        self.assertNotIn('synthetic-private',failed.text)

    def test_rate_limited_controller_cannot_execute_a_financial_call(self):
        self.allow.return_value=False
        response=self.client.post('/internal/cloud-billing/reserve',json=intent(),headers=self.headers)
        self.assertEqual(response.status_code,429)
        self.connection.execute.assert_not_called()

    def test_admission_is_separate_authenticated_and_bound_to_existing_hold(self):
        payload = {'account_id':USER,'id':intent()['id']}
        self.connection.execute.return_value.fetchone.return_value = (intent() | {'admitted':True},)
        response = self.client.post('/internal/cloud-billing/admit',json=payload,headers=self.headers)
        self.assertEqual(response.status_code,200)
        query,args = self.connection.execute.call_args.args
        self.assertIn('editorlm_web.admit_machine_start',query)
        self.assertEqual(args,(CONTROLLER,USER,payload['id']))
        self.assertEqual(self.client.post('/internal/cloud-billing/admit',json=payload|{'controller_id':CONTROLLER},headers=self.headers).status_code,400)
        self.connection.execute.return_value.fetchone.return_value = ({'error':'machine_access_disabled'},)
        self.assertEqual(self.client.post('/internal/cloud-billing/admit',json=payload,headers=self.headers).status_code,402)
        self.connection.execute.return_value.fetchone.return_value = (intent() | {'admitted':1},)
        self.assertEqual(self.client.post('/internal/cloud-billing/admit',json=payload,headers=self.headers).status_code,503)

    def test_retention_policy_is_controller_bound_read_only_and_rejects_forged_fields(self):
        from test_cloud_retention_admin import initial
        payload = {key:intent()[key] for key in ('account_id','workspace_id','instance_id')} | {'since_us':'1791676800000000'}
        result = payload | {'controller_id':CONTROLLER,'revision':1,'effective_at':'2026-10-10T00:00:00Z','definition':initial()['definition']}
        self.connection.execute.return_value.fetchone.return_value = (result,)
        path = '/internal/cloud-billing/retention-policy'
        reply = self.client.post(path,json=payload,headers=self.headers)
        self.assertEqual(reply.status_code,200);self.assertEqual(reply.json(),result)
        query,args = self.connection.execute.call_args.args
        self.assertEqual(query,'select editorlm_web.machine_cloud_retention_policy(%s,%s,%s,%s,%s)')
        self.assertEqual(args,(CONTROLLER,payload['account_id'],payload['workspace_id'],payload['instance_id'],int(payload['since_us'])))
        for change in ({'controller_id':CONTROLLER},{'since_us':True},{'since_us':'1.0'},{'since_us':'253402300800000000'}):
            self.assertEqual(self.client.post(path,json=payload|change,headers=self.headers).status_code,400)
        for change in ({'controller_id':USER},{'since_us':'0'},{'definition':{}},{'revision':True}):
            self.connection.execute.return_value.fetchone.return_value = (result|change,)
            self.assertEqual(self.client.post(path,json=payload,headers=self.headers).status_code,503)
        for headers in ({}, self.headers|{'Origin':TARGET.web_origin}, self.headers|{'Cookie':'session=anything'}):
            self.assertEqual(self.client.post(path,json=payload,headers=headers).status_code,403)

    def test_ambiguous_denial_with_a_reservation_cannot_be_reported_as_definitely_no_hold(self):
        self.connection.execute.return_value.fetchone.return_value=({'error':'allowance_exhausted','state':'reserved','balance_unit':'microcredits'},)
        response=self.client.post('/internal/cloud-billing/reserve',json=intent(),headers=self.headers)
        self.assertEqual(response.status_code,503)

    def test_disabled_route_and_startup_binding_are_explicit(self):
        app=FastAPI()
        register_machine_billing(app,None)
        with TestClient(app) as client:
            self.assertEqual(client.post('/internal/cloud-billing/reserve',json=intent(),headers=self.headers).status_code,404)
        with patch('web_app.create_app',return_value='app') as create:
            load_main(environment()|CONFIG)
        flow,_,gateway=create.call_args.args
        self.addCleanup(flow.provider.close)
        self.addCleanup(gateway.close)
        service=create.call_args.kwargs['machine_billing']
        self.assertIs(service.store,flow.store)
        self.assertEqual(service.controllers.authenticate('Bearer '+TOKEN),CONTROLLER)


if __name__=='__main__': unittest.main()
