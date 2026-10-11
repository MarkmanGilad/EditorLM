from contextlib import contextmanager
import hashlib
import json
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from account_deployment import AccountDeployment, LEGACY_PROJECT
from auth_provider import AuthFault
from account_gateway import AccountGateway, AccountFault
from ocr_billing import OcrBillingService, ocr_configuration, register_ocr_billing
from test_account_deployment import TARGET, environment, load_main
from web_app import SafeRequests

SERVICE='b8000000-0000-4000-8000-000000000001'
USER='b8000000-0000-4000-8000-000000000002'
JOB='b8000000-0000-4000-8000-000000000003'
ATTEMPT='b8000000-0000-4000-8000-000000000004'
TOKEN='a'*43
CONFIG={'EDITORLM_OCR_SERVICES':json.dumps([{'service_id':SERVICE,'token_sha256':hashlib.sha256(TOKEN.encode()).hexdigest()}])}
DEPLOYMENT=f'{TARGET.name}:{TARGET.project_ref}:{TARGET.web_origin}'


def request():
    return {'account_id':USER,'id':JOB,'payload_sha256':'a'*64,'pages':2,'locale':'auto'}


def receipt():
    return {'balance_unit':'microcredits','units_per_credit':'1000000','reservation_id':JOB,'account_id':USER,
            'payload_sha256':'a'*64,'pages':2,'resource':'ocr-test','locale':'auto',
            'consent_version':f'ocr-policy:{SERVICE}:1','region':'northeurope','rate_revision':1,
            'reserved_credit_units':'600000','charged_credit_units':None,'measured_pages':None,
            'state':'reserved','outcome':None,'receipt_sha256':None}


def response(action='reserve', value=None):
    return {'schema_version':1,'service_id':SERVICE,'deployment_id':DEPLOYMENT,'action':action,'account_id':USER,
            'id':None if action=='admit' else JOB,'receipt':receipt() if value is None else value}


