"""Credential-file isolation and fail-closed entrypoints, without provider I/O."""
from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from payment_job_config import FIELDS, job_environment
from payment_worker_main import main as worker_main
from payment_monitor_main import main as monitor_main


class JobConfigTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.path = self.folder / 'settings.json'
        self.environment = {'EDITORLM_PAYMENT_CONFIG': 'credential', 'CREDENTIALS_DIRECTORY': str(self.folder),
                            'EDITORLM_ACCOUNT_DATABASE_URL': 'website-secret-must-not-leak',
                            'EDITORLM_PAYMENT_DATABASE_URL': 'wrong-ambient-worker-secret'}

    def test_each_job_receives_only_its_file_not_ambient_service_secrets(self):
        for role in FIELDS:
            config = {key: 'synthetic-' + key for key in FIELDS[role]}
            self.path.write_text(json.dumps(config), encoding='utf-8')
            self.assertEqual(job_environment(role, self.environment), config)
            with self.assertRaises(ValueError):
                job_environment('monitor' if role == 'worker' else 'worker', self.environment)

    def test_missing_oversized_duplicate_extra_or_malformed_file_never_falls_back(self):
        config = {key: 'synthetic' for key in FIELDS['worker']}
        invalid = [None, b'not-json-secret', b' ' * 16385, b'{"same":"secret","same":"other"}',
                   json.dumps(config | {'AUTH_SECRET': 'foreign-secret'}).encode(),
                   json.dumps(config | {'SUPABASE_URL': None}).encode()]
        for data in invalid:
            if data is not None:
                self.path.write_bytes(data)
            with self.subTest(data_length=None if data is None else len(data)), self.assertRaisesRegex(ValueError, '^payment_job_configuration_invalid$'):
                job_environment('worker', self.environment)
        for changes in ({'EDITORLM_PAYMENT_CONFIG': 'typo'}, {'CREDENTIALS_DIRECTORY': 'relative'},
                        {'CREDENTIALS_DIRECTORY': ''}):
            with self.assertRaises(ValueError):
                job_environment('worker', self.environment | changes)
        with self.assertRaises(ValueError):
            job_environment('worker', {'CREDENTIALS_DIRECTORY': str(self.folder)})

    def test_direct_cli_contract_remains_explicit_and_invalid_files_precede_io(self):
        explicit = {'EDITORLM_ACCOUNT_DEPLOYMENT': 'credits-new-azure'}
        self.assertIs(job_environment('worker', explicit), explicit)
        for function, module in ((worker_main, 'payment_worker_main'), (monitor_main, 'payment_monitor_main')):
            output = io.StringIO()
            factory = module + ('.configured_worker' if module == 'payment_worker_main' else '.configured_monitor')
            with patch.dict('os.environ', self.environment, clear=True), patch('sys.argv', ['job']), patch(factory) as create, redirect_stdout(output):
                self.assertEqual(function(), 1)
                create.assert_not_called()
            self.assertEqual(json.loads(output.getvalue()), {'status': 'unavailable'})


if __name__ == '__main__':
    unittest.main()
