"""Extension update preservation and failure recovery; no project/schema migration."""
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

spec = importlib.util.spec_from_file_location('install_cloud_codex', Path(__file__).with_name('install-cloud-codex-update.py'))
updater = importlib.util.module_from_spec(spec)
spec.loader.exec_module(updater)


class CodexUpdateTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.base = Path(self.temporary.name)
        self.root, self.home = self.base / 'assets', self.base / 'home'
        self.old = 'openai.chatgpt-26.5908.31748'
        (self.root / 'extensions' / self.old).mkdir(parents=True)
        (self.root / 'extensions-manifest.json').write_text(json.dumps([{'id': 'openai.chatgpt', 'version': '26.5908.31748', 'directory': self.old}, {'id': 'anthropic.claude-code', 'version': '2.1.292', 'directory': 'claude'}]))
        (self.root / 'asset-manifest.json').write_text('[]')
        self.registry = self.home / '.local/share/code-server/extensions/extensions.json'
        self.registry.parent.mkdir(parents=True)
        (self.registry.parent / self.old).symlink_to(self.root / 'extensions' / self.old, target_is_directory=True)
        self.other = {'identifier': {'id': 'Anthropic.claude-code'}, 'version': '2.1.292', 'metadata': {'userPreference': 'retain'}}
        self.registry.write_text(json.dumps([{'identifier': {'id': 'openai.chatgpt'}, 'version': '26.5908.31748', 'relativeLocation': self.old, 'location': {'scheme': 'file', 'path': str(self.registry.parent / self.old)}, 'metadata': {'keep': 'unchanged'}}, self.other]))
        for relative, text in {'.codex/auth.json': 'test-only-credentials', '.codex/config.toml': '[mcp_servers.editorlm]\ncommand="unchanged"\nmodel="user-choice"', '.claude/settings.json': '{"keep":true}', 'Documents/project/.codex/config.toml': '[mcp_servers.editorlm]\nargs=["unchanged"]', '.local/share/code-server/User/settings.json': '{"language":"Hebrew"}'}.items():
            path = self.home / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text)
        self.archive = self.base / 'codex.vsix'
        with zipfile.ZipFile(self.archive, 'w') as package:
            package.writestr('extension/package.json', json.dumps({'publisher': 'openai', 'name': 'chatgpt', 'version': '26.1002.51308'}))
            package.writestr('extension/out/extension.js', 'verified fixture')
        self.release = {'version': '26.1002.51308', 'targetPlatform': 'linux-x64', 'prerelease': False, 'sha256': updater.sha(self.archive), 'bytes': self.archive.stat().st_size}

    def tearDown(self):
        self.temporary.cleanup()

    def test_update_preserves_credentials_mcp_preferences_other_agents_and_repeats(self):
        protected = updater.protected(self.home)
        result = updater.install(self.root, self.home, self.archive, self.release, apply_patch=False)
        self.assertTrue(result['protectedStateUnchanged'])
        self.assertEqual(protected, updater.protected(self.home))
        registrations = json.loads(self.registry.read_text())
        self.assertEqual(registrations[1], self.other)
        self.assertEqual(registrations[0]['metadata'], {'keep': 'unchanged'})
        self.assertFalse((self.registry.parent / self.old).is_symlink())
        self.assertTrue((self.root / 'extensions' / self.old).is_dir())
        self.assertFalse(updater.install(self.root, self.home, self.archive, self.release, apply_patch=False)['changed'])

    def test_failed_login_patch_restores_registries_symlink_and_protected_state(self):
        registry, manifest, user = [(self.root / 'extensions-manifest.json').read_bytes(), (self.root / 'asset-manifest.json').read_bytes(), self.registry.read_bytes()]
        protected = updater.protected(self.home)
        with patch.object(updater.subprocess, 'run', side_effect=RuntimeError('patch failed')):
            with self.assertRaisesRegex(RuntimeError, 'patch failed'):
                updater.install(self.root, self.home, self.archive, self.release)
        self.assertEqual((self.root / 'extensions-manifest.json').read_bytes(), registry)
        self.assertEqual((self.root / 'asset-manifest.json').read_bytes(), manifest)
        self.assertEqual(self.registry.read_bytes(), user)
        self.assertTrue((self.registry.parent / self.old).is_symlink())
        self.assertEqual(protected, updater.protected(self.home))
        self.assertFalse((self.root / 'extensions/openai.chatgpt-26.1002.51308').exists())

    def test_corrupt_archive_fails_before_changing_registrations(self):
        before = self.registry.read_bytes()
        self.archive.write_bytes(b'corrupt')
        with self.assertRaises(AssertionError):
            updater.install(self.root, self.home, self.archive, self.release)
        self.assertEqual(self.registry.read_bytes(), before)
        self.assertTrue((self.registry.parent / self.old).is_symlink())


if __name__ == '__main__':
    unittest.main()
