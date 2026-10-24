"""Real compiled overlay: deterministic artifacts, current version, no overwrite."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest


class WorkspaceOverlayPackageTests(unittest.TestCase):
    def test_compiled_overlay_matches_manifest_version_and_is_reproducible(self):
        root = Path(__file__).resolve().parents[2]
        with tempfile.TemporaryDirectory(prefix='editorlm-overlay-package-') as temporary:
            folder = Path(temporary)
            self.assertEqual(folder.resolve().parent, Path(tempfile.gettempdir()).resolve())
            outputs = [folder / name for name in ('first.tar.gz', 'second.tar.gz')]
            for output in outputs:
                result = subprocess.run([sys.executable, str(root / 'infrastructure/azure/build-workspace-overlay.py'),
                    '--output', str(output)], cwd=root, capture_output=True, text=True, timeout=30)
                self.assertEqual(result.returncode, 0, result.stderr)
                receipt = json.loads(result.stdout)
                self.assertEqual(receipt['sha256'], hashlib.sha256(output.read_bytes()).hexdigest())
                self.assertEqual(json.loads(output.with_suffix('.receipt.json').read_text()), receipt)
            self.assertEqual(outputs[0].read_bytes(), outputs[1].read_bytes())
            before = outputs[0].read_bytes()
            retry = subprocess.run([sys.executable, str(root / 'infrastructure/azure/build-workspace-overlay.py'),
                '--output', str(outputs[0])], cwd=root, capture_output=True, text=True, timeout=30)
            self.assertNotEqual(retry.returncode, 0)
            self.assertEqual(outputs[0].read_bytes(), before)
            version = json.loads((root / 'package.json').read_text(encoding='utf-8'))['version']
            with tarfile.open(outputs[0], 'r:gz') as archive:
                members = archive.getmembers()
                self.assertFalse(any('/out/src/impairmentSchedule/' in item.name for item in members))
                self.assertTrue({'provision/' + name for name in ('cloud_release_activity.py',
                    'cloud-codex-activity.cjs', 'cloud-claude-activity.cjs', 'cloud-claude-funding.cjs',
                    'cloud-funding-admission.cjs')} <= {item.name for item in members})
                reader = archive.extractfile('provision/cloud-funding-admission.cjs').read()
                self.assertEqual(reader, (root / 'src/gateway/cloudFundingReader.js').read_bytes().replace(b'\r\n', b'\n'))
                self.assertNotIn(b"require('../../src/", reader)
                self.assertEqual(len({item.name for item in members}), len(members))
                self.assertTrue({'provision/'+name for name in ('cloud_release_retention.py','cloud_release_references.py','cloud_release_cleanup.py','workspace_billing_cleanup.py')} <= {item.name for item in members})
                # Import the actual packaged persistent monitor in isolation;
                # checking file names alone missed a controller dependency.
                provision=folder/'provision';provision.mkdir()
                for item in members:
                    if item.name.startswith('provision/') and item.name.endswith('.py'):
                        (provision/Path(item.name).name).write_bytes(archive.extractfile(item).read())
                probe=subprocess.run([sys.executable,'-I','-B','-c',
                    'import sys;sys.path.insert(0,'+repr(str(provision))+');import workspace_trial_history_service'],
                    cwd=folder,capture_output=True,text=True,timeout=20)
                self.assertEqual(probe.returncode,0,probe.stderr)
                manifest = json.load(archive.extractfile('overlay-manifest.json'))
                self.assertEqual({v['path'] for v in manifest}, {v.name for v in members} - {'overlay-manifest.json'})
                self.assertTrue(any(v['path'].startswith('extensions/editorlm.editorlm-' + version + '/out/src/') for v in manifest))
                for entry in manifest:
                    content = archive.extractfile(entry['path']).read()
                    self.assertEqual(len(content), entry['bytes'])
                    self.assertEqual(hashlib.sha256(content).hexdigest(), entry['sha256'])


if __name__ == '__main__': unittest.main()
