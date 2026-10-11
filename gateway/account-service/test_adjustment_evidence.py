"""Read-only administrator evidence display, authorization and closed queries."""
from copy import deepcopy
import unittest

import httpx

from account_gateway import AccountFault
from adjustment_evidence_routes import PATH,evidence
from paddle_adjustment import adjustment_observation
from test_paddle_adjustment import adjustment
import test_refund_admin as fixture
from test_browser import USER,OTHER


class EvidenceTests(unittest.TestCase):
    def setUp(self):
        fixture.RefundAdminTests.setUp(self)
        projection=adjustment_observation(adjustment()|{'id':self.adjustment})
        self.response=dict(environment='sandbox',adjustment_id=self.adjustment,offset=0,limit=30,total=1,
            rows=[dict(id=OTHER,account_id=USER,purchase_id=OTHER,recorded_at='2026-10-10T01:00:00Z',
                provider_updated_at='2026-10-10T01:00:00Z',projection_sha256='a'*64,projection=projection,
                conflict=True,canonical=False,accepted=False)])

    def rpc(self,request):
        name=request.url.path.rsplit('/',1)[-1]
        if name!='admin_get_editorlm_adjustment_evidence':
            return fixture.RefundAdminTests.rpc(self,request)
        self.calls.append((name,{}))
        return httpx.Response(200,json=deepcopy(self.response))

    def history(self,**extra):
        return self.client.get(PATH,params={'environment':'sandbox','adjustment_id':self.adjustment}|extra)

    def test_history_is_read_only_and_preserves_conflict_language(self):
        response=self.history()
        self.assertEqual(response.status_code,200,response.text)
        self.assertIn('Conflicting evidence',response.text)
        self.assertIn('does not resolve a conflict or change credits',response.text)
        self.assertIn(self.adjustment,response.text)
        self.assertFalse(any(name.startswith(('admin_decide','admin_resolve','admin_reverse')) for name,_ in self.calls))
        self.assertNotIn('<form',response.text.split('<main')[-1])
        self.response['rows'][0]['accepted']=True
        self.assertIn('accepted in an administrator review',self.history().text)

    def test_mfa_denied_identity_and_closed_query(self):
        self.mfa=True
        self.assertEqual(self.history().headers['location'],'/admin/mfa')
        self.assertFalse(any(name=='admin_get_editorlm_adjustment_evidence' for name,_ in self.calls))
        self.mfa=False
        for values in ({'offset':'-1'},{'offset':'01'},{'resolve':'yes'}):
            self.assertNotEqual(self.history(**values).status_code,200)
        self.assertNotEqual(self.client.get(PATH+'?adjustment_id='+self.adjustment+'&adjustment_id='+self.adjustment).status_code,200)
        self.denied=True
        self.assertNotEqual(self.history().status_code,200)

    def test_foreign_or_malformed_evidence_is_not_displayed(self):
        original=deepcopy(self.response)
        for change in ({'conflict':None},{'id':'invalid'},{'projection_sha256':'invalid'}):
            self.response=deepcopy(original)
            self.response['rows'][0].update(change)
            with self.assertRaises(AccountFault):
                evidence(self.gateway,'browser-access','sandbox',self.adjustment,0)
        self.response=deepcopy(original)
        self.response['adjustment_id']='adj_'+'z'*26
        with self.assertRaises(AccountFault):
            evidence(self.gateway,'browser-access','sandbox',self.adjustment,0)


if __name__=='__main__':
    unittest.main()
