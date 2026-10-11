"""Dispatch crash and concurrency tests. SQL authorization is separately integration-tested."""
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
import json
import threading
from types import SimpleNamespace
import unittest

import httpx

from account_gateway import AccountFault
from paddle_api import PaddleAPI, PaddleConfiguration
from paddle_checkout import PaddleCheckout
from test_auth import MemoryStore
from test_account_deployment import TARGET, USER
from test_paddle_api import KEY, TOKEN, CUSTOMER, PRICE, TRANSACTION, OFFER, price, transaction

INTENT = 'ca000000-0000-4000-8000-000000000001'


class DispatchStore(MemoryStore):
    ledger_unit = 'microcredits'

    def __init__(self):
        super().__init__(lambda: 1000000)
        self.snapshot = {'id': INTENT, 'account_id': USER, 'environment': 'sandbox', 'state': 'prepared',
                         'offer': deepcopy(OFFER), 'customer_id': None, 'dispatch_id': None, 'transaction_id': None}
        self.lost = None
        self.commands = []
        self.receipts = {}

    def paddle_checkout(self, target, owner, intent, action, data):
        with self.lock:
            assert target == {'environment': 'sandbox', 'project_ref': TARGET.project_ref, 'account_origin': TARGET.web_origin}
            assert owner == USER and intent == INTENT
            self.commands.append((action, deepcopy(data)))
            if action == 'inspect':
                result = deepcopy(self.snapshot)
            elif action == 'bind_customer':
                self.snapshot['customer_id'] = data['customer_id']
                result = {'customer_id': data['customer_id']}
            elif action == 'begin':
                first = self.snapshot['dispatch_id'] is None
                assert first or self.snapshot['dispatch_id'] == data['dispatch_id']
                self.snapshot.update(state='dispatching', dispatch_id=data['dispatch_id'])
                result = deepcopy(self.snapshot) | {'send_authorized': first}
            elif action == 'finish':
                previous = self.receipts.get(data['receipt_id'])
                assert previous is None or previous == data
                self.receipts[data['receipt_id']] = deepcopy(data)
                self.snapshot.update(state={'created': 'checkout_ready', 'unknown': 'uncertain', 'rejected': 'failed'}[data['outcome']],
                                     transaction_id=data['transaction_id'])
                result = {'id': INTENT, 'state': self.snapshot['state']}
            else:
                raise AssertionError(action)
            if self.lost == action:
                self.lost = None
                raise RuntimeError('Synthetic committed reply lost')
            return result


