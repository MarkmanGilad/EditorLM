"""Real atomic local journal with lost replies, restart and independent workers."""
from copy import deepcopy
import threading
import unittest
from unittest.mock import Mock, patch

from test_workspace_billing import Store, USER, CONTROLLER
import test_workspace_resource_cost_observer as physical
from workspace_resource_cost_delivery import ResourceCostDelivery, ResourceCostScheduler, FIELD, SAMPLE_US, checked


class ResourceCostDeliveryTests(unittest.TestCase):
    def setUp(self):
        self.f = physical.ResourceCostObserverTests(methodName='runTest')
        self.f.setUp(); self.addCleanup(self.f.doCleanups)
        self.c = self.f.f.store
        self.c.save(self.c.read(USER))  # Normalize ordinary readiness fields.
        self.now = 1_800_000_000_000_000
        self.rows, self.requests = {}, []
        self.offline = self.lose_reply = False
        self.client = Mock()
        self.client.observe_resources.side_effect = self.send
        self.delivery = ResourceCostDelivery(self.c, self.client, clock=lambda: self.now)

    def send(self, controller, sample):
        # Transmission may happen only after the exact sample is durable.
        self.assertEqual(self.c.read(USER)[FIELD]['queue'][0], sample)
        self.assertEqual(controller, CONTROLLER)
        self.requests.append(deepcopy(sample))
        if self.offline: raise RuntimeError('offline')
        if sample['id'] in self.rows: self.assertEqual(self.rows[sample['id']], sample)
        else: self.rows[sample['id']] = deepcopy(sample)
        if self.lose_reply:
            self.lose_reply = False
            raise RuntimeError('reply lost')
        return {k: sample[k] for k in ('id', 'account_id', 'sampled_at')} | dict(controller_id=controller, recorded_at=sample['sampled_at'])

    def test_lost_reply_restart_and_stale_save_preserve_one_sample_and_financial_state(self):
        before = self.c.read(USER)
        self.lose_reply = True
        with self.assertRaisesRegex(RuntimeError, 'reply lost'): self.delivery.step(USER)
        pending = self.c.read(USER)[FIELD]
        self.assertEqual(len(pending['queue']), 1)
        reopened = Store(self.c.root)
        self.assertEqual(reopened.read(USER)[FIELD], pending)
        reopened.save(before)
        self.assertEqual(reopened.read(USER)[FIELD], pending)
        restarted = ResourceCostDelivery(reopened, self.client, clock=lambda: self.now, observer=Mock())
        self.assertEqual(restarted.step(USER), {'action': 'delivered', 'sent': 1})
        restarted.observer.collect.assert_not_called()
        self.assertEqual(len(self.rows), 1)
        after = reopened.read(USER); journal = after.pop(FIELD)
        self.assertEqual(after, before)
        self.assertEqual(journal['queue'], [])
        self.assertEqual(self.requests[0], self.requests[1])

    def test_collects_during_outage_and_drains_chain_in_order_without_repricing_or_resampling(self):
        self.offline = True
        for _ in range(3):
            with self.assertRaisesRegex(RuntimeError, 'offline'): self.delivery.step(USER)
            self.now += SAMPLE_US
        queued = self.c.read(USER)[FIELD]['queue']
        self.assertEqual(len(queued), 3)
        self.assertEqual([v['previous_id'] for v in queued], [None, queued[0]['id'], queued[1]['id']])
        self.now -= SAMPLE_US
        self.offline = False
        self.assertEqual(self.delivery.step(USER)['sent'], 3)
        self.assertEqual(list(self.rows.values()), queued)

    def test_ack_write_failure_and_invalid_receipt_leave_sample_for_replay(self):
        save = self.c.save_billing_resource_costs
        def fail_ack(user, old, value):
            if value['last_id'] is not None: raise OSError('disk full')
            save(user, old, value)
        with patch.object(self.c, 'save_billing_resource_costs', side_effect=fail_ack):
            with self.assertRaisesRegex(OSError, 'disk full'): self.delivery.step(USER)
        pending = self.c.read(USER)[FIELD]['queue'][0]
        self.client.observe_resources.side_effect = lambda *_: {'id': pending['id']}
        with self.assertRaises(ValueError): self.delivery.step(USER)
        self.assertEqual(self.c.read(USER)[FIELD]['queue'][0], pending)
        self.client.observe_resources.side_effect = self.send
        self.delivery.step(USER)
        self.assertEqual(len(self.rows), 1)

    def test_full_queue_never_drops_unacknowledged_samples_and_reports_sampling_gap(self):
        with patch('workspace_resource_cost_delivery.MAX_PENDING', 2):
            self.offline = True
            for _ in range(2):
                with self.assertRaises(RuntimeError): self.delivery.step(USER)
                self.now += SAMPLE_US
            queued = self.c.read(USER)[FIELD]['queue']
            self.offline = False
            with self.assertRaisesRegex(ValueError, 'sampling_gap'): self.delivery.step(USER)
            self.assertEqual(list(self.rows.values()), queued)
            self.assertEqual(self.c.read(USER)[FIELD]['queue'], [])
            self.assertEqual(self.delivery.step(USER)['sent'], 1)
            self.assertEqual(len(self.rows), 3)

    def test_missing_current_binding_does_not_block_delivery_of_historical_queue(self):
        self.offline = True
        with self.assertRaises(RuntimeError): self.delivery.step(USER)
        self.now += SAMPLE_US
        self.offline = False
        self.delivery.observer = Mock()
        self.delivery.observer.collect.side_effect = ValueError('current binding unavailable')
        with self.assertRaisesRegex(ValueError, 'binding unavailable'): self.delivery.step(USER)
        self.assertEqual(len(self.rows), 1)
        self.assertEqual(self.c.read(USER)[FIELD]['queue'], [])

    def test_corrupt_journal_or_backwards_clock_cannot_send_or_overwrite_evidence(self):
        self.offline = True
        with self.assertRaises(RuntimeError): self.delivery.step(USER)
        state = self.c.read(USER)[FIELD]
        for mutate in (lambda v: v['queue'][0]['resources'][2].update(used_bytes='-1'),
                       lambda v: v['queue'][0]['resources'][0].update(filename='private.pdf'),
                       lambda v: v['queue'][0].update(previous_id=v['queue'][0]['id'])):
            changed = deepcopy(state); mutate(changed)
            with self.assertRaises(ValueError): checked(changed, USER)
        self.now -= 1
        self.client.observe_resources.reset_mock()
        with self.assertRaises(ValueError): self.delivery.step(USER)
        self.client.observe_resources.assert_not_called()
        self.assertEqual(self.c.read(USER)[FIELD], state)

    def test_slow_metadata_is_deduplicated_and_shutdown_drains_only_admitted_work(self):
        entered, release = threading.Event(), threading.Event()
        delivery = Mock()
        def work(user):
            entered.set()
            if not release.wait(3): raise AssertionError('release timed out')
        delivery.step.side_effect = work
        scheduler = ResourceCostScheduler(delivery)
        self.addCleanup(scheduler.close); self.addCleanup(release.set)
        self.assertTrue(scheduler.schedule(USER))
        self.assertTrue(entered.wait(2))
        self.assertFalse(scheduler.schedule(USER))
        scheduler.quiesce()
        self.assertFalse(scheduler.schedule(CONTROLLER))
        release.set(); scheduler.close()
        delivery.step.assert_called_once_with(USER)
        self.assertEqual(scheduler.errors(), 0)

    def test_bounded_queue_rotates_admission_instead_of_starving_later_accounts(self):
        scheduler=ResourceCostScheduler(Mock());self.addCleanup(scheduler.close)
        accepted=[]
        def schedule(user):
            if len(accepted)>=2:return False
            accepted.append(user);return True
        with patch.object(scheduler,'schedule',side_effect=schedule):
            scheduler.schedule_many(['a','b','c','d'])
            self.assertEqual(accepted,['a','b'])
            accepted.clear();scheduler.schedule_many(['a','b','c','d'])
            self.assertEqual(accepted,['c','d'])
            accepted.clear();scheduler.schedule_many(['a','b','c','d'])
            self.assertEqual(accepted,['a','b'])


if __name__ == '__main__': unittest.main()
