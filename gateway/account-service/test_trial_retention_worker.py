"""Synthetic store/HTTP only: durable claim precedes every email attempt."""
from copy import deepcopy
import unittest
from unittest.mock import Mock, patch

import httpx

from payment_store import PaymentStoreFault
from test_payment_notice import configuration, MAIL_ID
from test_trial_retention_notice import NOTICE
from trial_retention_worker import TrialRetentionWorker


class Store:
    def __init__(self):
        self.target = configuration().target
        self.calls = []
        self.job = {'recipient': 'trial-owner@example.invalid', 'notice': deepcopy(NOTICE)}
        self.claim_failure = False
        self.allowed = True
        self.finish_failures = 0
        self.finished = False

    def call(self, action, *args):
        self.calls.append((action, deepcopy(args)))
        if action == 'prepare_notice':
            return None if self.finished else deepcopy(self.job)
        if action == 'claim_notice':
            if self.claim_failure:
                raise PaymentStoreFault()
            return dict(send_allowed=self.allowed, valid_for_seconds=30,
                        notice_id=args[0]['notice']['id'], route_sha256=args[1])
        if action == 'finish_notice':
            if self.finish_failures:
                self.finish_failures -= 1
                raise PaymentStoreFault()
            self.finished = True
            return {'state': 'sent' if args[2] == 'accepted' else 'uncertain'}
        raise AssertionError(action)


class TrialWorkerTests(unittest.TestCase):
    def test_monitored_run_records_attention_and_no_success_before_final_status(self):
        for notices, unresolved, healthy in (({}, 0, True), ({}, 1, False), ({'unknown': 1}, 0, False),
                ({'uncertain': 1}, 0, False), ({'blocked': 1}, 0, False), ({'expired': 1}, 0, False),
                ({'rejected': 1}, 0, False)):
            worker, store, _ = self.worker()
            store.call = Mock(side_effect=[{'recorded': True}, {'pending': 0, 'unresolved': unresolved}, {'recorded': True}])
            with patch.object(worker, 'run_once', return_value=notices):
                result = worker.run_monitored()
            self.assertEqual(result['status'], 'healthy' if healthy else 'attention')
            calls = store.call.call_args_list
            self.assertEqual([c.args[0] for c in calls], ['heartbeat', 'status', 'heartbeat'])
            self.assertEqual(calls[0].args[1], calls[2].args[1])
            self.assertEqual(calls[2].args[-2:], (True, healthy))

    def test_missing_status_or_lost_completion_never_returns_success(self):
        for replies in ([PaymentStoreFault()], [{'recorded': True}, PaymentStoreFault()],
                        [{'recorded': True}, {'pending': 0, 'unresolved': True}],
                        [{'recorded': True}, {'pending': 0, 'unresolved': 0}, PaymentStoreFault()],
                        [{'recorded': True}, {'pending': 0, 'unresolved': 0}, {'recorded': False}]):
            worker, store, requests = self.worker()
            store.call = Mock(side_effect=replies)
            with patch.object(worker, 'run_once', return_value={}):
                with self.assertRaises((PaymentStoreFault, ValueError)):
                    worker.run_monitored()
            self.assertEqual(requests, [])

    def test_each_monitoring_attempt_has_a_new_run_id(self):
        worker, store, _ = self.worker()
        store.call = Mock(side_effect=[{'recorded': True}, {'pending': 0, 'unresolved': 0}, {'recorded': True}] * 2)
        with patch.object(worker, 'run_once', return_value={}):
            worker.run_monitored(); worker.run_monitored()
        self.assertNotEqual(store.call.call_args_list[0].args[1], store.call.call_args_list[3].args[1])

    def worker(self, store=None, response=None, monotonic=None):
        store = store or Store()
        calls = []
        def handler(request):
            self.assertEqual(store.calls[-1][0], 'claim_notice')
            calls.append(request)
            return response if response is not None else httpx.Response(200, json={'id': MAIL_ID})
        options = {} if monotonic is None else {'monotonic': monotonic}
        return TrialRetentionWorker(store, configuration(), transport=httpx.MockTransport(handler), **options), store, calls

    def test_claim_bound_to_sql_recipient_and_finish_receipt_after_single_send(self):
        worker, store, calls = self.worker()
        self.assertEqual(worker.run_once(), {'accepted': 1})
        self.assertEqual(len(calls), 1)
        self.assertIn(b'trial-owner@example.invalid', calls[0].content)
        self.assertEqual(store.calls[1][1][0], store.job)
        self.assertEqual(store.calls[2][1][2:], ('accepted', MAIL_ID))

    def test_lost_or_denied_claim_never_sends(self):
        for fail in (True, False):
            store = Store(); store.claim_failure = fail; store.allowed = False
            worker, _, calls = self.worker(store)
            self.assertEqual(worker.send_one(), 'uncertain' if fail else 'blocked')
            self.assertEqual(calls, [])

    def test_stalled_or_backwards_monotonic_claim_is_not_send_permission(self):
        for stamps in ([0, 30], [10, 9]):
            clock = iter(stamps)
            worker, store, calls = self.worker(monotonic=lambda: next(clock))
            self.assertEqual(worker.send_one(), 'expired')
            self.assertEqual(calls, [])
            self.assertEqual(store.calls[-1][1][2:], ('unknown', None))

    def test_lost_finish_retries_receipt_only_and_stops_if_still_uncertain(self):
        for failures in (1, 2):
            store = Store(); store.finish_failures = failures
            worker, _, calls = self.worker(store)
            self.assertEqual(worker.send_one(), 'accepted' if failures == 1 else 'uncertain')
            self.assertEqual(len(calls), 1)
            finishes = [args for action, args in store.calls if action == 'finish_notice']
            self.assertEqual(len(finishes), 2)
            self.assertEqual(finishes[0], finishes[1])

    def test_provider_failure_cannot_become_acceptance_or_automatic_resend(self):
        for status, expected in ((503, 'unknown'), (429, 'rejected')):
            worker, store, calls = self.worker(response=httpx.Response(status))
            self.assertEqual(worker.run_once(), {expected: 1})
            self.assertEqual(len(calls), 1)
            self.assertEqual(store.calls[-1][1][2:], (expected, None))

    def test_missing_recipient_and_changed_environment_fail_before_claim_or_provider(self):
        for change in ('recipient', 'environment'):
            store = Store()
            if change == 'recipient': store.job['recipient'] = ''
            else: store.job['notice']['environment'] = 'live'
            worker, _, calls = self.worker(store)
            with self.assertRaises(ValueError): worker.send_one()
            self.assertEqual(calls, [])
            self.assertEqual([item[0] for item in store.calls], ['prepare_notice'])


if __name__ == '__main__': unittest.main()
