"""Canceled addon requires no captured value and the entire unchanged item set."""
from copy import deepcopy
from contextlib import closing
import unittest

import httpx

from paddle_api import PaddleAPI,PaddleConfiguration
from paddle_payment import PaymentEvidenceFault
from paddle_addon_nonpayment import nonpayment_observation,read_addon_nonpayment
from test_account_deployment import TARGET
from test_paddle_api import KEY
from test_paddle_addon_preview import fixture
from test_paddle_addon_payment import paid_fixture


def unpaid_fixture():
    permit,transaction,_,_=paid_fixture()
    _,subscription=fixture();subscription['items'].pop()
    subscription['updated_at']=permit['authorized_at']
    subscription['next_billed_at']=permit['context']['old_billing_period']['ends_at']
    transaction.update(status='canceled',payments=[])
    transaction['details']['totals'].update(credit='0',credit_to_balance='0')
    return permit,'txn_'+'v'*26,transaction,subscription,[],[]


class AddonNonpaymentTests(unittest.TestCase):
    def test_canceled_unpaid_preserves_all_existing_items_and_payment_identity(self):
        parts=unpaid_fixture();result=nonpayment_observation(*parts)
        self.assertEqual(result['outcome'],'canceled_unpaid')
        self.assertEqual(result['old_transaction_id'],parts[1])
        self.assertEqual(result['old_price_id'],parts[0]['context']['intent']['offer']['provider_price_id'])
        self.assertNotIn('payments',result);self.assertNotIn('custom_data',result)
        self.assertEqual(result['failed_payment_attempts'],0)

    def test_wrong_money_identity_period_and_existing_item_changes_require_review(self):
        mutations=[lambda p:p[2].update(status='completed'),lambda p:p[2].update(payments=paid_fixture()[1]['payments']),
            lambda p:p[2]['details']['totals'].update(credit='1'),lambda p:p[2]['details']['totals'].update(credit_to_balance='1'),
            lambda p:p[2].update(customer_id='ctm_'+'z'*26),lambda p:p[2].update(custom_data={}),
            lambda p:p[2].update(id=p[1]),lambda p:p[2].update(created_at='2026-10-26T00:00:00Z'),
            lambda p:p[4].append({'status':'rejected'}),lambda p:p[5].append({'status':'approved'}),
            lambda p:p[3].update(next_billed_at='2026-12-10T00:00:00.123456Z'),
            lambda p:p[3]['items'].pop(),lambda p:p.__setitem__(3,paid_fixture()[2])]
        for mutate in mutations:
            parts=list(deepcopy(unpaid_fixture()));mutate(parts)
            with self.assertRaises(PaymentEvidenceFault):nonpayment_observation(*parts)
        for status in ('authorized','authorized_flagged','action_required','pending_no_action_required','created','unknown'):
            parts=list(unpaid_fixture());attempt=deepcopy(paid_fixture()[1]['payments'][0])
            attempt.update(status=status,captured_at=None);parts[2]['payments']=[attempt]
            with self.assertRaises(PaymentEvidenceFault):nonpayment_observation(*parts)

    def test_failed_attempts_remain_private_and_duplicates_are_rejected(self):
        parts=list(unpaid_fixture());attempt=deepcopy(paid_fixture()[1]['payments'][0])
        for status in ('error','canceled','dropped'):
            attempt.update(status=status,captured_at=None);parts[2]['payments']=[attempt]
            self.assertEqual(nonpayment_observation(*parts)['failed_payment_attempts'],1)
        parts[2]['payments']*=2
        with self.assertRaises(PaymentEvidenceFault):nonpayment_observation(*parts)

    def test_reader_checks_owned_transactions_and_complete_adjustment_inventory(self):
        permit,old_transaction,transaction,subscription,_,_=unpaid_fixture()
        calls=[];extra=False
        def provider(request):
            calls.append(request);self.assertEqual(request.method,'GET')
            if request.url.path=='/transactions/'+transaction['id']:return httpx.Response(200,json={'data':transaction})
            if request.url.path=='/subscriptions/'+subscription['id']:return httpx.Response(200,json={'data':subscription})
            self.assertEqual(request.url.path,'/adjustments')
            self.assertIn(request.url.params['transaction_id'],(old_transaction,transaction['id']))
            return httpx.Response(200,json={'data':[],'meta':{'pagination':dict(per_page=30,has_more=extra,
                next='https://sandbox-api.paddle.com/adjustments?after=adj_'+'a'*26 if extra else '',estimated_total=-1)}})
        with closing(PaddleAPI(PaddleConfiguration(TARGET,'sandbox',KEY),transport=httpx.MockTransport(provider))) as api:
            result,hashes=read_addon_nonpayment(api,permit,old_transaction,transaction['id'])
            self.assertEqual(result['outcome'],'canceled_unpaid');self.assertEqual(len(hashes),4)
            self.assertEqual(len(calls),4)
            extra=True
            with self.assertRaises(Exception):read_addon_nonpayment(api,permit,old_transaction,transaction['id'])


if __name__=='__main__':unittest.main()
