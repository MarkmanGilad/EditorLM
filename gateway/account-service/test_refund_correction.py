"""Financial correction consent binds immutable original choice and exact retry."""
from copy import deepcopy
import html
import json
import unittest
from uuid import uuid4

import httpx

from account_gateway import AccountFault
from refund_correction_admin import RefundCorrectionAdmin,correction_arguments
from refund_correction_routes import PATH
from paddle_adjustment import adjustment_observation
from test_paddle_adjustment import adjustment
from test_admin_web import hidden_fields
from test_browser import USER,OTHER
import test_refund_admin as fixture


class CorrectionTests(unittest.TestCase):
    def setUp(self):
        fixture.RefundAdminTests.setUp(self)
        projection=adjustment_observation(adjustment()|{'id':self.adjustment})
        self.quote=dict(environment='sandbox',original_adjustment=self.adjustment,original_action=OTHER,purchase_id=OTHER,account_id=USER,
            choice='cancel_unused',previous_refund_minor='300',net_refund_minor='200',denominator_minor='1000',cumulative_cancel_minor='200',
            reversal_actions=[],evidence=[dict(read_id=OTHER,adjustment_id=self.adjustment,provider_updated_at=projection['updated_at'],
                projection_sha256='b'*64,projection=projection,recorded_at='2026-10-10T01:00:00Z')],
            allocations=[dict(id=OTHER,expires_at='2026-11-10T01:00:00Z',credit_units='7000000',used_units='0',reserved_units='0',
                cancelled_units='2100000',refunded_units='2100000',target_units='1400000')],
            refund_basis='d'*64,account_status='active',preview_sha256='c'*64)
        self.service=RefundCorrectionAdmin(self.gateway)

    def rpc(self,request):
        name=request.url.path.rsplit('/',1)[-1]
        if name not in {'admin_preview_editorlm_refund_correction','admin_correct_editorlm_refund','admin_get_editorlm_refund_correction_operation'}:
            return fixture.RefundAdminTests.rpc(self,request)
        args=json.loads(request.content);self.calls.append((name,args))
        if self.error:
            return httpx.Response(400,json={'message':self.error})
        if name=='admin_preview_editorlm_refund_correction':
            return httpx.Response(200,json=deepcopy(self.quote))
        if name=='admin_correct_editorlm_refund':
            self.saved=dict(action_id=args['p_action_id'],environment=args['p_environment'],original_adjustment=args['p_original'],
                purchase_id=OTHER,preview_sha256=args['p_preview_sha256'],net_refund_minor='200',
                result=dict(state=self.result_state,cancelled_units='0',restored_units='700000',forfeited_units='0'))
            if self.lost:
                raise httpx.ReadTimeout('synthetic correction lost reply')
            return httpx.Response(200,json=self.saved)
        return httpx.Response(200,json={'state':'not_confirmed'} if self.pending else {'state':'committed','result':self.saved})

    def fields(self,confirmed=False):
        fields=dict(csrf=self.csrf,environment='sandbox',original_adjustment=self.adjustment,reason='Correct <facts>')
        if confirmed:
            fields.update(preview_sha256='c'*64,action_id=str(uuid4()),confirmed='yes')
        return fields

    def post(self,fields,suffix='',origin=None):
        return self.client.post(PATH+suffix,data=fields,headers={'origin':origin or self.origin})

    def test_preview_preserves_choice_and_requires_separate_consent(self):
        response=self.post(self.fields(),'/preview')
        self.assertEqual(response.status_code,200,response.text)
        self.assertIn('USD 3.00 → USD 2.00',response.text)
        self.assertIn('2.1 / 1.4',response.text)
        self.assertIn('Correct &lt;facts&gt;',response.text)
        fields={k:html.unescape(v) for k,v in hidden_fields(response).items()}
        self.assertNotIn('choice',fields);self.assertNotIn('confirmed',fields)
        self.assertFalse(any(name=='admin_correct_editorlm_refund' for name,_ in self.calls))
        self.assertIn('recorded and applied',self.post(fields|{'confirmed':'yes'}).text)
        self.result_state='waiting_for_holds'
        self.assertIn('financial processing is pending',self.post(self.fields(True)).text)

    def test_mfa_csrf_closed_scope_and_no_choice_override(self):
        self.mfa=True
        self.assertEqual(self.post(self.fields(True)).headers['location'],'/admin/mfa')
        self.assertEqual(self.post(self.fields(),'/preview').headers['location'],'/admin/mfa')
        self.mfa=False
        for patch in ({'choice':'keep'},{'csrf':'bad'},{'confirmed':'no'},{'extra':'bad'},{'original_adjustment':'../invalid'}):
            self.assertNotEqual(self.post(self.fields(True)|patch).status_code,200)
        self.assertNotEqual(self.post(self.fields(True),'?override=1').status_code,200)
        self.assertNotEqual(self.post(self.fields(True),origin='https://foreign.example').status_code,200)
        self.denied=True
        self.assertNotEqual(self.post(self.fields(True)).status_code,200)
        self.assertFalse(any(name=='admin_correct_editorlm_refund' for name,_ in self.calls))

    def test_lost_reply_recovers_exact_correction(self):
        self.lost=True;fields=self.fields(True)
        self.assertEqual(self.post(fields).status_code,200)
        writes=[args for name,args in self.calls if name=='admin_correct_editorlm_refund']
        self.assertEqual(len(writes),1)
        self.assertEqual(self.calls[-1],('admin_get_editorlm_refund_correction_operation',writes[0]))
        self.pending=True
        response=self.post(fields)
        self.assertEqual(response.status_code,503)
        self.assertEqual({k:html.unescape(v) for k,v in hidden_fields(response).items()},fields)

    def test_expired_or_changed_evidence_requires_review(self):
        for code in ('refund_correction_evidence_required','refund_correction_not_needed','adjustment_fresh_read_required','refund_preview_changed'):
            self.error=code
            self.assertEqual(self.post(self.fields(),'/preview').status_code,409)
            self.assertEqual(self.post(self.fields(True)).status_code,409)

    def test_malformed_projection_allocation_and_receipt_are_rejected(self):
        original=deepcopy(self.quote)
        for key,value in (('net_refund_minor','1001'),('choice','override'),('account_id','bad'),('reversal_actions',[OTHER,OTHER])):
            self.quote=deepcopy(original)|{key:value}
            with self.assertRaises(AccountFault):
                self.service.preview('browser-access','sandbox',self.adjustment)
        self.quote=deepcopy(original);self.quote['allocations'][0]['target_units']='8000000'
        with self.assertRaises(AccountFault):
            self.service.preview('browser-access','sandbox',self.adjustment)
        args=correction_arguments('sandbox',self.adjustment,'c'*64,str(uuid4()),'Correct')
        self.service.correct('browser-access',args)
        self.saved['original_adjustment']='adj_'+'z'*26
        with self.assertRaises(AccountFault):
            self.service.operation('browser-access',args)


if __name__=='__main__':
    unittest.main()
