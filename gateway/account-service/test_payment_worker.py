"""Local worker orchestration tests; real ledger effects are covered by the SQL probe."""
from copy import deepcopy
import unittest

import httpx

from paddle_api import PaddleAPI, PaddleConfiguration
from payment_store import PaymentStoreFault
from payment_worker import PaymentWorker
from test_account_deployment import TARGET
from test_paddle_api import KEY, TRANSACTION
from test_paddle_payment import evidence, TARGET_DATA, SUBSCRIPTION, START


class WorkerStore:
    target = TARGET_DATA

    def __init__(self, intent):
        self.intent, self.calls, self.claimed = intent, [], False
        self.job = {'event_id': 'evt_' + 'e' * 26, 'event_type': 'transaction.completed', 'resource_kind': 'transaction',
                    'resource_id': TRANSACTION, 'lease_token': 'cc000000-0000-4000-8000-000000000001', 'attempts': 1}
        self.lost = False

    def call(self, action, *args):
        self.calls.append((action, deepcopy(args)))
        if action == 'schedule_rechecks':
            return {'scheduled': 0}
        if action == 'claim':
            if self.claimed:
                return None
            self.claimed = True
            return deepcopy(self.job)
        if action == 'lookup':
            return {'renewal': False, 'intent': self.intent} if self.intent else None
        if action == 'begin_lifecycle':
            return {'read_id': 'cc000000-0000-4000-8000-000000000003', 'intent': self.intent} if self.intent else None
        if action in {'begin_scan','begin_adjustment_scan','pending_renewal_change'}:
            return None
        if action in {'settle', 'apply_lifecycle'} and self.lost:
            raise PaymentStoreFault()
        return {}


