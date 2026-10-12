"""Exercise the exact standalone worker archive and native preparation bounds."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import cloud_release_scheduler
from workspace_update_package import build


class PreparationPackageTests(unittest.TestCase):
    def test_archive_is_reproducible_complete_and_has_no_credentials(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            first = build(Path(__file__).parent, root/'first.tar.gz')
            second = build(Path(__file__).parent, root/'second.tar.gz')
            self.assertEqual(first['sha256'], second['sha256'])
            unpacked = root/'unpacked'; unpacked.mkdir()
            with tarfile.open(first['file']) as archive:
                names = archive.getnames()
                self.assertNotIn('config.json', names)
                self.assertNotIn('release-maintenance.json', names)
                receipt = json.load(archive.extractfile('source-receipt.json'))
                self.assertEqual(receipt['target'], 'dedicated-test')
                self.assertEqual(receipt['purpose'], 'signed-release-preparation')
                self.assertEqual(set(names), set(receipt['files']) | {'source-receipt.json'})
                for item in archive.getmembers():
                    self.assertTrue(item.isfile())
                    self.assertFalse(Path(item.name).is_absolute())
                    self.assertNotIn('..', Path(item.name).parts)
                    data = archive.extractfile(item).read()
                    if item.name != 'source-receipt.json':
                        self.assertEqual(receipt['files'][item.name], {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()})
                    p = unpacked/item.name; p.parent.mkdir(parents=True, exist_ok=True); p.write_bytes(data)
            # Only this extracted directory is supplied to the isolated interpreter.
            result = subprocess.run(
                [sys.executable, '-I', '-B', '-c',
                 'import sys;sys.path.insert(0,sys.argv[1]);import cloud_release_scheduler,cloud_release_guest,cloud_release_installer', str(unpacked)],
                capture_output=True, text=True, cwd=root, timeout=30)
            self.assertEqual(result.returncode, 0, result.stderr)
            service = (unpacked/'units/editorlm-release-prepare.service').read_text()
            self.assertIn('ConditionPathExists=/etc/editorlm-release-maintenance/config.json', service)
            self.assertIn('ExecStart=/usr/bin/python3 -B /opt/editorlm-release-preparation/current/cloud_release_scheduler.py', service)
            self.assertIn('ReadWritePaths=/var/lib/editorlm-release-maintenance /opt/editorlm/.release-cache', service)
            self.assertNotIn('ReadWritePaths=/srv/editorlm', service)
            timer = (unpacked/'units/editorlm-release-prepare.timer').read_text()
            self.assertIn('WakeSystem=false', timer)
            self.assertIn('Persistent=false', timer)

    def test_main_uses_dedicated_private_configuration_without_changing_product_directory(self):
        with patch.object(cloud_release_scheduler, 'tick', return_value={'status': 'current'}) as tick, patch('builtins.print'):
            cloud_release_scheduler.main()
        self.assertEqual(tick.call_args.args, ('/etc/editorlm-release-maintenance/config.json',))
        self.assertEqual(tick.call_args.kwargs['software_root'], '/opt/editorlm')
        self.assertEqual(tick.call_args.kwargs['release_state'], '/srv/editorlm/.editorlm-system/releases')

    def test_existing_output_is_never_replaced(self):
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary)/'worker.tar.gz'; output.write_bytes(b'existing')
            with self.assertRaises(FileExistsError):build(Path(__file__).parent, output)
            self.assertEqual(output.read_bytes(), b'existing')


if __name__ == '__main__':unittest.main()
