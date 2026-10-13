import hashlib
import importlib.util
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('activation', Path(__file__).with_name('activate-cloud-agent-update.py'))
activation = importlib.util.module_from_spec(spec); spec.loader.exec_module(activation)


class ActivationTests(unittest.TestCase):
    def run_case(self, states, fail_stop=False):
        events = []
        with TemporaryDirectory() as temp:
            root = Path(temp); server = root / 'server.js'; server.write_text('fixture')
            (root / 'activation-request.json').write_text(json.dumps({'serverSha256': hashlib.sha256(server.read_bytes()).hexdigest()}))
            states = iter(states)
            guard = SimpleNamespace(workload_state=lambda **kw: next(states), freeze=lambda: events.append('freeze'), thaw=lambda: events.append('thaw'))
            def run(args, **kw):
                events.append(' '.join(args[:2]))
                if fail_stop and args[:2] == ['systemctl', 'stop']:
                    raise RuntimeError('stop failed')
                return SimpleNamespace(returncode=0)
            with patch.object(activation, 'ROOT', root), patch.object(activation, 'SERVER', server), patch.object(activation, 'LOCK_ROOT', root / 'locks'), patch.object(activation.os, 'getuid', return_value=0, create=True), patch.object(activation, 'fcntl', SimpleNamespace(flock=lambda *a: None, LOCK_EX=1, LOCK_NB=2)), patch.object(activation.importlib.util, 'spec_from_file_location', return_value=SimpleNamespace(loader=SimpleNamespace(exec_module=lambda m: None))), patch.object(activation.importlib.util, 'module_from_spec', return_value=guard), patch.object(activation.subprocess, 'run', side_effect=run):
                if fail_stop:
                    with self.assertRaisesRegex(RuntimeError, 'stop failed'): activation.main()
                else:
                    activation.main()
            return events, (root / 'activation-receipt.json').exists()

    def test_active_work_is_never_stopped(self):
        events, receipt = self.run_case(['busy'])
        self.assertEqual(events, []); self.assertFalse(receipt)

    def test_racing_work_is_thawed_without_restart(self):
        events, receipt = self.run_case(['idle', 'busy'])
        self.assertEqual(events, ['freeze', 'thaw']); self.assertFalse(receipt)

    def test_idle_activation_checks_health_then_completes(self):
        events, receipt = self.run_case(['idle', 'idle'])
        self.assertTrue(receipt)
        self.assertEqual(events[:4], ['freeze', 'systemctl stop', 'systemctl start', 'systemctl is-active'])
        self.assertEqual(events[-1], 'thaw')

    def test_partial_stop_failure_attempts_service_recovery(self):
        events, receipt = self.run_case(['idle', 'idle'], fail_stop=True)
        self.assertFalse(receipt)
        self.assertEqual(events, ['freeze', 'systemctl stop', 'thaw', 'systemctl start'])


if __name__ == '__main__':
    unittest.main()
