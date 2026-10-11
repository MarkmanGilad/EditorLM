"""MFA, explicit preview consent and lost-reply recovery for nonpayment."""
from copy import deepcopy
import html
import json
import unittest
from uuid import uuid4

import httpx

from account_gateway import AccountFault
from upgrade_nonpayment_admin import UpgradeNonpaymentAdmin,arguments
from upgrade_nonpayment_routes import PATH
from test_admin_web import hidden_fields
from test_browser import USER,OTHER
import test_subscription_upgrade_admin as fixture


class NonpaymentAdminTests(unittest.TestCase):
    def setUp(self):
        fixture.UpgradeAdminTests.setUp(self)
        self.quote=dict(preparation_id=OTHER,read_id=USER,account_id=USER,environment='sandbox',transaction_id='txn_'+'a'*26,
            subscription_id='sub_'+'a'*26,recorded_at='2026-10-10T01:00:00Z',old_price_id='pri_'+'a'*26,
            old_paid_end='2026-11-10T01:00:00Z',state='uncertain',event_id='recheck-fixture',subscription_revision=1,
            evidence_sha256='b'*64,preview_sha256='c'*64)
        self.service=UpgradeNonpaymentAdmin(self.gateway)

    def rpc(self,request):
        name=request.url.path.rsplit('/',1)[-1]
        if name not in ('admin_preview_editorlm_upgrade_nonpayment','admin_resolve_editorlm_upgrade_nonpayment','admin_get_editorlm_upgrade_nonpayment_operation'):
            return fixture.UpgradeAdminTests.rpc(self,request)
        args=json.loads(request.content);self.calls.append((name,args))
        if self.error:
            return httpx.Response(400,json={'message':self.error})
        if name=='admin_preview_editorlm_upgrade_nonpayment':
            return httpx.Response(200,json=deepcopy(self.quote))
        if name=='admin_resolve_editorlm_upgrade_nonpayment':
            self.saved=dict(action_id=args['p_action_id'],preparation_id=args['p_id'],read_id=USER,
                preview_sha256=args['p_preview_sha256'],state='rejected')
            if self.lost:
                raise httpx.ReadTimeout('synthetic lost resolution reply')
            return httpx.Response(200,json=self.saved)
        return httpx.Response(200,json={'state':'not_confirmed'} if self.pending else {'state':'committed','result':self.saved})

    def fields(self,confirmed=False):
        result=dict(csrf=self.csrf,preparation_id=OTHER,reason='Verified <unpaid>')
        if confirmed:
            result.update(action_id=str(uuid4()),preview_sha256='c'*64,confirmed='yes')
        return result

    def post(self,fields,path='',origin=None):
        return self.client.post(PATH+path,data=fields,headers={'origin':origin or self.origin})

    def test_preview_consent_and_safe_result(self):
        response=self.post(self.fields(),'/preview')
        self.assertEqual(response.status_code,200,response.text)
        self.assertIn('Verified &lt;unpaid&gt;',response.text)
        self.assertIn('old subscription terms were verified unchanged',response.text)
        fields={k:html.unescape(v) for k,v in hidden_fields(response).items()}
        self.assertNotIn('confirmed',fields)
        self.assertFalse(any(n=='admin_resolve_editorlm_upgrade_nonpayment' for n,_ in self.calls))
        self.assertIn('Unpaid subscription change closed',self.post(fields|{'confirmed':'yes'}).text)

    def test_mfa_csrf_origin_and_closed_inputs(self):
        self.mfa=True
        self.assertEqual(self.post(self.fields(),'/preview').headers['location'],'/admin/mfa')
        self.assertEqual(self.post(self.fields(True)).headers['location'],'/admin/mfa')
        self.mfa=False
        for patch in ({'csrf':'bad'},{'confirmed':'no'},{'extra':'bad'},{'preparation_id':'bad'}):
            self.assertNotEqual(self.post(self.fields(True)|patch).status_code,200)
        self.assertNotEqual(self.post(self.fields(True),'?override=1').status_code,200)
        self.assertNotEqual(self.post(self.fields(True),origin='https://foreign.example').status_code,200)
        self.denied=True
        self.assertNotEqual(self.post(self.fields(True)).status_code,200)
        self.assertFalse(any(n=='admin_resolve_editorlm_upgrade_nonpayment' for n,_ in self.calls))

    def test_lost_reply_recovers_same_action_and_retries_only_when_unconfirmed(self):
        fields=self.fields(True);self.lost=True
        self.assertEqual(self.post(fields).status_code,200)
        self.assertEqual(self.calls[-1][0],'admin_get_editorlm_upgrade_nonpayment_operation')
        writes=[args for name,args in self.calls if name=='admin_resolve_editorlm_upgrade_nonpayment']
        self.assertEqual(len(writes),1);self.assertEqual(self.calls[-1][1],writes[0])
        self.pending=True
        response=self.post(fields)
        self.assertEqual(response.status_code,503)
        self.assertEqual({k:html.unescape(v) for k,v in hidden_fields(response).items()},fields)

    def test_stale_evidence_and_malformed_response_never_confirm(self):
        for code in ('upgrade_nonpayment_fresh_read_required','upgrade_nonpayment_review_required','upgrade_review_stale'):
            self.error=code
            self.assertEqual(self.post(self.fields(),'/preview').status_code,409)
            self.assertEqual(self.post(self.fields(True)).status_code,409)
        self.error=None
        saved=deepcopy(self.quote)
        for key,value in (('preparation_id',USER),('subscription_revision',True),('transaction_id','invalid'),('evidence_sha256','invalid')):
            self.quote=saved|{key:value}
            with self.assertRaises(AccountFault):
                self.service.preview('browser-access',OTHER)
        args=arguments(OTHER,'c'*64,str(uuid4()),'Verified')
        self.service.resolve('browser-access',args)
        self.saved['state']='settled'
        with self.assertRaises(AccountFault):
            self.service.operation('browser-access',args)


if __name__=='__main__':
    unittest.main()
