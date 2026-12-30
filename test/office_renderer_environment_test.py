"""Renderer resource identity and bounded Linux package links."""
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'resources/project-shell/tools'))
import office_renderer as renderer

class EnvironmentTests(unittest.TestCase):
    def test_rendering_does_not_add_python_cache_files_to_the_signed_application(self):
        # LibreOffice embeds a second interpreter, which does not receive the
        # caller's -B switch. Verify its real subprocess environment.
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, {"PYTHONPYCACHEPREFIX": temp}):
            os.environ.pop("PYTHONDONTWRITEBYTECODE", None)
            result = renderer.run_office(sys.executable, [
                "-c", "import sys, fractions; print(int(sys.dont_write_bytecode))"], 15, self.fail)
            self.assertEqual(result.stdout.strip(), "1")
            self.assertEqual(list(Path(temp).iterdir()), [])
            self.assertNotIn("PYTHONDONTWRITEBYTECODE", os.environ)

    def test_inventory_keeps_the_full_identity_of_each_regular_file(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve() / 'office'
            exe, resource = root / 'program/soffice', root / 'share/עברית/נתונים.xhp'
            rows = []
            for item in (exe, resource):
                item.parent.mkdir(parents=True)
                item.write_bytes(b'fixture')
                info = item.stat()
                rows.append((item.relative_to(root).as_posix(), info.st_size, str(info.st_mtime_ns),
                             str(info.st_ctime_ns), str(info.st_ino)))
            expected = b''.join(json.dumps(row, ensure_ascii=False, separators=(',', ':')).encode('utf8') + b'\n'
                                for row in sorted(rows))
            inventory = renderer.document_renderer_environment(exe)
            self.assertEqual(inventory['sha256'], hashlib.sha256(expected).hexdigest())
            self.assertEqual(inventory['fileCount'], 2)
            self.assertEqual(inventory['sizeBytes'], 14)

    def test_plain_installation_identity_changes_with_resources(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp) / 'office'; (root / 'program').mkdir(parents=True)
            exe = root / 'program/soffice'; exe.write_bytes(b'fixture')
            resource = root / 'settings'; resource.write_bytes(b'first')
            before = renderer.document_renderer_environment(exe)
            self.assertEqual(before['fileCount'], 2)
            resource.write_bytes(b'changed resource')
            self.assertNotEqual(before['sha256'], renderer.document_renderer_environment(exe)['sha256'])

    @unittest.skipUnless(sys.platform == 'linux', 'Linux package directory links')
    def test_allowed_link_is_fingerprinted_and_cycles_are_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp) / 'office'; (root / 'program').mkdir(parents=True)
            exe = root / 'program/soffice'; exe.write_bytes(b'fixture')
            shared = Path(temp) / 'shared'; shared.mkdir(); data = shared / 'settings'; data.write_bytes(b'first')
            (root / 'share').symlink_to(shared, target_is_directory=True)
            with patch.object(renderer, 'LINUX_OFFICE_ROOT', root), patch.object(renderer, 'LINUX_OFFICE_RESOURCE_ROOTS', (root, shared)), patch.object(renderer, 'root_protected_path', return_value=True):
                before = renderer.document_renderer_environment(exe)
                self.assertEqual(before['fileCount'], 2)
                data.write_bytes(b'changed linked resource')
                self.assertNotEqual(before['sha256'], renderer.document_renderer_environment(exe)['sha256'])
                (shared / 'loop').symlink_to(root, target_is_directory=True)
                with self.assertRaisesRegex(ValueError, 'directory_cycle'):
                    renderer.document_renderer_environment(exe)

    @unittest.skipUnless(sys.platform == 'linux', 'Linux package directory links')
    def test_outside_target_and_unprotected_directory_are_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp) / 'office'; (root / 'program').mkdir(parents=True)
            exe = root / 'program/soffice'; exe.write_bytes(b'fixture')
            shared = Path(temp) / 'shared'; shared.mkdir(); (shared / 'settings').write_bytes(b'data')
            (root / 'share').symlink_to(shared, target_is_directory=True)
            with patch.object(renderer, 'LINUX_OFFICE_ROOT', root), patch.object(renderer, 'LINUX_OFFICE_RESOURCE_ROOTS', (root,)):
                with self.assertRaisesRegex(ValueError, 'directory_link'):
                    renderer.document_renderer_environment(exe)
            with patch.object(renderer, 'LINUX_OFFICE_ROOT', root), patch.object(renderer, 'LINUX_OFFICE_RESOURCE_ROOTS', (root, shared)), patch.object(renderer, 'root_protected_path', return_value=False):
                with self.assertRaisesRegex(ValueError, 'directory_link'):
                    renderer.document_renderer_environment(exe)

    @unittest.skipUnless(sys.platform == 'linux', 'POSIX ownership and mode checks')
    def test_protection_rejects_writable_parent_even_for_root(self):
        with tempfile.TemporaryDirectory() as temp:
            parent = Path(temp); child = parent / 'resource'; child.write_bytes(b'data')
            parent.chmod(0o777)
            self.assertFalse(renderer.root_protected_path(child))
            parent.chmod(0o700)

if __name__ == '__main__': unittest.main()
