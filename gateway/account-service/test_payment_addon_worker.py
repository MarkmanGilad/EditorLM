"""Add-on events use the paid-evidence route and never issue provider writes."""
from copy import deepcopy
import unittest

import httpx

from paddle_api import PaddleAPI,PaddleConfiguration
from payment_store import PaymentStoreFault
from payment_worker import PaymentWorker
from test_account_deployment import TARGET
from test_paddle_api import KEY
from test_paddle_addon_payment import paid_fixture


class AddonStore:
    def __init__(self,permit,transaction):
        self.target=permit['context']['target'];self.permit=permit;self.calls=[]
        self.claimed=False;self.settled=False;self.lost=False;self.missing=False
        self.job=dict(event_id='evt_'+'a'*26,event_type='transaction.completed',resource_kind='transaction',
            resource_id=transaction['id'],lease_token='cc000000-0000-4000-8000-000000000001',attempts=1)
    def call(self,action,*args):
        self.calls.append((action,deepcopy(args)))
        if action=='claim':
            if self.claimed:return None
            self.claimed=True;return deepcopy(self.job)
        if action=='addon_context':
            return None if self.missing else dict(preparation_id=self.permit['preparation_id'],settled=self.settled,permission=self.permit)
        if action=='settle_addon':
            self.settled=True
            if self.lost:self.lost=False;raise PaymentStoreFault()
            return {'disposition':'settled'}
        if action=='finish':return {}
        raise AssertionError(action)


class AddonWorkerTests(unittest.TestCase):
    def setUp(self):
        permit,self.transaction,self.subscription,_=paid_fixture()
        self.store=AddonStore(permit,self.transaction);self.reads=[]
        def provider(request):
            self.assertEqual(request.method,'GET');self.reads.append(request.url.path)
            if request.url.path=='/adjustments':
                return httpx.Response(200,json={'data':[],'meta':{'pagination':{'per_page':30,'has_more':False,'next':''}}})
            return httpx.Response(200,json={'data':self.subscription if request.url.path.startswith('/subscriptions/') else self.transaction})
        self.api=PaddleAPI(PaddleConfiguration(TARGET,'sandbox',KEY),transport=httpx.MockTransport(provider))
        self.addCleanup(self.api.close);self.worker=PaymentWorker(self.store,self.api)

    def test_verified_payment_uses_addon_receipt_and_never_base_upgrade_route(self):
        self.assertEqual(self.worker.process_one(),'settled')
        self.assertEqual([name for name,_ in self.store.calls],['claim','addon_context','settle_addon'])
        args=self.store.calls[-1][1]
        self.assertEqual(args[4]['charge_minor'],'1600')
        self.assertEqual(len(args[5]['responses_sha256']),3)
        self.assertEqual(len(self.reads),4)

    def test_duplicate_after_lost_receipt_reads_only_identity(self):
        self.store.lost=True
        self.assertEqual(self.worker.process_one(),'uncertain')
        self.assertNotIn('finish',[name for name,_ in self.store.calls])
        self.store.claimed=False;self.reads.clear()
        self.assertEqual(self.worker.process_one(),'settled')
        self.assertEqual(self.reads,['/transactions/'+self.transaction['id']])
        self.assertIsNone(self.store.calls[-1][1][4])
        self.assertEqual(set(self.store.calls[-1][1][5]),{'transaction_identity_sha256'})

    def test_missing_owned_preparation_cannot_fall_back_to_upgrade_or_checkout(self):
        self.store.missing=True
        self.assertEqual(self.worker.process_one(),'attention')
        self.assertEqual(self.store.calls[-1][1][-1],'payment_addon_not_found')
        self.assertFalse(self.store.settled)

    def test_changed_financial_facts_never_reach_settlement(self):
        self.transaction['payments'][0]['amount']='1599'
        self.assertEqual(self.worker.process_one(),'attention')
        self.assertFalse(self.store.settled)


if __name__=='__main__':unittest.main()
