"""Server-side objects survive lost POST replies; recovery must never repost."""
from copy import deepcopy
from concurrent.futures import ThreadPoolExecutor
import json
import threading
import unittest

import httpx

from account_gateway import AccountFault
from paddle_checkout import PaddleCheckout
from test_paddle_api import CUSTOMER, TRANSACTION, price, transaction
import test_paddle_checkout as checkout_fixture
from test_paddle_checkout import INTENT


class CheckoutRecoveryTests(unittest.TestCase):
    posts = checkout_fixture.CheckoutTests.posts

    def setUp(self):
        self.now = 1000
        self.customers, self.transactions = {}, {}
        self.drop_customer, self.drop_transaction, self.page_size = False, False, 30
        checkout_fixture.CheckoutTests.setUp(self)
        self.checkout = self.restart()

    def restart(self):
        return PaddleCheckout(self.store, self.purchases, self.api, clock=lambda: self.now)

    def transport(self, request):
        self.calls.append((request.method, request.url.path))
        self.assertEqual(request.url.host, 'sandbox-api.paddle.com')
        if request.method == 'POST':
            payload = json.loads(request.content)
            if request.url.path == '/customers':
                value = payload | {'id': CUSTOMER, 'status': 'active'}
                self.customers[CUSTOMER] = value
                drop = self.drop_customer
            else:
                self.assertEqual(request.url.path, '/transactions')
                value = transaction(payload) | {'origin': 'api', 'payments': []}
                self.transactions[TRANSACTION] = value
                drop = self.drop_transaction
            if drop:
                raise httpx.ReadTimeout('synthetic response lost after creation')
            return httpx.Response(201, json={'data': value})
        if request.url.path.startswith('/prices/'):
            return httpx.Response(200, json={'data': price()})
        kind = request.url.path.split('/')[1]
        data = self.customers if kind == 'customers' else self.transactions
        if request.url.path == '/' + kind:
            after = request.url.params.get('after', '')
            values = [deepcopy(data[key]) for key in sorted(data) if key > after]
            page, more = values[:self.page_size], len(values) > self.page_size
            cursor = page[-1]['id'] if page else after
            return httpx.Response(200, json={'data': page, 'meta': {'pagination': {
                'per_page': self.page_size, 'has_more': more, 'estimated_total': -1,
                'next': 'https://sandbox-api.paddle.com/' + kind + '?after=' + cursor}}})
        return httpx.Response(200, json={'data': deepcopy(data[request.url.path.rsplit('/', 1)[1]])})

    def test_customer_created_before_lost_reply_is_recovered_after_restart_without_reposting(self):
        self.drop_customer = True
        with self.assertRaisesRegex(AccountFault, 'purchase_customer_pending'):
            self.checkout.start(self.context, INTENT)
        with self.assertRaisesRegex(AccountFault, 'purchase_customer_pending'):
            self.restart().start(self.context, INTENT)
        self.assertNotIn(('GET', '/customers'), self.calls)
        self.now += 61
        self.assertEqual(self.restart().start(self.context, INTENT)['state'], 'checkout_ready')
        self.assertEqual((self.posts('/customers'), self.posts('/transactions')), (1, 1))
        self.assertNotIn(self.context.email, repr(self.store.records))

    def test_transaction_scan_resumes_after_restart_then_recovers_lost_sql_finish(self):
        self.drop_transaction = True
        self.assertEqual(self.checkout.start(self.context, INTENT)['state'], 'uncertain')
        unrelated = 'txn_' + 'a' * 26
        self.transactions[unrelated] = self.transactions[TRANSACTION] | {'id': unrelated, 'custom_data': {}}
        self.page_size = 1
        self.now += 61
        self.assertEqual(self.restart().start(self.context, INTENT)['state'], 'uncertain')
        self.assertNotIn(('GET', '/transactions/' + TRANSACTION), self.calls)
        self.now += 2
        self.store.lost = 'finish'
        with self.assertRaisesRegex(AccountFault, 'account_service_unavailable'):
            self.restart().start(self.context, INTENT)
        self.assertEqual(self.restart().start(self.context, INTENT)['state'], 'checkout_ready')
        self.assertEqual(self.posts('/transactions'), 1)
        self.assertEqual(len(self.store.receipts), 2)  # Original unknown, then verified creation.

    def test_empty_results_never_permit_a_second_post_and_later_visibility_recovers(self):
        self.drop_transaction = True
        self.checkout.start(self.context, INTENT)
        original = self.transactions.pop(TRANSACTION)
        for _ in range(3):
            self.now += 61
            self.assertEqual(self.restart().start(self.context, INTENT)['state'], 'uncertain')
        self.transactions[TRANSACTION] = original
        self.now += 2
        self.assertEqual(self.restart().start(self.context, INTENT)['state'], 'checkout_ready')
        self.assertEqual(self.posts('/transactions'), 1)

    def test_ambiguous_matches_do_not_select_one_or_post_again(self):
        self.drop_transaction = True
        self.checkout.start(self.context, INTENT)
        other = 'txn_' + 'z' * 26
        self.transactions[other] = self.transactions[TRANSACTION] | {'id': other}
        self.now += 61
        with self.assertRaisesRegex(AccountFault, 'purchase_dispatch_pending'):
            self.restart().start(self.context, INTENT)
        self.assertEqual(self.store.snapshot['state'], 'uncertain')
        self.assertEqual(self.posts('/transactions'), 1)
        self.assertNotIn(('GET', '/transactions/' + TRANSACTION), self.calls)

    def test_confirmed_cancellation_without_money_finishes_original_request_as_failed(self):
        self.drop_transaction = True
        self.checkout.start(self.context, INTENT)
        self.transactions[TRANSACTION]['status'] = 'canceled'
        self.now += 61
        self.assertEqual(self.restart().start(self.context, INTENT), {'id': INTENT, 'state': 'failed', 'transaction_id': None})
        self.assertEqual(self.posts('/transactions'), 1)

    def test_lost_permit_with_no_sending_journal_can_be_closed_without_provider_absence_claim(self):
        self.store.lost = 'begin'
        with self.assertRaisesRegex(AccountFault, 'account_service_unavailable'):
            self.checkout.start(self.context, INTENT)
        self.now += 61
        self.assertEqual(self.restart().start(self.context, INTENT)['state'], 'failed')
        self.assertEqual(self.posts('/transactions'), 0)
        self.assertNotIn(('GET', '/transactions'), self.calls)

    def test_closing_an_unsent_permit_prevents_delayed_original_caller_from_sending(self):
        entered, release = threading.Event(), threading.Event()
        original = self.store.paddle_checkout
        def delay(*args):
            result = original(*args)
            if args[3] == 'begin':
                entered.set()
                if not release.wait(5):
                    raise AssertionError('test did not release pending permit')
            return result
        self.store.paddle_checkout = delay
        with ThreadPoolExecutor(max_workers=2) as pool:
            pending = pool.submit(self.checkout.start, self.context, INTENT)
            try:
                self.assertTrue(entered.wait(5))
                self.now += 61
                self.assertEqual(self.restart().start(self.context, INTENT)['state'], 'failed')
            finally:
                release.set()
            with self.assertRaisesRegex(AccountFault, 'purchase_dispatch_conflict'):
                pending.result(timeout=5)
        self.assertEqual(self.posts('/transactions'), 0)

    def test_failure_before_sql_permit_can_still_obtain_the_first_permission(self):
        original = self.store.paddle_checkout
        failed = {'once': False}
        def fail_before_begin(*args):
            if args[3] == 'begin' and not failed['once']:
                failed['once'] = True
                raise RuntimeError('synthetic connection failure before SQL')
            return original(*args)
        self.store.paddle_checkout = fail_before_begin
        with self.assertRaisesRegex(AccountFault, 'account_service_unavailable'):
            self.checkout.start(self.context, INTENT)
        self.assertEqual(self.store.snapshot['state'], 'prepared')
        self.now += 61
        self.assertEqual(self.restart().start(self.context, INTENT)['state'], 'checkout_ready')
        self.assertEqual(self.posts('/transactions'), 1)


if __name__ == '__main__':
    unittest.main()
