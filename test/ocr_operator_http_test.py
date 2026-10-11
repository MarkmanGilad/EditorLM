"""In-process WSGI metadata tests. No HTTP sockets or user credentials."""
import io
import json
import unittest
from unittest.mock import patch

import ocr_operator_actions_test as fixtures
from operator_http import OperatorApplication
from app import Application
from service import Fault


class OperatorHttpTests(unittest.TestCase):
    setUp=fixtures.OperatorActionTests.setUp

    def request(self,action,payload,*,raw=None,application=None,**updates):
        data=json.dumps(payload).encode() if raw is None else raw
        env={'PATH_INFO':'/internal/ocr-operator/'+action,'REQUEST_METHOD':'POST','QUERY_STRING':'',
             'HTTP_AUTHORIZATION':'Bearer synthetic-operator','CONTENT_TYPE':'application/json',
             'CONTENT_LENGTH':str(len(data)),'wsgi.input':io.BytesIO(data)} | updates
        headers=[]
        body=b''.join((application or OperatorApplication(self.actions))(env,lambda status,items:headers.append((status,dict(items)))))
        return int(headers[0][0].split()[0]),json.loads(body),headers[0][1]

    def test_lookup_returns_only_bound_metadata_after_current_mfa(self):
        status,value,headers=self.request('lookup',{'job_id':self.job})
        self.assertEqual(status,200)
        self.assertEqual(set(value),{'schema_version','service_id','deployment_id','operator_id','action','result'})
        self.assertEqual(value['operator_id'],self.actor)
        self.assertEqual(value['service_id'],self.policy.service_id)
        self.assertEqual(value['deployment_id'],self.policy.deployment_id)
        self.assertEqual(value['result']['id'],self.job)
        self.assertEqual(value['result']['state'],'submission_unknown')
        self.assertEqual(set(value['result']),{'id','owner','state','attempt_id','sha','pages','provider_id'})
        self.assertEqual(headers['Cache-Control'],'no-store')
        self.assertNotIn('synthetic-operator',json.dumps(value))

    def test_preview_receipt_and_apply_use_the_same_immutable_confirmation(self):
        proposal=dict(job_id=self.job,decision='not_accepted',provider_id=None,evidence_sha256='a'*64,evidence_verified=True)
        status,value,_=self.request('preview',proposal)
        self.assertEqual(status,200);preview=value['result']
        status,value,_=self.request('receipt',{'preview_id':preview['id']})
        self.assertEqual(status,200);self.assertEqual(value['result']['state'],'preview')
        status,result,_=self.request('apply',{'preview_id':preview['id'],'confirmed_digest':preview['digest']})
        self.assertEqual(status,200);self.assertEqual(result['result']['status'],'failed')
        self.assertEqual(self.request('receipt',{'preview_id':preview['id']})[1]['result']['state'],'applied')
        self.assertEqual(self.provider.calls,1)
        self.policy.authenticate_operator.return_value=self.owner if hasattr(self,'owner') else self.policy.owner
        self.assertEqual(self.request('receipt',{'preview_id':preview['id']})[0],409)

    def test_denied_mfa_precedes_body_read_and_unknown_job_lookup(self):
        class Unreadable:
            def read(self,*_):raise AssertionError('body read before MFA')
        self.policy.authenticate_operator.side_effect=Fault('azure_ocr_operator_required',403)
        status,value,_=self.request('lookup',{'job_id':self.job},**{'wsgi.input':Unreadable()})
        self.assertEqual(status,403);self.assertEqual(value,{'code':'azure_ocr_operator_required'})

    def test_browser_credentials_origins_queries_and_transfer_encoding_are_rejected(self):
        for extra in ({'HTTP_ORIGIN':'https://site.invalid'},{'HTTP_ORIGIN':''},{'HTTP_COOKIE':''},
                      {'QUERY_STRING':'target=other'},{'HTTP_TRANSFER_ENCODING':'chunked'}):
            with self.subTest(extra=extra):self.assertEqual(self.request('lookup',{'job_id':self.job},**extra)[0],403)
        self.policy.authenticate_operator.assert_not_called()
        for auth in ('','Bearer one, Bearer two','Bearer token\nprivate'):
            self.assertEqual(self.request('lookup',{'job_id':self.job},HTTP_AUTHORIZATION=auth)[0],401)

    def test_metadata_fields_size_and_duplicate_json_keys_are_bounded(self):
        self.assertEqual(self.request('lookup',{'job_id':self.job,'source':'private document'})[0],409)
        duplicate=('{"job_id":"'+self.job+'","job_id":"'+self.job+'"}').encode()
        self.assertEqual(self.request('lookup',{},raw=duplicate)[0],409)
        self.assertEqual(self.request('lookup',{},CONTENT_LENGTH='4097')[0],413)
        self.assertEqual(self.request('lookup',{},CONTENT_TYPE='application/pdf')[0],400)
        self.assertEqual(self.request('lookup',{},REQUEST_METHOD='GET')[0],404)
        self.assertEqual(self.request('delete',{'job_id':self.job})[0],404)

    def test_unexpected_errors_never_expose_provider_or_token_diagnostics(self):
        with patch.object(self.actions,'lookup',side_effect=RuntimeError('private token and document')):
            status,value,_=self.request('lookup',{'job_id':self.job})
        self.assertEqual(status,503);self.assertEqual(value,{'code':'azure_ocr_unavailable'})

    def test_optional_operator_surface_is_disabled_without_explicit_configuration(self):
        disabled=Application(self.path,self.provider,self.policy)
        self.assertEqual(self.request('lookup',{'job_id':self.job},application=disabled)[0],404)
        enabled=Application(self.path,self.provider,self.policy,operator_confirmation_seconds=60)
        self.assertEqual(self.request('lookup',{'job_id':self.job},application=enabled)[0],200)
        with self.assertRaises(ValueError):Application(self.path,self.provider,self.policy,operator_confirmation_seconds=0)


if __name__=='__main__':unittest.main()
