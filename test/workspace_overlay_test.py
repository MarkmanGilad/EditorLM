"""Exercise the actual bootstrap archive; no cloud or provider calls."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
import importlib.util

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT/'package.json').read_text(encoding='utf-8'))['version']
CORE = 'extensions/editorlm.editorlm-'+VERSION+'/'


class WorkspaceOverlayTest(unittest.TestCase):
    def test_local_runtime_removal_requires_azure_and_preserves_other_runtimes(self):
        spec = importlib.util.spec_from_file_location('retire', ROOT/'infrastructure/azure/retire-local-ocr.py')
        module = importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            ocr = root/'runtime/ocr/tesseract-5.5.3';ocr.mkdir(parents=True)
            (ocr/'engine').write_text('old engine')
            other = root/'runtime/python-3.12.10';other.mkdir();(other/'python').write_text('keep')
            (root/'asset-manifest.json').write_text(json.dumps([{'path':'runtime/ocr/tesseract-5.5.3/engine'}, {'path':'runtime/python-3.12.10/python'}]))
            with self.assertRaises(ValueError):module.retire(root)
            self.assertTrue((ocr/'engine').exists())
            for name in ['out/src/gateway/ocrGatewayClient.js','out/src/sources/azureOcrWork.js','resources/project-shell/tools/azure_ocr.py','resources/project-shell/tools/ocr_review_evidence.py','out/src/extension.js']:
                p=root/CORE/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_text('configureAzureOcr')
            (root/CORE/'package.json').write_text(json.dumps({'publisher':'editorlm','name':'editorlm','version':VERSION}))
            registry = root/'extensions-manifest.json'
            registry.write_text(json.dumps([{'id':'editorlm.editorlm','version':VERSION,'directory':Path(CORE).name}]))
            self.assertTrue(module.retire(root)['removed'])
            self.assertEqual((other/'python').read_text(),'keep')
            self.assertEqual(json.loads((root/'asset-manifest.json').read_bytes()),[{'path':'runtime/python-3.12.10/python'}])
            self.assertEqual(module.retire(root)['reason'],'not_installed')

    def test_actual_versioned_overlay_extraction_and_retirement_do_not_use_legacy_core(self):
        spec = importlib.util.spec_from_file_location('retire', ROOT/'infrastructure/azure/retire-local-ocr.py')
        module = importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        with tempfile.TemporaryDirectory() as directory:
            folder=Path(directory).resolve();archive=folder/'overlay.tar.gz';root=folder/'software';root.mkdir()
            subprocess.run([sys.executable,str(ROOT/'infrastructure/azure/build-workspace-overlay.py'),
                            '--output',str(archive)],check=True,capture_output=True)
            (root/'asset-manifest.json').write_text('[]')
            (root/'extensions-manifest.json').write_text(json.dumps([
                {'id':'editorlm.editorlm','version':'2.6.48','directory':'editorlm.editorlm-2.6.48'}]))
            old=root/'runtime/ocr/tesseract-5.5.3';old.mkdir(parents=True);(old/'engine').write_text('old isolated engine')
            keep=root/'runtime/python-3.12.10';keep.mkdir();(keep/'keep').write_text('preserve')
            installer=(ROOT/'infrastructure/azure/install-workspace-overlay.sh').read_text(encoding='utf-8')
            code=installer.split("python3 - \"$ARCHIVE\" <<'PY'\n",1)[1].split('\nPY',1)[0]
            code=code.replace("root = pathlib.Path('/opt/editorlm')",'root = pathlib.Path('+repr(str(root))+')')
            subprocess.run([sys.executable,'-c',code,str(archive)],check=True,capture_output=True)
            self.assertTrue((root/CORE/'resources/project-shell/tools/azure_ocr.py').is_file())
            self.assertTrue(module.retire(root,overlay=True)['removed'])
            self.assertEqual((keep/'keep').read_text(),'preserve')
            self.assertEqual(json.loads((root/'extensions-manifest.json').read_bytes())[0]['version'],'2.6.48')

    def test_invalid_selected_core_cannot_remove_runtime(self):
        spec = importlib.util.spec_from_file_location('retire', ROOT/'infrastructure/azure/retire-local-ocr.py')
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory).resolve();ocr=root/'runtime/ocr/tesseract-5.5.3';ocr.mkdir(parents=True)
            (ocr/'engine').write_text('preserve')
            registry=root/'extensions-manifest.json'
            for name in ('../outside','editorlm.editorlm-2.6.51/child','editorlm.editorlm-2.6.51-unknown'):
                registry.write_text(json.dumps([{'id':'editorlm.editorlm','version':VERSION,'directory':name}]))
                with self.subTest(name=name),self.assertRaises(ValueError):module.retire(root)
                self.assertEqual((ocr/'engine').read_text(),'preserve')
            (root/'overlay-manifest.json').write_text(json.dumps([
                {'path':'extensions/editorlm.editorlm-2.6.51/package.json'},
                {'path':'extensions/editorlm.editorlm-2.6.52/package.json'}]))
            with self.assertRaises(ValueError):module.retire(root,overlay=True)
            self.assertEqual((ocr/'engine').read_text(),'preserve')

    def test_fresh_workspace_contains_complete_current_processing_runtime(self):
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory)/'overlay.tar.gz'
            subprocess.run([sys.executable, str(ROOT/'infrastructure/azure/build-workspace-overlay.py'),
                            '--output', str(archive)], check=True, capture_output=True)
            with tarfile.open(archive) as package:
                files = {member.name: package.extractfile(member).read() for member in package.getmembers()}
            manifest = json.loads(files.pop('overlay-manifest.json'))
            self.assertEqual(set(files), {entry['path'] for entry in manifest})
            for entry in manifest:
                self.assertEqual(entry['sha256'], hashlib.sha256(files[entry['path']]).hexdigest())
            for tool in (ROOT/'resources/project-shell/tools').glob('*.py'):
                self.assertEqual(tool.read_bytes(), files[CORE+'resources/project-shell/tools/'+tool.name])
            for module in ['extension', 'gateway/ocrGatewayClient', 'sources/azureOcrWork',
                           'sources/sourceProcessingQueue', 'sources/sourceReadinessFeedback',
                           'ui/sourceReadinessFeedback', 'tools/managedToolService']:
                self.assertEqual((ROOT/'out/src'/(module+'.js')).read_bytes(), files[CORE+'out/src/'+module+'.js'])
            self.assertIn('provision/cloud-source-spinner.cjs', files)
            self.assertIn('provision/cloud-idle-activity.cjs', files)
            self.assertIn('provision/install-cloud-idle-browser.cjs', files)


if __name__ == '__main__':
    unittest.main()
