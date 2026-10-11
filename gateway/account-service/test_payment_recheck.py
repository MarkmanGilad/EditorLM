"""Old unresolved operations use provider reads only, without browser secrets."""
from copy import deepcopy
import unittest
from unittest.mock import Mock

import httpx

from paddle_api import PaddleAPI, PaddleConfiguration
from payment_store import PaymentStoreFault
from payment_worker import PaymentWorker
from test_account_deployment import TARGET
from test_paddle_api import KEY
from test_paddle_payment import evidence


class RecheckTests(unittest.TestCase):
    def setUp(self):
        self.intent, self.transaction, self.subscription = evidence('base')
        self.intent.update(state='uncertain', transaction_id=None)
        self.job = {'event_id': 'recheck_synthetic', 'resource_kind': 'customer', 'resource_id': self.intent['customer_id'],
                    'event_type': 'checkout.recheck', 'lease_token': 'synthetic-token'}
        self.progress, self.calls, self.requests = None, [], []
        self.values = [self.transaction]
        self.lost = False
        def respond(request):
            self.requests.append(request)
            self.assertEqual(request.method, 'GET')
            if request.url.path == '/transactions':
                self.assertEqual(request.url.params['customer_id'], self.intent['customer_id'])
                self.assertEqual(request.url.params['origin'], 'api')
                return httpx.Response(200, json={'data': self.values, 'meta': {'pagination': {
                    'per_page': 30, 'has_more': False, 'next': ''}}})
            return httpx.Response(200, json={'data': self.subscription if request.url.path.startswith('/subscriptions/') else self.transaction})
        self.api = PaddleAPI(PaddleConfiguration(TARGET, 'sandbox', KEY), transport=httpx.MockTransport(respond))
        self.addCleanup(self.api.close)
        def call(action, *args):
            self.calls.append((action, deepcopy(args)))
            if action == 'claim':
                return self.job
            if action == 'pending_checkout':
                return {'intent': self.intent, 'progress': self.progress} if self.intent else None
            if action == 'save_checkout_scan':
                if self.lost:
                    raise PaymentStoreFault()
                return {'outcome': 'processed' if args[4] is not None else 'attention' if args[3]['conflict'] else 'retry'}
            return {}
        self.store = Mock(target=self.api.configuration.target, call=call)
        self.worker = PaymentWorker(self.store, self.api)

    def test_completed_recovery_validates_payment_before_binding_and_queues_no_money_itself(self):
        self.assertEqual(self.worker.process_one(), 'processed')
        actions = [name for name, _ in self.calls]
        self.assertEqual(actions, ['claim', 'pending_checkout', 'save_checkout_scan'])
        args = self.calls[-1][1]
        self.assertEqual(args[4], self.transaction['id'])
        self.assertEqual(args[6], False)
        self.assertEqual(len(self.requests), 3)  # list, transaction, subscription

    def test_no_match_retries_without_any_post_and_ambiguous_match_never_adopts(self):
        self.values = []
        self.assertEqual(self.worker.process_one(), 'retry')
        self.assertIsNone(self.calls[-1][1][4])
        self.values = [self.transaction, self.transaction | {'id': 'txn_' + 'z' * 26}]
        self.requests.clear()
        self.assertEqual(self.worker.process_one(), 'attention')
        self.assertIsNone(self.calls[-1][1][4])
        self.assertEqual(len(self.requests), 1)

    def test_bad_money_or_changed_owner_never_binds_or_grants(self):
        self.transaction['details']['totals']['grand_total'] = '999'
        self.assertEqual(self.worker.process_one(), 'attention')
        self.assertNotIn('save_checkout_scan', [name for name, _ in self.calls])
        self.transaction['details']['totals']['grand_total'] = '1000'
        original_get = self.api.get
        def changed_owner(*args):
            response = original_get(*args)
            response.data['customer_id'] = 'ctm_' + 'z' * 26
            return response
        self.api.get = changed_owner
        self.assertEqual(self.worker.process_one(), 'attention')
        self.assertNotIn('save_checkout_scan', [name for name, _ in self.calls])

    def test_confirmed_cancel_without_money_fails_checkout_but_captured_money_requires_attention(self):
        self.transaction.update(status='canceled', payments=[])
        self.assertEqual(self.worker.process_one(), 'processed')
        self.assertTrue(self.calls[-1][1][-1])
        self.calls.clear()
        self.transaction['payments'] = [{'status': 'captured', 'captured_at': '2026-10-09T00:00:00Z'}]
        self.assertEqual(self.worker.process_one(), 'attention')
        self.assertNotIn('save_checkout_scan', [name for name, _ in self.calls])

    def test_lost_atomic_progress_reply_does_not_overwrite_the_committed_outcome(self):
        self.lost = True
        self.assertEqual(self.worker.process_one(), 'uncertain')
        self.assertEqual(self.calls[-1][0], 'save_checkout_scan')
        self.assertNotIn('finish', [name for name, _ in self.calls])


if __name__ == '__main__':
    unittest.main()
