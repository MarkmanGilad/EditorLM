from copy import deepcopy
import json
import os
import re
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from account_gateway import AccountFault
from browser_sessions import BrowserFault
from ocr_consent_routes import register_ocr_consent_routes
from test_account_deployment import TARGET, USER
from web_app import page

SERVICE = 'c1000000-0000-4000-8000-000000000001'


class ConsentRoutesTests(unittest.TestCase):
    def setUp(self):
        self.context = SimpleNamespace(user_id=USER, access_token='private-token', csrf='private-csrf', email='synthetic@example.invalid', locale='he')
        self.legal = {kind:dict(version=f'cloud-trial-{kind}-2026-10-12-v1',
            url=TARGET.web_origin+f'/legal/cloud-trial-{kind}-2026-10-12-v1', balance_unit='microcredits') for kind in ('terms','privacy')}
        self.value = dict(schema_version=1, service_id=SERVICE, deployment_id=f'{TARGET.name}:{TARGET.project_ref}:{TARGET.web_origin}',
            policy_revision=1, region='northeurope', terms_version=self.legal['terms']['version'], privacy_version=self.legal['privacy']['version'], accepted=False)
        self.calls = []; self.lost = False
        self.gateway = SimpleNamespace(ledger_unit='microcredits',deployment=TARGET,_rpc=self.rpc)
        self.billing = SimpleNamespace(gateway=self.gateway, services=SimpleNamespace(deployment_id=self.value['deployment_id'],credentials=(('hash',SERVICE),)))
        self.sessions = SimpleNamespace(read=Mock(return_value=self.context),csrf_matches=lambda context,value:value==context.csrf)
        self.client = self.build(self.billing)

    def build(self, billing):
        app = FastAPI()
        @app.exception_handler(BrowserFault)
        async def rejected(request,error): return JSONResponse({'error':'request_not_allowed'},403)
        register_ocr_consent_routes(app,self.sessions,self.gateway,TARGET.web_origin,page,billing,self.legal)
        return self.enterContext(TestClient(app,base_url=TARGET.web_origin,follow_redirects=False))

    def rpc(self,name,token,body):
        self.assertEqual(token,self.context.access_token)
        self.calls.append((name,deepcopy(body)))
        if name=='accept_editorlm_ocr_consent':
            if self.lost: raise AccountFault('private database diagnostic')
            self.value['accepted']=True
        return deepcopy(self.value)

    def fields(self):
        response = self.client.get('/account/ocr-consent')
        self.assertEqual(response.status_code,200)
        self.assertNotIn('checked',response.text)
        return dict(re.findall(r'<input type="hidden" name="([^"]+)" value="([^"]+)">',response.text))|{'consent':'yes'}

    def post(self, fields):
        return self.client.post('/account/ocr-consent',data=fields,headers={'Origin':TARGET.web_origin})

    def test_ocr_policy_documents_can_differ_from_desktop_signup(self):
        versions = {kind: doc['version'] for kind, doc in self.legal.items()}
        self.legal = {kind: dict(version=f'desktop-trial-{kind}-2026-12-04-v1', balance_unit='microcredits',
                                 url=TARGET.web_origin+f'/legal/desktop-trial-{kind}-2026-12-04-v1') for kind in versions}
        with patch.dict(os.environ, {'EDITORLM_OCR_LEGAL_VERSIONS': json.dumps(versions)}):
            client = self.build(self.billing)
            result = client.get('/account/ocr-consent')
            self.assertEqual(result.status_code, 200)
            self.assertIn('/legal/' + versions['terms'], result.text)
            self.assertNotIn('desktop-trial-terms', result.text)
            self.assertFalse(any(name.startswith('accept_') for name, _ in self.calls))
            self.value['privacy_version'] = self.legal['privacy']['version']
            blocked = client.get('/account/ocr-consent')
            self.assertEqual(blocked.status_code, 503)
            self.assertNotIn('<input type="checkbox"', blocked.text)

    def test_get_is_read_only_and_reviewed_explicit_post_saves_current_owner(self):
        fields=self.fields()
        self.assertEqual(len(self.calls),1)
        self.assertEqual(self.calls[0][0],'get_editorlm_ocr_consent')
        result=self.post(fields)
        self.assertEqual(result.status_code,303)
        self.assertEqual(self.calls[-1][1]['p_action'],fields['action_id'])
        self.assertNotIn('account_id',self.calls[-1][1])
        result=self.client.get(result.headers['location'])
        self.assertIn('האישור לעיבוד OCR רשום',result.text)
        self.assertNotIn('private-token',result.text)
        self.assertNotIn('type="checkbox"',result.text)

    def test_origin_csrf_duplicate_and_missing_consent_cannot_record(self):
        fields=self.fields()
        for change in ({'csrf':'wrong'},{'consent':'no'},{'account_id':USER},{'action_id':'bad'}):
            self.assertEqual(self.post(fields|change).status_code,403)
        self.assertEqual(self.client.post('/account/ocr-consent',data=fields).status_code,403)
        self.assertEqual(self.client.post('/account/ocr-consent',content='csrf=x&csrf=y',headers={
            'Origin':TARGET.web_origin,'Content-Type':'application/x-www-form-urlencoded'}).status_code,403)
        self.assertFalse(any(name.startswith('accept_') for name,_ in self.calls))

    def test_policy_change_requires_review_again_without_silent_accept(self):
        fields=self.fields();self.value['policy_revision']=2
        self.assertEqual(self.post(fields).status_code,409)
        self.assertFalse(any(name.startswith('accept_') for name,_ in self.calls))

    def test_uncertain_submission_retains_same_action_and_never_claims_success(self):
        fields=self.fields();self.lost=True
        response=self.post(fields)
        self.assertEqual(response.status_code,503)
        self.assertIn(fields['action_id'],response.text)
        self.assertNotIn('private database diagnostic',response.text)
        self.assertNotIn('האישור לעיבוד OCR רשום',response.text)
        self.lost=False;self.assertEqual(self.post(fields).status_code,303)
        accepts=[body for name,body in self.calls if name.startswith('accept_')]
        self.assertEqual(accepts[0],accepts[1])

    def test_absent_old_or_mismatched_service_never_exposes_acceptance(self):
        self.assertEqual(self.build(None).get('/account/ocr-consent').status_code,404)
        self.billing.services.deployment_id='legacy'
        self.assertEqual(self.build(self.billing).get('/account/ocr-consent').status_code,503)
        self.assertFalse(any(name.startswith('accept_') for name,_ in self.calls))
        self.value['service_id']=USER
        self.assertEqual(self.client.get('/account/ocr-consent').status_code,503)


if __name__=='__main__':unittest.main()
