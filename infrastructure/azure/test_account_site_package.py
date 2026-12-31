"""Offline source closure and real packaged public routes; no credentials."""
import io
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest

from account_site_package import ASSETS, build, check, sources


class AccountSitePackageTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(__file__).resolve().parents[2]
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory(prefix='editorlm-account-package-')))
        self.assertEqual(self.folder.resolve().parent, Path(tempfile.gettempdir()).resolve())

    def test_reproducible_closure_and_public_assets_without_repository(self):
        output = self.folder / 'site.tar.gz'; result = build(self.root, output)
        self.assertEqual(result, check(self.root, output))
        self.assertEqual(result['sha256'], build(self.root, self.folder / 'again.tar.gz')['sha256'])
        with self.assertRaises(FileExistsError): build(self.root, output)
        files = sources(self.root)
        self.assertIn('site/legal_hold_admin_routes.py', files)
        self.assertIn('site/resource_cost_routes.py', files)
        self.assertIn('site/resource_cost_periods.py', files)
        self.assertIn('site/resource_observations.py', files)
        self.assertFalse(any('/test_' in name or name.endswith('.env') or 'Candidate' in name for name in files))
        for name in ASSETS: self.assertIn('site/' + name, files)
        for name, content in files.items():
            path = self.folder / 'extracted' / name; path.parent.mkdir(parents=True, exist_ok=True); path.write_bytes(content)
        environment = {k: v for k, v in os.environ.items() if not k.startswith(('EDITORLM_', 'SUPABASE_', 'PADDLE_', 'PYTHON'))}
        script = '''
from fastapi import FastAPI
from fastapi.testclient import TestClient
import web_app, legal_hold_admin_routes
import desktop_component_policy
from pathlib import Path
assert desktop_component_policy.trust_file() == Path.cwd() / "capability-trust.json"
assert desktop_component_policy.trust_file().is_file()
from landing_routes import register_landing_routes
from legal_routes import LEGAL_FILES, register_legal_routes
app=FastAPI(); register_landing_routes(app,'https://isolated.invalid'); register_legal_routes(app)
with TestClient(app) as client:
    assert client.get('/').status_code==200
    for path in ('landing.css','app-screenshot.webp','app-screenshot-small.webp'):
        assert client.get('/assets/'+path).status_code==200
    for name in LEGAL_FILES: assert client.get('/legal/'+name).status_code==200
    assert client.get('/legal/unapproved-candidate').status_code==404
try: import main
except RuntimeError as error: assert str(error)=='account_service_configuration_invalid'
else: raise AssertionError('missing deployment configuration must not start the site')
'''
        result = subprocess.run([sys.executable, '-B', '-c', script], cwd=self.folder / 'extracted/site',
                                env=environment, capture_output=True, text=True, timeout=25)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, '')

    def test_unlisted_private_files_and_changed_or_duplicate_members_are_rejected(self):
        files = sources(self.root)
        for variant in ('extra', 'changed', 'duplicate', 'missing'):
            output = self.folder / (variant + '.tar.gz')
            entries = list(files.items())
            if variant == 'extra': entries.append(('site/private.env', b'synthetic-secret'))
            elif variant == 'changed': entries[0] = (entries[0][0], b'changed')
            elif variant == 'duplicate': entries.append(entries[0])
            else: entries.pop()
            with tarfile.open(output, 'w:gz') as archive:
                for name, data in entries:
                    item = tarfile.TarInfo(name); item.mode = 0o644; item.size = len(data)
                    archive.addfile(item, io.BytesIO(data))
            with self.assertRaises(ValueError): check(self.root, output)

    def test_only_declared_sources_enter_and_missing_runtime_dependency_fails(self):
        files = sources(self.root)
        copy = self.folder / 'copy'
        service = copy / 'gateway/account-service'
        for name, data in files.items():
            if name == 'site/capability-trust.json': target = copy / 'resources' / 'capability-trust.json'
            elif name.startswith('site/'): target = service / name.removeprefix('site/')
            elif name == 'requirements.txt': target = service / name
            elif name.startswith('deployment/'): target = copy / 'infrastructure/azure/accounts' / name.removeprefix('deployment/')
            else: continue
            target.parent.mkdir(parents=True, exist_ok=True); target.write_bytes(data)
        (service / 'private.env').write_text('synthetic-private-key')
        (service / 'legal/unapproved-candidate.html').write_text('not approved')
        self.assertEqual(sources(copy), files)
        trust = copy / 'resources' / 'capability-trust.json'
        keys = trust.read_bytes()
        self.assertEqual(keys, files['site/capability-trust.json'])
        trust.unlink()
        with self.assertRaises(ValueError):
            sources(copy)
        trust.write_bytes(keys)
        (service / 'legal_hold_admin_routes.py').unlink()
        with self.assertRaisesRegex(ValueError, 'dependency_missing:legal_hold_admin_routes'):
            sources(copy)


if __name__ == '__main__': unittest.main()
