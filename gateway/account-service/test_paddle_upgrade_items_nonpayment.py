"""A canceled full-item upgrade must leave every paid source untouched."""
from copy import deepcopy
import unittest

import httpx

from paddle_api import PaddleAPI,PaddleConfiguration,PaddleFault
from paddle_payment import PaymentEvidenceFault
from paddle_upgrade_nonpayment import nonpayment_observation,read_upgrade_nonpayment
from test_account_deployment import TARGET
from test_paddle_api import KEY
from test_paddle_upgrade import fixture
from test_paddle_upgrade_items_payment import paid_items_fixture


def unpaid_items_fixture():
    permit,transaction,new_subscription,old,_=paid_items_fixture()
    _,subscription,_=fixture()
    subscription['items'].extend(deepcopy(new_subscription['items'][1:]))
    subscription.update(updated_at=permit['authorized_at'],next_billed_at=permit['context']['old_billing_period']['ends_at'])
    transaction.update(status='canceled',payments=[])
    transaction['details']['totals'].update(credit='0',credit_to_balance='0')
    return permit,transaction,subscription,{identifier:[] for identifier in old},[]


class UpgradeItemsNonpaymentTests(unittest.TestCase):
    def test_canceled_invoice_requires_all_original_items_and_all_payment_sources(self):
        parts=unpaid_items_fixture()
        result=nonpayment_observation(*parts)
        self.assertEqual(result['outcome'],'canceled_unpaid')
        self.assertEqual(result['failed_payment_attempts'],0)
        self.assertNotIn('paid_items',result)
        for variant in ('missing_read','foreign_read','old_adjustment','new_adjustment','removed_addon','repriced_addon','source_transaction'):
            parts=list(unpaid_items_fixture());key=parts[0]['context']['paid_items'][1]['transaction_id']
            if variant=='missing_read':del parts[3][key]
            elif variant=='foreign_read':parts[3]['txn_'+'z'*26]=[]
            elif variant=='old_adjustment':parts[3][key]=[{'action':'credit'}]
            elif variant=='new_adjustment':parts[4].append({'action':'refund'})
            elif variant=='removed_addon':parts[2]['items'].pop()
            elif variant=='repriced_addon':parts[2]['items'][1]['price']['unit_price']['amount']='1'
            else:parts[1]['id']=key
            with self.subTest(variant=variant),self.assertRaises(PaymentEvidenceFault):nonpayment_observation(*parts)

    def test_reader_checks_every_old_transaction_and_rejects_incomplete_or_changed_inventory(self):
        for variant in ('valid','adjustment','page','timeout'):
            permit,transaction,subscription,old,_=unpaid_items_fixture();calls=[];scanned=[]
            blocked=permit['context']['paid_items'][1]['transaction_id']
            def provider(request):
                calls.append(request);self.assertEqual(request.method,'GET')
                if request.url.path=='/transactions/'+transaction['id']:return httpx.Response(200,json={'data':transaction})
                if request.url.path=='/subscriptions/'+subscription['id']:return httpx.Response(200,json={'data':subscription})
                self.assertEqual(request.url.path,'/adjustments')
                identifier=request.url.params['transaction_id'];scanned.append(identifier)
                self.assertIn(identifier,set(old)|{transaction['id']})
                if identifier==blocked and variant=='timeout':raise httpx.ReadTimeout('synthetic addon read failure')
                more=identifier==blocked and variant=='page'
                rows=[{'id':'adj_'+'a'*26,'transaction_id':identifier}] if identifier==blocked and variant=='adjustment' else []
                return httpx.Response(200,json={'data':rows,'meta':{'pagination':dict(has_more=more,per_page=30,
                    next='https://sandbox-api.paddle.com/adjustments?after=adj_'+'a'*26 if more else '')}})
            api=PaddleAPI(PaddleConfiguration(TARGET,'sandbox',KEY),transport=httpx.MockTransport(provider));self.addCleanup(api.close)
            with self.subTest(variant=variant):
                if variant=='valid':
                    result,hashes=read_upgrade_nonpayment(api,permit,transaction['id'])
                    self.assertEqual(result['outcome'],'canceled_unpaid')
                    self.assertEqual(set(scanned),set(old)|{transaction['id']})
                    self.assertEqual(len(scanned),5);self.assertEqual(len(hashes),7)
                else:
                    with self.assertRaises((PaymentEvidenceFault,PaddleFault)):read_upgrade_nonpayment(api,permit,transaction['id'])

    def test_missing_pinned_sources_cannot_start_a_provider_read(self):
        permit,transaction,_,_,_=unpaid_items_fixture();del permit['context']['paid_items'];calls=[]
        def provider(request):calls.append(request);raise AssertionError('unexpected provider read')
        api=PaddleAPI(PaddleConfiguration(TARGET,'sandbox',KEY),transport=httpx.MockTransport(provider));self.addCleanup(api.close)
        with self.assertRaises(PaymentEvidenceFault):read_upgrade_nonpayment(api,permit,transaction['id'])
        self.assertEqual(calls,[])
