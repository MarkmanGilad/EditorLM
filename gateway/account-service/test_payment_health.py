"""No live connections: bounded freshness reads and public HTTP failure behavior."""
import secrets
import unittest
from unittest.mock import Mock
from concurrent.futures import ThreadPoolExecutor

from fastapi.testclient import TestClient

from account_deployment import AccountDeployment
from email_signin import EmailSignIn
from payment_health import PaymentHealth, TrialHealth, configured_health, configured_trial_health
from test_auth import MemoryStore, FakeProvider
from web_app import create_app


class PaymentHealthTests(unittest.TestCase):
    def setUp(self):
        self.deployment = AccountDeployment('credits-new-azure', 'abcdefghijklmnopqrst',
                                            'https://billing-test.editorlm.com', 'microcredits')
        self.store = MemoryStore(lambda: 100000)
        self.store.ledger_unit = 'microcredits'
        self.store.payment_monitor_health = Mock(return_value={'healthy': True})
        self.now = 100.0
        self.health = PaymentHealth(self.store, self.deployment, 'sandbox', monotonic=lambda: self.now)

    def test_concurrent_reads_are_bounded_and_failure_replaces_cached_success(self):
        with ThreadPoolExecutor(max_workers=10) as pool:
            self.assertEqual(list(pool.map(lambda _: self.health.check(), range(30))), [True] * 30)
        self.store.payment_monitor_health.assert_called_once_with(self.health.target)
        self.now += 10
        self.store.payment_monitor_health.side_effect = RuntimeError('private database secret')
        self.assertFalse(self.health.check())
        self.assertFalse(self.health.check())
        self.assertEqual(self.store.payment_monitor_health.call_count, 2)
        self.now -= 20
        self.assertFalse(self.health.check())
        self.assertEqual(self.store.payment_monitor_health.call_count, 3)

    def test_invalid_receipts_never_become_healthy(self):
        for result in (None, {'healthy': 1}, {'healthy': 'true'}, {'healthy': True, 'customer': 'private'}):
            self.store.payment_monitor_health.return_value = result
            self.now += 10
            self.assertFalse(self.health.check())

    def test_http_reports_only_status_without_auth_or_paddle(self):
        flow = EmailSignIn(self.store, FakeProvider(), secrets.token_bytes(32), clock=lambda: 100000)
        with TestClient(create_app(flow, self.deployment.web_origin, payment_health=self.health),
                        base_url=self.deployment.web_origin) as client:
            response = client.get('/healthz/payments')
            self.assertEqual((response.status_code, response.json()), (200, {'status': 'ok'}))
            self.assertIn('no-store', response.headers['cache-control'])
            self.now += 10
            self.store.payment_monitor_health.side_effect = RuntimeError('private error')
            response = client.get('/healthz/payments')
            self.assertEqual((response.status_code, response.json()), (503, {'status': 'unavailable'}))
            self.assertEqual(client.get('/healthz').status_code, 200)
        with TestClient(create_app(flow, self.deployment.web_origin), base_url=self.deployment.web_origin) as client:
            self.assertEqual(client.get('/healthz/payments').status_code, 503)

    def test_configuration_is_explicit_and_rejects_wrong_store_or_origin(self):
        self.assertIsNone(configured_health(self.store, self.deployment, {}))
        self.assertIsNotNone(configured_health(self.store, self.deployment,
                                               {'EDITORLM_PAYMENT_HEALTH_ENVIRONMENT': 'sandbox'}))
        with self.assertRaises(ValueError):
            configured_health(self.store, self.deployment, {'EDITORLM_PAYMENT_HEALTH_ENVIRONMENT': 'invalid'})
        flow = EmailSignIn(self.store, FakeProvider(), secrets.token_bytes(32))
        with self.assertRaises(ValueError):
            create_app(flow, 'https://different.editorlm.com', payment_health=self.health)
        self.store.ledger_unit = 'tokens'
        with self.assertRaises(ValueError):
            PaymentHealth(self.store, self.deployment, 'sandbox')

    def test_trial_health_is_independent_of_payment_monitor_or_paddle(self):
        self.store.trial_notifier_health = Mock(return_value={'healthy': True})
        self.store.payment_monitor_health.side_effect = RuntimeError('payments unavailable')
        trial = configured_trial_health(self.store, self.deployment, {'EDITORLM_TRIAL_HEALTH_ENVIRONMENT': 'sandbox'})
        self.assertIsInstance(trial, TrialHealth)
        self.assertIsNone(configured_trial_health(self.store, self.deployment, {}))
        flow = EmailSignIn(self.store, FakeProvider(), secrets.token_bytes(32))
        with TestClient(create_app(flow, self.deployment.web_origin, trial_health=trial),
                        base_url=self.deployment.web_origin) as client:
            response = client.get('/healthz/trial-notifications')
            self.assertEqual((response.status_code, response.json()), (200, {'status': 'ok'}))
            self.assertEqual(client.get('/healthz/payments').status_code, 503)
            self.store.payment_monitor_health.assert_not_called()
        trial.checked_at = None
        self.store.trial_notifier_health.side_effect = RuntimeError('private address and database error')
        with TestClient(create_app(flow, self.deployment.web_origin, trial_health=trial),
                        base_url=self.deployment.web_origin) as client:
            response = client.get('/healthz/trial-notifications')
            self.assertEqual((response.status_code, response.json()), (503, {'status': 'unavailable'}))
        with self.assertRaises(ValueError):
            configured_trial_health(self.store, self.deployment, {'EDITORLM_TRIAL_HEALTH_ENVIRONMENT': 'test'})


if __name__ == '__main__':
    unittest.main()
