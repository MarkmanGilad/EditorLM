import hashlib
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch
import unittest
import zipfile

spec=importlib.util.spec_from_file_location('vsix_input',Path(__file__).resolve().parents[1]/'vsix_input.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

class SharedVsixTests(unittest.TestCase):
    def test_exact_bytes_and_version_are_required_and_paths_cannot_escape(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary)
            for label,extra in [('valid',None),('escape','extension/../outside'),('duplicate','extension/package.json')]:
                file=root/(label+'.vsix')
                with zipfile.ZipFile(file,'w') as archive:
                    archive.writestr('extension/package.json',json.dumps(dict(publisher='editorlm',name='editorlm',version='2.7.1')))
                    archive.writestr('extension/out/src/extension.js','verified extension')
                    if extra:archive.writestr(extra,'bad')
                digest=hashlib.sha256(file.read_bytes()).hexdigest()
                if extra:
                    with self.assertRaises(ValueError):m.extract(file,digest,root/label,'2.7.1')
                else:
                    receipt=m.extract(file,digest,root/label,'2.7.1');self.assertEqual(receipt['vsixSha256'],digest)
                    self.assertEqual((root/label/'out/src/extension.js').read_text(),'verified extension')
                    with self.assertRaises(ValueError):m.extract(file,'0'*64,root/'wronghash','2.7.1')
                    with self.assertRaises(ValueError):m.extract(file,digest,root/'wrongversion','2.7.2')
            self.assertFalse((root/'outside').exists())

class DesktopViewerInputTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
        import package_pilot
        cls.pilot = package_pilot
        cls.addClassCleanup(sys.path.pop, 0)

    def test_pins_match_maintained_versions_and_reject_ambiguous_or_stale_inputs(self):
        pilot = self.pilot
        for kind in ("office-viewer", "rtf-editor"):
            name, sha = pilot.viewer_input(kind)
            self.assertRegex(sha, r"^[a-f0-9]{64}$")
            self.assertEqual(pilot.VIEWERS[kind + "/" + name], sha)
            with patch.dict(pilot.VIEWERS, {kind + "/old.vsix": sha}):
                with self.assertRaisesRegex(ValueError, "viewer pin"):
                    pilot.viewer_input(kind)
            with patch.dict(pilot.VIEWERS, {kind + "/old.vsix": sha}, clear=True):
                with self.assertRaisesRegex(ValueError, "viewer pin"):
                    pilot.viewer_input(kind)

    def test_old_archive_and_wrong_hash_do_not_change_the_stock_editor(self):
        pilot = self.pilot
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            folder = root / "assets/office-viewer"
            folder.mkdir(parents=True)
            old = folder / "editorlm-office-0.86.5.vsix"
            old.write_bytes(b"superseded")
            base = root / "extensions/markdown-language-features/dist/extension.js"
            base.parent.mkdir(parents=True)
            base.write_bytes(b"stock")
            with self.assertRaises(FileNotFoundError):
                pilot.add_viewers(root / "extensions", root / "assets")
            current, _ = pilot.viewer_input("office-viewer")
            (folder / current).write_bytes(old.read_bytes())
            with self.assertRaisesRegex(ValueError, "checksum mismatch"):
                pilot.add_viewers(root / "extensions", root / "assets")
            self.assertEqual(base.read_bytes(), b"stock")
            self.assertEqual(old.read_bytes(), b"superseded")


if __name__=='__main__':unittest.main()
