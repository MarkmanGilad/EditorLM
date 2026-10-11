"""Synthetic read-only recovery after an add-on send outcome is unknown."""
from copy import deepcopy
import unittest

import httpx

from paddle_api import PaddleAPI,PaddleConfiguration,PaddleFault
from paddle_addon_reconciliation import scan_addon_page,verify_addon_candidate
from test_account_deployment import TARGET
from test_paddle_api import KEY
from test_paddle_addon_payment import paid_fixture


class AddonReconciliationTests(unittest.TestCase):
    def setUp(self):
        self.permit,self.transaction,_,_=paid_fixture()
        self.calls=[];self.pages=[];self.next_override=None;self.individual=self.transaction
        def provider(request):
            self.assertEqual(request.method,'GET')
            self.assertEqual(request.url.host,'sandbox-api.paddle.com')
            self.calls.append(request)
            if request.url.path!='/transactions':return httpx.Response(200,json={'data':self.individual})
            query=dict(request.url.params)
            self.assertEqual(query['customer_id'],self.transaction['customer_id'])
            self.assertEqual(query['subscription_id'],self.transaction['subscription_id'])
            self.assertEqual(query['origin'],'subscription_update')
            self.assertNotIn('status',query)
            rows,more=self.pages.pop(0)
            next_url=self.next_override or ('https://sandbox-api.paddle.com/transactions?after='+rows[-1]['id'] if more else '')
            return httpx.Response(200,json={'data':rows,'meta':{'pagination':{'per_page':30,'has_more':more,'next':next_url}}})
        self.api=PaddleAPI(PaddleConfiguration(TARGET,'sandbox',KEY),transport=httpx.MockTransport(provider))
        self.addCleanup(self.api.close)

    def test_cursor_resumes_and_unique_candidate_is_read_independently(self):
        unrelated=self.transaction|dict(id='txn_'+'a'*26,custom_data=None)
        self.pages=[([unrelated],True),([self.transaction],False)]
        first=scan_addon_page(self.api,self.permit)
        self.assertFalse(first['complete']);self.assertIsNone(first['candidate_id'])
        second=scan_addon_page(self.api,self.permit,first)
        self.assertTrue(second['complete']);self.assertEqual(second['candidate_id'],self.transaction['id'])
        self.assertEqual(self.calls[-1].url.params['after'],unrelated['id'])
        self.assertNotEqual(first['evidence_sha256'],second['evidence_sha256'])
        self.assertEqual(verify_addon_candidate(self.api,self.permit,second['candidate_id']).data,self.transaction)
        self.assertEqual(scan_addon_page(self.api,self.permit,second),second)
        self.assertEqual(len(self.calls),3)

    def test_empty_scan_is_not_failure_proof_and_can_be_retried_later(self):
        self.pages=[([],False),([self.transaction],False)]
        empty=scan_addon_page(self.api,self.permit)
        self.assertIsNone(empty['candidate_id']);self.assertFalse(empty['conflict'])
        later=scan_addon_page(self.api,self.permit,empty)
        self.assertEqual(later['candidate_id'],self.transaction['id'])
        self.assertTrue(all(request.method=='GET' for request in self.calls))

    def test_ambiguous_transactions_or_changed_same_action_tags_are_conflicts(self):
        self.pages=[([self.transaction,self.transaction|dict(id='txn_'+'z'*26)],False)]
        conflict=scan_addon_page(self.api,self.permit)
        self.assertTrue(conflict['conflict'])
        self.assertEqual(scan_addon_page(self.api,self.permit,conflict),conflict)
        self.assertEqual(len(self.calls),1)
        changed=deepcopy(self.transaction);changed['custom_data']['editorlm_addon_dispatch_id']='wrong-dispatch'
        self.pages=[([changed],False)]
        self.assertTrue(scan_addon_page(self.api,self.permit)['conflict'])

    def test_wrong_environment_progress_and_foreign_scope_are_rejected(self):
        changed=deepcopy(self.permit);changed['context']['target']['environment']='live'
        with self.assertRaises(PaddleFault):scan_addon_page(self.api,changed)
        with self.assertRaises(PaddleFault):scan_addon_page(self.api,self.permit,{'after':'unsafe'})
        self.assertEqual(self.calls,[])
        for field,value in (('customer_id','ctm_'+'z'*26),('subscription_id','sub_'+'z'*26),('origin','api')):
            self.pages=[([self.transaction|{field:value}],False)]
            with self.assertRaises(PaddleFault):scan_addon_page(self.api,self.permit)
        self.pages=[([self.transaction],True)]
        self.next_override='https://foreign.invalid/transactions?after='+self.transaction['id']
        with self.assertRaises(PaddleFault):scan_addon_page(self.api,self.permit)

    def test_candidate_status_never_implies_payment_or_failure(self):
        for status in ('paid','past_due','canceled'):
            self.individual=self.transaction|dict(status=status)
            self.assertEqual(verify_addon_candidate(self.api,self.permit,self.transaction['id']).data['status'],status)
        self.individual=self.transaction|dict(custom_data={})
        with self.assertRaisesRegex(PaddleFault,'paddle_reconciliation_conflict'):
            verify_addon_candidate(self.api,self.permit,self.transaction['id'])
