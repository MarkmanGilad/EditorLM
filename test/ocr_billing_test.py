"""Synthetic metadata transport only. No Auth, account, Azure or document IO."""
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'gateway/ocr-service'))
from billing import Billing, MAX_RESPONSE
from service import Fault

SERVICE='b7000000-0000-4000-8000-000000000001'
OWNER='b7000000-0000-4000-8000-000000000002'
JOB='b7000000-0000-4000-8000-000000000003'
ATTEMPT='b7000000-0000-4000-8000-000000000004'
DEPLOYMENT='credits-new-azure:'+'z'*20+':https://test-account.editorlm.com'


def receipt():
    return dict(balance_unit='microcredits',units_per_credit='1000000',reservation_id=JOB,account_id=OWNER,
                payload_sha256='a'*64,pages=2,resource='ocr-test',locale='auto',consent_version=f'ocr-policy:{SERVICE}:1',
                region='northeurope',rate_revision=1,reserved_credit_units='600000',charged_credit_units=None,
                measured_pages=None,state='reserved',outcome=None,receipt_sha256=None)


def envelope(action='reserve',value=None):
    return dict(schema_version=1,service_id=SERVICE,deployment_id=DEPLOYMENT,action=action,account_id=OWNER,
                id=None if action=='admit' else JOB,receipt=receipt() if value is None else value)


class Transport:
    def __init__(self):
        self.calls=[];self.closed=0;self.error=None;self.status=200;self.body=None;self.value=envelope()
        self.headers={'Content-Type':'application/json'}

    def connect(self,host,**options):
        self.calls.append({'host':host,'options':options})
        outer=self
        class Connection:
            def request(self,method,path,**kwargs):
                outer.calls[-1].update(method=method,path=path,**kwargs)
                if outer.error:raise outer.error
            def getresponse(self):return outer
            def close(self):outer.closed+=1
        return Connection()

    def read(self,size):
        raw=self.body if self.body is not None else json.dumps(self.value).encode()
        return raw[:size]

    def getheader(self,key,default=None):return self.headers.get(key,default)


