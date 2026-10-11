"""Recurring invoices with addons stay whole through the real worker route."""
from copy import deepcopy
import unittest

import httpx
from paddle_api import PaddleAPI,PaddleConfiguration
from payment_store import PaymentStoreFault
from payment_worker import PaymentWorker
from test_account_deployment import TARGET
from test_paddle_api import KEY
from test_paddle_recurring_invoice import invoice_fixture


class InvoiceStore:
    def __init__(self,intent,transaction,target):
        self.intent=intent|dict(state='paid');self.target=target;self.calls=[];self.lost=False;self.claimed=False
        self.job=dict(event_id='evt_'+'a'*26,event_type='transaction.completed',resource_kind='transaction',
            resource_id=transaction['id'],lease_token='cc000000-0000-4000-8000-000000000001',attempts=1)
    def call(self,action,*args):
        self.calls.append((action,deepcopy(args)))
        if action=='claim':
            if self.claimed:return None
            self.claimed=True;return deepcopy(self.job)
        if action=='pending_renewal_change':return None
        if action=='lookup':return dict(intent=self.intent,renewal=True,pending=False)
        if action=='settle_invoice':
            if self.lost:raise PaymentStoreFault()
            return dict(disposition='settled')
        if action=='finish':return {}
        raise AssertionError(action)


class RecurringWorkerTests(unittest.TestCase):
    def worker(self,credit=0):
        intent,transaction,subscription=invoice_fixture(credit)
        config=PaddleConfiguration(TARGET,'sandbox',KEY)
        calls=[]
        def provider(request):
            self.assertEqual(request.method,'GET');calls.append(request.url.path)
            if request.url.path=='/transactions/'+transaction['id']:return httpx.Response(200,json={'data':transaction})
            self.assertEqual(request.url.path,'/subscriptions/'+subscription['id'])
            return httpx.Response(200,json={'data':subscription})
        api=PaddleAPI(config,transport=httpx.MockTransport(provider));self.addCleanup(api.close)
        store=InvoiceStore(intent,transaction,config.target)
        return PaymentWorker(store,api),store,transaction,calls

    def test_cash_partial_credit_and_full_credit_keep_all_invoice_lines(self):
        for credit in (0,700,2000):
            worker,store,_,calls=self.worker(credit)
            self.assertEqual(worker.process_one(),'settled')
            self.assertEqual([action for action,_ in store.calls],['claim','pending_renewal_change','lookup','settle_invoice'])
            projection=store.calls[-1][1][-2];hashes=store.calls[-1][1][-1]
            self.assertEqual(len(calls),2);self.assertEqual(len(hashes),2)
            self.assertEqual(len(projection['items']),3)
            self.assertEqual(projection['amount_minor'],'2000');self.assertEqual(projection['credit_minor'],str(credit))

    def test_missing_line_and_changed_capture_never_reach_posting(self):
        for fault in ('missing_line','capture'):
            worker,store,transaction,_=self.worker()
            if fault=='missing_line':transaction['details']['line_items'].pop()
            else:transaction['payments'][0]['amount']='1000'
            self.assertEqual(worker.process_one(),'attention')
            self.assertNotIn('settle_invoice',[action for action,_ in store.calls])

    def test_lost_posting_reply_keeps_lease_for_receipt_recovery(self):
        worker,store,_,_=self.worker();store.lost=True
        self.assertEqual(worker.process_one(),'uncertain')
        self.assertNotIn('finish',[action for action,_ in store.calls])


if __name__=='__main__':unittest.main()
