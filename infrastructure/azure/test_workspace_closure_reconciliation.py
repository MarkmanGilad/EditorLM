"""Partial-entry diagnostics stay distinct from closure authorization."""
from concurrent.futures import Future
from copy import deepcopy
from datetime import datetime, timedelta
import hashlib
import json
from pathlib import Path
import unittest
from unittest.mock import Mock
from uuid import uuid4

import test_workspace_closure_unprovisioned as fixtures
from test_workspace_billing import USER, WORKSPACE
from workspace_billing import BillingStateError, BillingUnavailable, BillingConflict
from workspace_billing_entry import BillingEntry
from workspace_billing_package import sources
from workspace_closure_delivery import ClosureInventoryDelivery
from workspace_closure_inventory import digest
from workspace_control import Fault


class ReconciliationTests(unittest.TestCase):
    def setUp(self):
        self.fixture = fixtures.UnprovisionedTests()
        self.fixture.setUp(); self.addCleanup(self.fixture.doCleanups)
        self.c, self.collector = self.fixture.c, self.fixture.collector
        # Exercise the actual entry writer/reservation methods. Release and
        # provisioning dependencies are not initialized or invoked by them.
        self.entry = object.__new__(BillingEntry)
        self.entry.c = self.c
        self.entry.p = Mock()
        self.entry.p.power.meter.clock.return_value = 1_000_000
        self.c.active_limit = 2
        self.entry.request(USER, fixtures.EMAIL)

    def inspect(self):
        result = self.collector.diagnose_partial(USER, email=fixtures.EMAIL)
        self.assertIs(result['closureAllowed'], False)
        self.assertNotIn('resources', result)
        self.assertNotIn('workspace_id', result)
        self.assertNotIn('binding_revision', result)
        return result

    def test_real_entry_record_is_classified_without_changing_or_authorizing_it(self):
        before = self.c.read(USER)
        raw = (self.c.root / (USER + '.json')).read_bytes()
        result = self.inspect()
        self.assertEqual(result['classification'], 'entry_only_no_resources_observed')
        self.assertEqual((self.c.root / (USER + '.json')).read_bytes(), raw)
        self.assertNotIn(before['key'], json.dumps(result))
        self.assertNotIn('operator@example.invalid', json.dumps(result))

    def test_approved_entry_collects_only_after_full_absence_checks_without_changing_record(self):
        self.assertTrue(self.entry.reserve(USER, fixtures.EMAIL))
        raw = (self.c.root / (USER + '.json')).read_bytes()
        result = self.collector.collect(USER, email=fixtures.EMAIL)
        self.assertEqual((result['workspace_id'], result['binding_revision'], result['resources']), (None, 0, []))
        self.assertEqual(result['evidence']['context'], {'userId': USER, 'email': fixtures.EMAIL,
                         'recordAbsent': False, 'preparationSha256': digest(self.c.read(USER))})
        self.assertEqual((self.c.root / (USER + '.json')).read_bytes(), raw)
        self.assertTrue(self.c.read(USER)['computeReserved'])
        self.assertNotIn(self.c.read(USER)['key'], json.dumps(result))
        self.assertEqual(len([call for call in self.fixture.calls if call[:2] == ('GET', '/users?limit=100&offset=0')]), 2)

    def test_approved_entry_replays_original_inventory_after_closing_and_rejects_record_changes(self):
        self.c.verify = Mock()
        self.c.verify.identity.return_value = self.c.verify.closure_identity.return_value = (USER, fixtures.EMAIL)
        original = self.c.read(USER)
        client = Mock(); sent = []
        def send(token, payload):
            sent.append(deepcopy(payload))
            if len(sent) == 1: raise BillingUnavailable()
            return {'account_id': USER, 'controller_id': fixtures.CONTROLLER, 'workspace_id': None,
                    'binding_revision': 0, 'id': payload['inventory_id'], 'manifest_sha256': 'a' * 64,
                    'expires_at': (datetime.fromisoformat(payload['observed_at'].replace('Z', '+00:00')) + timedelta(minutes=10)).isoformat()}
        client.record_closure_inventory.side_effect = send
        delivery = ClosureInventoryDelivery(self.c, self.collector, client)
        inventory = str(uuid4())
        with self.assertRaises(BillingUnavailable): delivery.prepare('owner-token', inventory)
        self.c.verify.identity.side_effect = Fault('cloud_access_unavailable', 403)
        self.c.coder.call.reset_mock()
        delivery = ClosureInventoryDelivery(self.c, self.collector, client)
        receipt = delivery.prepare('owner-token', inventory)
        self.assertEqual(sent[0], sent[1]); self.c.coder.call.assert_not_called()
        self.assertEqual(delivery.prepare('owner-token', inventory), receipt)
        self.assertEqual(self.c.read(USER), original)
        # These fields were absent from the old provisioned CONTEXT subset.
        for change in ({'wakeRequested': True}, {'computeReserved': not original['computeReserved']},
                       {'billingRelease': {'version': 'changed'}}, {'key': 'z' * 43,
                        'bridgeKeyHash': hashlib.sha256(('z' * 43).encode()).hexdigest()},
                       {'workspaceId': WORKSPACE}):
            self.c._write_record(original | change)
            with self.assertRaises(BillingConflict): delivery.prepare('owner-token', inventory)
        self.assertEqual(len(sent), 2)

    def test_approved_entry_rejects_corrupt_context_even_with_recomputed_journal_hashes(self):
        self.c.verify = Mock()
        self.c.verify.identity.return_value = self.c.verify.closure_identity.return_value = (USER, fixtures.EMAIL)
        client = Mock(); client.record_closure_inventory.side_effect = BillingUnavailable()
        delivery = ClosureInventoryDelivery(self.c, self.collector, client)
        inventory = str(uuid4())
        with self.assertRaises(BillingUnavailable): delivery.prepare('owner-token', inventory)
        path = delivery.root / (USER + '-' + inventory + '.json')
        original = json.loads(path.read_text())
        for change in ({'preparationSha256': 'bad'}, {'recordAbsent': 0}, {'extra': True}):
            journal = deepcopy(original)
            journal['evidence']['context'].update(change)
            journal['contextSha256'] = digest(journal['evidence']['context'])
            journal['payload']['evidence_sha256'] = digest(journal['evidence'])
            path.write_text(json.dumps(journal))
            with self.assertRaises(BillingStateError): delivery.prepare('owner-token', inventory)
        self.assertEqual(client.record_closure_inventory.call_count, 1)

    def test_reserved_local_capacity_is_reported_without_releasing_it(self):
        self.assertTrue(self.entry.reserve(USER, fixtures.EMAIL))
        before = self.c.read(USER)
        self.assertEqual(self.inspect()['classification'], 'entry_only_no_resources_observed')
        self.assertEqual(self.c.read(USER), before)
        self.assertIs(self.c.read(USER)['computeReserved'], True)

    def test_running_job_unresolved_intent_and_known_workspace_do_not_probe_or_authorize(self):
        self.c.jobs = {USER: Future()}
        self.assertEqual(self.inspect()['classification'], 'worker_active')
        with self.assertRaises(BillingStateError): self.collector.collect(USER, email=fixtures.EMAIL)
        self.c.jobs[USER].set_result(None)
        original = self.c.read(USER)
        for change, classification in [({'operation': {'kind': 'billing-identity'}}, 'operation_unresolved'),
                                       ({'workspaceId': WORKSPACE}, 'workspace_reconciliation_required'),
                                       ({'billingRegistration': {}}, 'compute_or_billing_reconciliation_required')]:
            self.c._write_record(original | change)
            self.assertEqual(self.inspect()['classification'], classification)
            with self.assertRaises(BillingStateError): self.collector.collect(USER, email=fixtures.EMAIL)
        self.assertEqual(self.fixture.calls, [])

    def test_unknown_fields_invalid_key_and_later_states_are_not_entry_only(self):
        original = self.c.read(USER)
        for change in ({'unknownProgress': True}, {'key': 'bad'}, {'bridgeKeyHash': '0' * 64},
                       {'bootstrapped': True}, {'lifecycle': 'active'}, {'requestedAt': True},
                       {'computeReserved': 1}, {'billingEntry': False}):
            self.c._write_record(original | change)
            self.assertEqual(self.inspect()['classification'], 'unrecognized_entry_record')
            with self.assertRaises(BillingStateError): self.collector.collect(USER, email=fixtures.EMAIL)
        self.assertEqual(self.fixture.calls, [])

    def test_resource_or_workspace_found_is_not_clean_diagnostic_evidence(self):
        original = deepcopy(self.fixture.items)
        self.fixture.items.append(self.fixture.resource('orphan', {'ownerId': USER}))
        with self.assertRaises(BillingStateError): self.inspect()
        with self.assertRaises(BillingStateError): self.collector.collect(USER, email=fixtures.EMAIL)
        self.fixture.items = original
        owner = self.fixture.owner()
        self.fixture.workspaces.append(self.fixture.workspace(owner))
        with self.assertRaises(BillingStateError): self.inspect()
        with self.assertRaises(BillingStateError): self.collector.collect(USER, email=fixtures.EMAIL)

    def test_owner_or_record_change_is_rejected_and_original_journal_is_not_created(self):
        with self.assertRaises(BillingStateError): self.collector.diagnose_partial(USER, email='other@example.invalid')
        def mutate():
            record = self.c.read(USER); record['requestedAt'] += 1; self.c._write_record(record)
        self.fixture.arm_hook = mutate
        with self.assertRaises(BillingStateError): self.inspect()
        with self.assertRaises(BillingStateError): self.collector.collect(USER, email=fixtures.EMAIL)
        self.assertFalse((self.c.root / 'closure-inventories').exists())

    def test_diagnostic_code_is_included_by_normal_package_dependency_resolution(self):
        self.assertIn('workspace_closure_reconciliation.py', sources(Path(__file__).parent))


if __name__ == '__main__': unittest.main()
