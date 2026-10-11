"""Operator HTTP authorization and recovery, with synthetic transport only."""
import copy
import html
import json
import secrets
import unittest
from uuid import uuid4

import httpx
from fastapi.testclient import TestClient

from account_gateway import AccountGateway, AccountFault
from auth_provider import AuthSession
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserSessions
from email_signin import EmailSignIn
from payment_notice_admin import PaymentNoticeAdmin
from payment_notice_admin_routes import PATH
from test_admin_web import hidden_fields
from test_auth import MemoryStore
from test_browser import BrowserProvider, USER, OTHER
from web_app import create_app


class NoticeAdminTests(unittest.TestCase):
    def setUp(self):
        self.calls, self.mfa, self.denied, self.lost, self.pending = [], False, False, False, False
        self.saved = None
        self.row = dict(id=OTHER, environment='sandbox', code='payment_worker_stale', account_id=None,
                        kind='incident', occurred_at='2026-10-10T01:00:00Z', attempts=3,
                        error_code='retry_window_expired', review=None)
        self.gateway = AccountGateway('http://127.0.0.1', 'sb_publishable_fixture', local_test=True,
                                      ledger_unit='microcredits', transport=httpx.MockTransport(self.rpc))
        self.addCleanup(self.gateway.close)
        self.notices = PaymentNoticeAdmin(self.gateway)
        now = 1000000
        store, provider = MemoryStore(lambda: now), BrowserProvider()
        sessions = BrowserSessions(store, provider, clock=lambda: now)
        with store.transaction() as tx:
            cookie = sessions.issue(tx, AuthSession('browser-access', 'browser-refresh', 3600, USER), 'en')
        self.csrf = sessions.read(cookie).csrf
        self.origin = 'https://app.editorlm.com'
        self.client = self.enterContext(TestClient(create_app(EmailSignIn(store, provider, secrets.token_bytes(32), clock=lambda: now),
            self.origin, self.gateway), base_url=self.origin, follow_redirects=False))
        self.client.cookies.set(SESSION_COOKIE, cookie)

    def rpc(self, request):
        self.assertEqual(request.url.host, '127.0.0.1')
        self.assertEqual(request.headers['authorization'], 'Bearer browser-access')
        name, args = request.url.path.rsplit('/', 1)[-1], json.loads(request.content)
        self.calls.append((name, args))
        if name == 'get_editorlm_admin_context':
            return httpx.Response(403, json={'message': 'admin_required'}) if self.denied else httpx.Response(200, json={'mfa_required': self.mfa})
        if name == 'admin_get_editorlm_failed_notices':
            rows = [self.row] if args['p_environment'] == 'sandbox' else []
            return httpx.Response(200, json=dict(rows=copy.deepcopy(rows), total=len(rows), offset=args['p_offset'], limit=50))
        if name == 'admin_review_editorlm_failed_notice':
            self.saved = dict(notice_id=args['p_notice'], action_id=args['p_action_id'], actor_id=USER,
                              reason=args['p_reason'], reviewed_at='2026-10-10T02:00:00Z')
            if self.lost:
                raise httpx.ReadTimeout('synthetic lost commit reply')
            return httpx.Response(200, json=self.saved)
        if name == 'admin_get_editorlm_notice_review_operation':
            return httpx.Response(200, json={'state': 'not_confirmed'} if self.pending else {'state': 'committed', 'result': self.saved})
        raise AssertionError(name)

    def proposal(self):
        return dict(csrf=self.csrf, notice_id=OTHER, action_id=str(uuid4()), reason='Operator followed up <safely>', confirmed='yes')

    def post(self, fields, origin=None):
        return self.client.post(PATH + '/review', data=fields, headers={'origin': origin or self.origin})

    def test_authorization_csrf_origin_and_confirmation_precede_mutation(self):
        self.mfa = True
        self.assertEqual(self.post(self.proposal()).headers['location'], '/admin/mfa')
        self.mfa = False
        for changes in (dict(csrf='forged'), dict(confirmed='no')):
            self.assertNotEqual(self.post(self.proposal() | changes).status_code, 200)
        self.assertNotEqual(self.post(self.proposal(), 'https://foreign.example').status_code, 200)
        self.denied = True
        self.assertNotEqual(self.client.get(PATH).status_code, 200)
        self.assertFalse(any(name == 'admin_review_editorlm_failed_notice' for name, _ in self.calls))

    def test_lost_committed_reply_recovers_matching_receipt(self):
        self.lost = True
        fields = self.proposal()
        response = self.post(fields)
        self.assertEqual(response.status_code, 200)
        self.assertIn('Treatment recorded', response.text)
        self.assertEqual(self.calls[-1], ('admin_get_editorlm_notice_review_operation',
            dict(p_notice=OTHER, p_action_id=fields['action_id'], p_reason=fields['reason'])))

    def test_unknown_reply_retains_same_review_and_escapes_reason(self):
        self.lost = self.pending = True
        fields = self.proposal()
        response = self.post(fields)
        self.assertEqual(response.status_code, 503)
        retried = {key: html.unescape(value) for key, value in hidden_fields(response).items()}
        self.assertEqual(retried, fields)
        self.assertNotIn('<safely>', response.text)
        self.lost = self.pending = False
        self.assertEqual(self.post(retried).status_code, 200)
        applied = [args for name, args in self.calls if name == 'admin_review_editorlm_failed_notice']
        self.assertEqual(applied[0], applied[1])

    def test_lists_separate_environment_and_reviewed_history(self):
        self.assertIn(OTHER, self.client.get(PATH).text)
        self.assertNotIn(OTHER, self.client.get(PATH + '?environment=live').text)
        self.post(self.proposal())
        self.row['review'] = self.saved
        response = self.client.get(PATH + '?reviewed=true')
        self.assertEqual(response.status_code, 200)
        self.assertIn('Operator followed up &lt;safely&gt;', response.text)
        self.assertNotIn('name="confirmed"', response.text)
        self.row['review']['notice_id'] = USER
        with self.assertRaises(AccountFault):
            self.notices.list('browser-access', 'sandbox', True)

    def test_foreign_receipt_and_unknown_metadata_are_not_confirmation(self):
        fields = self.proposal()
        self.post(fields)
        self.saved['action_id'] = str(uuid4())
        with self.assertRaises(AccountFault):
            self.notices.operation('browser-access', OTHER, fields['action_id'], fields['reason'])
        self.row['route_hash'] = 'must-not-be-exposed'
        with self.assertRaises(AccountFault):
            self.notices.list('browser-access', 'sandbox')


if __name__ == '__main__':
    unittest.main()
