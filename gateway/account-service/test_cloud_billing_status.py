from types import SimpleNamespace
from unittest.mock import Mock,patch
import unittest

import httpx
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from account_gateway import AccountFault
from browser_sessions import BrowserFault
from cloud_billing_status import checked_status,read_status,request_stop,checked_stop
from cloud_billing_routes import register_billing_status_route
from test_machine_billing import TARGET,USER
from web_app import page


def status():
    return dict(schemaVersion=1,userId=USER,observedAtUs='1000000',power='running',operation='none',
        funding='funded',fundingReason=None,hourlyCreditUnits='40000001',rateRevision=2,
        rateAppliesUntilUs='3601000000',chargeMode='reserved',stopBlocker='unknown',workloadObservedAtUs=None)


class BillingStatusClientTests(unittest.TestCase):
    def test_stop_sends_only_owner_bearer_and_never_retries_an_unknown_result(self):
        calls=[]
        def handle(request):
            calls.append(request)
            self.assertEqual(request.url.path,'/api/editorlm/workspace/owner-stop')
            self.assertEqual(request.method,'POST');self.assertEqual(request.content,b'{}')
            self.assertEqual(request.headers['Authorization'],'Bearer private-token')
            return httpx.Response(200,json=dict(schemaVersion=1,userId=USER,action='accepted'))
        self.assertEqual(request_stop('private-token',USER,deployment=TARGET,transport=httpx.MockTransport(handle)),'accepted')
        self.assertEqual(len(calls),1)
        for change in ({'userId':'22222222-2222-4222-8222-222222222222'},{'action':'stopped'},{'schemaVersion':True},{'extra':True}):
            with self.assertRaises(AccountFault):checked_stop(dict(schemaVersion=1,userId=USER,action='accepted')|change,USER)
        calls.clear()
        def unavailable(request):calls.append(request);return httpx.Response(503)
        with self.assertRaises(AccountFault):request_stop('private-token',USER,deployment=TARGET,transport=httpx.MockTransport(unavailable))
        self.assertEqual(len(calls),1)

    def test_workload_detail_requires_fresh_evidence_and_no_conflicting_operation(self):
        for blocker in ('editor','background','none'):
            value=status()|dict(stopBlocker=blocker,workloadObservedAtUs='1000000')
            self.assertEqual(checked_status(value,USER),value)
            for change in ({'workloadObservedAtUs':None},{'workloadObservedAtUs':'1000001'},
                    {'observedAtUs':'91000001'},{'operation':'stopping'}):
                with self.subTest(blocker=blocker,change=change),self.assertRaises(AccountFault):checked_status(value|change,USER)
        with self.assertRaises(AccountFault):checked_status(status()|{'workloadObservedAtUs':'1000000'},USER)

    def test_owner_exact_values_and_correlated_fields_reject_false_running_or_free_time(self):
        self.assertEqual(checked_status(status(),USER),status())
        for change in ({'userId':'other'},{'power':[]},{'schemaVersion':True},{'secret':'private'},
                {'power':'deallocated'},{'power':'unknown'},{'chargeMode':'operator-covered'},
                {'rateRevision':True},{'rateAppliesUntilUs':'1000000'},{'hourlyCreditUnits':'0'},
                {'hourlyCreditUnits':40},{'observedAtUs':'9223372036854775807'},{'fundingReason':'funding_denied'},
                {'stopBlocker':'not-running'},{'funding':'grace'},{'funding':'draining'},
                {'chargeMode':'operator-covered','hourlyCreditUnits':None,'rateRevision':None,'rateAppliesUntilUs':None}):
            with self.subTest(change=change),self.assertRaises(AccountFault):checked_status(status()|change,USER)

    def test_fixed_controller_read_rejects_redirect_oversize_duplicate_and_foreign_owner(self):
        requests=[]
        def handle(request):
            requests.append(request)
            self.assertEqual(request.method,'POST');self.assertEqual(request.content,b'{}')
            self.assertEqual(request.url.path,'/api/editorlm/workspace/billing-status')
            self.assertEqual(request.headers['authorization'],'Bearer private-token')
            return httpx.Response(200,json=status())
        self.assertEqual(read_status('private-token',USER,deployment=TARGET,transport=httpx.MockTransport(handle)),status())
        for reply in (httpx.Response(302,headers={'location':'https://other.invalid'}),httpx.Response(403),
                httpx.Response(503),httpx.Response(200,content=b'x'*4097),
                httpx.Response(200,content=b'{"schemaVersion":1,"schemaVersion":1}'),
                httpx.Response(200,json=status()|{'userId':'another'})):
            with self.assertRaises(AccountFault):read_status('private-token',USER,deployment=TARGET,transport=httpx.MockTransport(lambda _,r=reply:r))
        with self.assertRaises(AccountFault):read_status('private-token',USER,deployment=None,transport=httpx.MockTransport(handle))
        self.assertEqual(len(requests),1)


