"""Archive candidates preserve document/workspace identities and never delete."""
from copy import deepcopy
import unittest
from unittest.mock import Mock

import test_workspace_closure_inventory as inventory
from test_workspace_billing import USER, INSTANCE, HOUR_US
from workspace_billing import BillingStateError
from workspace_billing_archive import ArchivePreparation
from workspace_billing_deallocation import DeallocationTracker
from workspace_billing_power import BillingPower
from workspace_control import Azure, Fault


class ArchivePreparationTests(unittest.TestCase):
    def setUp(self):
        self.fixture = inventory.ClosureInventoryTests()
        self.fixture.setUp(); self.addCleanup(self.fixture.doCleanups)
        self.f = self.fixture.fixture
        self.c = self.f.store; self.c.jobs = {}
        self.f.meter.tick(USER)
        self.f.vm['properties']['instanceView']['statuses'] = [{'code': 'PowerState/deallocated'}]
        self.assertEqual(self.f.meter.tick(USER)['action'], 'closed')
        record = self.c.read(USER)
        record.update(generation=1, lifecycle='sleeping', bootstrapped=False,
                      diskId=self.f.disk_id, diskUniqueId=USER, filesystemUuid=INSTANCE, diskContract=1)
        self.c._write_record(record)
        self.power = BillingPower(self.c, self.f.accounts, clock=lambda: self.f.now)
        self.monotonic = self.f.now * 1000
        self.tracker = DeallocationTracker(self.c, self.power, monotonic_ns=lambda: self.monotonic)
        self.archive = ArchivePreparation(self.c, self.power, self.tracker)
        self.initial = self.tracker.observe(USER)

    def due(self):
        self.f.now += 48 * HOUR_US
        self.monotonic += 48 * HOUR_US * 1000

    def test_due_candidate_uses_physical_inventory_and_preserves_workspace_and_documents(self):
        self.due(); result = self.archive.candidate(USER)
        self.assertEqual(result['action'], 'candidate')
        plan = result['plan']
        self.assertEqual(plan['notBeforeUs'], self.initial['sinceUs'] + 48 * HOUR_US)
        self.assertEqual({r['kind'] for r in plan['resources'] if r['action'] == 'delete'}, {'vm','os_disk','network'})
        self.assertEqual([r['id'] for r in plan['resources'] if r['action'] == 'preserve'], [self.f.disk_id])
        self.assertEqual(plan['context']['workspaceId'], self.c.read(USER)['workspaceId'])
        self.assertIsNone(self.c.read(USER).get('operation'))
        self.assertEqual(self.c.read(USER)['lifecycle'], 'sleeping')
        self.assertFalse(any(call.args[0] != 'GET' for call in self.c.coder.call.call_args_list))

    def test_policy_threshold_is_used_instead_of_a_runtime_48_hour_constant(self):
        record = self.c.read(USER)
        record['billingDeallocation']['policy']['definition']['archive_after_hours'] = 72
        self.c._write_record(record)
        self.due(); self.assertEqual(self.archive.candidate(USER)['action'], 'wait')
        self.f.now += 24 * HOUR_US
        self.monotonic += 24 * HOUR_US * 1000
        self.assertEqual(self.archive.candidate(USER)['action'], 'candidate')

    def test_missing_filesystem_contract_and_managed_identity_prevent_candidate(self):
        self.due(); record = self.c.read(USER)
        changed = deepcopy(record); changed.pop('filesystemUuid'); self.c._write_record(changed)
        with self.assertRaises(BillingStateError): self.archive.candidate(USER)
        self.c._write_record(record); self.f.vm['identity'] = {'type': 'SystemAssigned'}
        with self.assertRaises(BillingStateError): self.archive.candidate(USER)

    def test_changed_resource_and_unknown_associated_resource_prevent_candidate(self):
        self.due()
        # An unexplained resource must not be silently ignored by archive.
        self.fixture.items.append({'id': self.f.root + 'Microsoft.Compute/disks/orphan', 'name': 'orphan',
            'type': 'Microsoft.Compute/disks', 'tags': {'ownerId': USER}})
        with self.assertRaises(BillingStateError): self.archive.candidate(USER)
        self.fixture.refresh_collection()
        self.f.disk['properties']['uniqueId'] = INSTANCE
        with self.assertRaises(BillingStateError): self.archive.candidate(USER)

    def test_racing_start_or_lost_policy_cannot_produce_candidate(self):
        self.due(); record = self.c.read(USER)
        record['operation'] = {'kind': 'billing-power', 'id': USER}
        self.c.save_billing_power(record, None)
        self.assertEqual(self.archive.candidate(USER), {'action':'wait'})
        record = self.c.read(USER); record['operation'] = None; self.c._write_record(record)
        self.f.accounts.unavailable = True
        self.assertEqual(self.archive.candidate(USER), {'action':'wait'})

    def test_legacy_azure_start_cannot_bypass_metered_intent_and_interval_reset(self):
        azure = object.__new__(Azure)
        azure.owned_vm = Mock(); azure.call = Mock()
        with self.assertRaises(Fault): azure.start(self.c.read(USER))
        azure.owned_vm.assert_not_called(); azure.call.assert_not_called()

    def test_forward_wall_clock_jump_does_not_make_archive_due(self):
        self.f.now += 48 * HOUR_US
        self.assertEqual(self.archive.candidate(USER), {'action':'wait','reason':'deallocation_observation_pending'})
        self.monotonic += 48 * HOUR_US * 1000
        self.assertEqual(self.archive.candidate(USER)['action'], 'candidate')

    def test_monitor_restart_retains_policy_but_does_not_count_unobserved_elapsed_time(self):
        self.due()
        tracker = DeallocationTracker(self.c, self.power, monotonic_ns=lambda: self.monotonic)
        archive = ArchivePreparation(self.c, self.power, tracker)
        self.assertEqual(archive.candidate(USER), {'action':'wait','reason':'deallocation_observation_pending'})
        current = self.c.read(USER)['billingDeallocation']
        self.assertEqual(current['policy'], self.initial['policy'])
        self.assertEqual(current['sinceUs'], self.initial['sinceUs'])
        self.assertNotEqual(current['observationClock']['epoch'], self.initial['observationClock']['epoch'])
        self.due()
        self.assertEqual(archive.candidate(USER)['action'], 'candidate')

    def test_reversed_monotonic_clock_cannot_reuse_an_old_duration(self):
        self.monotonic += HOUR_US * 1000; self.f.now += HOUR_US
        self.tracker.observe(USER)
        self.monotonic = 1; self.f.now += 48 * HOUR_US
        self.assertEqual(self.archive.candidate(USER), {'action':'wait','reason':'deallocation_observation_pending'})
        clock = self.c.read(USER)['billingDeallocation']['observationClock']
        self.assertEqual((clock['startNs'],clock['lastNs']), (1,1))


if __name__ == '__main__': unittest.main()
