"""Real refund HTTP forms and authenticated SQL with a lost commit response."""
import html
import json
import secrets
from contextlib import closing

import httpx
from fastapi.testclient import TestClient

from account_gateway import AccountGateway
from auth_provider import AuthSession
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserSessions
from email_signin import EmailSignIn
from refund_admin_routes import PATH
from test_admin_web import hidden_fields
from test_auth import MemoryStore
from test_browser import BrowserProvider
from web_app import create_app


def verify_refund_website(db, authorized, adjustment, owner, admin, *, original_adjustment=None, resolving=False,warning_reversal=None,rechecking=False,review_read=None,correcting=False,expected_ledger_delta=None,expect_invoice_lines=False):
    reversing = original_adjustment is not None
    apply_rpc = 'admin_reverse_editorlm_refund' if reversing else 'admin_decide_editorlm_refund'
    receipt_rpc = 'admin_get_editorlm_refund_reversal_operation' if reversing else 'admin_get_editorlm_refund_operation'
    preview_path = '/reversal-preview' if reversing else '/preview'
    apply_path = '/reverse' if reversing else '/decide'
    if resolving:
        apply_rpc, receipt_rpc = 'admin_resolve_editorlm_dispute', 'admin_get_editorlm_dispute_resolution_operation'
        preview_path, apply_path = '/dispute-preview', '/resolve-dispute'
    if rechecking:
        apply_rpc, receipt_rpc = 'admin_request_editorlm_adjustment_recheck', 'admin_get_editorlm_adjustment_recheck_operation'
        preview_path, apply_path = '/evidence/recheck/preview', '/evidence/recheck'
    if review_read:
        apply_rpc,receipt_rpc='admin_accept_editorlm_adjustment_evidence','admin_get_editorlm_adjustment_review_operation'
        preview_path,apply_path='/evidence/review/preview','/evidence/review'
    if correcting:
        apply_rpc,receipt_rpc='admin_correct_editorlm_refund','admin_get_editorlm_refund_correction_operation'
        preview_path,apply_path='/correction/preview','/correction'
    routes = {
        'get_editorlm_admin_context': ('select public.get_editorlm_admin_context()', ()),
        'admin_get_editorlm_refund_queue': ('select public.admin_get_editorlm_refund_queue(%s,%s,%s)', ('p_environment','p_offset','p_limit')),
        'admin_get_editorlm_adjustment_evidence': ('select public.admin_get_editorlm_adjustment_evidence(%s,%s,%s,%s)', ('p_environment','p_adjustment','p_offset','p_limit')),
        'admin_preview_editorlm_refund': ('select public.admin_preview_editorlm_refund(%s,%s,%s)', ('p_environment','p_adjustment','p_choice')),
        'admin_decide_editorlm_refund': ('select public.admin_decide_editorlm_refund(%s,%s,%s,%s,%s,%s)',
            ('p_environment','p_adjustment','p_choice','p_preview_sha256','p_action_id','p_reason')),
        'admin_get_editorlm_refund_operation': ('select public.admin_get_editorlm_refund_operation(%s,%s,%s,%s,%s,%s)',
            ('p_environment','p_adjustment','p_choice','p_preview_sha256','p_action_id','p_reason')),
        'admin_preview_editorlm_refund_reversal': ('select public.admin_preview_editorlm_refund_reversal(%s,%s,%s)',('p_environment','p_original','p_reversal')),
        'admin_reverse_editorlm_refund': ('select public.admin_reverse_editorlm_refund(%s,%s,%s,%s,%s,%s)',
            ('p_environment','p_original','p_reversal','p_preview_sha256','p_action_id','p_reason')),
        'admin_get_editorlm_refund_reversal_operation': ('select public.admin_get_editorlm_refund_reversal_operation(%s,%s,%s,%s,%s,%s)',
            ('p_environment','p_original','p_reversal','p_preview_sha256','p_action_id','p_reason')),
    }
    routes.update({
        'admin_get_editorlm_refund_correction_history': ('select public.admin_get_editorlm_refund_correction_history(%s,%s,%s,%s)',
            ('p_environment','p_original','p_offset','p_limit')),
        'admin_preview_editorlm_refund_correction': ('select public.admin_preview_editorlm_refund_correction(%s,%s)',('p_environment','p_original')),
        'admin_correct_editorlm_refund': ('select public.admin_correct_editorlm_refund(%s,%s,%s,%s,%s)',
            ('p_environment','p_original','p_preview_sha256','p_action_id','p_reason')),
        'admin_get_editorlm_refund_correction_operation': ('select public.admin_get_editorlm_refund_correction_operation(%s,%s,%s,%s,%s)',
            ('p_environment','p_original','p_preview_sha256','p_action_id','p_reason')),
        'admin_preview_editorlm_adjustment_review': ('select public.admin_preview_editorlm_adjustment_review(%s,%s,%s)',('p_environment','p_adjustment','p_read')),
        'admin_accept_editorlm_adjustment_evidence': ('select public.admin_accept_editorlm_adjustment_evidence(%s,%s,%s,%s,%s,%s)',
            ('p_environment','p_adjustment','p_read','p_preview_sha256','p_action_id','p_reason')),
        'admin_get_editorlm_adjustment_review_operation': ('select public.admin_get_editorlm_adjustment_review_operation(%s,%s,%s,%s,%s,%s)',
            ('p_environment','p_adjustment','p_read','p_preview_sha256','p_action_id','p_reason')),
        'admin_preview_editorlm_adjustment_recheck': ('select public.admin_preview_editorlm_adjustment_recheck(%s,%s)',('p_environment','p_adjustment')),
        'admin_request_editorlm_adjustment_recheck': ('select public.admin_request_editorlm_adjustment_recheck(%s,%s,%s,%s,%s)',
            ('p_environment','p_adjustment','p_preview_sha256','p_action_id','p_reason')),
        'admin_get_editorlm_adjustment_recheck_operation': ('select public.admin_get_editorlm_adjustment_recheck_operation(%s,%s,%s,%s,%s)',
            ('p_environment','p_adjustment','p_preview_sha256','p_action_id','p_reason')),
        'admin_preview_editorlm_dispute_resolution': ('select public.admin_preview_editorlm_dispute_resolution(%s,%s,%s)',('p_environment','p_original','p_reversal')),
        'admin_resolve_editorlm_dispute': ('select public.admin_resolve_editorlm_dispute(%s,%s,%s,%s,%s,%s)',
            ('p_environment','p_original','p_preview_sha256','p_action_id','p_reason','p_reversal')),
        'admin_get_editorlm_dispute_resolution_operation': ('select public.admin_get_editorlm_dispute_resolution_operation(%s,%s,%s,%s,%s,%s)',
            ('p_environment','p_original','p_preview_sha256','p_action_id','p_reason','p_reversal')),
    })
    calls, writes = [], []
    def transport(request):
        assert request.url.host == '127.0.0.1' and request.headers['authorization'] == 'Bearer refund-admin-probe'
        name = request.url.path.rsplit('/', 1)[-1]
        args = json.loads(request.content)
        sql, keys = routes[name]
        assert set(args) == set(keys)
        values = tuple(args[key] for key in keys)
        calls.append((name, values))
        result = authorized(sql, values)
        if name == apply_rpc:
            writes.append(values)
            raise httpx.ReadTimeout('synthetic lost reply after real SQL commit')
        return httpx.Response(200, json=result)

    now, origin = 1000000, 'https://app.editorlm.com'
    class AdminProvider(BrowserProvider):
        def verified_user(self, token):
            assert token == 'refund-admin-probe'
            return super().verified_user(token) | {'id': admin}
    store, provider = MemoryStore(lambda: now), AdminProvider()
    sessions = BrowserSessions(store, provider, clock=lambda: now)
    with store.transaction() as tx:
        cookie = sessions.issue(tx, AuthSession('refund-admin-probe', 'refresh-probe', 3600, admin), 'en')
    context = sessions.read(cookie)
    with closing(AccountGateway('http://127.0.0.1', 'sb_publishable_fixture', local_test=True,
                        ledger_unit='microcredits', transport=httpx.MockTransport(transport))) as gateway:
        app = create_app(EmailSignIn(store, provider, secrets.token_bytes(32), clock=lambda: now), origin, gateway)
        with TestClient(app, base_url=origin, follow_redirects=False) as client:
            client.cookies.set(SESSION_COOKIE, cookie)
            assert client.get(PATH).status_code == 200
            history=client.get(PATH+'/evidence',params={'environment':'sandbox','adjustment_id':adjustment})
            assert history.status_code==200 and 'Read history does not resolve' in history.text,history.text
            fields = dict(csrf=context.csrf, environment='sandbox', adjustment_id=adjustment,
                          choice='cancel_unused', reason='Real SQL review <escaped>')
            if rechecking or review_read:
                fields.pop('choice')
            if review_read:
                fields['read_id']=review_read
            if correcting:
                fields.pop('choice')
                fields['original_adjustment']=fields.pop('adjustment_id')
            if reversing:
                fields = dict(csrf=context.csrf,environment='sandbox',original_adjustment=original_adjustment,
                              reversal_adjustment=adjustment,reason='Real SQL review <escaped>')
            if resolving:
                fields = dict(csrf=context.csrf,environment='sandbox',original_adjustment=adjustment,reversal_adjustment=warning_reversal or '',reason='Real SQL review <escaped>')
            headers = {'origin': origin}
            before = db.execute('select count(*) from public.credit_ledger').fetchone()[0]
            denied = client.post(PATH + preview_path, data=fields | {'csrf': 'invalid'}, headers=headers)
            assert denied.status_code != 200 and not writes
            response = client.post(PATH + preview_path, data=fields, headers=headers)
            assert response.status_code == 200, response.text
            if expect_invoice_lines:
                assert 'Refund effect by invoice item' in response.text and 'Capability add-on' in response.text,response.text
            assert str(owner) in response.text and '&lt;escaped&gt;' in response.text
            assert db.execute('select count(*) from public.credit_ledger').fetchone()[0] == before
            consent = {key: html.unescape(value) for key, value in hidden_fields(response).items()} | {'confirmed': 'yes'}
            for _ in range(2):
                response = client.post(PATH + apply_path, data=consent, headers=headers)
                expected = 'Evidence accepted' if review_read else 'The read request was recorded' if rechecking else 'Dispute review recorded' if resolving else 'Counter-adjustment applied' if reversing else 'recorded and applied'
                assert response.status_code == 200 and expected in response.text, response.text
                assert calls[-1][0] == receipt_rpc
                assert calls[-1][1] == writes[-1]
            assert writes[0] == writes[1]
            table = 'refund_credit_corrections' if correcting else 'adjustment_reviewed_observations' if review_read else 'adjustment_recheck_requests' if rechecking else 'payment_dispute_resolutions' if resolving else 'refund_credit_reversals' if reversing else 'refund_credit_decisions'
            column = 'original_adjustment' if resolving else 'adjustment_id'
            if correcting:
                assert db.execute('select count(*) from editorlm_private.refund_credit_corrections where original_action='
                    '(select action_id from editorlm_private.refund_credit_decisions where adjustment_id=%s)',(adjustment,)).fetchone()[0]==1
            else:
                assert db.execute('select count(*) from editorlm_private.'+table+' where '+column+'=%s', (adjustment,)).fetchone()[0] == 1
            delta=(0 if resolving or rechecking or review_read else 1) if expected_ledger_delta is None else expected_ledger_delta
            assert db.execute('select count(*) from public.credit_ledger').fetchone()[0] == before+delta
            queue = client.get(PATH)
            assert queue.status_code == 200
            if not rechecking and not review_read and not correcting:
                assert 'Real SQL review &lt;escaped&gt;' in queue.text
            elif rechecking:
                assert db.execute('select reason from editorlm_private.adjustment_recheck_requests where action_id=%s',
                    (consent['action_id'],)).fetchone()[0]=='Real SQL review <escaped>'
            elif correcting:
                assert db.execute('select reason from editorlm_private.refund_credit_corrections where action_id=%s',
                    (consent['action_id'],)).fetchone()[0]=='Real SQL review <escaped>'
                assert 'Financial correction history' in queue.text
                correction_history=client.get(PATH+'/correction/history',params=dict(environment='sandbox',original_adjustment=adjustment))
                assert correction_history.status_code==200,correction_history.text
                assert 'Real SQL review &lt;escaped&gt;' in correction_history.text and 'At confirmation: Applied' in correction_history.text
    print('PASS real refund '+('correction ' if correcting else 'evidence review ' if review_read else 'fresh read ' if rechecking else 'dispute resolution ' if resolving else 'reversal ' if reversing else '')+'HTTP and MFA SQL bind preview consent, preserve exact replay and recover a lost committed decision')
