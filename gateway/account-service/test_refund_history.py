"""Read-only administrator history preserves confirmation and current states."""
from copy import deepcopy
import json
import unittest
from uuid import uuid4

import httpx

from account_gateway import AccountFault
from refund_history_routes import PATH,history
from test_browser import USER,OTHER
import test_refund_admin as fixture


class RefundHistoryTests(unittest.TestCase):
    def setUp(self):
        fixture.RefundAdminTests.setUp(self)
        self.record=dict(action_id=OTHER,actor_id=USER,reason='Reviewed <correction>',recorded_at='2026-10-10T01:00:00Z',
            previous_refund_minor='300',net_refund_minor='200',preview_sha256='c'*64,
            confirmed_result=dict(state='waiting_for_holds',cancelled_units='0',restored_units='0',forfeited_units='0'),
            evidence=[dict(read_id=OTHER,adjustment_id=self.adjustment,provider_updated_at='2026-10-10T01:00:00Z',projection_sha256='b'*64)])
        self.records=[self.record]
        self.value=dict(environment='sandbox',original_adjustment=self.adjustment,original_action=OTHER,account_id=USER,purchase_id=OTHER,
            choice='cancel_unused',original_refund_minor='333',effective_refund_minor='200',denominator_minor='1000',
            decision_current=True,work_state='done')
        self.mutate=None

    def rpc(self,request):
        name=request.url.path.rsplit('/',1)[-1]
        if name!='admin_get_editorlm_refund_correction_history':
            return fixture.RefundAdminTests.rpc(self,request)
        args=json.loads(request.content);self.calls.append((name,args))
        result=deepcopy(self.value)|dict(offset=args['p_offset'],limit=args['p_limit'],total=len(self.records),
            rows=deepcopy(self.records[args['p_offset']:args['p_offset']+args['p_limit']]))
        if self.mutate:
            self.mutate(result)
        return httpx.Response(200,json=result)

    def get(self,**params):
        return self.client.get(PATH,params=dict(environment='sandbox',original_adjustment=self.adjustment)|params)

    def test_read_only_history_separates_confirmation_from_current_processing(self):
        response=self.get()
        self.assertEqual(response.status_code,200,response.text)
        for value in ('Current purchase processing: Applied','At confirmation: Waiting for reserved work',
                      'Reviewed &lt;correction&gt;','USD 3.00 → USD 2.00',OTHER):
            self.assertIn(value,response.text)
        self.assertNotIn('<form',response.text.split('<main',1)[1])
        self.assertEqual([name for name,_ in self.calls],['get_editorlm_admin_context','admin_get_editorlm_refund_correction_history'])
        self.value['decision_current']=False
        self.assertIn('Current evidence requires another review',self.get().text)
        self.assertEqual(self.client.post(PATH).status_code,405)

    def test_mfa_denied_session_and_closed_queries(self):
        self.mfa=True
        self.assertEqual(self.get().headers['location'],'/admin/mfa')
        self.mfa=False;self.denied=True
        self.assertNotEqual(self.get().status_code,200)
        self.denied=False
        for params in ({'extra':'x'},{'offset':'-1'},{'offset':'1000001'},{'original_adjustment':'../x'},{'environment':'other'}):
            self.assertNotEqual(self.get(**params).status_code,200)
        self.assertNotEqual(self.client.get(PATH+'?original_adjustment='+self.adjustment+'&original_adjustment='+self.adjustment).status_code,200)
        self.assertFalse(any(name=='admin_get_editorlm_refund_correction_history' for name,_ in self.calls))
        self.client.cookies.clear()
        self.assertNotEqual(self.get().status_code,200)

    def test_pages_and_empty_history(self):
        self.records=[deepcopy(self.record)|{'action_id':str(uuid4())} for _ in range(31)]
        first=self.get();second=self.get(offset='30')
        self.assertEqual(first.status_code,200);self.assertEqual(second.status_code,200)
        self.assertEqual(first.text.count('At confirmation:'),30)
        self.assertEqual(second.text.count('At confirmation:'),1)
        self.assertIn('offset=30',first.text);self.assertIn('offset=0',second.text)
        self.records=[]
        self.assertIn('No financial corrections recorded',self.get().text)

    def test_malformed_or_unbound_receipts_fail_closed(self):
        mutations=[lambda r:r.update(environment='live'),lambda r:r.update(total=True),
            lambda r:r.update(rows=[]),lambda r:r['rows'][0].update(confirmed_result=None),
            lambda r:r['rows'][0].update(net_refund_minor='1001'),
            lambda r:r['rows'][0]['evidence'][0].update(adjustment_id='adj_'+'z'*26),
            lambda r:r['rows'][0].update(evidence=r['rows'][0]['evidence']*2)]
        for mutation in mutations:
            self.mutate=mutation
            with self.assertRaises(AccountFault):
                history(self.gateway,'browser-access','sandbox',self.adjustment,0)


if __name__=='__main__':
    unittest.main()
