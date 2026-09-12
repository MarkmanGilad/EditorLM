"""Atomic replacement must survive transient Windows sharing failures."""
import errno
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "resources/project-shell/tools"))
import registry_state


class RegistryPublishTests(unittest.TestCase):
    def test_transient_and_persistent_failures_preserve_previous_file(self):
        for code, persistent in [(errno.EACCES, False), (errno.EPERM, False),
                                 (errno.EBUSY, False), (errno.EACCES, True),
                                 (errno.ENOSPC, True)]:
            with self.subTest(code=code, persistent=persistent), tempfile.TemporaryDirectory() as root:
                target = Path(root) / "registry.json"
                target.write_text("previous", encoding="utf-8")
                original = registry_state.os.replace
                calls = []

                def replace(source, destination):
                    calls.append(source)
                    self.assertEqual(target.read_text(), "previous")
                    if persistent or len(calls) <= 2:
                        raise OSError(code, "injected failure")
                    original(source, destination)

                with patch.object(registry_state.os, "replace", side_effect=replace), patch.object(registry_state.time, "sleep"):
                    if persistent:
                        with self.assertRaises(OSError):
                            registry_state.atomic_text(target, "next")
                        self.assertEqual(target.read_text(), "previous")
                        self.assertEqual(len(calls), 1 if code == errno.ENOSPC else 20)
                    else:
                        registry_state.atomic_text(target, "next")
                        self.assertEqual(target.read_text(), "next")
                        self.assertEqual(len(calls), 3)
                self.assertEqual(list(Path(root).glob("*.tmp")), [])


if __name__ == "__main__":
    unittest.main()
