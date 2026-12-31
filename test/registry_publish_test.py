"""Atomic replacement must survive transient Windows sharing failures."""
import errno
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "resources/project-shell/tools"))
import registry_state


class RegistryPublishTests(unittest.TestCase):
    def test_read_during_another_workers_replace_retries_only_the_snapshot(self):
        snapshot = dict(registry_state.empty_source_registry(), updatedAt="published")
        target = Path("source-registry.json")
        for code in (errno.EACCES, errno.EPERM, errno.EBUSY):
            with self.subTest(code=code), patch.object(Path, "open", side_effect=[
                    OSError(code, "busy"), OSError(code, "busy"), io.BytesIO(json.dumps(snapshot).encode())
            ]) as opened, patch("time.sleep") as pause:
                self.assertEqual(registry_state.read_registry_file(target), snapshot)
                self.assertEqual((opened.call_count, pause.call_count), (3, 2))

    def test_unreadable_or_damaged_snapshot_never_becomes_an_empty_project(self):
        target = Path("source-registry.json")
        for code in (errno.EACCES, errno.EIO):
            with self.subTest(code=code), patch.object(Path, "open", side_effect=OSError(code, "failure")) as opened, patch("time.sleep") as pause:
                with self.assertRaises(OSError) as fault:
                    registry_state.read_registry_file(target)
                self.assertEqual(fault.exception.errno, code)
                self.assertEqual(opened.call_count, 8 if code == errno.EACCES else 1)
                if code == errno.EACCES and sys.platform == "win32":
                    self.assertAlmostEqual(sum(call.args[0] for call in pause.call_args_list), 2.2)
                elif code == errno.EIO:
                    pause.assert_not_called()
        with patch.object(Path, "open", side_effect=[PermissionError(errno.EACCES, "busy"), FileNotFoundError()]), patch("time.sleep"):
            with self.assertRaises(OSError):
                registry_state.read_registry_file(target)
        with tempfile.TemporaryDirectory() as tmp:
            missing = Path(tmp) / target
            self.assertEqual(registry_state.read_registry_file(missing), registry_state.empty_source_registry())
            missing.write_text("{", encoding="utf-8")
            with patch("time.sleep") as pause, self.assertRaisesRegex(ValueError, "damaged"):
                registry_state.read_registry_file(missing)
            pause.assert_not_called()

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

                with patch.object(registry_state.os, "replace", side_effect=replace), patch.object(registry_state.time, "sleep") as pause:
                    if persistent:
                        with self.assertRaises(OSError):
                            registry_state.atomic_text(target, "next")
                        self.assertEqual(target.read_text(), "previous")
                        self.assertEqual(len(calls), 1 if code == errno.ENOSPC else 20)
                        if code == errno.ENOSPC:
                            pause.assert_not_called()
                        elif sys.platform == "win32":
                            self.assertAlmostEqual(sum(call.args[0] for call in pause.call_args_list), 2.3)
                        self.assertEqual(len(set(calls)), 1)
                    else:
                        registry_state.atomic_text(target, "next")
                        self.assertEqual(target.read_text(), "next")
                        self.assertEqual(len(calls), 3)
                self.assertEqual(list(Path(root).glob("*.tmp")), [])


if __name__ == "__main__":
    unittest.main()
