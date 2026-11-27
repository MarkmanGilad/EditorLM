import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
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

if __name__=='__main__':unittest.main()
