"""Atomic operator credential replacement does not restart or replay work."""
import json
import os
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch

from workspace_billing_runtime import coder_token_provider
from workspace_control import Coder, Fault


class CredentialReloadTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.path = self.folder / 'credentials.json'
        self.billing = 'b' * 43
        self.old = 'old-' + 'c' * 40
        self.new = 'new-' + 'n' * 40
        self.replace(self.old)
        self.reader = coder_token_provider(self.path, self.billing)
        self.coder = Coder({'deploymentTarget': 'dedicated-test'}, token=self.old,
                           isolated=True, token_provider=self.reader)
        self.addCleanup(self.coder.http.session.close)
        self.coder.http.call = Mock(return_value=(200, {}, {'ok': True}))

    def replace(self, token, billing=None):
        temporary = self.folder / 'next.json'
        temporary.write_text(json.dumps({'coderToken': token,
            'billingToken': self.billing if billing is None else billing}), encoding='utf-8')
        temporary.chmod(0o600)
        os.replace(temporary, self.path)

    def test_inflight_request_finishes_with_its_snapshot_and_next_request_uses_replacement(self):
        admitted = threading.Event(); finish = threading.Event(); results = []; headers = []
        def request(method, url, **kwargs):
            headers.append(kwargs['headers']['Coder-Session-Token'])
            if method == 'POST':
                admitted.set()
                if not finish.wait(3): raise AssertionError('inflight request was interrupted')
            return 200, {}, {'ok': True}
        self.coder.http.call.side_effect = request
        worker = threading.Thread(target=lambda: results.append(self.coder.call('POST', '/synthetic-operation', {})))
        worker.start()
        try:
            self.assertTrue(admitted.wait(3))
            self.replace(self.new)
            self.assertEqual(self.coder.call('GET', '/users/me'), {'ok': True})
            self.assertTrue(worker.is_alive())
            self.assertEqual(headers, [self.old, self.new])
        finally:
            finish.set(); worker.join(3)
        self.assertFalse(worker.is_alive())
        self.assertEqual(results, [{'ok': True}])
        self.assertEqual(self.coder.http.call.call_count, 2)

    def test_untrusted_replacement_has_no_stale_fallback_provider_call_or_secret_in_error(self):
        for raw in ('{private-secret', '{}', json.dumps({'billingToken': self.billing, 'coderToken': 123}),
                    json.dumps({'billingToken': 'another-billing-identity', 'coderToken': self.new}),
                    json.dumps({'billingToken': self.billing, 'coderToken': self.new, 'extra': True})):
            self.path.write_text(raw, encoding='utf-8')
            with self.subTest(raw=raw), self.assertRaises(Fault) as raised:
                self.coder.call('POST', '/synthetic-operation', {})
            self.assertEqual(str(raised.exception), 'coder_authentication_failed')
            self.coder.http.call.assert_not_called()
        self.path.unlink()
        with self.assertRaisesRegex(Fault, '^coder_authentication_failed$'):
            self.coder.call('GET', '/users/me')
        self.coder.http.call.assert_not_called()
        self.replace(self.new)
        self.coder.call('GET', '/users/me')
        self.assertEqual(self.coder.http.call.call_args.kwargs['headers']['Coder-Session-Token'], self.new)

    def test_authentication_rejection_never_replays_a_write_or_reloads_mid_request(self):
        reader = Mock(wraps=self.reader); self.coder._token_provider = reader
        self.coder.http.call.return_value = (401, {}, {'private': self.new})
        with self.assertRaisesRegex(Fault, '^coder_authentication_failed$'):
            self.coder.call('POST', '/synthetic-operation', {})
        reader.assert_called_once(); self.coder.http.call.assert_called_once()

    def test_dynamic_provider_is_rejected_for_legacy_before_any_io(self):
        with patch('workspace_control.Http') as transport, patch('workspace_control.Path.read_text') as read:
            with self.assertRaisesRegex(Fault, '^coder_target_invalid$'):
                Coder(token=self.old, token_provider=self.reader)
        transport.assert_not_called(); read.assert_not_called()

    @unittest.skipIf(os.name == 'nt', 'native Unix file protections')
    def test_each_reload_rechecks_permissions_and_symlink_or_hardlink_replacement(self):
        self.path.chmod(0o644)
        with self.assertRaisesRegex(Fault, '^coder_authentication_failed$'):
            self.coder.call('GET', '/users/me')
        self.path.chmod(0o600)
        alias = self.folder / 'alias.json'; os.link(self.path, alias)
        with self.assertRaisesRegex(Fault, '^coder_authentication_failed$'):
            self.coder.call('GET', '/users/me')
        self.path.unlink(); self.path.symlink_to(alias)
        with self.assertRaisesRegex(Fault, '^coder_authentication_failed$'):
            self.coder.call('GET', '/users/me')
        self.coder.http.call.assert_not_called()


if __name__ == '__main__': unittest.main()
