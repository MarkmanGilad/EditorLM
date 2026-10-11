"""Synthetic read-only paging, ambiguity and authoritative candidate checks."""
from copy import deepcopy
import unittest

import httpx

from paddle_api import PaddleAPI, PaddleConfiguration, PaddleFault
from paddle_upgrade_reconciliation import scan_upgrade_page, verify_upgrade_candidate
from test_account_deployment import TARGET
from test_paddle_api import KEY
from test_paddle_upgrade_payment import paid_fixture


class UpgradeReconciliationTests(unittest.TestCase):
    def setUp(self):
        self.permission, self.transaction, _, _, _ = paid_fixture()
        self.calls, self.pages, self.next_override = [], [], None
        self.individual = self.transaction
        def provider(request):
            self.assertEqual(request.method, 'GET')
            self.assertEqual(request.url.host, 'sandbox-api.paddle.com')
            self.calls.append(request)
            if request.url.path != '/transactions':
                return httpx.Response(200, json={'data': self.individual})
            query = dict(request.url.params)
            self.assertEqual(query['customer_id'], self.transaction['customer_id'])
            self.assertEqual(query['subscription_id'], self.transaction['subscription_id'])
            self.assertEqual(query['origin'], 'subscription_update')
            self.assertNotIn('status', query)
            values, more = self.pages.pop(0)
            next_url = self.next_override or ('https://sandbox-api.paddle.com/transactions?after=' + values[-1]['id'] if more else '')
            return httpx.Response(200, json={'data': values, 'meta': {'pagination': {
                'per_page': 30, 'has_more': more, 'next': next_url, 'estimated_total': -1}}})
        self.api = PaddleAPI(PaddleConfiguration(TARGET, 'sandbox', KEY), transport=httpx.MockTransport(provider))
        self.addCleanup(self.api.close)

    def test_page_cursor_continues_before_unique_candidate_get(self):
        unrelated = self.transaction | {'id': 'txn_'+'a'*26, 'custom_data': None}
        self.pages = [([unrelated], True), ([self.transaction], False)]
        first = scan_upgrade_page(self.api, self.permission)
        self.assertFalse(first['complete']); self.assertIsNone(first['candidate_id'])
        second = scan_upgrade_page(self.api, self.permission, first)
        self.assertTrue(second['complete']); self.assertEqual(second['candidate_id'], self.transaction['id'])
        self.assertEqual(self.calls[-1].url.params['after'], unrelated['id'])
        self.assertNotEqual(first['evidence_sha256'], second['evidence_sha256'])
        self.assertEqual(verify_upgrade_candidate(self.api, self.permission, second['candidate_id']).data, self.transaction)
        self.assertEqual(scan_upgrade_page(self.api, self.permission, second), second)
        self.assertEqual(len(self.calls), 3)

    def test_empty_result_restarts_later_without_authorizing_any_send(self):
        self.pages = [([], False), ([self.transaction], False)]
        empty = scan_upgrade_page(self.api, self.permission)
        self.assertIsNone(empty['candidate_id'])
        later = scan_upgrade_page(self.api, self.permission, empty)
        self.assertEqual(later['candidate_id'], self.transaction['id'])
        self.assertTrue(all(request.method == 'GET' for request in self.calls))

    def test_duplicate_and_same_action_changed_tags_are_conflicts(self):
        duplicate = self.transaction | {'id': 'txn_'+'z'*26}
        self.pages = [([self.transaction, duplicate], False)]
        self.assertTrue(scan_upgrade_page(self.api, self.permission)['conflict'])
        changed = deepcopy(self.transaction)
        changed['custom_data']['editorlm_upgrade_dispatch_id'] = 'wrong-dispatch'
        self.pages = [([changed], False)]
        self.assertTrue(scan_upgrade_page(self.api, self.permission)['conflict'])

    def test_filters_and_provider_next_cannot_escape_owned_scope(self):
        for field, value in [('customer_id', 'ctm_'+'z'*26), ('subscription_id', 'sub_'+'z'*26), ('origin', 'api')]:
            self.pages = [([self.transaction | {field: value}], False)]
            with self.assertRaises(PaddleFault):
                scan_upgrade_page(self.api, self.permission)
        self.pages = [([self.transaction], True)]
        self.next_override = 'https://foreign.invalid/transactions?after=' + self.transaction['id']
        with self.assertRaises(PaddleFault):
            scan_upgrade_page(self.api, self.permission)

    def test_individual_get_does_not_trust_list_ownership_or_invent_failure(self):
        for status in ('paid', 'past_due', 'canceled'):
            self.individual = self.transaction | {'status': status}
            self.assertEqual(verify_upgrade_candidate(self.api, self.permission, self.transaction['id']).data['status'], status)
        self.individual = self.transaction | {'custom_data': {}}
        with self.assertRaisesRegex(PaddleFault, 'paddle_reconciliation_conflict'):
            verify_upgrade_candidate(self.api, self.permission, self.transaction['id'])


if __name__ == '__main__':
    unittest.main()
