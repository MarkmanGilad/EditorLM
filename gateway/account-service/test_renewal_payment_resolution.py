"""MFA review UI and strict receipts, with synthetic RPCs and no provider calls."""
from copy import deepcopy
import html
import json
import secrets
import unittest
from uuid import uuid4

import httpx
from fastapi.testclient import TestClient

from account_gateway import AccountGateway,AccountFault
from auth_provider import AuthSession
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserSessions
from email_signin import EmailSignIn
from renewal_payment_resolution import RenewalPaymentResolution,arguments
from renewal_payment_resolution_routes import PATH
from test_admin_web import hidden_fields
from test_auth import MemoryStore
from test_browser import BrowserProvider,USER,OTHER
from web_app import create_app


class RenewalPaymentResolutionTests(unittest.TestCase):
    def setUp(self):
        self.calls=[];self.mfa=False;self.denied=False;self.lost=False;self.pending=False;self.error=None;self.override=None;self.saved=None
        self.row=dict(purchase_id=OTHER,account_id=USER,transaction_id='txn_'+'a'*26,environment='sandbox',
            amount_minor='500',refund_minor='500',recorded_at='2026-10-10T00:00:00Z',coverage='withdrawn_full_payment')
        self.preview={k:self.row[k] for k in ('purchase_id','account_id','transaction_id','environment','amount_minor','refund_minor')}
        self.preview|=dict(subscription_id='sub_'+'s'*26,facts_sha256='a'*64,refund_basis='b'*64,preview_sha256='c'*64,
            proofs=[dict(read_id=str(uuid4()),adjustment_id='adj_'+'a'*26,provider_updated_at='2026-10-10T00:00:00Z',
                projection_sha256='d'*64,recorded_at='2026-10-10T00:01:00Z')])
        self.gateway=AccountGateway('http://127.0.0.1','sb_publishable_fixture',local_test=True,ledger_unit='microcredits',transport=httpx.MockTransport(self.rpc))
        self.addCleanup(self.gateway.close)
        now=1_800_000_000
        store=MemoryStore(clock=lambda:now);provider=BrowserProvider();sessions=BrowserSessions(store,provider,clock=lambda:now)
        with store.transaction() as tx:cookie=sessions.issue(tx,AuthSession('browser-access','browser-refresh',3600,USER),'en')
        self.csrf=sessions.read(cookie).csrf;self.origin='https://app.editorlm.com'
        self.client=self.enterContext(TestClient(create_app(EmailSignIn(store,provider,secrets.token_bytes(32),clock=lambda:now),
            self.origin,self.gateway),base_url=self.origin,follow_redirects=False))
        self.client.cookies.set(SESSION_COOKIE,cookie)

    def rpc(self,request):
        name=request.url.path.rsplit('/',1)[-1];args=json.loads(request.content);self.calls.append((name,args))
        self.assertEqual(request.headers['authorization'],'Bearer browser-access')
        if name=='get_editorlm_admin_context':
            return httpx.Response(403,json={'message':'admin_required'}) if self.denied else httpx.Response(200,json={'mfa_required':self.mfa})
        if self.error:return httpx.Response(400,json={'message':self.error})
        if name=='admin_get_editorlm_renewal_payment_queue':
            result={'total':1,'items':[deepcopy(self.row)] if args['p_offset']==0 else []}
        elif name=='admin_preview_editorlm_renewal_payment_resolution':result=deepcopy(self.preview)
        elif name=='admin_resolve_editorlm_renewal_payment':
            self.saved=dict(action_id=args['p_action_id'],purchase_id=args['p_purchase'],preview_sha256=args['p_preview_sha256'],
                state='recorded',recorded_at='2026-10-10T00:02:00Z')
            if self.lost:raise httpx.ReadTimeout('synthetic committed reply lost')
            result=self.saved
        elif name=='admin_get_editorlm_renewal_payment_resolution_operation':
            result={'state':'not_confirmed'} if self.pending else {'state':'committed','result':self.saved}
        else:raise AssertionError(name)
        return httpx.Response(200,json=result if self.override is None else self.override)

    def values(self):
        return dict(csrf=self.csrf,purchase_id=OTHER,reason='Verified refund <private>',
            preview_sha256='c'*64,action_id=str(uuid4()),confirmed='yes')

    def post(self,values,path='/resolve',origin=None):
        return self.client.post(PATH+path,data=values,headers={'origin':origin or self.origin})

    def test_mfa_origin_csrf_and_closed_fields_precede_resolution(self):
        self.mfa=True
        self.assertEqual(self.post(self.values()).headers['location'],'/admin/mfa')
        self.assertEqual(self.client.get(PATH).headers['location'],'/admin/mfa')
        self.mfa=False
        for bad in ({'csrf':'bad'},{'confirmed':'no'},{'extra':'bad'},{'purchase_id':'../bad'}):
            self.assertNotEqual(self.post(self.values()|bad).status_code,200)
        self.assertNotEqual(self.post(self.values(),origin='https://foreign.invalid').status_code,200)
        self.denied=True
        self.assertNotEqual(self.client.get(PATH).status_code,200)
        self.assertNotEqual(self.post(self.values()).status_code,200)
        self.assertNotIn('admin_resolve_editorlm_renewal_payment',[name for name,_ in self.calls])

    def test_preview_does_not_resolve_and_escapes_reason(self):
        values={k:v for k,v in self.values().items() if k in ('csrf','purchase_id','reason')}
        response=self.post(values,path='/preview')
        self.assertEqual(response.status_code,200)
        self.assertIn('&lt;private&gt;',response.text)
        self.assertIn('Verified full refund',response.text)
        self.assertIn('Payments awaiting financial review',response.text)
        fields={k:html.unescape(v) for k,v in hidden_fields(response).items()}
        self.assertEqual(fields['purchase_id'],OTHER)
        self.assertEqual(fields['preview_sha256'],'c'*64)
        self.assertNotIn('admin_resolve_editorlm_renewal_payment',[name for name,_ in self.calls])
        self.error='renewal_payment_full_refund_required'
        self.assertEqual(self.post(values,path='/preview').status_code,409)

    def test_lost_commit_uses_receipt_once_and_unknown_result_keeps_identity(self):
        self.lost=True;values=self.values()
        response=self.post(values)
        self.assertEqual(response.status_code,200)
        self.assertEqual([name for name,_ in self.calls].count('admin_resolve_editorlm_renewal_payment'),1)
        self.assertEqual([name for name,_ in self.calls].count('admin_get_editorlm_renewal_payment_resolution_operation'),1)
        self.pending=True
        response=self.post(values)
        self.assertEqual(response.status_code,503)
        retry={k:html.unescape(v) for k,v in hidden_fields(response).items()}
        self.assertEqual(retry,values)

    def test_stale_evidence_rejects_instead_of_dismissing_review(self):
        for error in ('renewal_payment_review_stale','adjustment_fresh_read_required','refund_evidence_conflict','action_conflict'):
            self.error=error
            self.assertEqual(self.post(self.values()).status_code,409)
        self.assertNotIn('admin_get_editorlm_renewal_payment_resolution_operation',[name for name,_ in self.calls])

    def test_preview_and_receipt_contract_reject_foreign_or_incomplete_evidence(self):
        service=RenewalPaymentResolution(self.gateway)
        for change in ({'purchase_id':str(uuid4())},{'refund_minor':'499'},{'proofs':[]},{'secret':'unexpected'},
                {'proofs':[self.preview['proofs'][0]|{'projection':{'private':'forbidden'}}]}):
            self.override=self.preview|change
            with self.assertRaisesRegex(AccountFault,'account_response_invalid'):service.preview('browser-access',OTHER)
        args=arguments(OTHER,'c'*64,str(uuid4()),'reason')
        self.override={'state':'committed','result':{'action_id':str(uuid4()),'purchase_id':OTHER,'preview_sha256':'c'*64,
            'state':'recorded','recorded_at':'2026-10-10T00:02:00Z'}}
        with self.assertRaisesRegex(AccountFault,'account_response_invalid'):service.operation('browser-access',args)

    def test_queue_is_read_only_and_validates_environment_and_pagination(self):
        response=self.client.get(PATH)
        self.assertEqual(response.status_code,200)
        self.assertIn(self.row['transaction_id'],response.text)
        self.assertEqual(self.client.get(PATH+'?offset=50').status_code,200)
        self.assertNotEqual(self.client.get(PATH+'?offset=-1').status_code,200)
        self.assertNotEqual(self.client.get(PATH+'?environment=live').status_code,200)
        self.assertNotEqual(self.client.get(PATH+'?offset=0&offset=1').status_code,200)
        self.assertNotIn('admin_resolve_editorlm_renewal_payment',[name for name,_ in self.calls])


if __name__=='__main__':unittest.main()
