from copy import deepcopy
from datetime import datetime, timezone
import json
import unittest
from unittest.mock import patch

import httpx
import test_sales_admin as sales
import test_resource_cost_periods as periods
from resource_cost_routes import PATH


class ResourceCostRouteTests(unittest.TestCase):
    def setUp(self):
        sales.SalesAdminTests.setUp(self)
        fixture=periods.ResourcePeriodTests();fixture.setUp()
        self.account=fixture.account
        self.value=dict(samples=[fixture.first,fixture.following(fixture.first,300)],quotes=fixture.quotes,complete=True,
                        credit_units=dict(embedding='1500000',machine='40000000',ocr='3000000'),settled_machine_microseconds='3600000000')
        clock=self.enterContext(patch('resource_cost_routes.datetime',wraps=datetime))
        clock.now.return_value=datetime(2026,10,15,12,0,tzinfo=timezone.utc)
        self.path=PATH+'?account='+self.account+'&month=2026-10'

    def rpc(self,request):
        self.assertEqual(request.url.host,'127.0.0.1')
        name=request.url.path.rsplit('/',1)[-1];args=json.loads(request.content);self.calls.append((name,args))
        if name=='get_editorlm_admin_context':return httpx.Response(200,json={'mfa_required':self.mfa})
        self.assertEqual(name,'admin_get_editorlm_resource_cost_period')
        value=self.value|dict(account_id=args['p_account'],start=args['p_start'],end=args['p_end'],as_of='2026-10-15T12:00:01Z')
        return httpx.Response(200,json=value)

    def test_read_only_monthly_report_shows_price_evidence_storage_usage_and_settled_credits(self):
        response=self.client.get(self.path)
        self.assertEqual(response.status_code,200,response.text)
        for value in ('Partial coverage','not a provider invoice','Documents disk','64 GiB','16 GiB',
                      '1.000000 GiB','40 credits','1.5 credits','3 credits','Synthetic provider evidence','2026-10-01',
                      'Settled measured machine hours: 1.000000','Sampled running hours: 0.083334'):
            self.assertIn(value,response.text)
        self.assertNotIn('method="post"',response.text.split('<main',1)[1])
        self.assertEqual(self.calls[-1][1]['p_start'],'2026-10-01T00:00:00+00:00')
        self.assertEqual(self.calls[-1][1]['p_end'],'2026-10-15T12:00:00+00:00')

    def test_unknown_usage_and_missing_observations_are_not_rendered_as_zero_capacity(self):
        self.value['samples'][-1]['resources'][2]['used_bytes']=None
        response=self.client.get(self.path)
        self.assertIn('used: unknown',response.text)
        self.value['samples']=[]
        response=self.client.get(self.path)
        self.assertEqual(response.status_code,200)
        self.assertIn('No resource observations.',response.text)
        self.assertIn('Unmeasured hours',response.text)
        self.assertNotIn('0 GiB',response.text)

    def test_mfa_bad_queries_and_truncated_snapshot_never_render_a_cost_total(self):
        self.mfa=True
        self.assertEqual(self.client.get(self.path).headers['location'],'/admin/mfa')
        self.assertFalse(any(n=='admin_get_editorlm_resource_cost_period' for n,_ in self.calls))
        self.mfa=False
        for suffix in ('','?account=bad','?account='+self.account+'&month=2026-13',
                       '?account='+self.account+'&month=2027-01','?account='+self.account+'&month=2026-10&month=2026-09',
                       '?account='+self.account+'&content=private'):
            self.calls.clear()
            self.assertEqual(self.client.get(PATH+suffix).status_code,403)
            self.assertFalse(any(n=='admin_get_editorlm_resource_cost_period' for n,_ in self.calls))
        self.value['complete']=False
        response=self.client.get(self.path)
        self.assertGreaterEqual(response.status_code,400)
        self.assertNotIn('Cost for covered time:',response.text)

    def test_source_text_is_escaped_and_large_consumption_remains_exact(self):
        for quote in self.value['quotes']:quote['definition']['source_reference']='<script>alert(1)</script>'
        self.value['credit_units']['embedding']='9007199254740993000001'
        response=self.client.get(self.path)
        self.assertEqual(response.status_code,200,response.text)
        self.assertNotIn('<script>alert(1)</script>',response.text)
        self.assertIn('&lt;script&gt;alert(1)&lt;/script&gt;',response.text)
        self.assertIn('9,007,199,254,740,993.000001',response.text)


if __name__=='__main__':unittest.main()
