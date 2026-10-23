"""Pool scheduling preserves renewal/entry capacity and drains before shutdown."""
from pathlib import Path
from types import SimpleNamespace
import tempfile
import threading
import unittest
from unittest.mock import Mock

from workspace_warm_pool_runtime import WarmScheduler, compose
from workspace_billing_package import sources


class WarmRuntimeTests(unittest.TestCase):
    def test_absent_policy_has_no_files_threads_or_cloud_calls(self):
        with tempfile.TemporaryDirectory() as folder:
            control = SimpleNamespace(configuration={}, root=Path(folder), azure=Mock(), lock=threading.RLock())
            self.assertIsNone(compose(control, clock=lambda: 0))
            self.assertEqual(list(Path(folder).iterdir()), [])
            self.assertEqual(control.azure.mock_calls, [])

    def test_running_probe_never_blocks_schedule_or_queues_duplicate_work(self):
        entered, release = threading.Event(), threading.Event()
        def advance():
            entered.set()
            if not release.wait(3): raise AssertionError('test did not release worker')
            return {'action': 'ready'}
        pool = SimpleNamespace(advance=Mock(side_effect=advance))
        scheduler = WarmScheduler(pool)
        try:
            self.assertTrue(scheduler.schedule())
            self.assertTrue(entered.wait(2))
            for _ in range(10): self.assertFalse(scheduler.schedule())
            scheduler.quiesce()
            release.set()
            scheduler.future.result(timeout=2)
            self.assertFalse(scheduler.schedule())
            self.assertEqual(pool.advance.call_count, 1)
        finally:
            release.set(); scheduler.close()

    def test_failure_is_visible_without_poisoning_later_reconciliation(self):
        pool = SimpleNamespace(advance=Mock(side_effect=[ValueError('invalid proof'), {'action':'quarantined'}, {'action':'wait'}]))
        scheduler = WarmScheduler(pool)
        try:
            scheduler.schedule()
            with self.assertRaises(ValueError): scheduler.future.result(timeout=2)
            self.assertTrue(scheduler.schedule())
            self.assertEqual(scheduler.errors(), 1)
            scheduler.future.result(timeout=2)
            self.assertTrue(scheduler.schedule())
            self.assertEqual(scheduler.errors(), 1)
            scheduler.future.result(timeout=2)
        finally:
            scheduler.close()
        self.assertFalse(scheduler.schedule())

    def test_assignment_failures_remain_visible_until_verified_handoff_completes(self):
        scheduler=WarmScheduler(SimpleNamespace(advance=Mock()))
        try:
            scheduler.assignment_result('synthetic-user',{'action':'failed'})
            scheduler.assignment_result('synthetic-user',{'action':'failed'})
            self.assertEqual(scheduler.errors(),1)
            scheduler.assignment_result('synthetic-user',{'action':'wait'})
            self.assertEqual(scheduler.errors(),1)
            scheduler.assignment_result('synthetic-user',{'action':'continue'})
            self.assertEqual(scheduler.errors(),0)
        finally:scheduler.close()

    def test_controller_package_contains_runtime_and_guest_contract_without_tests(self):
        files=sources(Path(__file__).parent)
        for name in ('workspace_warm_pool.py','workspace_warm_pool_runtime.py','workspace_warm_pool_guest.py',
                     'workspace_warm_pool_cache.py','workspace_warm_pool_cache_guest.py',
                     'workspace_warm_pool_catalog.py','workspace_warm_pool_contract.py'):
            self.assertIn(name, files)
        self.assertFalse(any(name.startswith('test_') for name in files))


if __name__=='__main__': unittest.main()
