from copy import deepcopy
import json
from types import SimpleNamespace
import unittest
from unittest.mock import Mock
from uuid import uuid4

import httpx
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from browser_sessions import BrowserFault
from ocr_admin_routes import register_ocr_admin_routes
from ocr_operator_client import OcrOperatorClient, OcrOperatorFault
from test_account_deployment import TARGET
import test_ocr_admin_views as views
from web_app import page


class OcrAdminRoutesTests(unittest.TestCase):
    def setUp(self):
        fixture = views.OcrAdminViewTests(); fixture.setUp()
        self.context = fixture.context; self.context.csrf = 'synthetic-csrf'
        self.preview, self.job = fixture.preview, fixture.status
        self.preview['expires'] = 9999999999
        self.calls = []; self.unknown = False; self.foreign = False
        self.operator = OcrOperatorClient(TARGET,'https://test-ocr.editorlm.com',str(uuid4()),
            transport=httpx.MockTransport(self.remote))
        self.addCleanup(self.operator.close)
        sessions = SimpleNamespace(read=lambda cookie:self.context,
            csrf_matches=lambda context,csrf:csrf==context.csrf)
        self.gateway = SimpleNamespace(ledger_unit='microcredits',admin_context=Mock(return_value=False))
        app = FastAPI()
        @app.exception_handler(BrowserFault)
        async def reject(request,error): return JSONResponse({'error':'request_not_allowed'},403)
        register_ocr_admin_routes(app,sessions,self.gateway,TARGET.web_origin,page,self.operator)
        self.client = self.enterContext(TestClient(app,base_url=TARGET.web_origin,follow_redirects=False))

    def remote(self,request):
        self.assertEqual(request.url.host,'test-ocr.editorlm.com')
        self.assertEqual(request.headers['authorization'],'Bearer '+self.context.access_token)
        self.assertNotIn('cookie',request.headers); self.assertNotIn('origin',request.headers)
        action = request.url.path.rsplit('/',1)[1]; payload = json.loads(request.content)
        self.calls.append((action,payload))
        if self.unknown and action=='apply': raise httpx.ReadTimeout('secret provider message')
        result = deepcopy(self.job if action=='lookup' else self.preview)
        if action=='apply':
            result = dict(receipt_id=self.preview['id'],job_id=self.job['id'],status='failed')
            self.preview.update(state='applied',result=result)
        return httpx.Response(200,json=dict(schema_version=1,service_id=self.operator.service_id,
            deployment_id=self.operator.deployment_id,operator_id=str(uuid4()) if self.foreign else self.context.user_id,
            action=action,result=result))

    def post(self,action,fields,**kw):
        return self.client.post('/admin/ocr/'+action,data={'csrf':self.context.csrf}|fields,
            headers={'Origin':TARGET.web_origin},**kw)

    def test_lookup_preview_confirmation_and_receipt_use_existing_mfa_and_do_not_render_tokens(self):
        self.assertEqual(self.client.get('/admin/ocr').status_code,200)
        response = self.post('lookup',{'job_id':self.job['id']})
        self.assertEqual(response.status_code,200); self.assertIn(self.job['sha'],response.text)
        self.assertNotIn(self.context.access_token,response.text)
        response = self.post('preview',dict(job_id=self.job['id'],decision='not_accepted',provider_id='',
            evidence_sha256='c'*64,evidence_verified='yes'))
        self.assertEqual(response.status_code,200); self.assertIn(self.preview['digest'],response.text)
        response = self.post('apply',dict(preview_id=self.preview['id'],confirmed_digest=self.preview['digest'],confirmed='yes'))
        self.assertEqual(response.status_code,200); self.assertIn('recorded and completed',response.text)
        self.assertEqual([action for action,_ in self.calls],['lookup','preview','receipt','apply','receipt'])

    def test_mfa_csrf_origin_duplicate_and_unapproved_payload_prevent_credential_forwarding(self):
        self.gateway.admin_context.return_value = True
        self.assertEqual(self.post('lookup',{'job_id':self.job['id']}).headers['location'],'/admin/mfa')
        self.gateway.admin_context.return_value = False
        for fields in ({'job_id':self.job['id'],'csrf':'bad'}, {'job_id':self.job['id'],'document':'private'}):
            self.assertEqual(self.post('lookup',fields).status_code,403)
        self.assertEqual(self.client.post('/admin/ocr/lookup',data={'csrf':self.context.csrf,'job_id':self.job['id']}).status_code,403)
        self.assertEqual(self.calls,[])

    def test_lost_confirmation_preserves_same_preview_for_recovery_without_new_attempt(self):
        self.unknown = True
        response = self.post('apply',dict(preview_id=self.preview['id'],confirmed_digest=self.preview['digest'],confirmed='yes'))
        self.assertEqual(response.status_code,503)
        self.assertIn(self.preview['id'],response.text); self.assertIn(self.preview['digest'],response.text)
        self.assertNotIn('secret provider message',response.text)
        self.assertEqual([action for action,_ in self.calls],['receipt','apply'])

    def test_foreign_reply_cannot_be_shown_or_accepted(self):
        self.foreign = True
        response = self.post('lookup',{'job_id':self.job['id']})
        self.assertEqual(response.status_code,503); self.assertNotIn(self.job['id'],response.text)
        for origin in ('https://ocr.editorlm.com','https://cloud.editorlm.com',TARGET.web_origin,'http://localhost','https://outside.invalid'):
            with self.subTest(origin=origin),self.assertRaises(ValueError):
                OcrOperatorClient(TARGET,origin,str(uuid4()))


if __name__=='__main__': unittest.main()
