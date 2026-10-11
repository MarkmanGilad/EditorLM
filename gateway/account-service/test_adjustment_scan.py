"""Adjustment inventory boundaries and privacy; real SQL has a separate probe."""
from copy import deepcopy
from unittest.mock import Mock
import unittest

import httpx

from paddle_api import PaddleAPI,PaddleConfiguration,PaddleFault
from payment_store import PaymentStoreFault
from payment_worker import PaymentWorker
from test_account_deployment import TARGET
from test_paddle_api import KEY,TRANSACTION


class AdjustmentScanTests(unittest.TestCase):
    def setUp(self):
        self.value={'id':'adj_'+'b'*26,'transaction_id':TRANSACTION,'updated_at':'2026-10-09T12:00:00Z',
                    'reason':'private-inventory-reason','status':'reversed'}
        self.pagination={'per_page':30,'has_more':False,'next':''}
        self.requests=[]
        def transport(request):
            self.requests.append(request)
            return httpx.Response(200,json={'data':[self.value],'meta':{'pagination':self.pagination}})
        self.api=PaddleAPI(PaddleConfiguration(TARGET,'sandbox',KEY),transport=httpx.MockTransport(transport))
        self.addCleanup(self.api.close)

    def test_unfiltered_list_persists_only_ids_time_and_hashes(self):
        calls=[]
        def call(method,*args):
            calls.append((method,deepcopy(args)))
            return {'token':'ticket','after':None} if method=='begin_adjustment_scan' else {'complete':True}
        store=Mock(target=self.api.configuration.target,call=call)
        self.assertEqual(PaymentWorker(store,self.api).reconcile_adjustments_one(),'adjustment_scan_completed')
        self.assertEqual(self.requests[0].method,'GET')
        self.assertEqual(dict(self.requests[0].url.params),{'per_page':'30','order_by':'id[ASC]'})
        item=calls[-1][1][-1]['items'][0]
        self.assertEqual(set(item),{'id','transaction_id','updated_at','sha256'})
        self.assertEqual(item['updated_at'],'2026-10-09T12:00:00.000000Z')
        self.assertNotIn('private-inventory-reason',repr(calls))

    def test_scope_and_unsafe_pagination_are_rejected(self):
        original=deepcopy(self.value)
        for change in ({'transaction_id':'invalid'},{'updated_at':'yesterday'}):
            self.value=original|change
            with self.assertRaises(PaddleFault):
                self.api.adjustments()
        self.value=original
        self.pagination.update(has_more=True,next='https://other.example/adjustments?after='+self.value['id'])
        with self.assertRaises(PaddleFault):
            self.api.adjustments()

    def test_lost_reply_and_bad_evidence_leave_sql_cursor_untouched(self):
        store=Mock(target=self.api.configuration.target)
        store.call.side_effect=[{'token':'ticket','after':None},PaymentStoreFault()]
        self.assertEqual(PaymentWorker(store,self.api).reconcile_adjustments_one(),'adjustment_scan_uncertain')
        self.assertEqual(store.call.call_count,2)
        store.reset_mock()
        store.call.side_effect=[{'token':'ticket','after':None}]
        self.value['updated_at']='invalid'
        self.assertEqual(PaymentWorker(store,self.api).reconcile_adjustments_one(),'adjustment_scan_retry')
        store.call.assert_called_once()

    def test_periodic_worker_bounds_pages_and_keeps_other_work_independent(self):
        store=Mock(target=self.api.configuration.target)
        store.call.side_effect=lambda method,*args: {'scheduled':0} if method=='schedule_rechecks' else None
        worker=PaymentWorker(store,self.api)
        worker.process_one=Mock(return_value='idle')
        worker.reconcile_one=Mock(return_value='scan_retry')
        worker.reconcile_adjustments_one=Mock(return_value='adjustment_scan_page')
        self.assertEqual(worker.run_once(),{'scan_retry':1,'adjustment_scan_page':3})
        self.assertEqual(worker.reconcile_adjustments_one.call_count,3)
        self.assertEqual(store.call.call_args.args,('heartbeat',worker.worker_id,True))


if __name__=='__main__':
    unittest.main()
