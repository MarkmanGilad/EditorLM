"""HTTP refund consent, authorization and exact recovery; synthetic transport."""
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
from refund_admin import RefundAdmin
from refund_admin_routes import PATH
from test_admin_web import hidden_fields
from test_auth import MemoryStore
from test_browser import BrowserProvider, USER, OTHER
from web_app import create_app


class RefundAdminTests(unittest.TestCase):
    def setUp(self):
        self.calls, self.mfa, self.denied, self.lost, self.pending = [], False, False, False, False
        self.saved, self.error, self.result_state = None, None, 'done'
        self.adjustment = 'adj_' + 'a'*26
        self.row = dict(environment='sandbox', adjustment_id=self.adjustment, purchase_id=OTHER, account_id=USER,
            transaction_id='txn_' + 'a'*26, action='refund', status='approved', total_minor='333',
            updated_at='2026-10-10T01:00:00Z', decision=None, work_state=None,
            decision_current=False, evidence_conflict=False, cancelled_units='0',restored_units='0',reversal=None,
            dispute_hold_open=False,dispute_resolution=None)
        self.quote = dict(environment='sandbox', adjustment_id=self.adjustment, account_id=USER, purchase_id=OTHER,
            observation_sha256='b'*64, choice='cancel_unused', refund_minor='333', denominator_minor='1000',
            previous_cancel_minor='0', cumulative_cancel_minor='333', monthly_credit_units='7000000',
            paid_end='2026-11-10T01:00:00Z', account_status='active', preview_sha256='c'*64,
            allocations=[dict(id=OTHER, credit_units='7000000', used_units='1000000', reserved_units='0',
                              cancelled_units='0', refunded_units='0', target_units='2331000')])
        self.reverse_quote=dict(environment='sandbox',original_adjustment=self.adjustment,reversal_adjustment='adj_'+'b'*26,
            original_action=OTHER,purchase_id=OTHER,account_id=USER,original_sha256='a'*64,reversal_sha256='b'*64,
            reversal_minor='50',remaining_minor='100',denominator_minor='1000',cumulative_cancel_minor='50',
            account_status='suspended',preview_sha256='c'*64,allocations=[dict(id=OTHER,expires_at='2026-11-10T01:00:00Z',
            credit_units='7000000',used_units='1000000',reserved_units='0',cancelled_units='700000',refunded_units='700000',target_units='350000')])
        self.gateway = AccountGateway('http://127.0.0.1', 'sb_publishable_fixture', local_test=True,
                                      ledger_unit='microcredits', transport=httpx.MockTransport(self.rpc))
        self.addCleanup(self.gateway.close)
        self.refunds = RefundAdmin(self.gateway)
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
        if name == 'admin_get_editorlm_refund_queue':
            rows = [self.row] if args['p_environment'] == 'sandbox' else []
            return httpx.Response(200, json=dict(rows=copy.deepcopy(rows[args['p_offset']:]), total=len(rows), offset=args['p_offset'], limit=50))
        if name == 'admin_preview_editorlm_refund':
            return httpx.Response(200, json=copy.deepcopy(self.quote))
        if name == 'admin_decide_editorlm_refund':
            if self.error:
                return httpx.Response(400, json={'message': self.error})
            self.saved = dict(action_id=args['p_action_id'], environment=args['p_environment'],
                adjustment_id=args['p_adjustment'], purchase_id=OTHER, choice=args['p_choice'], preview_sha256=args['p_preview_sha256'],
                result=dict(state=self.result_state, cancelled_units='2331000' if self.result_state == 'done' else '0'))
            if self.lost:
                raise httpx.ReadTimeout('synthetic lost commit reply')
            return httpx.Response(200, json=self.saved)
        if name == 'admin_get_editorlm_refund_operation':
            return httpx.Response(200, json={'state': 'not_confirmed'} if self.pending else {'state': 'committed', 'result': self.saved})
        if name=='admin_preview_editorlm_refund_reversal':
            return httpx.Response(200,json=copy.deepcopy(self.reverse_quote))
        if name=='admin_reverse_editorlm_refund':
            if self.error:
                return httpx.Response(400,json={'message':self.error})
            self.saved=dict(action_id=args['p_action_id'],environment=args['p_environment'],original_adjustment=args['p_original'],
                reversal_adjustment=args['p_reversal'],purchase_id=OTHER,preview_sha256=args['p_preview_sha256'],
                result=dict(state=self.result_state,cancelled_units='0',restored_units='350000' if self.result_state=='done' else '0',forfeited_units='0'))
            if self.lost:
                raise httpx.ReadTimeout('synthetic lost reversal commit reply')
            return httpx.Response(200,json=self.saved)
        if name=='admin_get_editorlm_refund_reversal_operation':
            return httpx.Response(200,json={'state':'not_confirmed'} if self.pending else {'state':'committed','result':self.saved})
        raise AssertionError(name)

    def fields(self):
        return dict(csrf=self.csrf, environment='sandbox', adjustment_id=self.adjustment,
                    choice='cancel_unused', reason='Reviewed <safely>')

    def decision(self):
        return self.fields() | dict(preview_sha256='c'*64, action_id=str(uuid4()), confirmed='yes')

    def reversal_fields(self,confirmed=False):
        values=dict(csrf=self.csrf,environment='sandbox',original_adjustment=self.adjustment,reversal_adjustment='adj_'+'b'*26,reason='Verified <counter-adjustment>')
        if confirmed:
            values.update(preview_sha256='c'*64,action_id=str(uuid4()),confirmed='yes')
        return values

    def post(self, path, fields, origin=None, suffix=''):
        return self.client.post(PATH + path + suffix, data=fields, headers={'origin': origin or self.origin})

    def test_preview_shows_exact_amounts_and_requires_separate_consent(self):
        response = self.post('/preview', self.fields())
        self.assertEqual(response.status_code, 200)
        self.assertIn('USD 3.33 / USD 10.00', response.text)
        self.assertIn('2.331', response.text)
        self.assertIn('Reviewed &lt;safely&gt;', response.text)
        fields = {k: html.unescape(v) for k, v in hidden_fields(response).items()}
        self.assertEqual(fields['preview_sha256'], 'c'*64)
        self.assertNotIn('confirmed', fields)
        self.assertFalse(any(name == 'admin_decide_editorlm_refund' for name, _ in self.calls))
        self.assertEqual(self.post('/decide', fields | {'confirmed': 'yes'}).status_code, 200)

    def test_authorization_closed_forms_and_csrf_precede_decisions(self):
        self.mfa = True
        for path, fields in (('/preview', self.fields()), ('/decide', self.decision())):
            self.assertEqual(self.post(path, fields).headers['location'], '/admin/mfa')
        self.mfa = False
        for changes in (dict(csrf='forged'), dict(confirmed='no'), dict(choice='all'), dict(extra='bad'),
                        dict(adjustment_id='../bad'), dict(preview_sha256='bad'), dict(environment='<script>')):
            self.assertNotEqual(self.post('/decide', self.decision() | changes).status_code, 200)
        self.assertNotEqual(self.post('/preview', self.fields(), 'https://foreign.example').status_code, 200)
        self.assertNotEqual(self.post('/decide', self.decision(), suffix='?override=true').status_code, 200)
        self.denied = True
        self.assertNotEqual(self.client.get(PATH).status_code, 200)
        self.assertNotEqual(self.post('/decide', self.decision()).status_code, 200)
        self.assertFalse(any(name == 'admin_decide_editorlm_refund' for name, _ in self.calls))

    def test_lost_commit_recovers_exact_action_without_resubmission(self):
        self.lost = True
        fields = self.decision()
        response = self.post('/decide', fields)
        self.assertEqual(response.status_code, 200)
        self.assertIn('recorded and applied', response.text)
        writes = [args for name, args in self.calls if name == 'admin_decide_editorlm_refund']
        self.assertEqual(len(writes), 1)
        self.assertEqual(self.calls[-1], ('admin_get_editorlm_refund_operation', writes[0]))

    def test_uncertain_result_preserves_every_confirmed_field(self):
        self.lost = self.pending = True
        fields = self.decision()
        response = self.post('/decide', fields)
        self.assertEqual(response.status_code, 503)
        retried = {k: html.unescape(v) for k, v in hidden_fields(response).items()}
        self.assertEqual(retried, fields)
        self.assertNotIn('<safely>', response.text)
        self.lost = self.pending = False
        self.assertEqual(self.post('/decide', retried).status_code, 200)
        writes = [args for name, args in self.calls if name == 'admin_decide_editorlm_refund']
        self.assertEqual(writes[0], writes[1])

    def test_changed_preview_is_not_replaced_or_retried(self):
        self.error = 'refund_preview_changed'
        self.assertEqual(self.post('/decide', self.decision()).status_code, 409)
        self.assertEqual(sum(name == 'admin_decide_editorlm_refund' for name, _ in self.calls), 1)
        self.assertFalse(any(name == 'admin_get_editorlm_refund_operation' for name, _ in self.calls))

    def test_queue_separates_environments_and_hides_unsupported_decisions(self):
        self.assertIn('/preview', self.client.get(PATH).text)
        self.assertNotIn(self.adjustment, self.client.get(PATH + '?environment=live').text)
        self.assertNotIn(self.adjustment, self.client.get(PATH + '?offset=50').text)
        for suffix in ('?environment=sandbox&environment=live', '?offset=-1', '?force=true'):
            self.assertNotEqual(self.client.get(PATH + suffix).status_code, 200)
        for update in (dict(status='pending_approval'), dict(action='chargeback'), dict(evidence_conflict=True)):
            original = copy.deepcopy(self.row)
            self.row.update(update)
            self.assertNotIn('/preview', self.client.get(PATH).text)
            self.row = original
        self.row.update(decision=dict(choice='keep', reason='<private>', actor_id=USER, source='administrator', recorded_at='2026-10-10T01:00:00Z'),
                        decision_current=True, work_state='done')
        self.assertIn('&lt;private&gt;', self.client.get(PATH).text)
        self.assertNotIn('/preview', self.client.get(PATH).text)
        self.assertFalse(any(name == 'admin_decide_editorlm_refund' for name, _ in self.calls))

    def test_pending_work_is_not_reported_as_completed_removal(self):
        for state, message in (('waiting_for_holds', 'existing work'), ('waiting_for_upgrade', 'upgrade to be resolved'), ('attention', 'investigation')):
            self.result_state = state
            response = self.post('/decide', self.decision())
            self.assertEqual(response.status_code, 200)
            self.assertIn(message, response.text)
            self.assertNotIn('recorded and applied', response.text)

    def test_provider_chargeback_is_displayed_without_an_administrator_identity(self):
        self.row.update(action='chargeback',decision=dict(choice='cancel_unused',reason='Provider confirmed chargeback',
            actor_id=None,source='provider_chargeback',recorded_at='2026-10-10T01:00:00Z'),decision_current=True,work_state='done')
        response = self.client.get(PATH)
        self.assertEqual(response.status_code,200)
        self.assertIn('Confirmed provider chargeback',response.text)
        self.assertNotIn('/preview',response.text)

    def test_foreign_receipt_and_invalid_evidence_are_rejected(self):
        fields = self.decision()
        self.post('/decide', fields)
        self.saved['adjustment_id'] = 'adj_' + 'b'*26
        with self.assertRaises(AccountFault):
            self.refunds.operation('browser-access', *[fields[k] for k in
                ('environment', 'adjustment_id', 'choice', 'preview_sha256', 'action_id', 'reason')])
        self.quote['allocations'][0]['target_units'] = '2331001'
        with self.assertRaises(AccountFault):
            self.refunds.preview('browser-access', 'sandbox', self.adjustment, 'cancel_unused')
        self.row['raw_provider'] = {'private': 'not-for-html'}
        with self.assertRaises(AccountFault):
            self.refunds.list('browser-access', 'sandbox')

    def test_reversal_preview_requires_consent_and_keeps_access_separate(self):
        response=self.post('/reversal-preview',self.reversal_fields())
        self.assertEqual(response.status_code,200)
        self.assertIn('USD 0.50',response.text)
        self.assertIn('Verified &lt;counter-adjustment&gt;',response.text)
        consent={k:html.unescape(v) for k,v in hidden_fields(response).items()}
        self.assertNotIn('confirmed',consent)
        self.assertFalse(any(name=='admin_reverse_editorlm_refund' for name,_ in self.calls))
        response=self.post('/reverse',consent|{'confirmed':'yes'})
        self.assertEqual(response.status_code,200)
        self.assertIn('Credits restored: 0.35',response.text)
        self.assertIn('Account access has not been changed',response.text)

    def test_reversal_authorization_and_closed_fields(self):
        self.mfa=True
        self.assertEqual(self.post('/reverse',self.reversal_fields(True)).headers['location'],'/admin/mfa')
        self.mfa=False
        for update in (dict(csrf='forged'),dict(confirmed='no'),dict(original_adjustment='../bad'),dict(extra='invalid')):
            self.assertNotEqual(self.post('/reverse',self.reversal_fields(True)|update).status_code,200)
        self.assertNotEqual(self.post('/reversal-preview',self.reversal_fields(),'https://foreign.example').status_code,200)
        self.assertFalse(any(name=='admin_reverse_editorlm_refund' for name,_ in self.calls))

    def test_reversal_lost_reply_recovers_exact_receipt_or_preserves_same_request(self):
        self.lost=True
        fields=self.reversal_fields(True)
        self.assertEqual(self.post('/reverse',fields).status_code,200)
        self.assertEqual(self.calls[-1][0],'admin_get_editorlm_refund_reversal_operation')
        self.assertEqual(self.calls[-1][1],[args for name,args in self.calls if name=='admin_reverse_editorlm_refund'][-1])
        self.pending=True
        response=self.post('/reverse',fields)
        self.assertEqual(response.status_code,503)
        self.assertEqual({k:html.unescape(v) for k,v in hidden_fields(response).items()},fields)

    def test_reversal_invalid_proof_and_foreign_receipts_do_not_confirm_success(self):
        fields=self.reversal_fields(True)
        self.error='refund_reversal_evidence_required'
        self.assertEqual(self.post('/reverse',fields).status_code,409)
        self.error=None
        self.post('/reverse',fields)
        self.saved['original_adjustment']='adj_'+'z'*26
        with self.assertRaises(AccountFault):
            self.refunds.reversal_operation('browser-access',*[fields[k] for k in
                ('environment','original_adjustment','reversal_adjustment','preview_sha256','action_id','reason')])
        self.reverse_quote['allocations'][0]['target_units']='350001'
        with self.assertRaises(AccountFault):
            self.refunds.reversal_preview('browser-access','sandbox',self.adjustment,'adj_'+'b'*26)

    def test_pending_reversal_does_not_claim_restoration(self):
        self.result_state='waiting_for_holds'
        response=self.post('/reverse',self.reversal_fields(True))
        self.assertEqual(response.status_code,200)
        self.assertIn('still pending work or review',response.text)
        self.assertIn('Credits restored: 0',response.text)


if __name__ == '__main__':
    unittest.main()
