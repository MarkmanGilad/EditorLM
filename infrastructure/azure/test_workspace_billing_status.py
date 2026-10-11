"""Read-only status using the real meter and scoped physical observer."""
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import Mock, patch
import unittest

import test_workspace_billing_lifecycle as lifecycle_tests
from test_workspace_billing import USER, HOUR_US
from workspace_billing import BillingStateError
from workspace_billing_status import read_status


class BillingStatusTests(unittest.TestCase):
    def setUp(self):
        self.fixture=lifecycle_tests.LifecycleTests()
        self.addCleanup(self.fixture.doCleanups); self.fixture.setUp()
        self.store=self.fixture.store
        record=self.store.read(USER);record['email']='owner@example.invalid'
        self.store._write_record(record)
        self.store.verify=SimpleNamespace(identity=Mock(return_value=(USER,record['email'])))
        self.entry=SimpleNamespace(c=self.store,p=SimpleNamespace(power=self.fixture.power))

    def read(self): return read_status(self.entry,'synthetic-owner-token')

    def test_current_rate_comes_from_reserved_hour_and_read_cannot_wake_or_write(self):
        before=deepcopy(self.store.read(USER))
        receipt=before['billing']['current']['receipt']
        with patch.object(self.store,'_write_record',side_effect=AssertionError('status must not write')), \
                patch.object(self.fixture.accounts,'reserve',side_effect=AssertionError('status must not reserve')):
            result=self.read()
        self.assertEqual(result['power'],'running')
        self.assertEqual(result['hourlyCreditUnits'],receipt['reserved_credit_units'])
        self.assertEqual(result['rateRevision'],receipt['rate_revision'])
        self.assertEqual(result['chargeMode'],'reserved')
        self.assertEqual(result['stopBlocker'],'unknown')
        self.assertEqual(self.store.read(USER),before)
        self.assertFalse(self.fixture.posts);self.assertFalse(self.fixture.commands)
        for secret in ('instanceId','workspaceId','bootId','cycleId','reservation_id','email'):
            self.assertNotIn(secret,result)

    def test_unknown_power_does_not_reuse_last_known_running_or_rate(self):
        self.assertEqual(self.read()['power'],'running')
        self.store.azure.unavailable=True
        result=self.read()
        self.assertEqual(result['power'],'unknown')
        self.assertIsNone(result['hourlyCreditUnits'])
        self.assertEqual(result['chargeMode'],'unknown')

    def test_confirmed_deallocation_is_inactive_before_financial_settlement(self):
        self.fixture.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/deallocated'}]
        self.fixture.publish_vm()
        before=deepcopy(self.store.read(USER));result=self.read()
        self.assertEqual(result['power'],'deallocated')
        self.assertEqual(result['chargeMode'],'inactive')
        self.assertEqual(result['stopBlocker'],'not-running')
        self.assertIsNone(result['hourlyCreditUnits'])
        self.assertEqual(self.store.read(USER),before)

    def test_unpinned_instance_does_not_capture_physical_identity_on_read(self):
        record=self.store.read(USER);record['billingCompute']['azureVmId']=None
        record['billingCompute']['azureDiskUniqueId']=None
        self.store._write_record(record)
        with patch.object(self.fixture.power.meter,'_load',side_effect=AssertionError('no first capture')):
            result=self.read()
        self.assertEqual(result['power'],'unknown')
        self.assertIsNone(self.store.read(USER)['billingCompute']['azureVmId'])

    def test_owner_identity_mismatch_and_racing_record_are_rejected(self):
        self.store.verify.identity.return_value=(USER,'another@example.invalid')
        with self.assertRaises(BillingStateError):self.read()
        self.store.verify.identity.return_value=(USER,'owner@example.invalid')
        original=self.fixture.power.meter._load
        def race(user):
            result=original(user)
            changed=self.store.read(USER);changed['requestedAt']+=1;self.store._write_record(changed)
            return result
        with patch.object(self.fixture.power.meter,'_load',side_effect=race):
            with self.assertRaises(BillingStateError):self.read()

    def test_expired_paid_hour_is_operator_covered_without_retroactive_rate_or_write(self):
        self.fixture.now+=HOUR_US
        self.fixture.accounts.unavailable=True
        before=deepcopy(self.store.read(USER));result=self.read()
        self.assertEqual(result['power'],'running')
        self.assertEqual(result['chargeMode'],'operator-covered')
        self.assertIsNone(result['hourlyCreditUnits']);self.assertIsNone(result['rateRevision'])
        self.assertEqual(self.store.read(USER),before)

    def test_status_exposes_only_fresh_owner_probe_reason_and_discards_it_on_power_outage(self):
        self.fixture.probe_state='busy';self.fixture.lifecycle.probe(USER)
        result=self.read()
        self.assertEqual(result['stopBlocker'],'editor')
        self.assertEqual(result['workloadObservedAtUs'],str(self.fixture.now))
        self.store.azure.unavailable=True
        result=self.read();self.assertEqual(result['stopBlocker'],'unknown')
        self.assertIsNone(result['workloadObservedAtUs'])
        self.store.azure.unavailable=False;self.fixture.now+=90_000_001
        result=self.read();self.assertEqual(result['stopBlocker'],'unknown')
        self.assertIsNone(result['workloadObservedAtUs'])


if __name__=='__main__':unittest.main()
