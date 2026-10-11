"""Dispute HTTP consent and strict receipt recovery with synthetic SQL transport."""
import copy
import html
import json
import unittest

import httpx

from account_gateway import AccountFault
from dispute_admin import DisputeAdmin, receipt
from refund_admin_routes import PATH
from test_admin_web import hidden_fields
import test_refund_admin as refund_fixture
from test_browser import USER, OTHER


class DisputeAdminTests(unittest.TestCase):
    def setUp(self):
        refund_fixture.RefundAdminTests.setUp(self)
        self.dispute_quote = dict(environment='sandbox',original_adjustment=self.adjustment,purchase_id=OTHER,
            account_id=USER,account_status='suspended',refund_basis='b'*64,preview_sha256='c'*64,
            refunded_minor='0',denominator_minor='1000',reversal_adjustment=None,
            entitlement_disposition='existing_rights_unchanged',holds=[dict(adjustment_id=self.adjustment,
            observed_at='2026-10-10T01:00:00Z',observation_sha256='a'*64)])
        self.disputes=DisputeAdmin(self.gateway)
        self.fields=dict(csrf=self.csrf,environment='sandbox',original_adjustment=self.adjustment,reversal_adjustment='',reason='Reviewed <evidence>')

    def rpc(self,request):
        name=request.url.path.rsplit('/',1)[-1]
        if name not in {'admin_preview_editorlm_dispute_resolution','admin_resolve_editorlm_dispute','admin_get_editorlm_dispute_resolution_operation'}:
            return refund_fixture.RefundAdminTests.rpc(self,request)
        self.assertEqual(request.url.host,'127.0.0.1')
        self.assertEqual(request.headers['authorization'],'Bearer browser-access')
        args=json.loads(request.content)
        self.calls.append((name,args))
        if name=='admin_preview_editorlm_dispute_resolution':
            return httpx.Response(200,json=copy.deepcopy(self.dispute_quote))
        if name=='admin_get_editorlm_dispute_resolution_operation':
            return httpx.Response(200,json={'state':'not_confirmed'} if self.pending else {'state':'committed','result':self.saved})
        if self.error:
            return httpx.Response(400,json={'message':self.error})
        self.saved=dict(action_id=args['p_action_id'],environment=args['p_environment'],original_adjustment=args['p_original'],
            account_id=USER,preview_sha256=args['p_preview_sha256'],released_holds=1,remaining_holds=0,account_status='suspended',reversal_adjustment=args['p_reversal'])
        if self.lost:
            raise httpx.ReadTimeout('synthetic resolution lost reply')
        return httpx.Response(200,json=self.saved)

    def post(self,path,fields):
        return self.client.post(PATH+path,data=fields,headers={'origin':self.origin})

    def consent(self):
        response=self.post('/dispute-preview',self.fields)
        self.assertEqual(response.status_code,200,response.text)
        self.assertIn('&lt;evidence&gt;',response.text)
        self.assertIn('does not reactivate',response.text)
        self.assertFalse(any(name=='admin_resolve_editorlm_dispute' for name,_ in self.calls))
        return {k:html.unescape(v) for k,v in hidden_fields(response).items()}|{'confirmed':'yes'}

    def test_preview_separate_consent_and_exact_lost_receipt(self):
        fields=self.consent()
        denied=self.post('/resolve-dispute',fields|{'confirmed':'no'})
        self.assertNotEqual(denied.status_code,200)
        self.lost=True
        response=self.post('/resolve-dispute',fields)
        self.assertEqual(response.status_code,200,response.text)
        self.assertIn('Dispute review recorded',response.text)
        self.assertIn('Account access has not been changed',response.text)
        self.assertEqual(self.calls[-1][0],'admin_get_editorlm_dispute_resolution_operation')
        self.assertEqual(self.calls[-1][1],self.calls[-2][1])

    def test_unknown_outcome_preserves_the_same_action(self):
        fields=self.consent()
        self.lost=self.pending=True
        response=self.post('/resolve-dispute',fields)
        self.assertEqual(response.status_code,503,response.text)
        retry={k:html.unescape(v) for k,v in hidden_fields(response).items()}
        self.assertEqual(retry,fields)
        self.pending=False
        self.assertEqual(self.post('/resolve-dispute',retry).status_code,200)
        writes=[args for name,args in self.calls if name=='admin_resolve_editorlm_dispute']
        self.assertEqual(writes[0],writes[1])

    def test_mfa_origin_csrf_and_closed_fields(self):
        self.mfa=True
        self.assertEqual(self.post('/dispute-preview',self.fields).headers['location'],'/admin/mfa')
        self.assertFalse(any(name.startswith('admin_preview_editorlm_dispute') for name,_ in self.calls))
        self.mfa=False
        for fields in (self.fields|{'csrf':'bad'},self.fields|{'activate':'yes'}):
            self.assertNotEqual(self.post('/dispute-preview',fields).status_code,200)
        self.assertNotEqual(self.client.post(PATH+'/dispute-preview',data=self.fields,headers={'origin':'https://invalid.example'}).status_code,200)
        self.denied=True
        self.assertNotEqual(self.post('/dispute-preview',self.fields).status_code,200)

    def test_changed_evidence_and_invalid_or_foreign_receipt(self):
        fields=self.consent()
        self.error='dispute_preview_changed'
        self.assertEqual(self.post('/resolve-dispute',fields).status_code,409)
        self.error=None
        self.assertEqual(self.post('/resolve-dispute',fields).status_code,200)
        args=next(args for name,args in reversed(self.calls) if name=='admin_resolve_editorlm_dispute')
        for change in ({'original_adjustment':'adj_'+'z'*26},{'released_holds':True},{'remaining_holds':-1},{'account_status':'reopened'}):
            with self.assertRaises(AccountFault):
                receipt(self.saved|change,args)
        self.dispute_quote['holds']*=2
        with self.assertRaises(AccountFault):
            self.disputes.preview('browser-access','sandbox',self.adjustment)

    def test_partial_and_full_refunds_show_the_actual_rights_disposition(self):
        for amount,disposition,message in [('300','retained_partial_payment','original service period remains valid'),
                ('1000','withdrawn_full_payment','no longer provides service rights')]:
            self.dispute_quote.update(refunded_minor=amount,entitlement_disposition=disposition)
            response=self.post('/dispute-preview',self.fields)
            self.assertEqual(response.status_code,200,response.text)
            self.assertIn(message,response.text)
        self.dispute_quote['entitlement_disposition']='existing_rights_unchanged'
        with self.assertRaises(AccountFault):
            self.disputes.preview('browser-access','sandbox',self.adjustment)

    def test_warning_pair_is_bound_to_preview_consent_and_lost_receipt(self):
        reversal='adj_'+'w'*26
        self.dispute_quote['reversal_adjustment']=reversal
        self.fields['reversal_adjustment']=reversal
        fields=self.consent()
        self.assertEqual(fields['reversal_adjustment'],reversal)
        self.lost=True
        self.assertEqual(self.post('/resolve-dispute',fields).status_code,200)
        self.assertEqual(self.calls[-1][1]['p_reversal'],reversal)
        with self.assertRaises(AccountFault):
            receipt(self.saved|{'reversal_adjustment':self.adjustment},self.calls[-1][1])
        with self.assertRaises(AccountFault):
            self.disputes.preview('browser-access','sandbox',self.adjustment,self.adjustment)


if __name__=='__main__':
    unittest.main()
