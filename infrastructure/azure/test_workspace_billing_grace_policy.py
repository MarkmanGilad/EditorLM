"""Variable account-outage windows remain pinned to funded-hour evidence."""
from copy import deepcopy
import unittest

import test_workspace_billing as billing
from workspace_billing import BillingStateError
from workspace_billing_grace_policy import GracePolicies
from workspace_billing_funding_control import activation_seed

MINUTE = 60_000_000


class GracePolicyTests(unittest.TestCase):
    def setUp(self):
        self.f = billing.MachineBillingTests()
        self.f.setUp()
        self.addCleanup(self.f.doCleanups)

    def test_mid_hour_policy_change_does_not_extend_guest_deadline_or_outage_after_restart(self):
        f=self.f;f.accounts.grace_minutes=30
        started=f.start();before=f.state()
        expected=started+billing.HOUR_US+30*MINUTE
        seed=activation_seed(f.store.read(billing.USER),'credits-new-azure:test',f.now,1)
        self.assertEqual(seed['graceUntilUs'],expected)
        f.accounts.grace_revision=2;f.accounts.grace_minutes=240
        GracePolicies(f.store,f.accounts).read(billing.USER)
        self.assertEqual(f.state()['coverage_policy'],before['coverage_policy'])
        self.assertEqual(activation_seed(f.store.read(billing.USER),'credits-new-azure:test',f.now,2)['graceUntilUs'],expected)
        f.accounts.unavailable=True;f.now=started+billing.HOUR_US
        self.assertEqual(f.meter.tick(billing.USER)['grace_until_us'],expected)
        gap=deepcopy(f.state()['outages'][-1])
        self.assertEqual(gap['policy']['revision'],1)
        f.restart();f.now=expected-1
        self.assertTrue(f.meter.tick(billing.USER)['allow_new_work'])
        self.assertEqual(f.state()['outages'][-1],gap)
        f.now=expected
        self.assertFalse(f.meter.tick(billing.USER)['allow_new_work'])
        self.assertEqual(f.state()['drain_reason'],'account_service_unavailable')
        self.assertEqual(f.state()['outages'][-1],gap)

    def test_new_funded_hour_gets_new_policy_without_changing_previous_window(self):
        f=self.f;f.accounts.grace_minutes=30
        start=f.start()
        f.accounts.grace_revision=2;f.accounts.grace_minutes=90
        f.now=start+billing.HOUR_US
        self.assertTrue(f.meter.tick(billing.USER)['allow_new_work'])
        self.assertEqual(f.state()['coverage_policy']['revision'],2)
        previous=deepcopy(f.state()['outages'])
        f.now+=billing.HOUR_US;f.accounts.unavailable=True
        outcome=f.meter.tick(billing.USER)
        self.assertEqual(outcome['grace_until_us'],f.now+90*MINUTE)
        self.assertEqual(f.state()['outages'][:-1],previous)
        self.assertEqual(f.state()['outages'][-1]['policy']['revision'],2)

    def test_lost_first_policy_read_preserves_one_reservation_and_does_not_authorize_start(self):
        f=self.f;f.accounts.grace_unavailable=True
        self.assertEqual(f.meter.authorize_start(billing.USER),{'action':'wait'})
        pending=deepcopy(f.state()['pending'])
        self.assertIsNone(f.state()['current'])
        self.assertEqual(len(f.accounts.rows),1)
        f.restart();f.accounts.grace_unavailable=False;f.accounts.grace_minutes=75
        self.assertEqual(f.meter.authorize_start(billing.USER)['action'],'start')
        self.assertEqual(f.state()['current']['intent'],pending)
        self.assertEqual(f.state()['current']['grace_policy']['definition'],{'grace_minutes':75})
        self.assertEqual(len(f.accounts.rows),1)

    def test_corrupt_outage_policy_or_deadline_cannot_be_accepted(self):
        f=self.f;f.start();f.accounts.unavailable=True;f.now+=billing.HOUR_US
        f.meter.tick(billing.USER);original=f.store.read(billing.USER)
        for mode in ('deadline','policy','missing'):
            record=deepcopy(original);gap=record['billing']['outages'][-1]
            if mode=='deadline':gap['deadline']+=MINUTE
            elif mode=='policy':gap['policy']['definition']['grace_minutes']+=1;gap['deadline']+=MINUTE
            else:del gap['policy']
            f.store._write_record(record)
            with self.assertRaises(BillingStateError):f.meter.tick(billing.USER)
        f.store._write_record(original)
        self.assertTrue(f.meter.tick(billing.USER)['allow_new_work'])

    def test_cached_grace_cannot_be_erased_by_an_ordinary_stale_save(self):
        f=self.f;f.start();old=f.store.read(billing.USER)
        f.accounts.grace_revision=2;f.accounts.grace_minutes=45
        GracePolicies(f.store,f.accounts).read(billing.USER)
        current=f.store.read(billing.USER)['billingGracePolicy']
        f.store.save(old)
        self.assertEqual(f.store.read(billing.USER)['billingGracePolicy'],current)
        self.assertEqual(f.state()['coverage_policy']['revision'],1)


if __name__ == '__main__':unittest.main()
