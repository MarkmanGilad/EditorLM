import os
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from account_gateway import AccountFault
from account_deployment import AccountDeployment
from cloud_availability import work_choices
from desktop_policy import public_trial_origin
from landing_routes import register_landing_routes
from legal_documents import public_document_ready
from legal_routes import register_legal_routes, SANDBOX_LEGAL_FILES
from website_signin import WebsiteSignIn
from contextlib import contextmanager


class UnifiedTrialTests(unittest.TestCase):
    def test_sandbox_origin_is_explicit_and_bound_not_a_global_origin_bypass(self):
        target=AccountDeployment('credits-new-azure','abcdefghijklmnopqrst','https://test-account.editorlm.com','microcredits')
        with patch.dict(os.environ,{'EDITORLM_PUBLIC_TRIAL':'true','EDITORLM_PUBLIC_TRIAL_SANDBOX':'true'}):
            self.assertTrue(public_trial_origin(target.web_origin,target))
            self.assertFalse(public_trial_origin(target.web_origin,None))
            self.assertFalse(public_trial_origin('https://other.editorlm.com',target))
        with patch.dict(os.environ,{'EDITORLM_PUBLIC_TRIAL':'true','EDITORLM_PUBLIC_TRIAL_SANDBOX':'false'}):
            self.assertFalse(public_trial_origin(target.web_origin,target))

    def test_work_choices_share_an_account_and_hide_cloud_on_closed_or_unknown_policy(self):
        context=SimpleNamespace(locale='he',access_token='synthetic')
        for state in (True,False,'false',None):
            gateway=SimpleNamespace(_rpc=lambda *args:{'enabled':state,'revision':1,'effective_at':'2026-11-27T00:00:00Z'})
            page=work_choices(gateway,context)
            self.assertIn('href="/download"',page)
            self.assertEqual('href="/cloud"' in page,state is True)

    def test_public_landing_does_not_route_a_sandbox_user_to_old_production(self):
        with patch.dict(os.environ,{'EDITORLM_PUBLIC_TRIAL':'true'}):
            for opened in (True,False):
                app=FastAPI()
                register_landing_routes(app,'https://test-account.editorlm.com',cloud_available=lambda:opened)
                with TestClient(app) as client:
                    page=client.get('/').text
                    self.assertNotIn('https://app.editorlm.com/cloud',page)
                    self.assertEqual('href="https://test-account.editorlm.com/cloud"' in page,opened)
                    self.assertIn('Start free trial',page)

    def test_unified_terms_cannot_be_replaced_by_desktop_only_or_candidate_terms(self):
        def document(version):return dict(version=version,url='https://editorlm.com/legal/'+version,balance_unit='microcredits')
        self.assertTrue(public_document_ready(document('public-trial-terms-v1'),'terms'))
        self.assertFalse(public_document_ready(document('desktop-trial-terms-v1'),'terms'))
        self.assertFalse(public_document_ready(document('public-trial-terms-candidate-v1'),'terms'))

    def test_sandbox_legal_is_not_available_or_accepted_in_production(self):
        for enabled in ('false','true'):
            with patch.dict(os.environ, {'EDITORLM_PUBLIC_TRIAL_SANDBOX':enabled}):
                app=FastAPI(); register_legal_routes(app)
                with TestClient(app) as client:
                    for name in SANDBOX_LEGAL_FILES:
                        self.assertEqual(client.get('/legal/'+name).status_code,200 if enabled=='true' else 404)
                document=dict(version='public-trial-terms-sandbox-2026-11-27-v1',
                    url='https://test-account.editorlm.com/legal/public-trial-terms-sandbox-2026-11-27-v1',balance_unit='microcredits')
                self.assertEqual(public_document_ready(document,'terms'),enabled=='true')

    def test_sandbox_registration_is_limited_to_authorized_emails_without_blocking_existing_signin(self):
        value=dict(web_trial_mode=True,registration_open=True,send_allowed=True,create_user=True)
        @contextmanager
        def transaction():
            yield SimpleNamespace(connection=SimpleNamespace(execute=lambda *args:SimpleNamespace(fetchone=lambda:[dict(value)])))
        flow=WebsiteSignIn(SimpleNamespace(transaction=transaction,ledger_unit='microcredits'),None,None,None,b'x'*32)
        with patch.dict(os.environ,{'EDITORLM_PUBLIC_TRIAL':'true','EDITORLM_PUBLIC_TRIAL_SANDBOX':'true',
                'EDITORLM_PUBLIC_TRIAL_TEST_EMAILS':'markman.gilad@gmail.com,markman@mt-law.co.il'}):
            self.assertTrue(flow.policy('markman.gilad@gmail.com')['create_user'])
            self.assertFalse(flow.policy('unrelated@example.invalid')['send_allowed'])
            value['create_user']=False
            self.assertTrue(flow.policy('existing@example.invalid')['send_allowed'])


if __name__=='__main__':unittest.main()
