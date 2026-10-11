"""Version changes and outages through the real durable lifecycle writer."""
from copy import deepcopy
import unittest
from unittest.mock import patch

import test_workspace_billing_lifecycle as lifecycle
from test_workspace_billing import USER
from workspace_billing import BillingStateError, BillingUnavailable
from workspace_control import Fault
from workspace_billing_idle_policy import checked, scope
from workspace_lifecycle import credit_probe_script, hold_script


class IdlePolicyTests(unittest.TestCase):
    def setUp(self):
        self.f = lifecycle.LifecycleTests()
        self.f.setUp()
        self.addCleanup(self.f.doCleanups)
        self.policies = self.f.lifecycle.idle_policies

    def test_new_policy_reaches_guest_and_restart_guard_keeps_original_operation(self):
        self.f.accounts.idle_revision = 2
        self.f.accounts.idle_definition = {'warning_minutes':20,'disconnect_minutes':40}
        with patch('workspace_billing_lifecycle.credit_probe_script',wraps=credit_probe_script) as probe:
            operation = self.f.hold()
        expected = {'revision':2,'warningMs':1200000,'disconnectMs':2400000}
        self.assertEqual(operation['policy'],expected)
        self.assertEqual(probe.call_args.args[0]['policy'],expected)
        self.f.accounts.idle_revision = 3
        self.f.accounts.idle_definition = {'warning_minutes':10,'disconnect_minutes':25}
        self.policies.read(USER)
        self.f.restart()
        grant = self.f.lifecycle._ticket(operation['ticket'])
        with patch('workspace_billing_lifecycle.hold_script',wraps=hold_script) as guard:
            self.f.lifecycle.launch_guard(USER,self.f.ticket,grant['expiresAt'])
        self.assertEqual(guard.call_args.kwargs['credit']['policy'],expected)
        self.assertEqual(self.f.store.read(USER)['operation'],operation)

    def test_account_outage_uses_only_owned_durable_policy_and_never_bootstraps_one(self):
        before = self.f.store.read(USER)
        self.f.accounts.idle_unavailable = True
        self.f.restart()
        self.assertEqual(self.f.lifecycle.idle_policies.read(USER)['revision'],1)
        self.assertEqual(self.f.store.read(USER),before)
        with self.assertRaises(BillingUnavailable): self.policies.read(USER,require_fresh=True)
        del before['billingIdlePolicy'];self.f.store._write_record(before)
        with self.assertRaises(BillingUnavailable): self.policies.read(USER)
        self.assertNotIn('billingIdlePolicy',self.f.store.read(USER))

    def test_invalid_current_response_cannot_fall_back_or_replace_saved_policy(self):
        before = self.f.store.read(USER)
        for changes in ({'account_id':self.f.store.configuration['billingControllerId']},
                {'revision':True},{'revision':0},{'definition':{'warning_minutes':45,'disconnect_minutes':30}},
                {'definition':{'warning_minutes':25,'disconnect_minutes':45}},
                {'effective_at':'1970-01-01T00:02:00Z'},
                {'observed_at':'1970-01-01T00:00:00Z'}, {'extra':'private'}):
            self.f.accounts.idle_mutate = lambda value,c=changes:value|c
            with self.assertRaises(BillingStateError): self.policies.read(USER)
            self.assertEqual(self.f.store.read(USER),before)

    def test_stale_ordinary_and_dedicated_writers_cannot_erase_new_revision(self):
        old = self.f.store.read(USER)
        self.f.accounts.idle_revision = 2
        self.policies.read(USER)
        current = self.f.store.read(USER)
        self.f.store.save(old)
        self.assertEqual(self.f.store.read(USER)['billingIdlePolicy'],current['billingIdlePolicy'])
        with self.assertRaises(Fault):
            self.f.store.save_billing_idle_policy(old,old['billingIdlePolicy'])
        invalid = deepcopy(current);invalid['billingIdlePolicy'] = old['billingIdlePolicy']
        with self.assertRaises(BillingStateError):
            self.f.store.save_billing_idle_policy(invalid,current['billingIdlePolicy'])

    def test_policy_change_while_guest_probe_is_running_defers_prepare(self):
        def change():
            self.f.accounts.idle_revision = 2
            self.f.accounts.idle_definition = {'warning_minutes':25,'disconnect_minutes':50}
            self.policies.read(USER)
        self.f.after_probe = change
        self.assertEqual(self.f.lifecycle.probe(USER),{'action':'wait'})
        self.assertIsNone(self.f.store.read(USER).get('operation'))
        self.assertFalse(any('systemd-run' in script for script in self.f.commands))

    def test_new_compute_cannot_reuse_previous_incarnation_during_outage(self):
        record = self.f.store.read(USER)
        record['billingCompute']['instanceId'] = self.f.store.configuration['billingControllerId']
        self.f.store._write_record(record)
        self.f.accounts.idle_unavailable = True
        with self.assertRaises(BillingStateError): self.policies.read(USER)
        self.f.accounts.idle_unavailable = False
        self.policies.read(USER,require_fresh=True)
        checked(self.f.store.read(USER)['billingIdlePolicy'],scope(record,self.f.store.configuration['billingControllerId']))


if __name__ == '__main__': unittest.main()
