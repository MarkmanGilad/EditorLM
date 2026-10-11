"""Operator HTTP safety and exact action recovery through synthetic RPC transport."""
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
from renewal_change_admin import RenewalChangeAdmin
from renewal_change_admin_routes import PATH
from test_admin_web import hidden_fields
from test_auth import MemoryStore
from test_browser import BrowserProvider, USER, OTHER
from web_app import create_app


class RenewalChangeAdminTests(unittest.TestCase):
    def setUp(self):
        self.calls, self.mfa, self.denied, self.lost, self.pending = [], False, False, False, False
        self.saved, self.error = None, None
        self.row = dict(id=OTHER, account_id=USER, environment='sandbox', state='uncertain',
            authorized_at='2026-10-10T01:00:00Z', send_before='2026-10-10T01:01:00Z',
            event_id='renewal_change_scan_fixture', event_state='attention', error_code='renewal_change_canceled_review',
            available_at='2026-10-10T01:05:00Z', effective_at='2026-11-10T01:00:00Z', review=None)
        self.gateway = AccountGateway('http://127.0.0.1', 'sb_publishable_fixture', local_test=True,
                                      ledger_unit='microcredits', transport=httpx.MockTransport(self.rpc))
        self.addCleanup(self.gateway.close)
        self.changes = RenewalChangeAdmin(self.gateway)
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
        if name == 'admin_get_editorlm_renewal_change_queue':
            all_rows = [self.row] if args['p_environment'] == 'sandbox' else []
            return httpx.Response(200, json=dict(rows=copy.deepcopy(all_rows[args['p_offset']:]), total=len(all_rows), offset=args['p_offset'], limit=50))
        if name == 'admin_recheck_editorlm_renewal_change':
            if self.error:
                return httpx.Response(400, json={'message': self.error})
            self.saved = dict(preparation_id=args['p_id'], action_id=args['p_action_id'], actor_id=USER,
                previous_event_id=args['p_expected_event'], event_id='renewal_change_admin_' + args['p_action_id'],
                outcome='queued', reason=args['p_reason'], recorded_at='2026-10-10T02:00:00Z')
            if self.lost:
                raise httpx.ReadTimeout('synthetic lost commit reply')
            return httpx.Response(200, json=self.saved)
        if name == 'admin_get_editorlm_renewal_change_review_operation':
            return httpx.Response(200, json={'state': 'not_confirmed'} if self.pending else {'state': 'committed', 'result': self.saved})
        raise AssertionError(name)

    def proposal(self):
        return dict(csrf=self.csrf, preparation_id=OTHER, expected_event=self.row['event_id'],
                    action_id=str(uuid4()), reason='Provider support responded <safely>', confirmed='yes')

    def post(self, fields, origin=None, suffix=''):
        return self.client.post(PATH + '/recheck' + suffix, data=fields, headers={'origin': origin or self.origin})

    def test_authorization_and_closed_request_precede_mutation(self):
        self.mfa = True
        self.assertEqual(self.post(self.proposal()).headers['location'], '/admin/mfa')
        self.mfa = False
        for changes in (dict(csrf='forged'), dict(confirmed='no'), dict(expected_event='../bad'), dict(extra='bad')):
            self.assertNotEqual(self.post(self.proposal() | changes).status_code, 200)
        self.assertNotEqual(self.post(self.proposal(), 'https://foreign.example').status_code, 200)
        self.assertNotEqual(self.post(self.proposal(), suffix='?override=true').status_code, 200)
        self.denied = True
        self.assertNotEqual(self.client.get(PATH).status_code, 200)
        self.assertNotEqual(self.post(self.proposal()).status_code, 200)
        self.assertFalse(any(name == 'admin_recheck_editorlm_renewal_change' for name, _ in self.calls))

    def test_lost_commit_recovers_exact_receipt_without_resubmission(self):
        self.lost = True
        fields = self.proposal()
        response = self.post(fields)
        self.assertEqual(response.status_code, 200)
        self.assertIn('Recheck queued', response.text)
        self.assertEqual(self.calls[-1], ('admin_get_editorlm_renewal_change_review_operation',
            dict(p_id=OTHER, p_expected_event=fields['expected_event'], p_action_id=fields['action_id'], p_reason=fields['reason'])))
        self.assertEqual(sum(name == 'admin_recheck_editorlm_renewal_change' for name, _ in self.calls), 1)

    def test_unknown_reply_preserves_the_same_request_and_escapes_reason(self):
        self.lost = self.pending = True
        fields = self.proposal()
        response = self.post(fields)
        self.assertEqual(response.status_code, 503)
        retried = {key: html.unescape(value) for key, value in hidden_fields(response).items()}
        self.assertEqual(retried, fields)
        self.assertNotIn('<safely>', response.text)
        self.lost = self.pending = False
        self.assertEqual(self.post(retried).status_code, 200)
        applied = [args for name, args in self.calls if name == 'admin_recheck_editorlm_renewal_change']
        self.assertEqual(applied[0], applied[1])

    def test_stale_action_never_becomes_a_fresh_action(self):
        self.error = 'renewal_change_review_stale'
        self.assertEqual(self.post(self.proposal()).status_code, 409)
        self.assertEqual(sum(name == 'admin_recheck_editorlm_renewal_change' for name, _ in self.calls), 1)
        self.assertFalse(any(name == 'admin_get_editorlm_renewal_change_review_operation' for name, _ in self.calls))

    def test_queue_is_read_only_paginated_and_separates_environments(self):
        self.assertIn(OTHER, self.client.get(PATH).text)
        self.assertNotIn(OTHER, self.client.get(PATH + '?environment=live').text)
        self.assertNotIn(OTHER, self.client.get(PATH + '?offset=50').text)
        for suffix in ('?environment=sandbox&environment=live', '?offset=-1', '?force=true'):
            self.assertNotEqual(self.client.get(PATH + suffix).status_code, 200)
        self.assertFalse(any(name == 'admin_recheck_editorlm_renewal_change' for name, _ in self.calls))
        self.post(self.proposal())
        self.row['review'] = self.saved
        self.assertIn('Provider support responded &lt;safely&gt;', self.client.get(PATH).text)

    def test_foreign_receipts_and_unknown_metadata_are_rejected(self):
        fields = self.proposal()
        self.post(fields)
        self.saved['previous_event_id'] = 'foreign_event'
        with self.assertRaises(AccountFault):
            self.changes.operation('browser-access', OTHER, fields['expected_event'], fields['action_id'], fields['reason'])
        self.row['private_projection'] = {'secret': 'not-for-html'}
        with self.assertRaises(AccountFault):
            self.changes.list('browser-access', 'sandbox')


if __name__ == '__main__':
    unittest.main()

