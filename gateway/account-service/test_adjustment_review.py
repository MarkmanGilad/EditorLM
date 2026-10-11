"""Closed provider comparisons and exact consent/recovery for evidence review."""
from copy import deepcopy
import html
import json
import unittest
from uuid import uuid4

import httpx

from account_gateway import AccountFault
from adjustment_review import AdjustmentReview, review_arguments
from adjustment_review_routes import PATH
from paddle_adjustment import adjustment_observation
from test_paddle_adjustment import adjustment
from test_admin_web import hidden_fields
from test_browser import USER, OTHER
import test_refund_admin as fixture


class ReviewTests(unittest.TestCase):
    def setUp(self):
        fixture.RefundAdminTests.setUp(self)
        p=adjustment_observation(adjustment()|{'id':self.adjustment})
        self.quote=dict(environment='sandbox',adjustment_id=self.adjustment,read_id=OTHER,request_id=OTHER,account_id=USER,
            purchase_id=OTHER,recorded_at='2026-10-10T01:00:00Z',previous_projection=deepcopy(p),previous_sha256='a'*64,
            projection=p,projection_sha256='b'*64,refund_basis='d'*64,has_credit_decision=True,preview_sha256='c'*64)
        self.service=AdjustmentReview(self.gateway)

    def rpc(self,request):
        name=request.url.path.rsplit('/',1)[-1]
        if name not in {'admin_preview_editorlm_adjustment_review','admin_accept_editorlm_adjustment_evidence','admin_get_editorlm_adjustment_review_operation'}:
            return fixture.RefundAdminTests.rpc(self,request)
        args=json.loads(request.content);self.calls.append((name,args))
        if self.error:
            return httpx.Response(400,json={'message':self.error})
        if name=='admin_preview_editorlm_adjustment_review':
            return httpx.Response(200,json=deepcopy(self.quote))
        if name=='admin_accept_editorlm_adjustment_evidence':
            self.saved=dict(action_id=args['p_action_id'],environment=args['p_environment'],adjustment_id=args['p_adjustment'],
                read_id=args['p_read'],account_id=USER,preview_sha256=args['p_preview_sha256'],financial_review_required=True,account_status='suspended')
            if self.lost:
                raise httpx.ReadTimeout('synthetic lost review commit reply')
            return httpx.Response(200,json=self.saved)
        return httpx.Response(200,json={'state':'not_confirmed'} if self.pending else {'state':'committed','result':self.saved})

    def fields(self,confirmed=False):
        fields=dict(csrf=self.csrf,environment='sandbox',adjustment_id=self.adjustment,read_id=OTHER,reason='Reviewed <facts>')
        if confirmed:
            fields.update(preview_sha256='c'*64,action_id=str(uuid4()),confirmed='yes')
        return fields

    def post(self,fields,suffix='',origin=None):
        return self.client.post(PATH+suffix,data=fields,headers={'origin':origin or self.origin})

    def test_comparison_and_separate_consent(self):
        response=self.post(self.fields(),'/preview')
        self.assertEqual(response.status_code,200,response.text)
        for value in ('Previously used evidence','Fresh evidence to accept','Reviewed &lt;facts&gt;','without changing credits'):
            self.assertIn(value,response.text)
        fields={k:html.unescape(v) for k,v in hidden_fields(response).items()}
        self.assertNotIn('confirmed',fields)
        self.assertFalse(any(name=='admin_accept_editorlm_adjustment_evidence' for name,_ in self.calls))
        response=self.post(fields|{'confirmed':'yes'})
        self.assertEqual(response.status_code,200)
        self.assertIn('Financial review is still required',response.text)

    def test_identity_mfa_closed_forms_and_csrf(self):
        self.mfa=True
        self.assertEqual(self.post(self.fields(),'/preview').headers['location'],'/admin/mfa')
        self.assertEqual(self.post(self.fields(True)).headers['location'],'/admin/mfa')
        self.mfa=False
        for patch in ({'csrf':'invalid'},{'confirmed':'no'},{'read_id':'bad'},{'extra':'bad'},{'preview_sha256':'invalid'}):
            self.assertNotEqual(self.post(self.fields(True)|patch).status_code,200)
        self.assertNotEqual(self.post(self.fields(True),origin='https://foreign.example').status_code,200)
        self.assertNotEqual(self.post(self.fields(True),'?bypass=1').status_code,200)
        self.denied=True
        self.assertNotEqual(self.post(self.fields(True)).status_code,200)
        self.assertFalse(any(name=='admin_accept_editorlm_adjustment_evidence' for name,_ in self.calls))

    def test_exact_recovery_and_uncertain_retry(self):
        self.lost=True;fields=self.fields(True)
        response=self.post(fields)
        self.assertEqual(response.status_code,200,response.text)
        writes=[args for name,args in self.calls if name=='admin_accept_editorlm_adjustment_evidence']
        self.assertEqual(len(writes),1)
        self.assertEqual(self.calls[-1],('admin_get_editorlm_adjustment_review_operation',writes[0]))
        self.pending=True
        response=self.post(fields)
        self.assertEqual(response.status_code,503)
        self.assertEqual({k:html.unescape(v) for k,v in hidden_fields(response).items()},fields)

    def test_stale_unrequested_and_already_reviewed_evidence(self):
        for code in ('adjustment_review_stale','adjustment_fresh_read_required','adjustment_review_already_recorded','adjustment_review_not_needed'):
            self.error=code
            self.assertEqual(self.post(self.fields(),'/preview').status_code,409)
            self.assertEqual(self.post(self.fields(True)).status_code,409)

    def test_closed_projection_and_receipt_binding(self):
        original=deepcopy(self.quote)
        for patch in ({'total_minor':'999999'},{'customer_id':'ctm_'+'z'*26},{'private_reason':'secret'}, {'items':[]}):
            self.quote=deepcopy(original);self.quote['projection'].update(patch)
            with self.assertRaises(AccountFault):
                self.service.preview('browser-access','sandbox',self.adjustment,OTHER)
        args=review_arguments('sandbox',self.adjustment,OTHER,'c'*64,str(uuid4()),'Review')
        self.service.accept('browser-access',args)
        self.saved['read_id']=USER
        with self.assertRaises(AccountFault):
            self.service.operation('browser-access',args)


if __name__=='__main__':
    unittest.main()
