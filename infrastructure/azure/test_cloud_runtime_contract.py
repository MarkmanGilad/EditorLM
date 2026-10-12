"""Managed launchers follow only protected cloud runtime versions."""
import importlib.util
import os
from pathlib import Path
import stat
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

TOOLS = Path(__file__).resolve().parents[2] / "resources/project-shell/tools"
sys.path.insert(0, str(TOOLS))
import runtime_guard as guard


def metadata(uid=0, mode=0o755, regular=False):
    return SimpleNamespace(st_uid=uid, st_mode=(stat.S_IFREG if regular else stat.S_IFDIR) | mode)


class CloudRuntimeContractTests(unittest.TestCase):
    def version(self, target, component="python", *, unsafe=None, uid=0, mode=0o755):
        target = Path(target)
        def inspect(item):
            return metadata(uid if item == unsafe else 0, mode if item == unsafe else 0o755,
                            regular=item == target)
        with patch.object(guard.sys, "platform", "linux"), patch.object(Path, "resolve", return_value=target), \
             patch.object(Path, "stat", inspect):
            return guard.installed_component_version("stable-alias", component, "3.12.10")

    def test_protected_versions_follow_updated_canonical_alias(self):
        self.assertEqual(self.version("/opt/editorlm/runtime/python-3.12.15/bin/python3.12"), "3.12.15")
        self.assertEqual(self.version("/opt/editorlm/runtime/pandoc-3.12.1/bin/pandoc", "pandoc"), "3.12.1")

    def test_every_path_segment_must_be_protected(self):
        target = Path("/opt/editorlm/runtime/python-3.12.15/bin/python3")
        for item in (target, *target.parents):
            for uid, mode in ((1000, 0o755), (0, 0o775), (0, 0o757)):
                with self.subTest(item=str(item), uid=uid, mode=mode):
                    self.assertEqual(self.version(target, unsafe=item, uid=uid, mode=mode), "3.12.10")

    def test_unmanaged_and_malformed_paths_keep_exact_legacy_pin(self):
        for target in ("/tmp/python-3.12.15/bin/python3", "/opt/editorlm/runtime/python-3.12.15/other/python3",
                       "/opt/editorlm/runtime/python-3.12.15/bin/evil", "/opt/editorlm/runtime/python-latest/bin/python3",
                       "/opt/editorlm/runtime/python-3.12.15-extra/bin/python3", "/opt/editorlm/runtime/pandoc-3.12.1/bin/python3"):
            with self.subTest(target=target):
                self.assertEqual(self.version(target), "3.12.10")

    def test_missing_runtime_and_desktop_keep_legacy_pin(self):
        with patch.object(guard.sys, "platform", "linux"), patch.object(Path, "resolve", side_effect=OSError):
            self.assertEqual(guard.installed_component_version("missing", "python", "3.12.10"), "3.12.10")
        for platform in ("win32", "darwin"):
            with patch.object(guard.sys, "platform", platform), patch.object(Path, "resolve", side_effect=AssertionError):
                self.assertEqual(guard.installed_component_version("unused", "python", "3.12.10"), "3.12.10")

    def test_runtime_still_requires_same_executable_and_exact_installed_version(self):
        env = {"EDITORLM_MANAGED_RUNTIME": sys.executable, "EDITORLM_MANAGED_RUNTIME_VERSION": "3.12.10"}
        with patch.dict(os.environ, env), patch.object(guard, "installed_component_version", return_value="3.12.15"):
            with patch.object(guard.sys, "version", "3.12.15 (managed)"):
                guard.verify_managed_runtime(require_configured=True)
            with patch.object(guard.sys, "version", "3.12.16 (wrong)"):
                with self.assertRaisesRegex(RuntimeError, "wrong_runtime"):
                    guard.verify_managed_runtime(require_configured=True)
            with patch.object(guard.sys, "version", "3.12.15 (managed)"), \
                 patch.dict(os.environ, {"EDITORLM_MANAGED_RUNTIME": "different-python"}):
                with self.assertRaisesRegex(RuntimeError, "wrong_runtime"):
                    guard.verify_managed_runtime(require_configured=True)

    def test_pandoc_rejects_version_different_from_protected_installation(self):
        spec = importlib.util.spec_from_file_location("finalize_runtime_test", TOOLS / "finalize-document.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        with patch.object(module, "installed_component_version", return_value="3.12.1"), \
             patch.dict(os.environ, {"EDITORLM_PANDOC": "installed-pandoc"}), \
             patch.object(Path, "is_file", return_value=True), \
             patch.object(module.subprocess, "run") as run:
            run.return_value = SimpleNamespace(returncode=0, stdout="pandoc 3.12.1\n", stderr="")
            self.assertEqual(module.pandoc(), "installed-pandoc")
            run.return_value.stdout = "pandoc 3.10.2\n"
            with self.assertRaisesRegex(RuntimeError, "requires Pandoc 3.12.1"):
                module.pandoc()


if __name__ == "__main__":
    unittest.main()
