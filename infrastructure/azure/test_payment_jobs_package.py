"""Source closure, reproducible handoff and Linux unit validation; no deployment."""
import io
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest

from payment_jobs_package import ASSETS, ENTRYPOINTS, build, check, sources


class PaymentPackageTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(__file__).resolve().parents[2]
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.output = self.folder / 'jobs.tar.gz'

    def test_archive_reproducible_complete_and_entrypoints_import_without_repository(self):
        result = build(self.root, self.output)
        self.assertEqual(result['sha256'], build(self.root, self.folder / 'second.tar.gz')['sha256'])
        self.assertEqual(check(self.root, self.output), result)
        files = sources(self.root)
        for name, data in files.items():
            target = self.folder / 'extracted' / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        self.assertFalse(any('test_' in name or name.endswith('.env') or name.endswith('/app.py') for name in files))
        for role, entry in ENTRYPOINTS.items():
            env = {key: value for key, value in os.environ.items() if not key.startswith(('EDITORLM_', 'SUPABASE_', 'PADDLE_', 'PYTHON'))}
            env.pop('CREDENTIALS_DIRECTORY', None)
            proc = subprocess.run([sys.executable, '-B', '-c', 'import ' + entry[:-3]],
                cwd=self.folder / 'extracted' / role, env=env, capture_output=True, text=True, timeout=20)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertEqual(proc.stdout, '')
        # Changing/missing a dependency, a unit or the reviewed source invalidates
        # the artifact; an unlisted private file cannot enter the handoff.
        copy = self.folder / 'repo'
        for name in files:
            if name.split('/', 1)[0] in ENTRYPOINTS:
                source = Path('gateway/account-service') / name.split('/', 1)[1]
            elif name.startswith('systemd/'):
                source = Path('infrastructure/azure/payments') / name.split('/', 1)[1]
            elif name.startswith('configuration/'):
                source = Path('infrastructure/azure/payments') / name.split('/', 1)[1]
            elif name == 'requirements.txt':
                source = Path('gateway/account-service/requirements.txt')
            elif name == 'DELIVERY_HE.md':
                source = Path('Docs/Billing/14_Payment_Jobs_Delivery_HE.md')
            elif name == 'OPERATIONS.md':
                source = Path('Docs/Billing/13_Operations_and_Retention.md')
            else:
                continue
            path = copy / source; path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(self.root / source, path)
        (copy / 'gateway/account-service/private.env').write_text('synthetic-private')
        self.assertEqual(sources(copy), files)
        required = copy / 'gateway/account-service/payment_job_config.py'
        required.write_text(required.read_text(encoding='utf-8') + '\n# changed\n', encoding='utf-8')
        with self.assertRaises(ValueError):
            check(copy, self.output)
        required.unlink()
        with self.assertRaises(ValueError):
            sources(copy)

    def test_refuses_overwrite_and_added_or_linked_archive_members(self):
        self.output.write_bytes(b'preserve-existing')
        with self.assertRaises(FileExistsError):
            build(self.root, self.output)
        self.assertEqual(self.output.read_bytes(), b'preserve-existing')
        for linked in (False, True):
            bad = self.folder / ('linked.tar.gz' if linked else 'extra.tar.gz')
            with tarfile.open(bad, 'w:gz') as stream:
                item = tarfile.TarInfo('../unexpected')
                if linked:
                    item.type, item.linkname = tarfile.SYMTYPE, '/etc/passwd'
                    stream.addfile(item)
                else:
                    item.size = 1
                    stream.addfile(item, io.BytesIO(b'x'))
            with self.assertRaises(ValueError):
                check(self.root, bad)

    @unittest.skipUnless(sys.platform == 'linux' and shutil.which('systemd-analyze'), 'native systemd verification requires Linux')
    def test_systemd_native_parse_with_test_paths_without_starting_services(self):
        folder = self.folder / 'units'; folder.mkdir()
        for name in ASSETS:
            content = (self.root / 'infrastructure/azure/payments' / name).read_text(encoding='utf-8')
            content = content.replace('/opt/editorlm-payments/venv/bin/python', sys.executable)
            content = content.replace('/opt/editorlm-payments/current', str(self.folder))
            (folder / name).write_text(content, encoding='utf-8')
        proc = subprocess.run(['systemd-analyze', 'verify', '--man=no', *[str(folder / name) for name in ASSETS]],
                              capture_output=True, text=True, timeout=20)
        self.assertEqual(proc.returncode, 0, proc.stderr)


if __name__ == '__main__':
    unittest.main()
