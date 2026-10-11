from contextlib import redirect_stdout
from copy import deepcopy
import io
import json
import base64
from pathlib import Path
import shutil
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from test_workspace_billing_guest import Guest
from workspace_bootstrap_journal import step_script, step_result
from workspace_bootstrap import encrypted_credentials

PUBLIC = '-----BEGIN PUBLIC KEY-----\nYWJj\n-----END PUBLIC KEY-----'
BINDING = {'operationId': 'bf000000-0000-4000-8000-000000000001',
           'instanceId': 'bf000000-0000-4000-8000-000000000002',
           'userId': 'bf000000-0000-4000-8000-000000000003',
           'workspaceId': 'bf000000-0000-4000-8000-000000000004',
           'generation': 1, 'manifestHash': 'a' * 64, 'overlayHash': 'b' * 64, 'credentialsHash': 'c' * 64}


class JournalGuest(Guest):
    def __init__(self):
        super().__init__(); self.folders.add('/root'); self.commands = []; self.command_fail = False

    def run(self, args, **kw):
        assert args == ['/bin/bash', '-s']
        self.commands.append(kw['input'])
        return SimpleNamespace(returncode=1 if self.command_fail else 0,
            stdout=PUBLIC if kw['input'] == 'initial fixture' else 'EDITORLM_WORKSPACE_CONFIGURED\n')

    def step(self, name, binding=None):
        script = step_script(binding or BINDING, name, 'initial fixture' if name == 'initial' else 'configure fixture')
        return self.execute_script(script)

    def execute_script(self, script):
        source = script.split("python3 - <<'EDITORLM_BOOTSTRAP_STEP'\n", 1)[1].split('\nEDITORLM_BOOTSTRAP_STEP', 1)[0]
        output = io.StringIO()
        with patch.dict('sys.modules', {**self.modules, 'os': self.os,
                'pathlib': SimpleNamespace(Path=self.Path), 'subprocess': SimpleNamespace(run=self.run)}), redirect_stdout(output):
            exec(compile(source, '<bootstrap-journal>', 'exec'), {})
        return output.getvalue()


class JournalTests(unittest.TestCase):
    def test_real_local_encryption_round_trip_uses_existing_openssl_only(self):
        openssl = shutil.which('openssl') or 'C:/Program Files/Git/usr/bin/openssl.exe'
        if not Path(openssl).is_file(): self.skipTest('Existing OpenSSL unavailable; no installation attempted')
        with tempfile.TemporaryDirectory(prefix='editorlm-test-bootstrap-') as folder:
            private = Path(folder) / 'private.pem'
            subprocess.run([openssl, 'genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:3072',
                            '-out', str(private)], capture_output=True, check=True)
            public = subprocess.check_output([openssl, 'pkey', '-in', str(private), '-pubout'], text=True)
            cipher = encrypted_credentials(public, BINDING['userId'], 'a' * 43, 'b' * 43, openssl=openssl)
            self.assertRegex(cipher, '^[A-Za-z0-9+/]{512}$')
            decrypted = subprocess.run([openssl, 'pkeyutl', '-decrypt', '-inkey', str(private),
                '-pkeyopt', 'rsa_padding_mode:oaep', '-pkeyopt', 'rsa_oaep_md:sha256'],
                input=base64.b64decode(cipher), capture_output=True, check=True)
            self.assertEqual(json.loads(decrypted.stdout), {'userId': BINDING['userId'], 'agentToken': 'a' * 43, 'key': 'b' * 43})

    def test_initial_and_configuration_receipts_survive_lost_replies_without_reexecuting(self):
        guest = JournalGuest()
        first = guest.step('initial')
        self.assertEqual(step_result(first, BINDING, 'initial'), PUBLIC)
        self.assertEqual(guest.step('initial'), first)
        configured = guest.step('configure')
        self.assertEqual(step_result(configured, BINDING, 'configure'), 'configured')
        self.assertEqual(guest.step('configure'), configured)
        self.assertEqual(guest.step('initial'), first, 'later retry must not reinstall after configuration')
        self.assertEqual(guest.commands, ['initial fixture', 'configure fixture'])
        self.assertEqual(guest.handles, {})

    def test_failed_configuration_can_retry_but_does_not_emit_a_success_receipt(self):
        guest = JournalGuest(); guest.step('initial'); guest.command_fail = True
        with self.assertRaisesRegex(AssertionError, 'bootstrap_command_failed'): guest.step('configure')
        guest.command_fail = False
        self.assertEqual(step_result(guest.step('configure'), BINDING, 'configure'), 'configured')
        self.assertEqual(guest.commands, ['initial fixture', 'configure fixture', 'configure fixture'])
        self.assertEqual(guest.handles, {})

    def test_receipt_directory_sync_failure_is_finished_before_replay_response(self):
        guest = JournalGuest(); sync = guest.os.fsync; count = 0
        def fail_after_receipt(fd):
            nonlocal count
            if guest.handles[fd].endswith(BINDING['instanceId']):
                count += 1
                if count == 2: raise OSError('synthetic receipt fsync failure')
            sync(fd)
        guest.os.fsync = fail_after_receipt
        with self.assertRaises(OSError): guest.step('initial')
        self.assertEqual(guest.handles, {})
        guest.os.fsync = sync
        self.assertEqual(step_result(guest.step('initial'), BINDING, 'initial'), PUBLIC)
        self.assertEqual(guest.commands, ['initial fixture'])

    def test_out_of_order_or_changed_binding_cannot_run_guest_commands(self):
        guest = JournalGuest()
        with self.assertRaisesRegex(AssertionError, 'initial_required'): guest.step('configure')
        self.assertEqual(guest.commands, [])
        guest.step('initial')
        before = deepcopy(guest.files)
        for key, value in [('operationId', BINDING['userId']), ('generation', 2), ('manifestHash', 'f' * 64)]:
            with self.subTest(key=key), self.assertRaisesRegex(AssertionError, 'binding_conflict'):
                guest.step('configure', {**BINDING, key: value})
            self.assertEqual(guest.files, before)
        self.assertEqual(guest.commands, ['initial fixture'])

    def test_foreign_duplicate_and_malformed_receipts_are_rejected(self):
        valid = JournalGuest().step('initial')
        for value in [valid + valid, valid.replace(BINDING['instanceId'], BINDING['userId']), '',
                      'EDITORLM_BOOTSTRAP_STEP={}', 'EDITORLM_BOOTSTRAP_STEP=[]']:
            with self.subTest(value=value), self.assertRaises(ValueError): step_result(value, BINDING, 'initial')


if __name__ == '__main__': unittest.main()
