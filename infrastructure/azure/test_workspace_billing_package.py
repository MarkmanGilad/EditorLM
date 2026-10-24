"""Build/import an isolated synthetic package, without installing or deploying."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest

from workspace_billing_package import build, sources


class PackageTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.source = Path(__file__).parent
        self.overlay = self.folder / 'overlay.tar.gz'; self.overlay.write_bytes(b'synthetic overlay')
        self.output = self.folder / 'controller.tar.gz'

    def test_package_is_reproducible_complete_and_imports_without_repository(self):
        first = build(self.source, self.overlay, self.output)
        second = build(self.source, self.overlay, self.folder / 'second.tar.gz')
        self.assertEqual(first['sha256'], second['sha256'])
        extracted = self.folder / 'package'; extracted.mkdir()
        with tarfile.open(self.output) as archive:
            names = archive.getnames(); self.assertEqual(len(names), len(set(names)))
            for member in archive:
                self.assertTrue(member.isfile()); self.assertEqual(member.mode, 0o644)
                path = extracted / member.name
                self.assertTrue(path.resolve().is_relative_to(extracted.resolve()))
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(archive.extractfile(member).read())
        receipt = json.loads((extracted / 'source-receipt.json').read_bytes())
        self.assertEqual(receipt['target'], 'dedicated-test')
        self.assertEqual(set(names), set(receipt['files']) | {'source-receipt.json'})
        for name, evidence in receipt['files'].items():
            data = (extracted / name).read_bytes()
            self.assertEqual(evidence, {'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data)})
            self.assertFalse(name.startswith('test_'))
        self.assertNotIn('controller.json', names); self.assertNotIn('credentials.json', names)
        self.assertNotIn('install-workspace-control.py', names)
        from cloud_release_contract import ACTIVITY_HELPERS
        self.assertTrue(set().union(*ACTIVITY_HELPERS.values()) <= set(names))
        reader = (extracted / 'cloud-funding-admission.cjs').read_bytes()
        self.assertEqual(reader, (self.source.parent.parent / 'src/gateway/cloudFundingReader.js').read_bytes().replace(b'\r\n', b'\n'))
        self.assertNotIn(b"require('../../src/", reader)
        self.assertIn('workspace_warm_pool_binding.py',names)
        self.assertIn('workspace_warm_pool_assignment.py',names)
        self.assertIn('workspace_warm_pool_admission.py',names)
        self.assertIn('workspace_warm_pool_handoff.py',names)
        self.assertIn('workspace_warm_pool_guest_assignment.py',names)
        for helper in ('install-cloud-idle-browser.cjs','cloud-idle-activity.cjs','cloud-folder-picker.cjs',
                       'cloud-documents-trust.cjs','cloud-project-titlebar.cjs','cloud-source-hover.cjs','cloud-source-spinner.cjs'):
            self.assertIn(helper,names)
        self.assertIn('workspace_closure_inspect.py',names)
        self.assertIn('workspace_installer_delivery.py',names)
        self.assertIn('workspace_billing_cleanup.py',names)
        self.assertIn('workspace_billing_archive_runner.py',names)
        self.assertIn('workspace_resource_steps.py',names)
        self.assertIn('workspace_coder_inventory.py',names)
        self.assertIn('workspace_billing_storage.py',names)
        self.assertIn('workspace_billing_storage_control.py',names)
        self.assertIn('workspace_disk_usage.py',names)
        self.assertIn('workspace_resource_cost_delivery.py',names)
        self.assertIn('workspace_resource_cost_observer.py',names)
        self.assertIn('workspace_storage_status.py',names)
        self.assertIn('workspace_disk_observation.py',names)
        self.assertIn('workspace_filesystem_growth.py',names)
        self.assertIn('workspace_filesystem_growth_control.py',names)
        self.assertIn('workspace_disk_growth.py',names)
        self.assertIn('workspace_compute_change.py',names)
        self.assertIn('workspace_compute_change_control.py',names)
        environment = dict(os.environ); environment.pop('PYTHONPATH', None)
        result = subprocess.run([sys.executable, '-B', '-c',
            'import workspace_billing_service, workspace_billing_install, workspace_billing_activation_guest, workspace_closure_inspect, workspace_billing_archive_runner; '
            'from workspace_lifecycle import install_guard_script; '
            'assert "idle-agent-status.cjs" in install_guard_script(control_origin="https://test-cloud.editorlm.com", credit=True)'],
            cwd=extracted, env=environment, capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_existing_output_is_preserved(self):
        self.output.write_bytes(b'preserve existing candidate')
        with self.assertRaises(FileExistsError): build(self.source, self.overlay, self.output)
        self.assertEqual(self.output.read_bytes(), b'preserve existing candidate')

    def test_missing_dynamic_or_imported_helper_prevents_output(self):
        copied = self.folder / 'source'; copied.mkdir()
        for name, data in sources(self.source).items():
            if '/' not in name: (copied / name).write_bytes(data)
        shutil.copyfile(self.source / 'install-workspace-overlay.sh', copied / 'install-workspace-overlay.sh')
        for name in ('idle-agent-status.cjs', 'workspace_billing_identity.py', 'install-cloud-idle-browser.cjs'):
            path = copied / name; data = path.read_bytes(); path.unlink()
            try:
                with self.assertRaises(ValueError): build(copied, self.overlay, self.output)
                self.assertFalse(self.output.exists())
            finally: path.write_bytes(data)


if __name__ == '__main__': unittest.main()