class OcrBillingClientTests(unittest.TestCase):
    def test_operator_requires_exact_mfa_and_service_deployment_receipt(self):
        value=dict(schema_version=1,action='operator',service_id=SERVICE,deployment_id=DEPLOYMENT,
                   operator_id=OWNER,mfa_verified=True)
        self.transport.value=value
        self.assertEqual(self.client.authenticate_operator('operator-access'),OWNER)
        self.assertEqual(self.transport.calls[-1]['path'],'/internal/ocr-billing/operator')
        self.assertEqual(json.loads(self.transport.calls[-1]['body']),{'access_token':'operator-access'})
        for change in ({'mfa_verified':False},{'mfa_verified':1},{'service_id':OWNER},
                       {'deployment_id':'legacy'},{'operator_id':'invalid'},{'action':'identity'}):
            self.transport.value=value | change
            with self.assertRaisesRegex(Fault,'unavailable'):self.client.authenticate_operator('operator-access')
        self.transport.status=403;self.transport.value={'error':'ocr_operator_required'}
        with self.assertRaisesRegex(Fault,'operator_required'):self.client.authenticate_operator('operator-access')

    def setUp(self):
        self.transport=Transport();self.credential=Mock(return_value='k'*43)
        self.client=Billing(DEPLOYMENT,SERVICE,self.credential,connection=self.transport.connect)

    def reserve(self):return self.client.reserve(OWNER,JOB,'a'*64,2,'auto')

    def test_explicit_new_target_is_required_before_obtaining_credentials(self):
        for target in ['legacy',DEPLOYMENT.replace('z'*20,'kggaqypblwbpttlovtns'),DEPLOYMENT.replace('https:','http:'),
                       DEPLOYMENT+'/other',DEPLOYMENT+'?target=x',DEPLOYMENT.replace('test-account','app'),
                       DEPLOYMENT.replace('test-account','test-cloud'),DEPLOYMENT.replace('.editorlm.com','.evil.invalid')]:
            with self.subTest(target=target),self.assertRaisesRegex(ValueError,'^ocr_billing_configuration_invalid$'):
                Billing(target,SERVICE,self.credential,connection=self.transport.connect)
        self.credential.assert_not_called();self.assertEqual(self.transport.calls,[])

    def test_reserve_transmits_only_bound_metadata_to_one_account_destination(self):
        self.assertEqual(self.reserve(),receipt())
        call=self.transport.calls[0]
        self.assertEqual(call['host'],'test-account.editorlm.com')
        self.assertEqual(call['path'],'/internal/ocr-billing/reserve');self.assertEqual(call['method'],'POST')
        self.assertEqual(json.loads(call['body']),dict(account_id=OWNER,id=JOB,payload_sha256='a'*64,pages=2,locale='auto'))
        self.assertEqual(call['headers']['Authorization'],'Bearer '+'k'*43)
        self.assertEqual(self.transport.closed,1)

    def test_invalid_metadata_is_rejected_without_credential_access_or_network(self):
        for args in [(OWNER,JOB,'a'*64,True,'auto'),(OWNER,JOB,'a'*64,17,'auto'),(OWNER,JOB,'a'*64,1.0,'auto'),
                     (OWNER,JOB,'document contents',2,'auto'),(OWNER,JOB,'a'*64,2,None),('invalid',JOB,'a'*64,2,'auto')]:
            with self.subTest(args=args),self.assertRaises(Fault):self.client.reserve(*args)
        with self.assertRaises(Fault):self.client.dispatch(OWNER,JOB,ATTEMPT,uncertain=None)
        with self.assertRaises(Fault):self.client.release(OWNER,JOB,'not_submitted','b'*64)
        with self.assertRaises(Fault):self.client.capture(OWNER,JOB,2)
        self.credential.assert_not_called();self.assertEqual(self.transport.calls,[])

    def test_bad_credentials_fail_closed_and_never_enter_transport(self):
        self.credential.return_value='private invalid key'
        with self.assertRaisesRegex(Fault,'^azure_ocr_unavailable$'):self.reserve()
        self.assertEqual(self.transport.calls,[])
        self.credential.side_effect=Fault('private-secret-provider-message',403)
        with self.assertRaisesRegex(Fault,'^azure_ocr_unavailable$'):self.reserve()
        self.assertEqual(self.transport.calls,[])

    def test_timeout_after_dispatch_never_retries_or_grants_a_send(self):
        self.transport.error=TimeoutError('private response with token')
        with self.assertRaisesRegex(Fault,'^azure_ocr_unavailable$') as caught:self.client.dispatch(OWNER,JOB,ATTEMPT)
        self.assertEqual(caught.exception.status,503)
        self.assertEqual(len(self.transport.calls),1);self.assertEqual(self.transport.closed,1)

    def test_redirect_or_malformed_success_is_uncertain_without_following_or_private_errors(self):
        for status,body,headers in [(307,b'{"error":"ocr_billing_unavailable"}',{'Content-Type':'application/json','Location':'https://evil.invalid'}),
                                   (200,b'private account diagnostics',{'Content-Type':'text/html'}),
                                   (200,b'x'*(MAX_RESPONSE+1),{'Content-Type':'application/json'}),
                                   (200,b'{"account_id":"x","account_id":"y"}',{'Content-Type':'application/json'})]:
            self.transport.status=status;self.transport.body=body;self.transport.headers=headers
            before=len(self.transport.calls)
            with self.assertRaisesRegex(Fault,'^azure_ocr_unavailable$') as caught:self.reserve()
            self.assertEqual(caught.exception.status,503);self.assertEqual(len(self.transport.calls),before+1)
        self.assertTrue(all(x['host']=='test-account.editorlm.com' for x in self.transport.calls))

    def test_only_exact_known_denials_are_reported_as_definitive(self):
        for status,error,code in [(401,'ocr_authentication_required','azure_ocr_authentication_required'),
                                  (402,'allowance_exhausted','azure_ocr_allowance_required'),
                                  (403,'ocr_consent_required','azure_ocr_consent_required'),
                                  (403,'ocr_request_not_allowed','azure_ocr_request_invalid')]:
            self.transport.status=status;self.transport.value={'error':error}
            with self.assertRaises(Fault) as caught:self.reserve()
            self.assertEqual((caught.exception.code,caught.exception.status),(code,status))
        self.transport.value={'error':'allowance_exhausted','state':'reserved'};self.transport.status=402
        with self.assertRaises(Fault) as caught:self.reserve()
        self.assertEqual(caught.exception.status,503)
        self.transport.status=429;self.transport.value={'error':'ocr_billing_unavailable'};self.transport.headers['Retry-After']='9999999'
        with self.assertRaises(Fault) as caught:self.reserve()
        self.assertEqual((caught.exception.status,caught.exception.retry_after),(429,3600))

    def test_foreign_or_ambiguous_receipts_do_not_authorize_work(self):
        for change in [{'account_id':JOB},{'id':OWNER},{'service_id':OWNER},{'deployment_id':'legacy'},{'schema_version':True}]:
            self.transport.value=envelope()|change
            with self.assertRaises(Fault) as caught:self.reserve()
            self.assertEqual(caught.exception.status,503)
        for change in [{'balance_unit':'tokens'},{'pages':True},{'locale':'en'},{'payload_sha256':'b'*64},
                       {'reserved_credit_units':600000},{'reserved_credit_units':'01'},{'reserved_credit_units':'9223372036854775808'},
                       {'consent_version':f'ocr-policy:{OWNER}:1'},{'error':'allowance_exhausted'}]:
            self.transport.value=envelope(value=receipt()|change)
            with self.assertRaises(Fault):self.reserve()

    def test_recovered_dispatch_is_not_permission_to_resend(self):
        value=receipt()|{'state':'dispatched','dispatch_permitted':False,'attempt_id':ATTEMPT,'attempt_state':'permitted'}
        self.transport.value=envelope('dispatch',value)
        self.assertIs(self.client.dispatch(OWNER,JOB,ATTEMPT)['dispatch_permitted'],False)
        self.transport.value=envelope('dispatch',value|{'dispatch_permitted':True})
        with self.assertRaises(Fault):self.client.dispatch(OWNER,JOB,ATTEMPT,uncertain=True)
        with self.assertRaises(Fault):self.client.dispatch(OWNER,JOB,OWNER)

    def test_definite_rejection_is_tied_to_attempt_and_provider_status(self):
        value=dict(attempt_id=ATTEMPT,rejected=True,provider_status=429,rejection_sha256='b'*64)
        self.transport.value=envelope('reject',value)
        self.assertEqual(self.client.reject(OWNER,JOB,ATTEMPT,429,'b'*64),value)
        with self.assertRaises(Fault):self.client.reject(OWNER,JOB,ATTEMPT,502,'b'*64)
        with self.assertRaises(Fault):self.client.reject(OWNER,JOB,ATTEMPT,429,'c'*64)
        with self.assertRaises(Fault):self.client.reject(OWNER,JOB,OWNER,429,'b'*64)

    def test_delivery_capture_and_release_bind_exact_saved_receipt(self):
        self.transport.value=envelope('delivery',{'recorded':True,'pages':1,'result_sha256':'b'*64})
        self.assertTrue(self.client.delivery(OWNER,JOB,'b'*64,1)['recorded'])
        with self.assertRaises(Fault):self.client.delivery(OWNER,JOB,'b'*64,2)
        settled=receipt()|dict(state='settled',charged_credit_units='300000',measured_pages=1,outcome='delivered',receipt_sha256='b'*64)
        self.transport.value=envelope('capture',settled)
        self.assertEqual(self.client.capture(OWNER,JOB,'b'*64),settled)
        with self.assertRaises(Fault):self.client.capture(OWNER,JOB,'c'*64)
        self.transport.value=envelope('receipt',settled)
        self.assertEqual(self.client.receipt(OWNER,JOB),settled)
        released=receipt()|dict(state='released',charged_credit_units='0',measured_pages=0,outcome='provider_failed',receipt_sha256='c'*64)
        self.transport.value=envelope('release',released)
        self.assertEqual(self.client.release(OWNER,JOB,'provider_failed','c'*64),released)
        with self.assertRaises(Fault):self.client.release(OWNER,JOB,'reconciled_failure','c'*64)

    def test_identity_and_admission_are_verified_separately(self):
        self.transport.value={'account_id':OWNER}
        self.assertEqual(self.client.authenticate('synthetic-user-bearer'),OWNER)
        self.assertEqual(json.loads(self.transport.calls[-1]['body']),{'access_token':'synthetic-user-bearer'})
        value=dict(service_id=SERVICE,deployment_id=DEPLOYMENT,policy_revision=1,resource='ocr-test',region='northeurope',
                   consent_action_id=JOB,consent_source='trial_activation',consent_version=f'ocr-policy:{SERVICE}:1')
        self.transport.value=envelope('admit',value)
        self.assertEqual(self.client.admit(OWNER),value)
        self.transport.value=envelope('upload',value)
        self.assertEqual(self.client.admit(OWNER,JOB),value)
        self.assertEqual(json.loads(self.transport.calls[-1]['body']),{'account_id':OWNER,'id':JOB})
        for source in ('trial_transfer','account_consent'):
            approved=value|{'consent_source':source}
            self.transport.value=envelope('admit',approved)
            self.assertEqual(self.client.admit(OWNER),approved)
            self.transport.value=envelope('upload',approved)
            self.assertEqual(self.client.admit(OWNER,JOB),approved)
        self.transport.value=envelope('admit',value|{'consent_source':'administrator_gift'})
        with self.assertRaises(Fault):self.client.admit(OWNER)
        self.transport.value=envelope('admit',value|{'consent_version':'user-supplied'})
        with self.assertRaises(Fault):self.client.admit(OWNER)


if __name__=='__main__':unittest.main()
