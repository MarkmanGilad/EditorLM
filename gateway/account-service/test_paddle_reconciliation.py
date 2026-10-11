"""Synthetic read-only pagination and recovery evidence; never real Paddle calls."""
from copy import deepcopy
import unittest

import httpx

from paddle_api import PaddleAPI, PaddleConfiguration, PaddleFault
from paddle_reconciliation import scan_page, verify_candidate
from test_account_deployment import TARGET
from test_paddle_api import KEY, CUSTOMER, OFFER, TRANSACTION, transaction


class ReconciliationTests(unittest.TestCase):
    def api(self, handler):
        value = PaddleAPI(PaddleConfiguration(TARGET, 'sandbox', KEY), transport=httpx.MockTransport(handler))
        self.addCleanup(value.close)
        return value

    def page(self, values, *, more=False, after=None, changes=None):
        pagination = {'per_page': 30, 'has_more': more,
                      'next': 'https://sandbox-api.paddle.com/transactions?after=' + (after or TRANSACTION), 'estimated_total': -1}
        pagination.update(changes or {})
        return httpx.Response(200, json={'data': values, 'meta': {'pagination': pagination}})

    def test_pages_pin_owner_and_resume_cursor_until_unique_match_is_complete(self):
        tags = {'editorlm_dispatch_id': 'synthetic-original'}
        earlier, later = 'txn_' + 'a' * 26, 'txn_' + 'z' * 26
        calls = []
        def respond(request):
            calls.append(request)
            self.assertEqual(request.method, 'GET')
            self.assertEqual(request.url.host, 'sandbox-api.paddle.com')
            self.assertEqual(request.url.params['customer_id'], CUSTOMER)
            self.assertEqual(request.url.params['origin'], 'api')
            self.assertEqual(request.url.params['order_by'], 'id[ASC]')
            if 'after' not in request.url.params:
                return self.page([{'id': earlier, 'customer_id': CUSTOMER, 'custom_data': tags}], more=True, after=earlier)
            self.assertEqual(request.url.params['after'], earlier)
            return self.page([{'id': later, 'customer_id': CUSTOMER, 'custom_data': {'unrelated': True}}])
        api = self.api(respond)
        first = scan_page(api, 'transactions', CUSTOMER, tags)
        self.assertFalse(first['complete'])
        self.assertEqual(first['candidate_id'], earlier)
        second = scan_page(api, 'transactions', CUSTOMER, tags, deepcopy(first))
        self.assertTrue(second['complete'])
        self.assertFalse(second['conflict'])
        self.assertEqual(second['candidate_id'], earlier)
        self.assertNotEqual(first['evidence_sha256'], second['evidence_sha256'])
        self.assertEqual(len(calls), 2)

    def test_no_match_restarts_read_only_scan_and_two_matches_are_ambiguous(self):
        api = self.api(lambda _: self.page([]))
        first = scan_page(api, 'transactions', CUSTOMER, {})
        self.assertTrue(first['complete'])
        self.assertIsNone(first['candidate_id'])
        self.assertIsNone(scan_page(api, 'transactions', CUSTOMER, {}, first)['candidate_id'])
        values = [{'id': 'txn_' + letter * 26, 'customer_id': CUSTOMER, 'custom_data': {}} for letter in ('a', 'z')]
        ambiguous = scan_page(self.api(lambda _: self.page(values)), 'transactions', CUSTOMER, {})
        self.assertTrue(ambiguous['conflict'])

    def test_forged_next_urls_changed_filters_duplicate_cursor_and_bad_pages_fail(self):
        value = {'id': TRANSACTION, 'customer_id': CUSTOMER, 'custom_data': {}}
        for changes in ({'next': 'https://outside.invalid/transactions?after=' + TRANSACTION},
                        {'next': 'https://sandbox-api.paddle.com/customers?after=' + TRANSACTION},
                        {'next': 'https://sandbox-api.paddle.com/transactions?after=' + TRANSACTION + '&customer_id=foreign'},
                        {'next': 'https://sandbox-api.paddle.com/transactions?after=' + TRANSACTION + '&after=' + TRANSACTION},
                        {'next': 'https://sandbox-api.paddle.com/transactions?after=txn_' + 'z' * 26},
                        {'per_page': True}, {'has_more': 1}):
            calls = []
            def respond(request):
                calls.append(request)
                return self.page([value], more=True, changes=changes)
            with self.subTest(changes=changes), self.assertRaises(PaddleFault):
                self.api(respond).page('transactions', CUSTOMER)
            self.assertEqual(len(calls), 1)
        for values in ([value, value], [], [value | {'id': 'ctm_' + 'a' * 26}]):
            with self.subTest(values=values), self.assertRaises(PaddleFault):
                self.api(lambda _: self.page(values, more=True)).page('transactions', CUSTOMER)

    def test_foreign_list_result_and_malformed_progress_cannot_be_adopted(self):
        api = self.api(lambda _: self.page([{'id': TRANSACTION, 'customer_id': 'ctm_' + 'z' * 26, 'custom_data': {}}]))
        with self.assertRaises(PaddleFault):
            scan_page(api, 'transactions', CUSTOMER, {})
        for progress in ([], {'after': None}, {'complete': True, 'candidate_id': None}):
            with self.subTest(progress=progress), self.assertRaises(PaddleFault):
                scan_page(api, 'transactions', CUSTOMER, {}, progress)

    def test_customer_match_requires_exact_email_and_tags_not_email_alone(self):
        tags = {'owner': 'synthetic'}
        email = 'owner+test@example.invalid'
        customer = {'id': CUSTOMER, 'email': email, 'custom_data': tags, 'status': 'active'}
        def respond(request):
            if request.url.path == '/customers':
                self.assertEqual(request.url.params['email'], email)
                self.assertEqual(request.url.params['status'], 'active,archived')
                return self.page([customer])
            return httpx.Response(200, json={'data': customer})
        api = self.api(respond)
        found = scan_page(api, 'customers', email, tags)
        self.assertEqual(found['candidate_id'], CUSTOMER)
        self.assertEqual(verify_candidate(api, 'customers', email, tags, CUSTOMER).data['id'], CUSTOMER)
        with self.assertRaises(PaddleFault):
            verify_candidate(api, 'customers', email, {'owner': 'different'}, CUSTOMER)

    def test_individual_transaction_read_rechecks_approved_offer_and_cancelled_money(self):
        tags = {'dispatch': 'synthetic'}
        value = transaction({'customer_id': CUSTOMER, 'custom_data': tags}) | {'origin': 'api', 'status': 'completed'}
        api = self.api(lambda _: httpx.Response(200, json={'data': value}))
        self.assertEqual(verify_candidate(api, 'transactions', CUSTOMER, tags, TRANSACTION, offer=OFFER).data['status'], 'completed')
        value.update(status='canceled', payments=[])
        self.assertEqual(verify_candidate(api, 'transactions', CUSTOMER, tags, TRANSACTION, offer=OFFER).data['status'], 'canceled')
        value['payments'] = [{'status': 'captured', 'captured_at': '2026-10-10T00:00:00Z'}]
        with self.assertRaises(PaddleFault):
            verify_candidate(api, 'transactions', CUSTOMER, tags, TRANSACTION, offer=OFFER)
        value['status'] = 'ready'
        value['items'][0]['price']['unit_price']['amount'] = '1001'
        with self.assertRaises(PaddleFault):
            verify_candidate(api, 'transactions', CUSTOMER, tags, TRANSACTION, offer=OFFER)


if __name__ == '__main__':
    unittest.main()
