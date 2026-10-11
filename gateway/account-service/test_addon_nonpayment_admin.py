"""Addon path shares strict consent/recovery while using only its own RPCs."""
from copy import deepcopy
import html
import json
import unittest

import httpx

import test_upgrade_nonpayment_admin as fixture
import test_subscription_upgrade_admin as accounts
from test_admin_web import hidden_fields
from test_browser import USER
from account_gateway import AccountFault
from subscription_upgrade_admin import SubscriptionUpgradeAdmin
from upgrade_nonpayment_admin import UpgradeNonpaymentAdmin

PATH='/admin/payment-addons/nonpayment'


class AddonNonpaymentAdminTests(unittest.TestCase):
    fields=fixture.NonpaymentAdminTests.fields
    def setUp(self):
        fixture.NonpaymentAdminTests.setUp(self)
        self.service=UpgradeNonpaymentAdmin(self.gateway,kind='addon')
        self.row.update(event_id='addon_scan_fixture',error_code='addon_canceled_review')
        self.foreign_recheck=False

    def rpc(self,request):
        name=request.url.path.rsplit('/',1)[-1]
        if name=='admin_get_editorlm_addon_queue':
            args=json.loads(request.content);self.calls.append((name,args))
            return httpx.Response(200,json=dict(rows=[deepcopy(self.row)],total=1,offset=0,limit=50))
        if name=='admin_recheck_editorlm_addon':
            args=json.loads(request.content);self.calls.append((name,args))
            return httpx.Response(200,json=dict(preparation_id=args['p_id'],action_id=args['p_action_id'],actor_id=USER,
                previous_event_id=args['p_expected_event'],event_id=('upgrade_admin_' if self.foreign_recheck else 'addon_admin_')+args['p_action_id'],
                outcome='queued',reason=args['p_reason'],recorded_at='2026-10-10T02:00:00Z'))
        if '_nonpayment' not in name:return accounts.UpgradeAdminTests.rpc(self,request)
        self.assertIn('_addon_nonpayment',name)
        args=json.loads(request.content);self.calls.append((name,args))
        if self.error:return httpx.Response(400,json={'message':self.error})
        if name=='admin_preview_editorlm_addon_nonpayment':return httpx.Response(200,json=deepcopy(self.quote))
        if name=='admin_resolve_editorlm_addon_nonpayment':
            self.saved=dict(action_id=args['p_action_id'],preparation_id=args['p_id'],read_id=USER,
                preview_sha256=args['p_preview_sha256'],state='rejected')
            if self.lost:raise httpx.ReadTimeout('synthetic committed addon reply lost')
            return httpx.Response(200,json=self.saved)
        self.assertEqual(name,'admin_get_editorlm_addon_nonpayment_operation')
        return httpx.Response(200,json={'state':'not_confirmed'} if self.pending else {'state':'committed','result':self.saved})

    def post(self,fields,path='',origin=None):
        return self.client.post(PATH+path,data=fields,headers={'origin':origin or self.origin})

    def test_addon_consent_binds_its_own_receipt_and_lost_reply(self):
        response=self.post(self.fields(),'/preview')
        self.assertEqual(response.status_code,200,response.text)
        self.assertIn('Verified &lt;unpaid&gt;',response.text)
        self.assertFalse(any(name=='admin_resolve_editorlm_addon_nonpayment' for name,_ in self.calls))
        fields={key:html.unescape(value) for key,value in hidden_fields(response).items()}|{'confirmed':'yes'}
        self.lost=True
        self.assertEqual(self.post(fields).status_code,200)
        self.assertEqual(self.calls[-1][0],'admin_get_editorlm_addon_nonpayment_operation')
        self.assertEqual(self.calls[-1][1],next(args for name,args in self.calls if name=='admin_resolve_editorlm_addon_nonpayment'))
        self.pending=True
        response=self.post(fields)
        self.assertEqual(response.status_code,503)
        self.assertEqual({key:html.unescape(value) for key,value in hidden_fields(response).items()},fields)

    def test_mfa_csrf_foreign_origin_and_stale_addon_evidence_cannot_resolve(self):
        self.mfa=True
        self.assertEqual(self.post(self.fields(True)).headers['location'],'/admin/mfa')
        self.mfa=False
        for patch in ({'csrf':'bad'},{'confirmed':'no'},{'extra':'forbidden'}):
            self.assertNotEqual(self.post(self.fields(True)|patch).status_code,200)
        self.assertNotEqual(self.post(self.fields(True),origin='https://foreign.example').status_code,200)
        self.assertFalse(any(name=='admin_resolve_editorlm_addon_nonpayment' for name,_ in self.calls))
        for code in ('addon_nonpayment_fresh_read_required','addon_nonpayment_review_required','addon_review_stale'):
            self.error=code
            self.assertEqual(self.post(self.fields(),'/preview').status_code,409)
            self.assertEqual(self.post(self.fields(True)).status_code,409)

    def test_visible_addon_queue_links_resolution_and_rejects_a_foreign_recheck_receipt(self):
        from uuid import uuid4
        response=self.client.get('/admin/payment-addons')
        self.assertEqual(response.status_code,200,response.text)
        self.assertIn('Pending add-on purchases',response.text)
        self.assertIn('/admin/payment-addons/nonpayment?',response.text)
        service=SubscriptionUpgradeAdmin(self.gateway,kind='addon')
        args=('browser-access',self.row['id'],self.row['event_id'],str(uuid4()),'Verify addon')
        self.assertEqual(service.apply(*args)['outcome'],'queued')
        self.foreign_recheck=True
        with self.assertRaises(AccountFault):service.apply(*args)


if __name__=='__main__':unittest.main()
