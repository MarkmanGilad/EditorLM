from pathlib import Path
import shutil
import tempfile
import unittest

from ocr_service_package import FILES, build, check, sources


class PackageTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(__file__).resolve().parents[2]
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))

    def test_exact_reproducible_source_and_runtime_contract_without_secrets(self):
        first = self.folder/'ocr.tar.gz'
        result = build(self.root,first)
        self.assertEqual(result,check(self.root,first))
        self.assertEqual(result['sha256'],build(self.root,self.folder/'second.tar.gz')['sha256'])
        self.assertEqual(set(sources(self.root)),set(FILES)|{'source-receipt.json'})
        with self.assertRaises(FileExistsError): build(self.root,first)

    def test_missing_dependency_and_post_package_source_change_prevent_delivery(self):
        folder = self.folder/'repo/gateway/ocr-service'; folder.mkdir(parents=True)
        for name in FILES: shutil.copyfile(self.root/'gateway/ocr-service'/name,folder/name)
        repo = self.folder/'repo'; output = self.folder/'original.tar.gz'
        build(repo,output)
        runtime = folder/'runtime.py'; runtime.write_bytes(runtime.read_bytes()+b'\nimport missing_runtime_dependency\n')
        with self.assertRaisesRegex(ValueError,'dependency_missing'): check(repo,output)
        runtime.write_text('"""changed runtime"""')
        with self.assertRaisesRegex(ValueError,'source_mismatch'): check(repo,output)


if __name__=='__main__': unittest.main()
