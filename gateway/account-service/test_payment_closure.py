"""Closure-only provider cancellation and read-before-retry; no external I/O."""
from copy import deepcopy
import json
import unittest

import httpx

from paddle_api import PaddleAPI, PaddleConfiguration
from payment_store import PaymentStoreFault
from payment_worker import PaymentWorker
from test_account_deployment import TARGET
from test_paddle_api import KEY
from test_paddle_payment import evidence, SUBSCRIPTION, START, END
from test_payment_worker import WorkerStore


class ClosureStore(WorkerStore):
    def __init__(self, intent):
        super().__init__(intent)
        self.job.update(resource_kind='subscription', resource_id=SUBSCRIPTION, event_type='subscription.closure')
        self.permit = {'permitted': True, 'subscription_id': SUBSCRIPTION, 'valid_for_seconds': 60}
        self.lose_permit = False

    def call(self, action, *args):
        result = super().call(action, *args)
        if action == 'authorize_closure_cancel':
            if self.lose_permit:
                raise PaymentStoreFault()
            return deepcopy(self.permit)
        return result


class ClosureWorkerTests(unittest.TestCase):
    def setUp(self):
        self.intent, _, self.subscription = evidence('base')
        self.intent.update(subscription_id=SUBSCRIPTION, anchor=START)
        self.store = ClosureStore(self.intent)
        self.calls, self.loss = [], False
        self.api = PaddleAPI(PaddleConfiguration(TARGET, 'sandbox', KEY), transport=httpx.MockTransport(self.provider))
        self.addCleanup(self.api.close)
        self.worker = PaymentWorker(self.store, self.api)

    def provider(self, request):
        self.calls.append((request.method, request.url.path))
        if request.method == 'POST':
            self.assertEqual(request.url.path, '/subscriptions/' + SUBSCRIPTION + '/cancel')
            self.assertEqual(json.loads(request.content), {'effective_from': 'immediately'})
            self.assertEqual(self.store.calls[-1][0], 'authorize_closure_cancel')
            self.subscription.update(status='canceled', canceled_at=END, scheduled_change=None)
            if self.loss:
                self.loss = False
                raise httpx.ReadTimeout('synthetic accepted cancellation lost')
        else:
            self.assertEqual(request.url.path, '/subscriptions/' + SUBSCRIPTION)
        return httpx.Response(200, json={'data': self.subscription})

    def test_immediate_cancel_requires_verified_read_and_committed_permit(self):
        self.assertEqual(self.worker.process_one(), 'subscription_updated')
        self.assertEqual([name for name, _ in self.store.calls], ['claim', 'pending_renewal_change', 'begin_lifecycle', 'authorize_closure_cancel', 'apply_lifecycle'])
        self.assertEqual(self.store.calls[-1][1][2]['state'], 'ended')
        self.assertEqual([method for method, _ in self.calls], ['GET', 'POST'])

    def test_unknown_post_is_reconciled_by_fresh_get_without_second_cancel(self):
        self.loss = True
        self.assertEqual(self.worker.process_one(), 'retry')
        self.assertFalse(any(name == 'apply_lifecycle' for name, _ in self.store.calls))
        self.store.claimed = False
        self.assertEqual(PaymentWorker(self.store, self.api).process_one(), 'subscription_updated')
        self.assertEqual([method for method, _ in self.calls], ['GET', 'POST', 'GET'])

    def test_ordinary_lifecycle_or_already_ended_never_gets_cancel_permission(self):
        self.store.job['event_type'] = 'subscription.updated'
        self.assertEqual(self.worker.process_one(), 'subscription_updated')
        self.subscription.update(status='canceled', canceled_at=END, scheduled_change=None)
        self.store.claimed = False; self.store.job['event_type'] = 'subscription.closure'
        self.assertEqual(self.worker.process_one(), 'subscription_updated')
        self.assertEqual([method for method, _ in self.calls], ['GET', 'GET'])
        self.assertNotIn('authorize_closure_cancel', [name for name, _ in self.store.calls])

    def test_foreign_subscription_evidence_stops_before_cancel(self):
        self.subscription['customer_id'] = 'ctm_' + 'z' * 26
        self.assertEqual(self.worker.process_one(), 'attention')
        self.assertNotIn('authorize_closure_cancel', [name for name, _ in self.store.calls])
        self.assertEqual(len(self.calls), 1)

    def test_lost_denied_foreign_or_stalled_permit_cannot_post(self):
        self.store.lose_permit = True
        self.assertEqual(self.worker.process_one(), 'uncertain')
        self.store.lose_permit = False
        for permit, expected in [({'permitted': False}, 'retry'),
                                 (self.store.permit | {'subscription_id': 'sub_' + 'z' * 26}, 'uncertain')]:
            self.store.claimed = False; self.store.permit = permit
            self.assertEqual(self.worker.process_one(), expected)
        self.store.claimed = False
        self.store.permit = {'permitted': True, 'subscription_id': SUBSCRIPTION, 'valid_for_seconds': 60}
        times = iter([0, 61])
        self.assertEqual(PaymentWorker(self.store, self.api, monotonic=lambda: next(times)).process_one(), 'retry')
        self.assertTrue(all(method == 'GET' for method, _ in self.calls))


if __name__ == '__main__':
    unittest.main()
