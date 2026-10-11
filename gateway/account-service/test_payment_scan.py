"""Read-only provider scanning with synthetic transport; SQL has a separate probe."""
from copy import deepcopy
import unittest
from unittest.mock import Mock

import httpx

from paddle_api import PaddleAPI, PaddleConfiguration, PaddleFault
from payment_store import PaymentStoreFault
from payment_worker import PaymentWorker
from test_account_deployment import TARGET
from test_paddle_api import KEY, TRANSACTION


SINCE, UNTIL = '2026-10-09T00:00:00.000000Z', '2026-10-10T00:00:00.000000Z'
UPDATED = '2026-10-09T12:00:00.000000Z'


class ScanTests(unittest.TestCase):
    def setUp(self):
        self.value = {'id': TRANSACTION, 'status': 'completed', 'updated_at': UPDATED,
                      'origin': 'subscription_recurring', 'custom_data': {'private': 'never persist'}}
        self.pagination = {'per_page': 30, 'has_more': False, 'next': '', 'estimated_total': 9000}
        self.requests = []
        def respond(request):
            self.requests.append(request)
            return httpx.Response(200, json={'data': [self.value], 'meta': {'pagination': self.pagination}})
        self.api = PaddleAPI(PaddleConfiguration(TARGET, 'sandbox', KEY), transport=httpx.MockTransport(respond))
        self.addCleanup(self.api.close)

    def test_window_includes_recurring_and_pins_filters_without_storing_personal_data(self):
        calls = []
        def call(action, *args):
            calls.append((action, deepcopy(args)))
            if action == 'begin_scan':
                return {'token': 'synthetic-token', 'since': SINCE, 'until': UNTIL, 'after': None}
            return {'complete': True}
        store = Mock(target=self.api.configuration.target, call=call)
        self.assertEqual(PaymentWorker(store, self.api).reconcile_one(), 'scan_completed')
        request = self.requests[0]
        self.assertEqual(request.method, 'GET')
        self.assertEqual(dict(request.url.params), {'status': 'completed', 'updated_at[GTE]': SINCE,
            'updated_at[LT]': UNTIL, 'per_page': '30', 'order_by': 'id[ASC]'})
        projection = calls[1][1][2]
        self.assertEqual(projection['items'], [{'id': TRANSACTION, 'updated_at': UPDATED}])
        self.assertEqual(set(projection), {'items', 'after', 'evidence_sha256'})
        self.assertNotIn('private', repr(calls))

    def test_scope_time_and_filter_mutations_are_rejected(self):
        original = deepcopy(self.value)
        for changes in ({'updated_at': UNTIL}, {'updated_at': '2026-10-08T23:59:59Z'},
                        {'updated_at': '2026-10-09'}, {'updated_at': '2026-10-09T25:00:00Z'},
                        {'status': 'paid'}):
            self.value = original | changes
            with self.subTest(changes=changes), self.assertRaises(PaddleFault):
                self.api.completed_transactions(SINCE, UNTIL)
        self.value = original
        self.pagination.update(has_more=True, next='https://sandbox-api.paddle.com/transactions?after=' + TRANSACTION + '&status=paid')
        with self.assertRaises(PaddleFault):
            self.api.completed_transactions(SINCE, UNTIL)
        before = len(self.requests)
        for lower, upper in ((UNTIL, SINCE), (SINCE, SINCE), (None, UNTIL)):
            with self.assertRaises(PaddleFault):
                self.api.completed_transactions(lower, upper)
        self.assertEqual(len(self.requests), before)

    def test_resume_cursor_and_equivalent_utc_offset(self):
        self.value['updated_at'] = '2026-10-09T15:00:00+03:00'
        page = self.api.completed_transactions(SINCE, UNTIL, 'txn_' + 'a' * 26)
        self.assertIsNone(page.after)
        self.assertEqual(self.requests[0].url.params['after'], 'txn_' + 'a' * 26)

    def test_lost_database_reply_and_provider_outage_do_not_write_failure_over_a_cursor(self):
        job = {'token': 'synthetic-token', 'since': SINCE, 'until': UNTIL, 'after': None}
        store = Mock(target=self.api.configuration.target)
        store.call.side_effect = [job, PaymentStoreFault()]
        self.assertEqual(PaymentWorker(store, self.api).reconcile_one(), 'scan_uncertain')
        self.assertEqual([call.args[0] for call in store.call.call_args_list], ['begin_scan', 'finish_scan'])
        store.reset_mock()
        store.call.side_effect = [job]
        self.value['status'] = 'ready'
        self.assertEqual(PaymentWorker(store, self.api).reconcile_one(), 'scan_retry')
        store.call.assert_called_once()


if __name__ == '__main__':
    unittest.main()