class BillingStatusPageTests(unittest.TestCase):
    def setUp(self):
        self.context=SimpleNamespace(user_id=USER,access_token='private-token',locale='en',csrf='synthetic-csrf')
        self.identity=Mock(return_value=self.context)
        self.gateway=SimpleNamespace(billing=Mock(return_value={'overview':{'available_credit_units':123456789}}))
        app=FastAPI()
        @app.exception_handler(BrowserFault)
        async def denied(request,error):return JSONResponse({'error':'request_not_allowed'},status_code=403)
        self.sessions=SimpleNamespace(csrf_matches=lambda context,value:value==context.csrf)
        register_billing_status_route(app,self.identity,SimpleNamespace(deployment=TARGET),page,self.gateway,
                                      sessions=self.sessions,origin=TARGET.web_origin)
        self.client=TestClient(app,base_url=TARGET.web_origin);self.addCleanup(self.client.close)

    def test_stop_requires_current_active_owner_origin_csrf_and_no_caller_authority(self):
        with patch('cloud_billing_routes.request_stop',return_value='accepted') as stop:
            for headers,data in (({}, {'csrf':'synthetic-csrf'}),({'Origin':TARGET.web_origin},{'csrf':'bad'}),
                                 ({'Origin':TARGET.web_origin},{'csrf':'synthetic-csrf','userId':USER})):
                self.assertEqual(self.client.post('/cloud/stop',headers=headers,data=data).status_code,403)
            stop.assert_not_called()
            response=self.client.post('/cloud/stop',headers={'Origin':TARGET.web_origin},data={'csrf':'synthetic-csrf'})
            self.assertEqual(response.status_code,200);self.assertIn('Shutdown requested',response.text)
            self.assertNotIn('environment is stopped',response.text)
            self.assertEqual(response.headers['Cache-Control'],'no-store')
            stop.assert_called_once_with('private-token',USER,deployment=TARGET)
        self.identity.side_effect=BrowserFault('request_not_allowed')
        with patch('cloud_billing_routes.request_stop') as stop:
            self.assertEqual(self.client.post('/cloud/stop',headers={'Origin':TARGET.web_origin},data={'csrf':'synthetic-csrf'}).status_code,403)
            stop.assert_not_called()

    def test_stop_button_needs_running_state_and_busy_or_lost_reply_never_claims_completion(self):
        with patch('cloud_billing_routes.read_status',return_value=status()):
            self.assertIn('action="/cloud/stop"',self.client.get('/cloud/status').text)
        for change in ({'operation':'stopping'},{'power':'unknown'}):
            with patch('cloud_billing_routes.read_status',return_value=status()|change):
                self.assertNotIn('action="/cloud/stop"',self.client.get('/cloud/status').text)
        for he in (False,True):
            self.context.locale='he' if he else 'en'
            with patch('cloud_billing_routes.request_stop',return_value='busy'):
                response=self.client.post('/cloud/stop',headers={'Origin':TARGET.web_origin},data={'csrf':'synthetic-csrf'})
                self.assertIn('לא נוספה בקשת' if he else 'No additional shutdown',response.text)
            with patch('cloud_billing_routes.request_stop',side_effect=AccountFault('account_service_unavailable')) as stop:
                response=self.client.post('/cloud/stop',headers={'Origin':TARGET.web_origin},data={'csrf':'synthetic-csrf'})
                self.assertIn('לא ניתן לאמת' if he else 'could not be confirmed',response.text)
                self.assertEqual(stop.call_count,1)

    def test_bilingual_current_rate_balance_and_unknown_workload_are_explicit(self):
        for locale in ('en','he'):
            self.context.locale=locale
            with patch('cloud_billing_routes.read_status',return_value=status()) as read:
                response=self.client.get('/cloud/status')
            self.assertEqual(response.status_code,200)
            self.assertEqual(response.headers['Cache-Control'],'no-store')
            self.assertEqual(response.headers['Refresh'],'15')
            read.assert_called_once_with('private-token',USER,deployment=TARGET)
            for text in ('40.000001','123.456789','1970-01-01 00:00:01 UTC'):
                self.assertIn(text,response.text)
            self.assertNotIn('private-token',response.text);self.assertNotIn(USER,response.text)
            self.assertIn('טרם אומתה' if locale=='he' else 'has not been verified',response.text)

    def test_service_failure_never_reuses_running_state_or_presents_balance_as_zero(self):
        self.gateway.billing.side_effect=AccountFault('account_service_unavailable')
        with patch('cloud_billing_routes.read_status',side_effect=AccountFault('account_service_unavailable')):
            response=self.client.get('/cloud/status')
        self.assertIn('could not be verified',response.text)
        self.assertIn('not shown as zero',response.text)
        self.assertNotIn('environment is running',response.text)
        self.assertNotIn('Refresh',response.headers)

    def test_session_or_controller_denial_does_not_fall_back_to_old_status(self):
        self.identity.side_effect=BrowserFault('request_not_allowed')
        with patch('cloud_billing_routes.read_status') as read:
            self.assertEqual(self.client.get('/cloud/status').status_code,403);read.assert_not_called()
        self.identity.side_effect=None
        with patch('cloud_billing_routes.read_status',side_effect=AccountFault('request_not_allowed')):
            self.assertEqual(self.client.get('/cloud/status').status_code,403)

    def test_workload_messages_describe_blockers_without_promising_shutdown(self):
        for he in (False,True):
            self.context.locale='he' if he else 'en'
            for blocker,english,hebrew in (('editor','inactivity warning period','חלון ההתראה'),
                    ('background','Background work prevents shutdown','עבודת רקע מונעת כיבוי'),
                    ('none','still requires fresh checks','עדיין מחייב בדיקה חוזרת')):
                with patch('cloud_billing_routes.read_status',return_value=status()|dict(stopBlocker=blocker,workloadObservedAtUs='1000000')):
                    response=self.client.get('/cloud/status')
                self.assertIn(hebrew if he else english,response.text)
                self.assertIn('הפעילות נבדקה' if he else 'Workload checked',response.text)


if __name__=='__main__':unittest.main()
