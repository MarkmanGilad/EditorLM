"""Orphaned freeze recovery cannot substitute expiry for stop cancellation."""
import hashlib
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
import stat
import unittest

import idle_guard
import workspace_billing_editor


class IdleRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.deployment = 'credits-new-azure:' + 'a' * 20 + ':https://new-account.editorlm.com'
        self.ticket = 'a' * 43
        self.path = Mock()
        self.path.stem = hashlib.sha256(self.ticket.encode()).hexdigest()
        self.path.name = self.path.stem + '.json'
        self.root = Mock()
        self.root.lstat.return_value = SimpleNamespace(st_mode=stat.S_IFDIR | 0o700, st_uid=0)
        self.root.iterdir.return_value = iter([self.path])
        self.root.__truediv__ = Mock(return_value='/run/editorlm-idle/.lock')
        self.value = dict(ticket=self.ticket, state='held', committed=False, bootId='current-boot',
                          expiresAt=1, credit={'deploymentId': self.deployment})
        self.states = {name: 'frozen' for name in idle_guard.UNITS}
        self.unit = self.mock(idle_guard, 'unit', side_effect=lambda name: {'FreezerState': self.states[name]})
        self.mock(idle_guard, 'ROOT', new=self.root)
        self.mock(idle_guard, 'CALLBACK', new='https://test-cloud.editorlm.com/api/editorlm/workspace/idle-ready')
        self.lock = Mock()
        self.mock(idle_guard, 'fcntl', new=SimpleNamespace(flock=self.lock, LOCK_EX=2, LOCK_NB=4))
        self.mock(idle_guard.os, 'open', return_value=42)
        self.mock(idle_guard.os, 'O_NOFOLLOW', new=0x20000, create=True)
        self.mock(idle_guard.os, 'fstat', return_value=SimpleNamespace(
            st_mode=stat.S_IFREG | 0o600, st_uid=0, st_nlink=1))
        self.closed = self.mock(idle_guard.os, 'close')
        self.mock(Path, 'read_text', return_value='current-boot\n')
        self.read = self.mock(workspace_billing_editor, 'protected_read', return_value=self.value)
        self.callback = self.mock(idle_guard, 'callback', return_value='cancel')
        self.saved = self.mock(idle_guard, 'save')
        self.thaw = self.mock(idle_guard, 'thaw', side_effect=lambda: self.states.update(
            {name: 'running' for name in idle_guard.UNITS}))

    def mock(self, owner, name, **kwargs):
        item = patch.object(owner, name, **kwargs)
        value = item.start(); self.addCleanup(item.stop)
        return value

    def run_recovery(self):
        return idle_guard.recover_cancelled_hold(self.deployment)

    def test_cancelled_orphan_thaws_only_after_authenticated_response(self):
        self.callback.side_effect = lambda *_: self.assertEqual(set(self.states.values()), {'frozen'}) or 'cancel'
        self.assertTrue(self.run_recovery())
        self.callback.assert_called_once_with(self.ticket, 'unknown')
        self.thaw.assert_called_once(); self.path.unlink.assert_called_once()
        self.closed.assert_called_once_with(42)

    def test_lost_commit_reply_is_reconciled_without_thaw(self):
        self.callback.return_value = 'commit'
        self.assertFalse(self.run_recovery())
        self.assertTrue(self.saved.call_args.args[1]['committed'])
        self.thaw.assert_not_called(); self.path.unlink.assert_not_called()

    def test_expired_request_and_callback_failure_cannot_authorize_thaw(self):
        self.callback.side_effect = TimeoutError('DNS or lost response')
        with self.assertRaises(TimeoutError): self.run_recovery()
        self.thaw.assert_not_called(); self.path.unlink.assert_not_called()
        self.closed.assert_called_once_with(42)

    def test_live_guard_lock_prevents_second_callback_or_thaw(self):
        self.lock.side_effect = BlockingIOError()
        self.assertFalse(self.run_recovery())
        self.callback.assert_not_called(); self.thaw.assert_not_called(); self.read.assert_not_called()

    def test_no_freeze_does_not_read_old_requests_or_contact_controller(self):
        self.states = {name: 'running' for name in idle_guard.UNITS}
        self.assertTrue(self.run_recovery())
        self.lock.assert_not_called(); self.read.assert_not_called(); self.callback.assert_not_called()

    def test_unverified_partial_thaw_keeps_request_for_reconciliation(self):
        self.thaw.side_effect = lambda: self.states.update({idle_guard.UNITS[0]: 'running'})
        with self.assertRaises(ValueError): self.run_recovery()
        self.path.unlink.assert_not_called()

    def test_wrong_boot_deployment_digest_or_committed_request_cannot_thaw(self):
        for fields in [dict(bootId='other-boot'), dict(credit={'deploymentId': 'other'}),
                       dict(ticket='b' * 43), dict(committed=True), dict(state='other')]:
            with self.subTest(fields=fields):
                self.root.iterdir.return_value = iter([self.path])
                self.read.return_value = self.value | fields
                with self.assertRaises(ValueError): self.run_recovery()
        self.callback.assert_not_called(); self.thaw.assert_not_called()

    def test_multiple_held_requests_are_rejected(self):
        self.root.iterdir.return_value = iter([self.path, self.path])
        with self.assertRaises(ValueError): self.run_recovery()
        self.callback.assert_not_called(); self.thaw.assert_not_called()

    def test_untrusted_lock_or_root_prevents_recovery(self):
        self.root.lstat.return_value.st_mode = stat.S_IFDIR | 0o777
        with self.assertRaises(ValueError): self.run_recovery()
        self.root.lstat.return_value.st_mode = stat.S_IFDIR | 0o700
        with patch.object(idle_guard.os, 'fstat', return_value=SimpleNamespace(
                st_mode=stat.S_IFREG | 0o600, st_uid=1000, st_nlink=1)):
            with self.assertRaises(ValueError): self.run_recovery()
        self.callback.assert_not_called(); self.thaw.assert_not_called()

    def test_legacy_origin_cannot_use_recovery(self):
        with patch.object(idle_guard, 'CALLBACK', 'https://cloud.editorlm.com/api/editorlm/workspace/idle-ready'):
            with self.assertRaises(ValueError): self.run_recovery()
        self.lock.assert_not_called(); self.thaw.assert_not_called()


if __name__ == '__main__':
    unittest.main()
