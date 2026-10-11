"""Durable deallocation tracking with real metering/store and synthetic Azure."""
from copy import deepcopy
from concurrent.futures import Future
import unittest
from unittest.mock import patch

import test_workspace_billing_lifecycle as lifecycle
from test_workspace_billing import USER, HOUR_US
from workspace_billing_deallocation import DeallocationTracker
from workspace_billing import BillingStateError
from workspace_control import Fault


class DeallocationTests(unittest.TestCase):
    setUp = lifecycle.LifecycleTests.setUp
    record_compute = lifecycle.LifecycleTests.record_compute
    publish_vm = lifecycle.LifecycleTests.publish_vm
    reserve = lifecycle.LifecycleTests.reserve
    restart = lifecycle.LifecycleTests.restart
    hold = lifecycle.LifecycleTests.hold
    commit = lifecycle.LifecycleTests.commit
    deallocate = lifecycle.LifecycleTests.deallocate

    def stopped(self):
        self.commit()
        self.deallocate()
        self.assertEqual(self.lifecycle.stop(USER)['action'], 'closed')
        return self.lifecycle.deallocation.observe(USER)

    def test_restart_retains_observed_interval_and_does_not_imply_delete_permission(self):
        first = self.stopped()
        self.now += 48 * HOUR_US
        self.restart()
        current = self.lifecycle.deallocation.observe(USER)
        self.assertEqual(current['sinceUs'], first['sinceUs'])
        self.assertEqual(current['lastObservedUs'], self.now)
        self.assertEqual(current['binding'], first['binding'])
        self.assertEqual(self.posts, [])
        self.assertEqual(self.store.read(USER)['lifecycle'], 'sleeping')

    def test_unknown_observation_discards_interval_before_later_deallocation(self):
        first = self.stopped()
        self.store.azure.unavailable = True
        self.assertIsNone(self.lifecycle.deallocation.observe(USER))
        self.assertNotIn('billingDeallocation', self.store.read(USER))
        self.store.azure.unavailable = False
        self.now += HOUR_US
        current = self.lifecycle.deallocation.observe(USER)
        self.assertGreater(current['sinceUs'], first['sinceUs'])

    def test_running_vm_and_in_progress_infrastructure_cannot_preserve_interval(self):
        self.stopped()
        self.vm['properties']['instanceView']['statuses'] = [{'code': 'PowerState/running'}]
        self.assertIsNone(self.lifecycle.deallocation.observe(USER))
        self.deallocate()
        self.lifecycle.deallocation.observe(USER)
        self.deployment['properties']['provisioningState'] = 'Running'
        self.assertIsNone(self.lifecycle.deallocation.observe(USER))

    def test_power_intent_clears_interval_before_any_provider_dispatch(self):
        self.stopped()
        record = self.store.read(USER)
        record['operation'] = {'kind': 'billing-power', 'id': USER}
        self.store.save_billing_power(record, None)
        self.assertNotIn('billingDeallocation', self.store.read(USER))
        self.assertEqual(self.posts, [])

    def test_stale_ordinary_save_cannot_restore_a_cleared_interval(self):
        self.stopped()
        stale = self.store.read(USER)
        self.store.save_billing_deallocation(stale, None)
        self.store.save(stale)
        self.assertNotIn('billingDeallocation', self.store.read(USER))

    def test_changed_generation_starts_new_interval_and_old_writer_is_rejected(self):
        first = self.stopped()
        stale = self.store.read(USER)
        updated = deepcopy(stale)
        updated['generation'] += 1
        self.store._write_record(updated)
        self.now += HOUR_US
        current = self.lifecycle.deallocation.observe(USER)
        self.assertEqual(current['sinceUs'], self.now)
        self.assertNotEqual(current['binding'], first['binding'])
        with self.assertRaises(Fault):
            self.store.save_billing_deallocation(stale, first)

    def test_reversed_clock_discards_interval(self):
        self.stopped()
        self.now += HOUR_US
        self.lifecycle.deallocation.observe(USER)
        self.now -= 1
        self.assertIsNone(self.lifecycle.deallocation.observe(USER))

    def test_in_flight_job_and_unsettled_billing_prevent_tracking(self):
        self.stopped()
        self.store.jobs[USER] = Future()
        self.assertIsNone(self.lifecycle.deallocation.observe(USER))
        self.store.jobs[USER].set_result(None)
        self.assertIsNotNone(self.lifecycle.deallocation.observe(USER))
        record = self.store.read(USER)
        record['billing']['phase'] = 'stopped'
        self.store._write_record(record)
        self.assertIsNone(self.lifecycle.deallocation.observe(USER))

    def test_existing_scheduler_tracks_sleeping_machine_without_a_new_worker(self):
        self.stopped()
        self.now += HOUR_US
        self.lifecycle.tick()
        self.assertEqual(self.store.read(USER)['billingDeallocation']['lastObservedUs'], self.now)
        self.assertEqual(self.lifecycle._submit.call_count, 2)  # idle commit, then the same worker's retention check
        self.lifecycle._submit.assert_called_with(USER, self.lifecycle.retain_trial)

    def test_failed_durable_write_leaves_previous_interval_unchanged(self):
        first = self.stopped()
        self.now += HOUR_US
        with patch.object(self.store, '_write_record', side_effect=OSError('synthetic disk failure')):
            with self.assertRaises(OSError): self.lifecycle.deallocation.observe(USER)
        self.assertEqual(self.store.read(USER)['billingDeallocation'], first)

    def test_policy_outage_preserves_observation_and_retries_original_time(self):
        self.commit(); self.deallocate(); self.lifecycle.stop(USER)
        self.accounts.unavailable = True
        first = self.lifecycle.deallocation.observe(USER)
        self.assertIsNone(first['policy'])
        self.accounts.unavailable = False
        self.now += HOUR_US
        with patch.object(self.accounts, 'retention_policy', wraps=self.accounts.retention_policy) as read:
            value = self.lifecycle.deallocation.observe(USER)
        self.assertEqual(read.call_args.args[-1], first['sinceUs'])
        self.assertEqual(value['policy']['since_us'], str(first['sinceUs']))

    def test_pinned_policy_survives_restart_and_later_administrator_change(self):
        first = self.stopped()
        self.restart(); self.now += HOUR_US
        with patch.object(self.accounts, 'retention_policy', side_effect=AssertionError('must retain historical revision')):
            value = self.lifecycle.deallocation.observe(USER)
        self.assertEqual(value['policy'], first['policy'])

    def test_foreign_and_future_policy_responses_are_rejected_before_save(self):
        self.commit(); self.deallocate(); self.lifecycle.stop(USER)
        original = self.accounts.retention_policy
        for override in ({'controller_id': USER}, {'since_us': str(self.now + 1)}, {'revision': True},
                         {'effective_at': '2099-01-01T00:00:00Z'}, {'definition': {}}, {'extra': 1}):
            with self.subTest(override=override), patch.object(self.accounts, 'retention_policy',
                    side_effect=lambda *args: original(*args) | override):
                with self.assertRaises(BillingStateError): self.lifecycle.deallocation.observe(USER)
                self.assertNotIn('billingDeallocation', self.store.read(USER))

    def test_durable_policy_from_another_controller_cannot_be_loaded(self):
        self.stopped(); record = self.store.read(USER)
        record['billingDeallocation']['policy']['controller_id'] = USER
        self.store._write_record(record)
        with self.assertRaises(BillingStateError): self.lifecycle.deallocation.observe(USER)


if __name__ == '__main__': unittest.main()
