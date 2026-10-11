"""Real persisted metering state, synthetic account service, redacted journal."""
from contextlib import redirect_stdout
import io
import json
import unittest
from unittest.mock import patch

import test_workspace_billing_lifecycle as fixtures
from test_workspace_billing import USER, HOUR_US
from workspace_billing_health import event


class BillingHealthTests(unittest.TestCase):
    def setUp(self):
        self.f = fixtures.LifecycleTests()
        self.f.setUp()
        self.addCleanup(self.f.doCleanups)

    def report(self, errors=0):
        output = io.StringIO()
        with redirect_stdout(output):
            self.f.lifecycle.report_health(errors)
        text = output.getvalue()
        self.assertNotIn(USER, text)
        self.assertNotIn('@', text)
        self.assertNotIn('private', text)
        return json.loads(text)

    def test_outage_is_reported_from_saved_state_and_clears_only_after_recovery(self):
        f = self.f
        self.assertEqual(self.report()['state'], 'healthy')
        f.accounts.unavailable = True; f.now += HOUR_US
        f.meter.tick(USER)
        self.assertEqual(self.report()['accountServiceOutages'], 1)
        self.assertEqual(self.report()['state'], 'attention')
        # A fresh reader reconstructs the same signal; no volatile notice flag.
        self.assertEqual(event(f.store.records())['accountServiceOutages'], 1)
        f.accounts.unavailable = False
        f.meter.tick(USER)
        self.assertEqual(self.report()['state'], 'healthy')

    def test_verified_balance_denial_is_not_reported_as_account_outage(self):
        f = self.f
        f.accounts.deny = True; f.now += HOUR_US
        f.meter.tick(USER)
        self.assertEqual(f.store.read(USER)['billing']['drain_reason'], 'funding_denied')
        self.assertEqual(self.report()['accountServiceOutages'], 0)

    def test_read_or_reconciliation_failure_is_unknown_and_cannot_emit_private_errors(self):
        self.assertEqual(self.report(1)['state'], 'unknown')
        with patch.object(self.f.store, 'records', side_effect=ValueError('private account and secret')):
            self.assertEqual(self.report()['state'], 'unknown')
        original = self.f.store.read(USER)
        original['billing']['outages'] = [{'start': 0}]
        self.f.store._write_record(original)
        self.assertEqual(self.report()['state'], 'unknown')

    def test_sweep_publishes_even_without_workspaces(self):
        output = io.StringIO()
        with patch.object(self.f.store, 'records', return_value=[]), redirect_stdout(output):
            self.f.lifecycle.tick()
        self.assertEqual(json.loads(output.getvalue()), event([]))


if __name__ == '__main__':
    unittest.main()
