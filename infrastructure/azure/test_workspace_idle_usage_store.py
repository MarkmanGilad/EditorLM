"""Atomic file persistence plus mocked Linux ownership/locking boundaries."""
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
import json
import os
import stat
import sys
import tempfile
import unittest

import workspace_idle_usage_store as module


class UsageStoreTests(unittest.TestCase):
    def test_atomic_replace_retains_prior_checkpoint_on_failure_and_cleans_temporary(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(os, 'O_NOFOLLOW', getattr(os, 'O_NOFOLLOW', 0), create=True):
            store = module.Store(folder)
            store.write({'episode': 'old'})
            with patch.object(os, 'replace', side_effect=OSError('rename failed')):
                with self.assertRaises(OSError): store.write({'episode': 'new'})
            self.assertEqual(json.loads(store.path.read_text()), {'episode': 'old'})
            self.assertEqual(list(Path(folder).iterdir()), [store.path])
            store.write(None)
            self.assertIsNone(json.loads(store.path.read_text()))

    def test_lock_validates_every_ancestor_and_refuses_symlink_or_user_writable_directory(self):
        root = Path('/run/editorlm-idle')
        for mode, uid in ((stat.S_IFLNK | 0o700, 0), (stat.S_IFDIR | 0o777, 0), (stat.S_IFDIR | 0o700, 1000)):
            with patch.dict(sys.modules, {'fcntl': Mock()}), patch.object(Path, 'lstat', return_value=SimpleNamespace(st_mode=mode, st_uid=uid)), patch.object(os, 'open') as opened:
                with self.assertRaises(ValueError), module.locked(root): pass
                opened.assert_not_called()

    def test_lock_checks_file_owner_links_permissions_and_nonblocking_exclusion(self):
        directory = SimpleNamespace(st_mode=stat.S_IFDIR | 0o700, st_uid=0)
        lock = Mock(LOCK_EX=2, LOCK_NB=4)
        with patch.dict(sys.modules, {'fcntl': lock}), patch.object(Path, 'lstat', return_value=directory), patch.object(Path, 'stat', return_value=directory), patch.object(os, 'open', return_value=7), patch.object(os, 'close') as close, patch.object(os, 'O_NOFOLLOW', getattr(os, 'O_NOFOLLOW', 0), create=True):
            for mode, uid, links in ((stat.S_IFREG | 0o644, 0, 1), (stat.S_IFREG | 0o600, 1000, 1), (stat.S_IFREG | 0o600, 0, 2), (stat.S_IFDIR | 0o600, 0, 1)):
                with patch.object(os, 'fstat', return_value=SimpleNamespace(st_mode=mode, st_uid=uid, st_nlink=links)):
                    with self.assertRaises(ValueError), module.locked('/run/editorlm-idle'): pass
            lock.flock.assert_not_called()
            with patch.object(os, 'fstat', return_value=SimpleNamespace(st_mode=stat.S_IFREG | 0o600, st_uid=0, st_nlink=1)):
                lock.flock.side_effect = BlockingIOError('another observer owns the lock')
                with self.assertRaises(BlockingIOError), module.locked('/run/editorlm-idle'): pass
                lock.flock.assert_called_once_with(7, 6)
            self.assertEqual(close.call_count, 5)


if __name__ == '__main__': unittest.main()
