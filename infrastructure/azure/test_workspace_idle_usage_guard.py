"""Actual root probe and clock, with synthetic Linux inventory and storage."""
from copy import deepcopy
from pathlib import Path
from unittest.mock import Mock, patch
import unittest

import idle_guard
import workspace_idle_usage_guard as guard
from test_workspace_billing_idle import Client, POLICY, DEPLOYMENT


class UsageGuardTests(unittest.TestCase):
    def setUp(self):
        self.now = 100.; self.events = []; self.saved = None
        self.hosts = {20: '101', 30: '102'}
        self.client = Client(self)
        self.client.usage_warning = Mock(return_value=True)
        self.context = dict(client=self.client, policy=POLICY, hosts={}, reason=None,
            funding=lambda: 'funded', deploymentId=DEPLOYMENT, usagePolicy=dict(revision=1, intervalMs=60000))
        self.store = Mock()
        self.store.read.side_effect = lambda: deepcopy(self.saved)
        self.store.write.side_effect = self.save
        lock = self.patch(guard, 'locked')
        lock.return_value.__enter__.return_value = self.store
        self.patch(guard.time, 'monotonic', side_effect=lambda: self.now)
        self.boot = self.patch(Path, 'read_text', return_value='boot-one')
        self.patch(idle_guard, 'editor_hosts', side_effect=lambda: dict(self.hosts))
        self.workload = self.patch(idle_guard, 'workload_state', return_value='idle')
        self.agents = self.patch(guard, 'collect_agents', side_effect=lambda *a, **k: dict(
            hosts=dict(self.hosts), sequences={p: 1 for p in self.hosts}, processes={}))

    def patch(self, owner, name, **kwargs):
        item = patch.object(owner, name, **kwargs)
        result = item.start(); self.addCleanup(item.stop); return result

    def save(self, value): self.saved = deepcopy(value)

    def tick(self, seconds=0):
        self.now += seconds
        return idle_guard.credit_probe(self.context)

    def test_restart_uses_checkpoint_and_repeat_is_acknowledged_once_per_interval(self):
        # Under 45 minutes remains busy for shutdown while warnings can progress.
        self.client.idle_for = 1200000
        self.assertEqual(self.tick(), 'busy')
        self.client.usage_warning.assert_not_called()
        self.assertEqual(self.tick(60), 'busy')
        self.assertEqual(self.saved['acknowledgedBucket'], 1)
        self.context = dict(self.context)  # Next root invocation has no in-memory clock.
        self.tick(1); self.assertEqual(self.client.usage_warning.call_count, 1)
        self.tick(59); self.assertEqual(self.client.usage_warning.call_count, 2)
        self.assertEqual(self.client.usage_warning.call_args.args[0], 20)

    def test_lost_reply_retries_same_episode_without_acknowledging(self):
        self.client.idle_for = 1200000
        self.tick(); self.client.usage_warning.side_effect = TimeoutError('lost reply')
        self.assertEqual(self.tick(60), 'busy')
        first = self.client.usage_warning.call_args.args[2]
        self.assertEqual(self.saved['acknowledgedBucket'], 0)
        self.client.usage_warning.side_effect = None
        self.tick(1); second = self.client.usage_warning.call_args.args[2]
        self.assertEqual((first['episode'], first['bucket']), (second['episode'], second['bucket']))
        self.assertEqual(self.saved['acknowledgedBucket'], 1)

    def test_busy_unknown_unattributed_work_and_missing_host_reset_global_clock(self):
        self.client.idle_for = 1200000
        for state in ('busy', 'unknown'):
            self.tick(); self.workload.return_value = state; self.tick(60)
            self.assertIsNone(self.saved)
            self.workload.return_value = 'idle'; self.tick(1)
            self.client.usage_warning.assert_not_called()
        self.hosts.clear(); self.tick(60)
        self.assertIsNone(self.saved)

    def test_agent_sequence_race_and_second_editor_activity_reset_clock(self):
        self.client.idle_for = 1200000; self.tick()
        self.agents.side_effect = None
        self.agents.return_value = dict(hosts=dict(self.hosts), sequences={20: 1, 30: 2}, processes={})
        self.tick(60); self.assertIsNone(self.saved)
        self.client.usage_warning.assert_not_called()

    def test_new_host_boot_policy_or_long_gap_never_reuses_old_idle_time(self):
        self.client.idle_for = 1200000
        for change in (lambda: self.hosts.update({40: '103'}),
                       lambda: setattr(self.boot, 'return_value', 'boot-two'),
                       lambda: self.context.update(usagePolicy=dict(revision=2, intervalMs=60000))):
            self.tick(); change(); self.tick(60)
            self.client.usage_warning.assert_not_called()
            self.saved = None
        self.tick(); self.tick(121)
        self.client.usage_warning.assert_not_called()

    def test_storage_or_notification_failure_cannot_block_safe_stop(self):
        # The original guard still requires its own independent all-work proof.
        import workspace_billing_agents
        with patch.object(workspace_billing_agents, 'collect_agents', side_effect=self.agents):
            self.store.write.side_effect = OSError('disk full')
            self.assertEqual(self.tick(), 'idle')
            self.store.write.side_effect = self.save
            self.tick(); self.client.usage_warning.side_effect = TimeoutError('popup unavailable')
            self.assertEqual(self.tick(60), 'idle')

    def test_background_race_after_workload_inspection_suppresses_notice(self):
        self.client.idle_for = 1200000; self.tick()
        def race(**kwargs):
            self.client.background = 'busy'; return 'idle'
        self.workload.side_effect = race
        self.tick(60); self.assertIsNone(self.saved)
        self.client.usage_warning.assert_not_called()


if __name__ == '__main__': unittest.main()
