import json
from pathlib import Path
import shutil
import tarfile
import tempfile
import unittest

from skill_service_package import build,check,sources


class SkillPackageTests(unittest.TestCase):
    def setUp(self):
        self.root=Path(__file__).resolve().parents[2]
        self.folder=Path(self.enterContext(tempfile.TemporaryDirectory()))

    def test_source_context_is_reproducible_complete_and_retains_signed_asset_bytes(self):
        first=build(self.root,self.folder/'one.tar.gz')
        second=build(self.root,self.folder/'two.tar.gz')
        self.assertEqual(first['sha256'],second['sha256'])
        self.assertFalse(first['imageBuilt'])
        with tarfile.open(first['file']) as archive:
            names=archive.getnames()
            self.assertIn('managed_usage.py',names)
            self.assertIn('Dockerfile',names)
            self.assertTrue(any(n.startswith('capability-releases/') and n.endswith('.json') for n in names))
            self.assertFalse(any(n.startswith('test_') or '.env' in n or '.pyc' in n for n in names))
            receipt=json.load(archive.extractfile('source-receipt.json'))
            self.assertEqual(set(receipt['files']),set(names)-{'source-receipt.json'})
        self.assertEqual(check(self.root,first['file']),first)
        with self.assertRaises(FileExistsError):build(self.root,first['file'])

    def test_omitted_managed_usage_or_unreviewed_docker_copy_prevents_delivery(self):
        source=self.folder/'gateway/skill-service';source.parent.mkdir()
        shutil.copytree(self.root/'gateway/skill-service',source,ignore=shutil.ignore_patterns('__pycache__','test_*','.env'))
        usage=source/'managed_usage.py';data=usage.read_bytes();usage.unlink()
        with self.assertRaisesRegex(ValueError,'source_missing'):sources(self.folder)
        usage.write_bytes(data)
        with (source/'Dockerfile').open('a') as out:out.write('\nCOPY operator.env ./\n')
        with self.assertRaisesRegex(ValueError,'docker_sources'):sources(self.folder)


if __name__=='__main__':unittest.main()
