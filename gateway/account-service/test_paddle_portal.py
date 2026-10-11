"""Owner-only portal navigation; all Paddle/Auth/database transports are synthetic."""
from copy import deepcopy
import json
import secrets
import unittest

import httpx
from fastapi.testclient import TestClient

from account_gateway import AccountGateway, AccountFault
from auth_provider import AuthSession
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserSessions
from email_signin import EmailSignIn
from paddle_api import PaddleAPI, PaddleConfiguration
from paddle_portal import PaddlePortal, configured_portal, portal_url
from paddle_portal_routes import PATH
from test_account_deployment import TARGET
from test_auth import MemoryStore
from test_browser import BrowserProvider, USER, OTHER
from test_paddle_api import KEY, CUSTOMER
from web_app import create_app

SUB = 'sub_' + 's' * 26
LINK = 'https://sandbox-customer-portal.paddle.com/cpl_' + 'p' * 26


class PortalTests(unittest.TestCase):
    def setUp(self):
        self.calls, self.provider_calls, self.mode = [], [], 'ok'
        self.configuration = PaddleConfiguration(TARGET, 'sandbox', KEY)
        self.row = dict(target=self.configuration.target, account_id=USER, customer_id=CUSTOMER, total=1, offset=0,
            subscriptions=[dict(id=SUB, name='Personal plan', state='active', paid_until='2026-11-10T00:00:00Z', cancel_at=None)])
        self.gateway = AccountGateway(TARGET.supabase_origin + '/rest/v1', 'sb_publishable_fixture',
            deployment=TARGET, ledger_unit='microcredits', transport=httpx.MockTransport(self.rpc))
        self.api = PaddleAPI(self.configuration, transport=httpx.MockTransport(self.provider))
        self.addCleanup(self.api.close); self.addCleanup(self.gateway.close)
        self.portal = PaddlePortal(self.gateway, self.api)
        now = 1000000
        store, provider = MemoryStore(lambda: now), BrowserProvider()
        sessions = BrowserSessions(store, provider, clock=lambda: now)
        with store.transaction() as tx:
            cookie = sessions.issue(tx, AuthSession('browser-access', 'browser-refresh', 3600, USER), 'en')
        self.context = sessions.read(cookie)
        self.client = self.enterContext(TestClient(create_app(EmailSignIn(store, provider, secrets.token_bytes(32), clock=lambda: now),
            TARGET.web_origin, self.gateway, paddle_portal=self.portal), base_url=TARGET.web_origin, follow_redirects=False))
        self.client.cookies.set(SESSION_COOKIE, cookie)

    def rpc(self, request):
        self.assertEqual(request.url.host, TARGET.project_ref + '.supabase.co')
        self.assertEqual(request.headers['authorization'], 'Bearer browser-access')
        self.calls.append(json.loads(request.content))
        self.assertTrue(request.url.path.endswith('/get_editorlm_portal_context'))
        selected = self.calls[-1]['p_subscription']
        if selected is not None and selected != SUB:
            return httpx.Response(400, json={'message': 'payment_portal_missing'})
        return httpx.Response(200, json=deepcopy(self.row))

    def provider(self, request):
        self.assertEqual(str(request.url), 'https://sandbox-api.paddle.com/customers/' + CUSTOMER + '/portal-sessions')
        self.assertEqual(request.method, 'POST')
        self.assertEqual(request.headers['authorization'], 'Bearer ' + KEY)
        data = json.loads(request.content); self.provider_calls.append(data)
        self.assertEqual(set(data), {'subscription_ids'})
        if self.mode == 'lost':
            raise httpx.ReadTimeout('synthetic lost portal creation reply')
        row = {key: LINK + '?action=' + key + '&subscription_id=' + SUB + '&token=pga_synthetic_temporary'
               for key in ('cancel_subscription', 'update_subscription_payment_method', 'view_subscription')}
        response = dict(id='cpls_' + 'x' * 26, customer_id=CUSTOMER, created_at='2026-10-10T00:00:00Z',
            urls={'general': {'overview': LINK + '?action=overview&token=pga_synthetic_temporary'},
                  'subscriptions': [row | {'id': SUB}] if data['subscription_ids'] else []})
        if self.mode == 'foreign':
            response['customer_id'] = 'ctm_' + 'z' * 26
        if self.mode == 'evil':
            response['urls']['general']['overview'] = 'https://attacker.example/secret'
        return httpx.Response(201, json={'data': response})

    def post(self, action='overview', subscription='', **changes):
        return self.client.post(PATH + '/open', data=dict(csrf=self.context.csrf, action=action, subscription=subscription) | changes,
                                headers={'origin': TARGET.web_origin})

    def test_management_opens_owned_portal_without_checkout_or_local_cancellation(self):
        response = self.client.get(PATH)
        self.assertEqual(response.status_code, 200)
        self.assertIn('Cancel renewal in Paddle', response.text)
        self.assertIn('sandbox-customer-portal.paddle.com', response.headers['content-security-policy'])
        self.assertEqual(self.provider_calls, [])
        response = self.post('cancel_subscription', SUB)
        self.assertEqual(response.status_code, 303)
        self.assertIn('action=cancel_subscription&subscription_id=' + SUB, response.headers['location'])
        self.assertEqual(response.headers['cache-control'], 'no-store')
        self.assertEqual(self.provider_calls, [{'subscription_ids': [SUB]}])
        self.assertEqual(self.row['subscriptions'][0]['cancel_at'], None)
        self.assertNotIn('pga_synthetic', self.client.get(PATH).text)

    def test_foreign_owner_subscription_csrf_and_extra_fields_never_reach_provider(self):
        for action, sub, extras in [('cancel_subscription', 'sub_' + 'z' * 26, {}), ('upgrade', SUB, {}),
                                    ('overview', '', {'csrf': 'forged'}), ('overview', '', {'customer_id': CUSTOMER})]:
            self.assertNotEqual(self.post(action, sub, **extras).status_code, 303)
        self.row['account_id'] = OTHER
        self.assertEqual(self.post().status_code, 503)
        self.assertEqual(self.provider_calls, [])

    def test_missing_customer_does_not_invent_billing_record(self):
        self.row.update(customer_id=None, subscriptions=[], total=0)
        self.assertIn('no Paddle billing record', self.client.get(PATH).text)
        self.assertEqual(self.post().status_code, 503)
        self.assertEqual(self.provider_calls, [])

    def test_lost_response_has_no_automatic_retry_and_bad_links_are_never_redirected(self):
        for mode in ('lost', 'foreign', 'evil'):
            self.mode = mode
            before = len(self.provider_calls)
            response = self.post()
            self.assertEqual(response.status_code, 503)
            self.assertNotIn('location', response.headers)
            self.assertEqual(len(self.provider_calls), before + 1)
            self.assertNotIn(KEY, response.text)
        self.mode = 'ok'
        self.assertEqual(self.post().status_code, 303)

    def test_url_host_environment_action_subscription_and_token_are_bound(self):
        good = LINK + '?action=overview&token=pga_synthetic_temporary'
        self.assertEqual(portal_url(good, 'sandbox', 'overview', None), good)
        bad = [good.replace('sandbox-', ''), good.replace('.com/', '.com.evil/'), good + '#fragment',
               good + '&token=duplicate', good.replace('action=overview', 'action=cancel_subscription'),
               good.replace('https:', 'http:'), good.replace('pga_synthetic_temporary', '%0Asecret'),
               good.replace('sandbox-customer', 'user@sandbox-customer')]
        for link in bad:
            with self.subTest(link=link), self.assertRaises(AccountFault):
                portal_url(link, 'sandbox', 'overview', None)

    def test_portal_is_off_without_reviewed_policy_and_needs_no_checkout_legal_config(self):
        self.assertIsNone(configured_portal(self.gateway, {}, TARGET))
        with self.assertRaises(ValueError):
            configured_portal(self.gateway, {'EDITORLM_PADDLE_PORTAL_POLICY': 'true'}, TARGET)
        environment = {'EDITORLM_PADDLE_PORTAL_POLICY': 'restricted-v1',
            'EDITORLM_PADDLE_CONFIGURATION': json.dumps({'environment': 'sandbox', 'api_key': KEY})}
        portal = configured_portal(self.gateway, environment, TARGET)
        self.addCleanup(portal.api.close)
        self.assertEqual(portal.configuration.target, self.configuration.target)


if __name__ == '__main__':
    unittest.main()
