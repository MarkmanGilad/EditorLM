from copy import deepcopy
from types import SimpleNamespace
import unittest
from unittest.mock import Mock,patch

import httpx
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from account_gateway import AccountFault
from browser_sessions import BrowserFault
from cloud_storage_status import checked_status,read_status
from cloud_storage_routes import register_storage_status_route
from test_machine_billing import TARGET,USER
from web_app import page


def status(state='applied',quota=48,size=48):
    return dict(schemaVersion=1,userId=USER,state=state,quotaGiB=quota,expansionGiB=size)


class StorageClientTests(unittest.TestCase):
    def test_exact_owner_and_closed_status_never_accept_false_completion(self):
        self.assertEqual(checked_status(status(),USER),status())
        for change in ({'userId':'other'},{'state':[]},{'state':'anything'},{'quotaGiB':True},
                {'quotaGiB':49},{'expansionGiB':None},{'schemaVersion':True},{'secret':'private'},
                {'state':'not-required'},{'state':'unavailable'}):
            with self.subTest(change=change),self.assertRaises(AccountFault):checked_status(status()|change,USER)
        self.assertEqual(checked_status(status('unavailable',None,None),USER)['state'],'unavailable')

    def test_read_calls_only_fixed_new_owner_status_route_and_bounds_failures(self):
        requests=[]
        def handle(request):
            requests.append(request)
            self.assertEqual(request.method,'POST');self.assertEqual(request.content,b'{}')
            self.assertEqual(request.url.path,'/api/editorlm/workspace/storage-status')
            self.assertEqual(request.headers['authorization'],'Bearer private-token')
            self.assertEqual(request.headers['cache-control'],'no-store')
            return httpx.Response(200,json=status())
        self.assertEqual(read_status('private-token',USER,deployment=TARGET,transport=httpx.MockTransport(handle)),status())
        self.assertEqual(len(requests),1)
        for reply in [httpx.Response(302,headers={'location':'https://other.invalid'}),httpx.Response(403),
                httpx.Response(503),httpx.Response(200,content=b'x'*4097),httpx.Response(200,content=b'[]')]:
            with self.assertRaises(AccountFault):
                read_status('private-token',USER,deployment=TARGET,transport=httpx.MockTransport(lambda _,r=reply:r))
        with self.assertRaises(AccountFault):read_status('private-token',USER,deployment=None,transport=httpx.MockTransport(handle))
        self.assertEqual(len(requests),1)


class StoragePageTests(unittest.TestCase):
    def setUp(self):
        self.context=SimpleNamespace(user_id=USER,access_token='private-token',locale='en')
        self.identity=Mock(return_value=self.context)
        app=FastAPI()
        @app.exception_handler(BrowserFault)
        async def denied(request,error):return JSONResponse({'error':'request_not_allowed'},status_code=403)
        register_storage_status_route(app,self.identity,SimpleNamespace(deployment=TARGET),page)
        self.client=TestClient(app,base_url=TARGET.web_origin)
        self.addCleanup(self.client.close)

    def test_every_state_is_plain_localized_and_only_in_progress_refreshes(self):
        for he in (False,True):
            self.context.locale='he' if he else 'en'
            for state in ('not-created','restart-required','expanding','finishing','review','applied','not-required','unavailable'):
                value=status(state,None if state=='unavailable' else 48,
                    48 if state in {'expanding','finishing','review','applied'} else None)
                with patch('cloud_storage_routes.read_status',return_value=value) as read:
                    response=self.client.get('/cloud/storage')
                self.assertEqual(response.status_code,200)
                read.assert_called_once_with('private-token',USER,deployment=TARGET)
                self.assertEqual(response.headers['Cache-Control'],'no-store')
                self.assertEqual(response.headers.get('Refresh'),'15' if state in {'expanding','finishing'} else None)
                self.assertNotIn('private-token',response.text);self.assertNotIn(USER,response.text)
                self.assertIn('dir="rtl"' if he else 'lang="en"',response.text)
                self.assertIn('href="/cloud/workspaces"',response.text)

    def test_denial_never_reads_controller_and_failure_never_shows_old_success(self):
        self.identity.side_effect=BrowserFault('request_not_allowed')
        with patch('cloud_storage_routes.read_status') as read:
            self.assertEqual(self.client.get('/cloud/storage').status_code,403);read.assert_not_called()
        self.identity.side_effect=None
        with patch('cloud_storage_routes.read_status',side_effect=AccountFault('account_service_unavailable')):
            response=self.client.get('/cloud/storage')
        self.assertIn('Storage status is unavailable',response.text)
        self.assertNotIn('expansion is complete',response.text);self.assertNotIn('Refresh',response.headers)
