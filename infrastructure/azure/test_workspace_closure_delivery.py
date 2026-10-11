"""Durable observer -> existing account client. No provider requests."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import json
import threading
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

from test_workspace_billing import USER, WORKSPACE, CONTROLLER
from test_workspace_closure_inventory import ClosureInventoryTests
from workspace_closure_delivery import ClosureInventoryDelivery
from workspace_billing import BillingUnavailable, BillingStateError, BillingConflict
from workspace_control import Fault, Verify
from test_workspace_billing_identity import configuration, snapshot, closing_snapshot


class JournalTests(unittest.TestCase):
    def setUp(self):
        self.fixture = ClosureInventoryTests()
        self.fixture.setUp(); self.addCleanup(self.fixture.doCleanups)
        self.c = self.fixture.store
        record = self.c.read(USER); record['email'] = 'owner@example.invalid'; self.c.save(record)
        self.c.verify = Mock()
        self.c.verify.identity.return_value = (USER, 'owner@example.invalid')
        self.c.verify.closure_identity.side_effect = lambda token, inventory_id: self.c.verify.identity(token)
        self.observer = Mock(wraps=self.fixture.collector)
        self.client = Mock()
        self.rows, self.calls = {}, []
        self.token = 'private-owner-token'
        self.lost = False
        self.mutate = lambda value: value
        def send(token, payload):
            self.assertEqual(token, self.token)
            self.calls.append(deepcopy(payload))
            key = payload['inventory_id']
            if key not in self.rows:
                self.rows[key] = {'account_id': USER, 'controller_id': CONTROLLER, 'workspace_id': WORKSPACE,
                    'binding_revision': payload['binding_revision'], 'id': key, 'manifest_sha256': 'a' * 64,
                    'expires_at': (datetime.fromisoformat(payload['observed_at'].replace('Z', '+00:00')) + timedelta(minutes=10)).isoformat()}
            if self.lost:
                self.lost = False
                raise BillingUnavailable('synthetic_lost_reply')
            return self.mutate(deepcopy(self.rows[key]))
        self.client.record_closure_inventory.side_effect = send
        self.now = datetime(2026, 10, 10, 10, 0, tzinfo=timezone.utc)
        self.delivery = self.make()
        self.inventory_id = str(uuid4())

    def make(self):
        return ClosureInventoryDelivery(self.c, self.observer, self.client, clock=lambda: self.now)

    def send(self):
        return self.delivery.prepare(self.token, self.inventory_id)

    def verified_owner(self, state='active'):
        self.token = 'a' * 40
        self.account_state = state
        http = Mock()
        def call(method, url, **kwargs):
            self.assertEqual(kwargs['headers']['Authorization'], 'Bearer ' + self.token)
            if url.endswith('/auth/v1/user'):
                return 200, {}, {'id': USER, 'email': 'owner@example.invalid', 'email_confirmed_at': '2026-10-10'}
            if url.endswith('/get_current_editorlm_credit_billing'):
                return 200, {}, snapshot(self.account_state)
            if url.endswith('/get_current_editorlm_credit_closure'):
                return 200, {}, closing_snapshot(self.inventory_id)
            self.fail('unexpected identity endpoint')
        http.call.side_effect = call
        self.c.verify = Verify({**configuration(), 'allowedEmails': ['owner@example.invalid']}, http)

    def path(self):
        return self.delivery.root / (USER + '-' + self.inventory_id + '.json')

    def test_real_observation_is_saved_before_delivery_and_receipt_replay_avoids_recollection(self):
        original = self.client.record_closure_inventory.side_effect
        def inspect(token, payload):
            saved = json.loads(self.path().read_text())
            self.assertEqual(saved['payload'], payload)
            self.assertIsNone(saved['receipt'])
            return original(token, payload)
        self.client.record_closure_inventory.side_effect = inspect
        receipt = self.send()
        before = self.path().read_bytes()
        self.now += timedelta(hours=1)
        self.delivery = self.make()
        self.assertEqual(self.send(), receipt)
        self.assertEqual(self.path().read_bytes(), before)
        self.assertEqual(self.observer.collect.call_count, 1)
        self.assertEqual(len(self.calls), 1)
        self.assertNotIn(b'private-owner-token', before)
        self.assertEqual(json.loads(before)['payload']['observed_at'], '2026-10-10T10:00:00.000000Z')

    def test_lost_reply_and_restart_reuse_exact_payload_and_original_observation_time(self):
        self.lost = True
        with self.assertRaises(BillingUnavailable): self.send()
        self.assertIsNone(json.loads(self.path().read_text())['receipt'])
        self.now += timedelta(minutes=20)
        self.delivery = self.make()
        receipt = self.send()
        self.assertEqual(self.calls[0], self.calls[1])
        self.assertEqual(self.observer.collect.call_count, 1)
        self.assertEqual(receipt['expires_at'], '2026-10-10T10:10:00+00:00')

    def test_disk_failure_before_send_prevents_remote_request_and_failed_receipt_recovers(self):
        with patch.object(self.delivery, '_write', side_effect=OSError('synthetic disk failure')):
            with self.assertRaises(OSError): self.send()
        self.assertEqual(self.calls, [])
        original = self.delivery._write
        def fail_receipt(path, value, expected):
            if expected is not None: raise OSError('synthetic receipt write failure')
            original(path, value, expected)
        with patch.object(self.delivery, '_write', side_effect=fail_receipt):
            with self.assertRaises(OSError): self.send()
        self.assertEqual(len(self.rows), 1)
        self.delivery = self.make()
        self.assertEqual(self.send(), self.rows[self.inventory_id])
        self.assertEqual(self.calls[0], self.calls[1])

    def test_wrong_receipt_owner_revision_or_expiry_never_becomes_a_cached_receipt(self):
        for change in ({'account_id': WORKSPACE}, {'binding_revision': 2}, {'expires_at': '2026-10-10T10:20:00Z'}):
            self.mutate = lambda value: value | change
            with self.assertRaises(BillingStateError): self.send()
            self.assertIsNone(json.loads(self.path().read_text())['receipt'])
        self.mutate = lambda value: value
        self.send()
        self.assertEqual(self.observer.collect.call_count, 1)

    def test_changed_local_context_preserves_the_old_evidence_and_requires_another_action(self):
        self.lost = True
        with self.assertRaises(BillingUnavailable): self.send()
        before = self.path().read_bytes()
        record = self.c.read(USER); record['lifecycle'] = 'sleeping'; self.c.save(record)
        with self.assertRaises(BillingConflict): self.send()
        self.assertEqual(self.path().read_bytes(), before)
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(self.observer.collect.call_count, 1)

    def test_invalid_journal_and_owner_changes_do_not_send_or_expose_another_receipt(self):
        self.send()
        self.c.save({'userId': WORKSPACE, 'email': 'different@example.invalid'})
        self.c.verify.identity.return_value = (WORKSPACE, 'other@example.invalid')
        with self.assertRaises(Fault): self.send()
        self.c.verify.identity.return_value = (USER, 'owner@example.invalid')
        state = json.loads(self.path().read_text()); state['payload']['evidence_sha256'] = 'b' * 64
        self.path().write_text(json.dumps(state))
        with self.assertRaises(BillingStateError): self.send()
        self.assertEqual(len(self.calls), 1)

    def test_concurrent_same_operation_has_one_observation_and_one_outbound_write(self):
        replies, errors = [], []
        def run():
            try: replies.append(self.send())
            except Exception as error: errors.append(error)
        threads = [threading.Thread(target=run) for _ in range(2)]
        for thread in threads: thread.start()
        for thread in threads: thread.join(5); self.assertFalse(thread.is_alive())
        self.assertEqual(errors, []); self.assertEqual(replies[0], replies[1])
        self.assertEqual(len(self.calls), 1); self.assertEqual(self.observer.collect.call_count, 1)

    def test_real_identity_recovers_lost_reply_after_closing_without_recollecting(self):
        self.verified_owner()
        self.lost = True
        with self.assertRaises(BillingUnavailable): self.send()
        payload = deepcopy(self.calls[0])
        self.account_state = 'closing'
        self.now += timedelta(hours=1)
        self.delivery = self.make()
        receipt = self.send()
        self.assertEqual(self.calls, [payload, payload])
        self.assertEqual(self.observer.collect.call_count, 1)
        before = self.path().read_bytes()
        self.assertEqual(self.send(), receipt)
        self.assertEqual(self.path().read_bytes(), before)
        self.assertEqual(len(self.calls), 2)
        with self.assertRaises(Fault): self.c.verify.identity(self.token)

    def test_closing_with_no_protected_journal_cannot_create_an_observation(self):
        self.verified_owner('closing')
        with self.assertRaises(Fault): self.send()
        self.observer.collect.assert_not_called()
        self.client.record_closure_inventory.assert_not_called()
        self.assertFalse(self.path().exists())

    def test_closing_during_collection_cannot_publish_a_new_observation(self):
        self.verified_owner()
        def collect(user, *, email):
            observation = self.fixture.collector.collect(user, email=email)
            self.account_state = 'closing'
            return observation
        self.observer.collect.side_effect = collect
        with self.assertRaises(Fault): self.send()
        self.client.record_closure_inventory.assert_not_called()
        self.assertFalse(self.path().exists())


if __name__ == '__main__': unittest.main()
