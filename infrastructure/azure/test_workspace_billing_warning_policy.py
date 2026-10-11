from copy import deepcopy
from threading import RLock
from types import SimpleNamespace
from unittest.mock import Mock
import unittest

from workspace_billing import BillingStateError,BillingUnavailable
from workspace_billing_warning_policy import read

IDS=[f'ba000000-0000-4000-8000-{i:012d}' for i in range(1,5)]


class WarningPolicyTests(unittest.TestCase):
    def setUp(self):
        self.record=dict(userId=IDS[1],workspaceId=IDS[2],billingCompute=dict(instanceId=IDS[3]))
        self.control=SimpleNamespace(lock=RLock(),configuration={'billingControllerId':IDS[0]},read=lambda user:deepcopy(self.record))
        self.value=dict(controller_id=IDS[0],account_id=IDS[1],workspace_id=IDS[2],instance_id=IDS[3],revision=2,
            effective_at='2026-10-11T01:00:00Z',observed_at='2026-10-11T02:00:00Z',
            definition=dict(monthly_percent=80,remaining_minutes=120,inactive_minutes=60))
        self.client=Mock();self.client.credit_warning_policy.return_value=self.value

    def test_fresh_policy_preserves_scope_and_converts_admin_minutes_without_changing_records(self):
        original=deepcopy(self.record)
        self.assertEqual(read(self.control,self.client,IDS[1]),dict(revision=2,intervalMs=3600000))
        self.client.credit_warning_policy.assert_called_once_with(*IDS[1:])
        self.assertEqual(self.record,original)

    def test_foreign_or_malformed_snapshot_is_rejected(self):
        for changes in (dict(account_id=IDS[0]),dict(instance_id=IDS[0]),dict(revision=True),dict(private=True),
                        dict(effective_at='2026-10-11T03:00:00Z'),dict(definition=self.value['definition']|dict(inactive_minutes=0))):
            self.client.credit_warning_policy.return_value=self.value|changes
            with self.assertRaises(BillingStateError):read(self.control,self.client,IDS[1])

    def test_machine_replacement_during_read_and_account_outage_never_invent_policy(self):
        def changed(*args):self.record['billingCompute']['instanceId']=IDS[0];return self.value
        self.client.credit_warning_policy.side_effect=changed
        with self.assertRaises(BillingStateError):read(self.control,self.client,IDS[1])
        self.client.credit_warning_policy.side_effect=BillingUnavailable()
        with self.assertRaises(BillingUnavailable):read(self.control,self.client,IDS[1])


if __name__=='__main__':unittest.main()
