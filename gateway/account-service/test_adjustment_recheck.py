"""MFA, separate consent, closed forms and lost-reply fresh-read recovery."""
from copy import deepcopy
import html
import json
import unittest
from uuid import uuid4

import httpx

from account_gateway import AccountFault
from adjustment_recheck import AdjustmentRecheck, recheck_arguments
from adjustment_recheck_routes import PATH
from test_admin_web import hidden_fields
from test_browser import USER, OTHER
import test_refund_admin as fixture


class RecheckTests(unittest.TestCase):
    def setUp(self):
        fixture.RefundAdminTests.setUp(self)
        self.quote = dict(environment='sandbox', adjustment_id=self.adjustment, account_id=USER,
                          read_id=OTHER, recorded_at='2026-10-10T01:00:00Z', projection_sha256='a'*64, preview_sha256='c'*64)
        self.service = AdjustmentRecheck(self.gateway)

    def rpc(self, request):
        name = request.url.path.rsplit('/', 1)[-1]
        if name not in {'admin_preview_editorlm_adjustment_recheck', 'admin_request_editorlm_adjustment_recheck',
                        'admin_get_editorlm_adjustment_recheck_operation'}:
            return fixture.RefundAdminTests.rpc(self, request)
        args = json.loads(request.content)
        self.calls.append((name, args))
        if self.error:
            return httpx.Response(400, json={'message': self.error})
        if name == 'admin_preview_editorlm_adjustment_recheck':
            return httpx.Response(200, json=deepcopy(self.quote))
        if name == 'admin_request_editorlm_adjustment_recheck':
            self.saved = dict(action_id=args['p_action_id'], environment=args['p_environment'], adjustment_id=args['p_adjustment'],
                account_id=USER, preview_sha256=args['p_preview_sha256'], event_id='adjustment_recheck_' + args['p_action_id'], state='queued')
            if self.lost:
                raise httpx.ReadTimeout('synthetic lost request reply')
            return httpx.Response(200, json=self.saved)
        return httpx.Response(200, json={'state': 'not_confirmed'} if self.pending else {'state': 'committed', 'result': self.saved})

    def fields(self, confirmed=False):
        value = dict(csrf=self.csrf, environment='sandbox', adjustment_id=self.adjustment, reason='Review <evidence>')
        if confirmed:
            value.update(preview_sha256='c'*64, action_id=str(uuid4()), confirmed='yes')
        return value

    def post(self, fields, suffix='', origin=None):
        return self.client.post(PATH + suffix, data=fields, headers={'origin': origin or self.origin})

    def test_separate_preview_consent_and_read_only_get(self):
        response = self.client.get(PATH, params=dict(environment='sandbox', adjustment_id=self.adjustment))
        self.assertEqual(response.status_code, 200)
        self.assertFalse(any('adjustment_recheck' in name for name, _ in self.calls))
        response = self.post(self.fields(), '/preview')
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIn('Review &lt;evidence&gt;', response.text)
        self.assertIn('separate review decision', response.text)
        fields = {k: html.unescape(v) for k, v in hidden_fields(response).items()}
        self.assertNotIn('confirmed', fields)
        self.assertFalse(any(name == 'admin_request_editorlm_adjustment_recheck' for name, _ in self.calls))
        response = self.post(fields | {'confirmed': 'yes'})
        self.assertEqual(response.status_code, 200)
        self.assertIn('does not confirm that the read has completed', response.text)

    def test_mfa_csrf_origin_closed_forms_and_queries(self):
        self.mfa = True
        self.assertEqual(self.post(self.fields(True)).headers['location'], '/admin/mfa')
        self.assertEqual(self.post(self.fields(), '/preview').headers['location'], '/admin/mfa')
        self.mfa = False
        for change in ({'csrf': 'bad'}, {'confirmed': 'no'}, {'extra': 'bad'}, {'adjustment_id': '../bad'}, {'preview_sha256': 'bad'}):
            self.assertNotEqual(self.post(self.fields(True) | change).status_code, 200)
        self.assertNotEqual(self.post(self.fields(True), origin='https://foreign.example').status_code, 200)
        self.assertNotEqual(self.post(self.fields(True), '?override=true').status_code, 200)
        self.assertNotEqual(self.client.get(PATH + '?environment=sandbox&adjustment_id=' + self.adjustment + '&environment=live').status_code, 200)
        self.denied = True
        self.assertNotEqual(self.post(self.fields(True)).status_code, 200)
        self.assertFalse(any(name == 'admin_request_editorlm_adjustment_recheck' for name, _ in self.calls))

    def test_lost_reply_exact_recovery_and_uncertain_retry(self):
        self.lost = True
        fields = self.fields(True)
        response = self.post(fields)
        self.assertEqual(response.status_code, 200, response.text)
        writes = [args for name, args in self.calls if name == 'admin_request_editorlm_adjustment_recheck']
        self.assertEqual(len(writes), 1)
        self.assertEqual(self.calls[-1], ('admin_get_editorlm_adjustment_recheck_operation', writes[0]))
        self.pending = True
        response = self.post(fields)
        self.assertEqual(response.status_code, 503)
        recovered = {k: html.unescape(v) for k, v in hidden_fields(response).items()}
        self.assertEqual(recovered, fields)

    def test_changed_evidence_or_pending_read_requires_new_review(self):
        for error in ('refund_preview_changed', 'adjustment_recheck_pending', 'adjustment_evidence_required'):
            self.error = error
            self.assertEqual(self.post(self.fields(), '/preview').status_code, 409)
            self.assertEqual(self.post(self.fields(True)).status_code, 409)

    def test_malformed_or_foreign_response_is_rejected(self):
        original = deepcopy(self.quote)
        for patch in ({'read_id': 'invalid'}, {'environment': 'live'}, {'projection_sha256': 'bad'}):
            self.quote = original | patch
            with self.assertRaises(AccountFault):
                self.service.preview('browser-access', 'sandbox', self.adjustment)
        args = recheck_arguments('sandbox', self.adjustment, 'c'*64, str(uuid4()), 'Review')
        self.service.request('browser-access', args)
        self.saved['event_id'] = 'foreign-job'
        with self.assertRaises(AccountFault):
            self.service.operation('browser-access', args)


if __name__ == '__main__':
    unittest.main()
