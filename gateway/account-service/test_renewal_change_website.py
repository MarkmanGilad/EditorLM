"""Owner transport and browser boundary tests; every provider response is synthetic."""
from copy import deepcopy
import json
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

import httpx
from fastapi import FastAPI
from fastapi.responses import HTMLResponse
from fastapi.testclient import TestClient

from account_gateway import AccountFault
from browser_sessions import BrowserFault
from renewal_change_gateway import RenewalChangeGateway, snapshot
from renewal_change_routes import PATH, register_renewal_changes
from subscription_upgrade_routes import register_subscription_upgrades
import test_purchase_configuration as configuration_tests
from test_sales_admin import proposal


class RenewalWebsiteTests(unittest.TestCase):
    parse = configuration_tests.PurchaseConfigurationTests.parse

    def setUp(self):
        configuration_tests.PurchaseConfigurationTests.setUp(self)
        self.owner = RenewalChangeGateway(self.purchases)
        self.action, self.price, self.consent = (str(uuid4()) for _ in range(3))
        self.parent=str(uuid4())
        self.item = {'id':self.action,'environment':'sandbox','state':'waiting','price_id':self.price,
            'price_revision':1,'policy_revision':1,'created_at':'2026-10-10T00:00:00Z',
            'expires_at':'2026-10-10T00:10:00Z','effective_at':'2026-11-01T00:00:00Z',
            'offer':proposal(kind='base',billing_cycle='month',credits='100',plan_id=str(uuid4()),plan_revision=1,
                terms_version=self.documents['terms']['version'],privacy_version=self.documents['privacy']['version'])
                | {'credit_units':'100000000','quantity':1,'currency':'USD','tax_mode':'included','definition_sha256':'c'*64},
            'money_quote':None,'quote_sha256':None,'consent_action_id':None,
            'consent_terms':{kind+'_version':self.documents[kind]['version'] for kind in ('terms','privacy')}}
        self.saved,self.lose=None,None
        self.browser=SimpleNamespace(access_token='synthetic-access',user_id=str(uuid4()),csrf='synthetic-csrf',locale='en')

    def rpc(self,request):
        self.assertEqual(request.headers['authorization'],'Bearer synthetic-access')
        name,body=request.url.path.rsplit('/',1)[1],json.loads(request.content)
        self.calls.append((name,body))
        if name=='get_editorlm_purchase_context':
            return httpx.Response(200,json=self.context)
        if name=='get_editorlm_renewal_change':
            self.assertEqual(body,{'p_id':self.action})
        elif name=='get_editorlm_current_renewal_change':
            self.assertEqual(body,{})
        elif name=='prepare_editorlm_renewal_change':
            self.assertEqual(body,{'p_action_id':self.action,'p_price_id':self.price,'p_revision':1})
            self.saved=deepcopy(self.item)
        elif name in ('prepare_editorlm_renewal_replacement','prepare_editorlm_renewal_restore'):
            if body['p_parent']!=self.parent:
                return httpx.Response(400,json={'message':'renewal_change_action_conflict'})
            expected={'p_action_id':self.action,'p_parent':self.parent}
            if name.endswith('_replacement'):expected|={'p_price_id':self.price,'p_revision':1}
            self.assertEqual(body,expected)
            if self.saved is None:self.saved=deepcopy(self.item)
        elif name=='accept_editorlm_renewal_change':
            self.assertEqual(body,{'p_id':self.action,'p_action_id':self.consent,'p_quote_sha256':'a'*64,
                'p_terms_version':self.item['offer']['terms_version'],'p_privacy_version':self.item['offer']['privacy_version']})
            self.saved=self.saved|{'state':'accepted','consent_action_id':self.consent}
        elif name=='cancel_editorlm_renewal_change':
            self.saved=self.saved|{'state':'cancelled'}
        else:
            raise AssertionError(name)
        if self.lose==name:
            self.lose=None
            raise httpx.ReadTimeout('synthetic lost reply',request=request)
        result=self.saved
        if name in ('prepare_editorlm_renewal_replacement','prepare_editorlm_renewal_restore'):
            result={'item':deepcopy(self.saved),'replaces_id':self.parent}|getattr(self,'receipt_override',{})
        return httpx.Response(200,content=json.dumps(result),headers={'content-type':'application/json'})

    def quoted(self):
        self.saved=deepcopy(self.item)|{'state':'quoted','quote_sha256':'a'*64,'money_quote':{
            'currency':'USD','due_now_minor':'0','credit_now_minor':'0',
            'recurring_amount_minor':self.item['offer']['amount_minor'],'existing_credit_applied_minor':'0',
            'next_due_minor':self.item['offer']['amount_minor'],'effective_at':self.item['effective_at'],
            'next_period_end':'2026-12-01T00:00:00Z'}}
        return {'action_id':self.consent,'quote_sha256':'a'*64,
            'terms_version':self.item['offer']['terms_version'],'privacy_version':self.item['offer']['privacy_version']}

    def client(self):
        service=Mock(owner=self.owner,purchases=self.purchases)
        sessions=Mock()
        sessions.read.return_value=self.browser
        sessions.csrf_matches.side_effect=lambda context,value:value==context.csrf
        app=FastAPI()
        for kind in (BrowserFault,AccountFault):
            app.add_exception_handler(kind,lambda request,error:HTMLResponse('denied',status_code=403))
        def page(title,message='',**kwargs):
            return HTMLResponse(title+message+kwargs.get('form',''),status_code=kwargs.get('status',200))
        register_renewal_changes(app,sessions,service,self.config.deployment.web_origin,page)
        upgrades=Mock()
        register_subscription_upgrades(app,sessions,upgrades,self.config.deployment.web_origin,page,renewals=service)
        client=TestClient(app,base_url=self.config.deployment.web_origin,follow_redirects=False)
        self.addCleanup(client.close)
        return client,service,upgrades

    def post(self,client,path,values):
        return client.post(path,data={'csrf':self.browser.csrf}|values,headers={'origin':self.config.deployment.web_origin})

    def test_prepare_and_consent_lost_replies_recover_with_closed_checkout(self):
        self.lose='prepare_editorlm_renewal_change'
        with self.assertRaises(AccountFault):self.owner.prepare('synthetic-access',self.action,self.price,1)
        self.context['checkout_enabled']=False
        self.assertEqual(self.owner.prepare('synthetic-access',self.action,self.price,1),self.item)
        with self.assertRaisesRegex(AccountFault,'renewal_change_action_conflict'):
            self.owner.prepare('synthetic-access',self.action,str(uuid4()),1)
        self.context['checkout_enabled']=True
        consent=self.quoted(); self.lose='accept_editorlm_renewal_change'
        with self.assertRaises(AccountFault):self.owner.accept('synthetic-access',self.action,consent)
        self.context['checkout_enabled']=False
        self.assertEqual(self.owner.accept('synthetic-access',self.action,consent)['state'],'accepted')
        for change in ({'action_id':str(uuid4())},{'quote_sha256':'b'*64},{'terms_version':'changed'}):
            with self.assertRaisesRegex(AccountFault,'renewal_change_consent_conflict'):
                self.owner.accept('synthetic-access',self.action,consent|change)
        for name in ('prepare_editorlm_renewal_change','accept_editorlm_renewal_change'):
            self.assertEqual(sum(call==name for call,_ in self.calls),1)

    def test_snapshot_rejects_leaks_inconsistent_money_and_missing_consent(self):
        self.quoted()
        self.assertEqual(snapshot(self.saved,'sandbox'),self.saved)
        for change in ({'environment':'live'},{'state':'accepted'},{'subscription_id':'private'},
                {'money_quote':self.saved['money_quote']|{'next_due_minor':'1'}},
                {'money_quote':self.saved['money_quote']|{'due_now_minor':'1'}},
                {'offer':self.saved['offer']|{'provider_price_id':'private'}}):
            with self.assertRaisesRegex(AccountFault,'account_response_invalid'):snapshot(self.saved|change,'sandbox')

    def test_new_consent_requires_current_documents_and_checkout(self):
        consent=self.quoted(); self.context['checkout_enabled']=False
        with self.assertRaisesRegex(AccountFault,'purchase_checkout_closed'):
            self.owner.accept('synthetic-access',self.action,consent)
        self.context['checkout_enabled']=True
        self.saved['consent_terms']['terms_version']='old-terms'
        with self.assertRaisesRegex(AccountFault,'purchase_terms_changed'):
            self.owner.accept('synthetic-access',self.action,consent|{'terms_version':'old-terms'})
        self.assertNotIn('accept_editorlm_renewal_change',[name for name,_ in self.calls])

    def test_get_displays_terms_without_provider_calls_and_recovers_current_request(self):
        self.quoted(); client,service,_=self.client()
        response=client.get(PATH+'/'+self.action)
        self.assertEqual(response.status_code,200)
        for text in ('2026-11-01','Expected next payment','Confirm change for next renewal','100 credits'):
            self.assertIn(text,response.text)
        self.assertEqual(client.get(PATH).headers['location'],PATH+'/'+self.action)
        service.prepare.assert_not_called(); service.preview.assert_not_called(); service.confirm.assert_not_called()
        self.assertEqual(client.get(PATH+'/'+self.action+'?confirm=yes').status_code,403)
        self.saved=self.saved|{'state':'scheduled','consent_action_id':self.consent}
        response=client.get(PATH+'/'+self.action)
        self.assertIn('next payment is not yet confirmed',response.text)
        self.assertNotIn('/confirm',response.text); self.assertNotIn('/cancel',response.text)

    def test_form_security_rejects_origin_csrf_extra_fields_and_non_consent(self):
        consent=self.quoted(); client,service,_=self.client()
        path=PATH+'/'+self.action+'/confirm'
        valid=consent|{'consent':'yes'}
        for change in ({'csrf':'wrong'},{'consent':'no'},{'environment':'live'}):
            self.assertEqual(self.post(client,path,valid|change).status_code,403)
        self.assertEqual(client.post(path,data=valid|{'csrf':self.browser.csrf},headers={'origin':'https://wrong.invalid'}).status_code,403)
        service.confirm.assert_not_called()
        service.confirm.return_value=self.saved
        self.assertEqual(self.post(client,path,valid).status_code,303)
        service.confirm.assert_called_once_with(self.browser,self.action,consent)

    def test_subscription_ended_is_read_only_with_or_without_a_quote(self):
        self.quoted()
        self.saved|={'state':'subscription_ended'}
        client,service,_=self.client()
        for quoted in (True,False):
            if not quoted:self.saved|={'money_quote':None,'quote_sha256':None,'consent_action_id':None}
            response=client.get(PATH+'/'+self.action)
            self.assertEqual(response.status_code,200,response.text)
            self.assertIn('The subscription ended.',response.text)
            self.assertNotIn('<form',response.text)
        service.confirm.assert_not_called()

    def test_automatic_downgrade_and_lost_reply_reuse_same_operation(self):
        client,service,upgrades=self.client()
        upgrades.prepare.side_effect=AccountFault('upgrade_requires_non_decreasing_price')
        def prepare(context,operation,price,revision):
            self.owner.prepare(context.access_token,operation,price,revision)
            self.quoted()
            raise AccountFault('account_service_unavailable')
        service.prepare.side_effect=prepare
        values={'operation_id':self.action,'price_id':self.price,'price_revision':'1'}
        response=self.post(client,'/account/upgrades/prepare',values)
        self.assertEqual(response.status_code,409)
        self.assertIn(PATH+'/prepare',response.text); self.assertIn(PATH+'/'+self.action,response.text)
        service.prepare.side_effect=None; service.prepare.return_value=self.saved
        response=self.post(client,'/account/upgrades/prepare',values)
        self.assertEqual(response.headers['location'],PATH+'/'+self.action)
        upgrades.prepare.assert_called_once()
        self.assertEqual(service.prepare.call_count,2)
        self.assertEqual(sum(name=='prepare_editorlm_renewal_change' for name,_ in self.calls),1)
        service.confirm.assert_not_called()

    def test_unrelated_upgrade_failure_does_not_prepare_deferred_change(self):
        client,service,upgrades=self.client()
        upgrades.prepare.side_effect=AccountFault('upgrade_subscription_changed')
        response=self.post(client,'/account/upgrades/prepare',{'operation_id':self.action,'price_id':self.price,'price_revision':'1'})
        self.assertEqual(response.status_code,409); service.prepare.assert_not_called()


    def test_replacement_recovery_remains_bound_to_parent_when_checkout_closes(self):
        for method,rpc in ((lambda:self.owner.replace('synthetic-access',self.action,self.parent,self.price,1),
                'prepare_editorlm_renewal_replacement'),
                (lambda:self.owner.restore('synthetic-access',self.action,self.parent),'prepare_editorlm_renewal_restore')):
            with self.subTest(rpc=rpc):
                self.saved=None; self.context['checkout_enabled']=True; self.lose=rpc
                with self.assertRaises(AccountFault):method()
                self.context['checkout_enabled']=False
                self.assertEqual(method(),self.item)
                with self.assertRaisesRegex(AccountFault,'renewal_change_action_conflict'):
                    self.owner.restore('synthetic-access',self.action,str(uuid4()))

    def test_replacement_receipt_rejects_foreign_parent_changed_item_and_extra_data(self):
        for override in ({'replaces_id':str(uuid4())},{'private':'unexpected'},
                {'item':self.item|{'id':str(uuid4())}},{'item':self.item|{'price_id':str(uuid4())}}):
            with self.subTest(override=override):
                self.receipt_override=override
                with self.assertRaisesRegex(AccountFault,'account_response_invalid'):
                    self.owner.replace('synthetic-access',self.action,self.parent,self.price,1)

    def test_current_legal_consent_is_separate_from_historical_commercial_definition(self):
        consent=self.quoted()
        self.saved['offer']['terms_version']='historical-commercial-terms'
        original_hash=self.saved['offer']['definition_sha256']
        client,service,_=self.client()
        response=client.get(PATH+'/'+self.action)
        self.assertEqual(response.status_code,200)
        self.assertIn('Confirm change for next renewal',response.text)
        self.assertNotIn('historical-commercial-terms',response.text)
        accepted=self.owner.accept('synthetic-access',self.action,consent)
        self.assertEqual(accepted['state'],'accepted')
        self.assertEqual(accepted['offer']['definition_sha256'],original_hash)
        self.assertEqual(accepted['offer']['terms_version'],'historical-commercial-terms')
        service.confirm.assert_not_called()

    def test_replacement_browser_forms_only_prepare_and_keep_same_retry_identity(self):
        self.quoted(); self.saved|={'state':'scheduled','consent_action_id':self.consent}
        client,service,_=self.client()
        service.restore.return_value=self.item
        service.replace.return_value=self.item
        response=client.get(PATH+'/'+self.action)
        self.assertIn(PATH+'/'+self.action+'/restore',response.text)
        self.assertIn(PATH+'/'+self.action+'/replacement',response.text)
        restore=PATH+'/'+self.parent+'/restore'
        replace=PATH+'/'+self.parent+'/replace'
        values={'operation_id':self.action,'price_id':self.price,'price_revision':'1'}
        self.assertEqual(self.post(client,restore,{'operation_id':self.action}).status_code,303)
        service.restore.assert_called_once_with(self.browser,self.action,self.parent)
        self.assertEqual(self.post(client,replace,values).status_code,303)
        service.replace.assert_called_once_with(self.browser,self.action,self.parent,self.price,1)
        service.confirm.assert_not_called()
        service.restore.reset_mock(); service.replace.reset_mock()
        for path,data in ((restore,{'operation_id':self.action}), (replace,values)):
            self.assertEqual(self.post(client,path,data|{'consent':'yes'}).status_code,403)
            self.assertEqual(client.post(path,data=data|{'csrf':'wrong'},headers={'origin':self.config.deployment.web_origin}).status_code,403)
            self.assertEqual(client.post(path,data=data|{'csrf':self.browser.csrf},headers={'origin':'https://foreign.invalid'}).status_code,403)
        service.restore.assert_not_called(); service.replace.assert_not_called()
        service.restore.side_effect=AccountFault('account_service_unavailable')
        failed=self.post(client,restore,{'operation_id':self.action})
        self.assertEqual(failed.status_code,503)
        self.assertIn('value="'+self.action+'"',failed.text)
        self.assertIn('action="'+restore+'"',failed.text)
        self.saved['state']='superseded'
        response=client.get(PATH+'/'+self.action)
        self.assertEqual(response.status_code,200)
        self.assertIn('later confirmed change',response.text)
        self.assertNotIn('<form',response.text)

if __name__=='__main__':unittest.main()