class WorkerTests(unittest.TestCase):
    def setUp(self):
        self.intent, self.transaction, self.subscription = evidence('base')
        self.intent['state'] = 'checkout_ready'
        self.intent.update(subscription_id=SUBSCRIPTION, anchor=START)
        self.store = WorkerStore(self.intent)
        self.requests, self.provider_fail = [], False
        def response(request):
            self.assertEqual(request.method, 'GET')
            self.requests.append(request.url.path)
            if self.provider_fail:
                raise httpx.ReadTimeout('synthetic private detail')
            return httpx.Response(200, json={'data': self.subscription if request.url.path.startswith('/subscriptions/') else self.transaction})
        self.api = PaddleAPI(PaddleConfiguration(TARGET, 'sandbox', KEY), transport=httpx.MockTransport(response))
        self.addCleanup(self.api.close)
        self.worker = PaymentWorker(self.store, self.api)

    def test_verified_transaction_and_subscription_feed_one_atomic_settlement(self):
        self.assertEqual(self.worker.run_once(), {'settled': 1})
        self.assertEqual(self.requests, ['/transactions/' + TRANSACTION, '/subscriptions/' + SUBSCRIPTION])
        actions = [name for name, _ in self.store.calls]
        self.assertEqual(actions, ['heartbeat', 'schedule_rechecks', 'claim', 'pending_renewal_change', 'lookup', 'settle', 'claim', 'periods', 'begin_scan', 'begin_adjustment_scan','heartbeat'])
        self.assertFalse(self.store.calls[0][1][-1])
        self.assertTrue(self.store.calls[-1][1][-1])
        args = next(args for name, args in self.store.calls if name == 'settle')
        self.assertEqual(args[4]['amount_minor'], '1000')
        self.assertEqual(args[4]['subscription_id'], SUBSCRIPTION)
        self.assertEqual(len(args[5]), 64)

    def test_provider_outage_and_uncommitted_checkout_are_retried_without_settlement(self):
        self.provider_fail = True
        self.assertEqual(self.worker.process_one(), 'retry')
        self.assertNotIn('settle', [name for name, _ in self.store.calls])
        self.provider_fail = False
        self.store.claimed, self.store.intent = False, None
        self.assertEqual(self.worker.process_one(), 'retry')
        self.assertEqual(self.store.calls[-1][1][-1], 'payment_purchase_not_ready')

    def test_untrusted_payload_cannot_select_owner_or_create_credits(self):
        self.transaction['custom_data']['editorlm_account_id'] = 'cc000000-0000-4000-8000-000000000002'
        self.assertEqual(self.worker.process_one(), 'attention')
        self.assertNotIn('settle', [name for name, _ in self.store.calls])

    def test_lost_settlement_reply_preserves_lease_instead_of_overwriting_result(self):
        self.store.lost = True
        self.assertEqual(self.worker.process_one(), 'uncertain')
        self.assertEqual([name for name, _ in self.store.calls], ['claim', 'pending_renewal_change', 'lookup', 'settle'])

    def test_nonfinancial_update_finishes_but_incomplete_completed_event_waits(self):
        self.transaction['status'] = 'ready'
        self.assertEqual(self.worker.process_one(), 'retry')
        self.store.claimed = False
        self.store.job['event_type'] = 'transaction.reconciled'
        self.assertEqual(self.worker.process_one(), 'retry')
        self.store.claimed = False
        self.store.job['event_type'] = 'transaction.created'
        self.assertEqual(self.worker.process_one(), 'processed')
        self.assertNotIn('settle', [name for name, _ in self.store.calls])

    def test_unimplemented_event_family_stays_visible_for_attention(self):
        self.store.job.update(resource_kind='customer', resource_id='ctm_' + 'a' * 26)
        self.assertEqual(self.worker.process_one(), 'attention')
        self.assertEqual(self.requests, [])
        self.assertEqual(self.store.calls[-1][1][-1], 'payment_resource_adapter_required')

    def test_adjustment_fetch_failure_never_records_webhook_fields_as_proof(self):
        self.store.job.update(resource_kind='adjustment', resource_id='adj_' + 'a' * 26)
        self.assertEqual(self.worker.process_one(), 'retry')
        self.assertEqual(self.requests, ['/adjustments'])
        self.assertNotIn('record_adjustment', [name for name, _ in self.store.calls])

    def test_completed_payment_recovers_only_after_full_evidence_validation(self):
        original = self.store.call
        self.intent.update(state='uncertain', transaction_id=None)
        def pending(action, *args):
            result = original(action, *args)
            if action == 'lookup':
                result['pending'] = True
            return result
        self.store.call = pending
        self.assertEqual(self.worker.process_one(), 'settled')
        self.assertEqual([action for action, _ in self.store.calls], ['claim', 'pending_renewal_change', 'lookup', 'recover_checkout', 'settle'])
        self.assertEqual(self.store.calls[-2][1][4]['dispatch_id'], self.intent['dispatch_id'])
        self.store.calls.clear()
        self.store.claimed = False
        self.transaction['details']['totals']['grand_total'] = '999'
        self.assertEqual(self.worker.process_one(), 'attention')
        self.assertNotIn('recover_checkout', [action for action, _ in self.store.calls])

    def subscription_job(self):
        self.store.job.update(resource_kind='subscription', resource_id=SUBSCRIPTION, event_type='subscription.updated')

    def test_subscription_read_begins_before_get_and_never_calls_settlement(self):
        self.subscription_job()
        original = self.api.get
        def observed_get(*args):
            self.assertEqual(self.store.calls[-1][0], 'begin_lifecycle')
            return original(*args)
        self.api.get = observed_get
        self.assertEqual(self.worker.process_one(), 'subscription_updated')
        self.assertEqual([name for name, _ in self.store.calls], ['claim', 'pending_renewal_change', 'begin_lifecycle', 'apply_lifecycle'])
        self.assertEqual(self.requests, ['/subscriptions/' + SUBSCRIPTION])
        self.assertEqual(self.store.calls[-1][1][2]['state'], 'active')

    def test_lost_lifecycle_commit_reply_is_not_overwritten_and_unknown_subscription_waits(self):
        self.subscription_job()
        self.store.lost = True
        self.assertEqual(self.worker.process_one(), 'uncertain')
        self.assertEqual([name for name, _ in self.store.calls], ['claim', 'pending_renewal_change', 'begin_lifecycle', 'apply_lifecycle'])
        self.store.claimed, self.store.intent = False, None
        self.requests.clear()
        self.assertEqual(self.worker.process_one(), 'retry')
        self.assertEqual(self.requests, [])

    def test_stale_subscription_read_schedules_a_new_read_without_reusing_old_evidence(self):
        self.subscription_job()
        original = self.store.call
        def stale(action, *args):
            result = original(action, *args)
            return {'retry': True} if action == 'apply_lifecycle' else result
        self.store.call = stale
        self.assertEqual(self.worker.process_one(), 'retry')
        self.assertEqual(self.store.calls[-1][1][-1], 'subscription_read_stale')


if __name__ == '__main__':
    unittest.main()
