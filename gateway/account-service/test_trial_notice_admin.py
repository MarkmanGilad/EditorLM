"""Local HTTP review: authorization, exact recovery, validation and escaping."""
import copy
import html
import json
import unittest
from uuid import uuid4

import httpx

from account_gateway import AccountFault
from test_admin_web import hidden_fields
from test_browser import USER, OTHER
import test_payment_notice_admin as admin_fixture
from trial_notice_admin import TrialNoticeAdmin, arguments
from trial_notice_admin_routes import PATH


class TrialNoticeAdminTests(unittest.TestCase):
    def setUp(self):
        admin_fixture.NoticeAdminTests.setUp(self)
        self.notices = TrialNoticeAdmin(self.gateway)
        self.row = dict(id=OTHER, case_id=str(uuid4()), account_id=USER, mode='standard', stage=1,
                        case_state='planned', notice_state='uncertain', route_sha256='a'*64,
                        dispatch_started_at='2026-10-10T01:00:00Z',
                        announced_not_before='2026-11-10T01:00:00Z', resolution=None)
        self.conflict = False

    def rpc(self, request):
        name, args = request.url.path.rsplit('/', 1)[-1], json.loads(request.content)
        if name == 'get_editorlm_admin_context':
            return admin_fixture.NoticeAdminTests.rpc(self, request)
        self.assertEqual(request.url.host, '127.0.0.1')
        self.assertEqual(request.headers['authorization'], 'Bearer browser-access')
        self.calls.append((name, args))
        if name == 'admin_get_editorlm_trial_notice_queue':
            rows = [copy.deepcopy(self.row)]
            return httpx.Response(200, json=dict(rows=rows, total=1, offset=args['p_offset'], limit=50))
        if name == 'admin_resolve_editorlm_trial_notice':
            if self.conflict:
                return httpx.Response(400, json={'message': 'trial_notice_review_changed'})
            self.saved = dict(notice_id=args['p_notice'], action_id=args['p_action_id'], actor_id=USER,
                reason=args['p_reason'], route_sha256=args['p_route'], outcome=args['p_outcome'],
                provider_id=args['p_provider'], evidence_reference=args['p_reference'], evidence_sha256=args['p_evidence'],
                resolved_at='2026-10-10T02:00:00Z')
            if self.lost:
                raise httpx.ReadTimeout('synthetic lost commit response')
            return httpx.Response(200, json=self.saved)
        if name == 'admin_get_editorlm_trial_notice_operation':
            return httpx.Response(200, json={'state': 'not_confirmed'} if self.pending else {'state': 'committed', 'result': self.saved})
        raise AssertionError(name)

    def proposal(self, outcome='accepted'):
        return dict(csrf=self.csrf, notice_id=OTHER, action_id=str(uuid4()), route='a'*64, outcome=outcome,
                    provider=str(uuid4()) if outcome == 'accepted' else '', reference='Provider support <case>',
                    evidence='b'*64, reason='Verified exact notice <id>', confirmed='yes')

    def post(self, fields, origin=None):
        return self.client.post(PATH + '/resolve', data=fields, headers={'origin': origin or self.origin})

    def test_authorization_before_mutation(self):
        self.mfa = True
        self.assertEqual(self.post(self.proposal()).headers['location'], '/admin/mfa')
        self.assertEqual(self.client.get(PATH).headers['location'], '/admin/mfa')
        self.mfa = False
        for fields in (self.proposal() | {'csrf': 'bad'}, self.proposal() | {'confirmed': 'no'}):
            self.assertNotEqual(self.post(fields).status_code, 200)
        self.assertNotEqual(self.post(self.proposal(), 'https://foreign.example').status_code, 200)
        self.denied = True
        self.assertNotEqual(self.post(self.proposal()).status_code, 200)
        self.assertFalse(any(name == 'admin_resolve_editorlm_trial_notice' for name, _ in self.calls))

    def test_committed_lost_reply_recovers_exact_receipt(self):
        self.lost = True
        fields = self.proposal()
        response = self.post(fields)
        self.assertEqual(response.status_code, 200)
        self.assertIn('conclusion and evidence reference were recorded', response.text)
        writes = [args for name, args in self.calls if name.startswith('admin_resolve')]
        reads = [args for name, args in self.calls if name.endswith('_operation')]
        self.assertEqual(writes, reads)

    def test_unknown_reply_retries_same_values_for_both_outcomes(self):
        for outcome in ('accepted', 'not_accepted'):
            self.lost = self.pending = True
            fields = self.proposal(outcome)
            response = self.post(fields)
            self.assertEqual(response.status_code, 503)
            retried = {key: html.unescape(value) for key, value in hidden_fields(response).items()}
            self.assertEqual(fields, retried)
            self.assertNotIn('<case>', response.text)
            self.lost = self.pending = False
            self.assertEqual(self.post(retried).status_code, 200)

    def test_closed_validation_rejects_unproved_or_inconsistent_outcomes(self):
        values = {key: value for key, value in self.proposal().items() if key not in ('csrf', 'confirmed')}
        for changes in ({'outcome': 'unknown'}, {'outcome': 'not_accepted'}, {'provider': ''},
                        {'evidence': 'bad'}, {'route': 'bad'}, {'reference': ''}, {'verified': True}):
            with self.assertRaises(AccountFault):
                arguments(values | changes)
        self.conflict = True
        self.assertEqual(self.post(self.proposal()).status_code, 409)

    def test_queue_evidence_history_and_closed_receipts(self):
        response = self.client.get(PATH)
        self.assertEqual(response.status_code, 200)
        self.assertIn('editorlm-trial-retention/' + OTHER, response.text)
        self.assertIn('full notice interval', response.text)
        fields = self.proposal()
        self.post(fields)
        self.row['resolution'] = self.saved
        self.row['notice_state'] = 'sent'
        response = self.client.get(PATH + '?reviewed=true')
        self.assertEqual(response.status_code, 200)
        self.assertIn('Provider support &lt;case&gt;', response.text)
        self.assertNotIn('name="confirmed"', response.text)
        self.saved['evidence_sha256'] = 'c'*64
        values = {key: value for key, value in fields.items() if key not in ('csrf', 'confirmed')}
        with self.assertRaises(AccountFault):
            self.notices.operation('browser-access', values)
        self.row['unexpected'] = True
        with self.assertRaises(AccountFault):
            self.notices.list('browser-access', True)

    def test_query_and_extra_form_fields_cannot_change_scope(self):
        for suffix in ('?reviewed=true&reviewed=false', '?offset=-1', '?environment=live'):
            self.assertNotEqual(self.client.get(PATH + suffix).status_code, 200)
        self.assertNotEqual(self.post(self.proposal() | {'account_id': USER}).status_code, 200)


if __name__ == '__main__':
    unittest.main()