class OcrBillingTests(unittest.TestCase):
    def test_operator_identity_requires_verified_user_and_current_same_target_admin_mfa(self):
        payload={'access_token':'operator-access'}
        self.assertEqual(self.post('operator',payload).status_code,403)
        gateway=Mock(spec=AccountGateway)
        gateway.origin=TARGET.supabase_origin+'/rest/v1';gateway.ledger_unit='microcredits'
        gateway.admin_context.return_value=False
        self.service.gateway=gateway
        self.connection.execute.reset_mock()
        result=self.post('operator',payload)
        self.assertEqual(result.status_code,200)
        self.assertEqual(result.json(),dict(schema_version=1,action='operator',service_id=SERVICE,
                                           deployment_id=DEPLOYMENT,operator_id=USER,mfa_verified=True))
        gateway.admin_context.assert_called_with('operator-access')
        self.provider.verified_user.assert_called_with('operator-access')
        self.connection.execute.assert_not_called()
        for error in ('admin_required','admin_mfa_required'):
            gateway.admin_context.side_effect=AccountFault(error)
            self.assertEqual(self.post('operator',payload).status_code,403)
        gateway.admin_context.side_effect=None
        for denial in (True,None,0,'false'):
            gateway.admin_context.return_value=denial
            self.assertEqual(self.post('operator',payload).status_code,403)
        gateway.admin_context.side_effect=AccountFault('account_response_invalid')
        self.assertEqual(self.post('operator',payload).status_code,503)
        self.assertEqual(self.post('operator',payload | {'operator_id':USER}).status_code,400)

    def test_operator_gateway_cannot_point_to_another_account_deployment(self):
        gateway=Mock(spec=AccountGateway);gateway.ledger_unit='microcredits'
        for origin in ('https://kggaqypblwbpttlovtns.supabase.co/rest/v1','http://127.0.0.1',TARGET.supabase_origin+'/wrong'):
            gateway.origin=origin
            with self.assertRaisesRegex(ValueError,'configuration_invalid'):
                OcrBillingService(self.store,self.provider,self.services,gateway=gateway)
        gateway.origin=TARGET.supabase_origin+'/rest/v1'
        self.assertIs(OcrBillingService(self.store,self.provider,self.services,gateway=gateway).gateway,gateway)

    def setUp(self):
        self.services=ocr_configuration(CONFIG,TARGET)
        self.connection=Mock()
        self.connection.execute.return_value.fetchone.return_value=(response(),)
        self.allow=Mock(return_value=True)
        @contextmanager
        def transaction():
            yield SimpleNamespace(connection=self.connection,allow=self.allow)
        self.store=SimpleNamespace(ledger_unit='microcredits',transaction=transaction)
        self.provider=Mock()
        self.provider.verified_user.return_value={'id':USER,'email':'synthetic@example.invalid','email_confirmed_at':'2026-10-10'}
        self.service=OcrBillingService(self.store,self.provider,self.services)
        app=FastAPI();app.add_middleware(SafeRequests,origin=TARGET.web_origin)
        register_ocr_billing(app,self.service)
        self.client=TestClient(app,base_url=TARGET.web_origin)
        self.addCleanup(self.client.close)
        self.headers={'Authorization':'Bearer '+TOKEN}

    def post(self,action='reserve',payload=None,**options):
        return self.client.post('/internal/ocr-billing/'+action,json=request() if payload is None else payload,
                                headers=self.headers,**options)

    def test_configuration_is_optional_new_target_only_and_keeps_hashes_out_of_repr(self):
        self.assertIsNone(ocr_configuration({},TARGET))
        legacy=AccountDeployment('legacy',LEGACY_PROJECT,'https://app.editorlm.com','tokens')
        with self.assertRaises(ValueError):ocr_configuration(CONFIG,legacy)
        for raw in ['[]','null','{}','not-json',json.dumps(json.loads(CONFIG['EDITORLM_OCR_SERVICES'])*2),
                    '[{"service_id":"'+SERVICE+'","service_id":"'+USER+'","token_sha256":"'+'a'*64+'"}]']:
            with self.subTest(raw=raw),self.assertRaises(ValueError):ocr_configuration({'EDITORLM_OCR_SERVICES':raw},TARGET)
        rotated=json.loads(CONFIG['EDITORLM_OCR_SERVICES'])+[{'service_id':SERVICE,'token_sha256':hashlib.sha256(('b'*43).encode()).hexdigest()}]
        services=ocr_configuration({'EDITORLM_OCR_SERVICES':json.dumps(rotated)},TARGET)
        self.assertEqual(services.authenticate('Bearer '+'b'*43),SERVICE)
        self.assertNotIn(hashlib.sha256(TOKEN.encode()).hexdigest(),repr(services))

    def test_service_and_deployment_come_from_server_credentials_not_request(self):
        self.assertEqual(self.post().status_code,200)
        query,values=self.connection.execute.call_args.args
        self.assertEqual(query,'select editorlm_web.ocr_credit_operation(%s,%s,%s,%s)')
        self.assertEqual(values[:3],(SERVICE,DEPLOYMENT,'reserve'))
        self.assertEqual(values[3].obj,request())
        for change in [{'service_id':USER},{'deployment_id':'legacy'},{'resource':'free'},{'consent':True},{'document':'private'}]:
            self.assertEqual(self.post(payload=request()|change).status_code,400)

    def test_missing_or_duplicate_auth_browser_headers_and_query_never_reach_sql(self):
        for headers in [{},{'Authorization':'Bearer '+'b'*43},self.headers|{'Origin':TARGET.web_origin},
                        self.headers|{'Cookie':'session=x'}, [('Authorization','Bearer '+TOKEN),('Authorization','Bearer '+TOKEN)]]:
            self.assertEqual(self.client.post('/internal/ocr-billing/reserve',json=request(),headers=headers).status_code,403)
        self.assertEqual(self.post(params={'service':SERVICE}).status_code,403)
        self.connection.execute.assert_not_called();self.provider.verified_user.assert_not_called()

    def test_metadata_fields_are_strict_and_bounded_before_sql(self):
        for change in [{'pages':True},{'pages':1.0},{'pages':17},{'pages':0},{'locale':'../file'},
                       {'payload_sha256':'A'*64},{'id':'not-uuid'},{'account_id':None},{'locale':[]}]:
            with self.subTest(change=change):self.assertEqual(self.post(payload=request()|change).status_code,400)
        duplicate=json.dumps(request())[:-1]+',"pages":1}'
        self.assertEqual(self.client.post('/internal/ocr-billing/reserve',content=duplicate,headers=self.headers|{'Content-Type':'application/json'}).status_code,400)
        self.assertEqual(self.client.post('/internal/ocr-billing/reserve',content=b'x'*4097,headers=self.headers|{'Content-Type':'application/json'}).status_code,413)
        self.assertEqual(self.post('dispatch',{'account_id':USER,'id':JOB,'uncertain':None}).status_code,400)
        self.assertEqual(self.post('capture',{'account_id':USER,'id':JOB,'result_sha256':'b'*64,'pages':1}).status_code,400)
        self.connection.execute.assert_not_called()

    def test_identity_uses_existing_provider_verification_and_returns_only_account_id(self):
        value=self.post('identity',{'access_token':'synthetic-user-token'})
        self.assertEqual(value.status_code,200);self.assertEqual(value.json(),{'account_id':USER})
        self.provider.verified_user.assert_called_once_with('synthetic-user-token')
        self.connection.execute.assert_not_called()
        self.provider.verified_user.side_effect=AuthFault('authentication_rejected')
        self.assertEqual(self.post('identity',{'access_token':'synthetic-user-token'}).status_code,401)
        self.provider.verified_user.side_effect=AuthFault('authentication_unavailable')
        self.assertEqual(self.post('identity',{'access_token':'synthetic-user-token'}).status_code,503)

    def test_invalid_identity_response_or_exception_never_exposes_credentials(self):
        self.provider.verified_user.return_value={'id':USER,'email':'synthetic@example.invalid'}
        self.assertEqual(self.post('identity',{'access_token':'synthetic'}).status_code,503)
        self.provider.verified_user.side_effect=RuntimeError('synthetic-private-key-and-doc-text')
        failure=self.post('identity',{'access_token':'synthetic'})
        self.assertEqual(failure.status_code,503);self.assertNotIn('synthetic-private',failure.text)

    def test_rate_count_precedes_identity_and_financial_operations(self):
        self.allow.return_value=False
        self.assertEqual(self.post().status_code,429)
        self.assertEqual(self.post('identity',{'access_token':'synthetic'}).status_code,429)
        self.connection.execute.assert_not_called();self.provider.verified_user.assert_not_called()

    def test_invalid_receipt_never_becomes_financial_success_or_confirmed_denial(self):
        for change in [{'account_id':JOB},{'balance_unit':'tokens'},{'reserved_credit_units':600000},
                       {'reserved_credit_units':'600000.0'},{'pages':True},{'error':'allowance_exhausted'},
                       {'consent_version':f'ocr-policy:{USER}:1'},{'charged_credit_units':'1'}]:
            self.connection.execute.return_value.fetchone.return_value=(response(value=receipt()|change),)
            self.assertEqual(self.post().status_code,503)
        self.connection.execute.return_value.fetchone.return_value=(response(value={'error':'allowance_exhausted'}),)
        self.assertEqual(self.post().status_code,402)
        for change in [{'service_id':USER},{'deployment_id':'legacy'},{'action':'capture'},{'schema_version':True}]:
            self.connection.execute.return_value.fetchone.return_value=(response()|change,)
            self.assertEqual(self.post().status_code,503)

    def test_dispatch_capture_and_release_must_match_the_exact_returned_receipt(self):
        request_dispatch={'account_id':USER,'id':JOB,'attempt_id':ATTEMPT,'uncertain':False}
        value=receipt()|{'state':'dispatched','dispatch_permitted':True,'attempt_id':ATTEMPT,'attempt_state':'permitted'}
        self.connection.execute.return_value.fetchone.return_value=(response('dispatch',value),)
        self.assertEqual(self.post('dispatch',request_dispatch).status_code,200)
        self.assertEqual(self.post('dispatch',request_dispatch|{'uncertain':True}).status_code,503)
        value=receipt()|{'state':'settled','charged_credit_units':'300000','measured_pages':1,'outcome':'delivered','receipt_sha256':'b'*64}
        self.connection.execute.return_value.fetchone.return_value=(response('capture',value),)
        self.assertEqual(self.post('capture',{'account_id':USER,'id':JOB,'result_sha256':'b'*64}).status_code,200)
        self.assertEqual(self.post('capture',{'account_id':USER,'id':JOB,'result_sha256':'c'*64}).status_code,503)
        value=receipt()|{'state':'released','charged_credit_units':'0','measured_pages':0,'outcome':'not_submitted','receipt_sha256':None}
        self.connection.execute.return_value.fetchone.return_value=(response('release',value),)
        self.assertEqual(self.post('release',{'account_id':USER,'id':JOB,'outcome':'not_submitted','receipt_sha256':None}).status_code,200)
        self.assertEqual(self.post('release',{'account_id':USER,'id':JOB,'outcome':'provider_failed','receipt_sha256':'b'*64}).status_code,503)

    def test_only_a_bound_definitive_429_receipt_can_be_reported_as_rejected(self):
        intent={'account_id':USER,'id':JOB,'attempt_id':ATTEMPT,'provider_status':429,'rejection_sha256':'b'*64}
        value={'attempt_id':ATTEMPT,'rejected':True,'provider_status':429,'rejection_sha256':'b'*64}
        self.connection.execute.return_value.fetchone.return_value=(response('reject',value),)
        self.assertEqual(self.post('reject',intent).status_code,200)
        for change in [{'provider_status':502},{'provider_status':429.0},{'attempt_id':None},{'rejection_sha256':None}]:
            self.assertEqual(self.post('reject',intent|change).status_code,400)
        for change in [{'attempt_id':USER},{'rejection_sha256':'c'*64},{'rejected':1},{'provider_status':502}]:
            self.connection.execute.return_value.fetchone.return_value=(response('reject',value|change),)
            self.assertEqual(self.post('reject',intent).status_code,503)

    def test_upload_admission_binds_existing_job_without_accepting_caller_funding(self):
        admission={'service_id':SERVICE,'deployment_id':DEPLOYMENT,'policy_revision':1,'resource':'ocr-test','region':'northeurope',
                   'consent_action_id':ATTEMPT,'consent_source':'trial_activation','consent_version':f'ocr-policy:{SERVICE}:1'}
        self.connection.execute.return_value.fetchone.return_value=(response('upload',admission),)
        key={'account_id':USER,'id':JOB}
        self.assertEqual(self.post('upload',key).status_code,200)
        self.assertEqual(self.connection.execute.call_args.args[1][3].obj,key)
        self.assertEqual(self.post('upload',key|{'funded':True}).status_code,400)

    def test_configuration_absence_has_no_route_and_startup_reuses_existing_store_and_provider(self):
        app=FastAPI();register_ocr_billing(app,None)
        with TestClient(app) as client:self.assertEqual(client.post('/internal/ocr-billing/reserve',json=request()).status_code,404)
        with patch('web_app.create_app',return_value='app') as create:load_main(environment()|CONFIG)
        flow,_,gateway=create.call_args.args
        self.addCleanup(flow.provider.close);self.addCleanup(gateway.close)
        service=create.call_args.kwargs['ocr_billing']
        self.assertIs(service.store,flow.store);self.assertIs(service.provider,flow.provider)
        self.assertEqual(service.services.deployment_id,DEPLOYMENT)


if __name__=='__main__':unittest.main()
