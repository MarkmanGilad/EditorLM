import unittest
from types import SimpleNamespace
from fastapi import FastAPI
from fastapi.testclient import TestClient
from fastapi.responses import Response
from browser_sessions import BrowserFault
from cloud_signout import register_cloud_signout
from web_app import SafeRequests, page

ORIGIN = 'https://app.editorlm.com'


class CloudSignOutTests(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.active = True
        def read(cookie):
            if not self.active:
                raise BrowserFault('browser_sign_in_required')
            return SimpleNamespace(csrf='a' * 43, locale='he')
        def sign_out(cookie, csrf):
            if csrf != 'a' * 43:
                raise BrowserFault('request_not_allowed')
            self.calls.append(cookie)
            self.active = False
        app = FastAPI()
        app.add_middleware(SafeRequests, origin=ORIGIN)
        @app.exception_handler(BrowserFault)
        async def fault(request, error):
            return Response(status_code=403)
        register_cloud_signout(app, SimpleNamespace(read=read, sign_out=sign_out), ORIGIN, page)
        self.client = TestClient(app, base_url=ORIGIN, follow_redirects=False)

    def test_page_prepares_csrf_without_signing_out_on_get(self):
        response = self.client.get('/cloud/sign-out', headers={'sec-fetch-site': 'same-site'})
        self.assertEqual(response.status_code, 200)
        self.assertIn('יציאה והחלפת משתמש', response.text)
        self.assertIn('name="csrf"', response.text)
        self.assertEqual(self.calls, [])
        self.assertEqual(self.client.get('/cloud/sign-out', headers={'sec-fetch-site': 'cross-site'}).status_code, 403)

    def test_logout_requires_origin_and_csrf_then_clears_cookie_and_opens_signin(self):
        endpoint = '/cloud/sign-out'
        self.assertEqual(self.client.post(endpoint, data={'csrf': 'a' * 43}).status_code, 403)
        self.assertEqual(self.client.post(endpoint, data={'csrf': 'bad'}, headers={'Origin': ORIGIN}).status_code, 403)
        self.assertEqual(self.calls, [])
        response = self.client.post(endpoint, data={'csrf': 'a' * 43}, headers={'Origin': ORIGIN})
        self.assertEqual(response.status_code, 303)
        self.assertEqual(response.headers['location'], '/sign-in?locale=he')
        self.assertIn('Max-Age=0', response.headers['set-cookie'])
        self.assertEqual(len(self.calls), 1)

    def test_already_signed_out_opens_email_entry(self):
        self.active = False
        response = self.client.get('/cloud/sign-out')
        self.assertEqual(response.headers['location'], '/sign-in')
