import json
from pathlib import Path
import shutil
import tarfile
import tempfile
import unittest

from embedding_gateway_package import build, check, sources, FUNCTION


class EmbeddingPackageTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(__file__).resolve().parents[2]
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))

    def test_offline_function_archive_is_exact_and_excludes_operator_and_test_files(self):
        first = build(self.root, self.folder / 'first.tar.gz')
        second = build(self.root, self.folder / 'second.tar.gz')
        self.assertEqual(first['sha256'], second['sha256'])
        self.assertEqual(check(self.root, first['file']), first)
        with tarfile.open(first['file']) as archive:
            names = archive.getnames()
            self.assertIn(FUNCTION + 'incidentMail.ts', names)
            self.assertIn(FUNCTION + 'generated/tokenizer.js', names)
            self.assertFalse(any('_test.' in n or '.env' in n or '.temp/' in n for n in names))
            receipt = json.load(archive.extractfile('source-receipt.json'))
            self.assertEqual(receipt['projectRef'], 'yjpsfrrhmjhaxqwjakgr')
            self.assertFalse(receipt['deployed'])
        with self.assertRaises(FileExistsError):
            build(self.root, first['file'])

    def test_missing_local_import_stale_contract_or_modified_archive_is_rejected(self):
        for name in sources(self.root):
            if name == 'source-receipt.json':
                continue
            target = self.folder / 'gateway' / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(self.root / 'gateway' / name, target)
        contract = self.folder / 'src/gateway/embeddingInput.ts'
        contract.parent.mkdir(parents=True)
        shutil.copyfile(self.root / 'src/gateway/embeddingInput.ts', contract)
        path = self.folder / 'gateway' / FUNCTION / 'handler.ts'
        original = path.read_bytes()
        path.write_bytes(original + b'\nimport { missing } from "./missing.ts";\n')
        with self.assertRaisesRegex(ValueError, 'dependency_missing'):
            sources(self.folder)
        path.write_bytes(original)
        package = self.folder / 'valid.tar.gz'
        build(self.folder, package)
        path.write_bytes(original + b'\n// changed after packaging\n')
        with self.assertRaisesRegex(ValueError, 'source_mismatch'):
            check(self.folder, package)
        contract.write_bytes(contract.read_bytes() + b'\n// new contract\n')
        with self.assertRaisesRegex(ValueError, 'contract_stale'):
            sources(self.folder)


if __name__ == '__main__':
    unittest.main()