class CheckoutTests(unittest.TestCase):
    def setUp(self):
        self.store = DispatchStore()
        self.context = SimpleNamespace(user_id=USER, access_token='synthetic-auth', email='owner@example.invalid')
        self.configuration = PaddleConfiguration(TARGET, 'sandbox', KEY, TOKEN)
        self.calls, self.failure = [], None
        self.entered, self.release = threading.Event(), threading.Event()
        self.pause = False
        self.purchases = SimpleNamespace(configuration=SimpleNamespace(target=self.configuration.target),
            intent=lambda token, intent: {'offer': {k: v for k, v in self.store.snapshot['offer'].items() if k not in {'provider_price_id', 'product_id', 'subscription_id'}}},
            context=lambda token, **kwargs: {})
        self.api = PaddleAPI(self.configuration, transport=httpx.MockTransport(self.transport))
        self.addCleanup(self.api.close)
        self.checkout = PaddleCheckout(self.store, self.purchases, self.api)

    def transport(self, request):
        self.calls.append((request.method, request.url.path))
        if request.method == 'GET':
            return httpx.Response(200, json={'data': price()})
        purpose = 'paddle_customer' if request.url.path == '/customers' else 'paddle_checkout'
        records = [value[1] for (kind, _), value in self.store.records.items() if kind == purpose]
        self.assertEqual(len(records), 1)
        self.assertEqual(records[0]['phase'], 'sending')  # Persisted before provider call.
        if self.failure == request.url.path:
            raise httpx.ReadTimeout('synthetic lost provider reply')
        if self.pause and request.url.path == '/transactions':
            self.entered.set()
            if not self.release.wait(5):
                raise AssertionError('concurrency test failed to release request')
        body = json.loads(request.content)
        value = body | {'id': CUSTOMER, 'status': 'active'} if purpose == 'paddle_customer' else transaction(body)
        return httpx.Response(201, json={'data': value})

    def posts(self, path):
        return self.calls.count(('POST', path))

    def restart(self):
        return PaddleCheckout(self.store, self.purchases, self.api)

    def test_success_and_double_click_create_one_customer_and_transaction(self):
        expected = {'id': INTENT, 'state': 'checkout_ready', 'transaction_id': TRANSACTION}
        self.assertEqual(self.checkout.start(self.context, INTENT), expected)
        self.assertEqual(self.restart().start(self.context, INTENT), expected)
        self.assertEqual(self.posts('/customers'), 1)
        self.assertEqual(self.posts('/transactions'), 1)
        self.assertEqual(len(self.store.receipts), 1)
        records = repr(self.store.records)
        self.assertNotIn(KEY, records)
        self.assertNotIn(self.context.access_token, records)
        self.assertNotIn(self.context.email, records)

    def test_lost_customer_response_does_not_repeat_post_on_restart(self):
        self.failure = '/customers'
        with self.assertRaisesRegex(AccountFault, 'purchase_customer_pending'):
            self.checkout.start(self.context, INTENT)
        self.failure = None
        with self.assertRaisesRegex(AccountFault, 'purchase_customer_pending'):
            self.restart().start(self.context, INTENT)
        self.assertEqual(self.posts('/customers'), 1)
        self.assertEqual(self.posts('/transactions'), 0)

    def test_lost_customer_binding_response_reuses_saved_provider_receipt(self):
        self.store.lost = 'bind_customer'
        with self.assertRaisesRegex(AccountFault, 'account_service_unavailable'):
            self.checkout.start(self.context, INTENT)
        self.assertEqual(self.restart().start(self.context, INTENT)['state'], 'checkout_ready')
        self.assertEqual(self.posts('/customers'), 1)
        self.assertEqual(self.posts('/transactions'), 1)

    def test_lost_dispatch_permit_never_turns_replay_into_permission_to_post(self):
        self.store.lost = 'begin'
        with self.assertRaisesRegex(AccountFault, 'account_service_unavailable'):
            self.checkout.start(self.context, INTENT)
        with self.assertRaisesRegex(AccountFault, 'purchase_dispatch_pending'):
            self.restart().start(self.context, INTENT)
        self.assertEqual(self.posts('/transactions'), 0)

    def test_lost_transaction_response_stays_uncertain_without_another_charge(self):
        self.failure = '/transactions'
        self.assertEqual(self.checkout.start(self.context, INTENT)['state'], 'uncertain')
        self.failure = None
        self.assertEqual(self.restart().start(self.context, INTENT)['state'], 'uncertain')
        self.assertEqual(self.posts('/transactions'), 1)
        self.assertEqual(len(self.store.receipts), 1)

    def test_lost_finish_response_recovers_completed_sql_state_without_post(self):
        self.store.lost = 'finish'
        with self.assertRaisesRegex(AccountFault, 'account_service_unavailable'):
            self.checkout.start(self.context, INTENT)
        self.assertEqual(self.restart().start(self.context, INTENT)['state'], 'checkout_ready')
        self.assertEqual(self.posts('/transactions'), 1)
        self.assertEqual(len(self.store.receipts), 1)

    def test_provider_success_then_receipt_write_failure_never_reposts(self):
        original = self.store.put
        def fail(purpose, key, value, *args, **kwargs):
            if purpose == 'paddle_checkout' and value['phase'] == 'received':
                raise RuntimeError('Synthetic journal failure')
            return original(purpose, key, value, *args, **kwargs)
        self.store.put = fail
        with self.assertRaisesRegex(RuntimeError, 'Synthetic journal failure'):
            self.checkout.start(self.context, INTENT)
        self.store.put = original
        with self.assertRaisesRegex(AccountFault, 'purchase_dispatch_pending'):
            self.restart().start(self.context, INTENT)
        self.assertEqual(self.posts('/transactions'), 1)

    def test_parallel_click_during_post_cannot_dispatch_second_transaction(self):
        self.pause = True
        with ThreadPoolExecutor(max_workers=2) as executor:
            future = executor.submit(self.checkout.start, self.context, INTENT)
            try:
                self.assertTrue(self.entered.wait(5))
                with self.assertRaisesRegex(AccountFault, 'purchase_dispatch_pending'):
                    self.restart().start(self.context, INTENT)
            finally:
                self.release.set()
            self.assertEqual(future.result(timeout=5)['state'], 'checkout_ready')
        self.assertEqual(self.posts('/transactions'), 1)

    def test_owner_or_reviewed_offer_mismatch_stops_before_provider_call(self):
        for change in ({'account_id': INTENT}, {'environment': 'live'}):
            original = deepcopy(self.store.snapshot)
            self.store.snapshot.update(change)
            with self.assertRaises(AccountFault):
                self.checkout.start(self.context, INTENT)
            self.store.snapshot = original
        self.purchases.intent = lambda *args: {'offer': {'amount_minor': '1'}}
        with self.assertRaises(AccountFault):
            self.checkout.start(self.context, INTENT)
        self.assertEqual(self.calls, [])


if __name__ == '__main__':
    unittest.main()
