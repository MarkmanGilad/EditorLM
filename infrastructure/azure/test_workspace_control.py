import json
import hashlib
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import Mock

import requests
from workspace_control import AUTH, BILLING, SCOPE, Coder, Control, Fault, Server, Verify, checked_configuration
from workspace_bootstrap import finish_script

USER = '77000000-0000-4000-8000-000000000001'
OTHER = '77000000-0000-4000-8000-000000000002'
EMAIL = 'allowed@example.com'
TOKEN = 'a' * 43


def configuration():
    return {'allowedEmails': [EMAIL], 'publishableKey': 'sb_publishable_fixture',
            'imageVersionId': SCOPE + '/providers/Microsoft.Compute/galleries/editorlmGallery/images/editorlmWorkspace/versions/2.6.48',
            'sshPublicKey': 'ssh-ed25519 fixture', 'overlayHash': 'a' * 64, 'templateId': OTHER, 'assets': '/test/assets'}


class AuthTests(unittest.TestCase):
    def verifier(self, user=None, status='active'):
        http = Mock()
        http.call.side_effect = [(200, {}, user or {'id': USER, 'email': EMAIL, 'email_confirmed_at': '2026-01-01'}),
                                 (200, {}, {'overview': {'status': status}})]
        return Verify(configuration(), http), http

    def test_identity_comes_from_provider_not_unsigned_token_or_caller_json(self):
        verifier, http = self.verifier()
        self.assertEqual(verifier.identity(TOKEN), (USER, EMAIL))
        self.assertEqual([call.args[1] for call in http.call.call_args_list], [AUTH, BILLING])
        self.assertEqual(http.call.call_args_list[1].kwargs['body'], {})

    def test_unverified_or_unapproved_user_cannot_reach_billing_or_create_resources(self):
        for user in [{'id': USER, 'email': EMAIL}, {'id': USER, 'email': 'another@example.com', 'email_confirmed_at': 'yes'}]:
            with self.subTest(user=user):
                verifier, http = self.verifier(user)
                with self.assertRaises(Fault):
                    verifier.identity(TOKEN)
                self.assertEqual(http.call.call_count, 1)

    def test_inactive_account_is_rejected(self):
        verifier, _ = self.verifier(status='suspended')
        with self.assertRaises(Fault):
            verifier.identity(TOKEN)

    def test_bad_configuration_cannot_select_another_subscription_or_more_users(self):
        for change in [{'imageVersionId': 'https://other.invalid/image'}, {'allowedEmails': [EMAIL] * 21},
                       {'allowedEmails': [EMAIL, EMAIL.upper()]}]:
            with self.assertRaises(ValueError):
                checked_configuration({**configuration(), **change})


class StateTests(unittest.TestCase):
    def test_ready_record_is_bound_to_verified_subject_and_never_exposes_raw_key(self):
        with tempfile.TemporaryDirectory() as directory:
            verifier = Mock(); verifier.identity.return_value = (USER, EMAIL)
            control = Control(configuration(), directory, verifier=verifier, azure=Mock(), coder=Mock())
            control.save({'userId': USER, 'email': EMAIL, 'status': 'ready', 'key': TOKEN,
                          'bridgeKeyHash': 'a' * 64, 'checkedAt': 10**12,
                          'url': 'https://editorlm--my-workspace--owner.workspaces.editorlm.com/'})
            response = control.prepare(TOKEN)
            self.assertNotIn('key', response)
            self.assertNotIn('agentToken', response)
            self.assertEqual(response['userId'], USER)
            self.assertEqual(response['status'], 'ready')
            verifier.identity.return_value = (USER, 'other@example.com')
            with self.assertRaises(Fault):
                control.prepare(TOKEN)
            control.executor.shutdown()

    def test_suspended_coder_member_is_never_automatically_reactivated(self):
        coder = object.__new__(Coder)
        coder.token = 'private-fixture'
        coder.call = Mock(side_effect=[[{'id': OTHER}], {'users': [{'id': OTHER, 'email': EMAIL,
            'login_type': 'oidc', 'roles': [], 'username': 'owner', 'status': 'suspended'}]}])
        with self.assertRaises(Fault) as error:
            coder.workspace(USER, EMAIL, OTHER)
        self.assertEqual(error.exception.code, 'coder_owner_inactive')
        self.assertEqual(coder.call.call_count, 2)

    def test_repeated_requests_queue_one_job_and_keep_the_same_private_key(self):
        with tempfile.TemporaryDirectory() as directory:
            verifier = Mock(); verifier.identity.return_value = (USER, EMAIL)
            control = Control(configuration(), directory, verifier=verifier, azure=Mock(), coder=Mock())
            control.executor.shutdown()
            executor = Mock(); executor.submit.return_value.done.return_value = False
            control.executor = executor
            first, second = control.prepare(TOKEN), control.prepare(TOKEN)
            self.assertEqual(first['bridgeKeyHash'], second['bridgeKeyHash'])
            self.assertEqual(executor.submit.call_count, 1)
            self.assertEqual(len(list(Path(directory).glob('*.json'))), 1)

    def test_owner_cipher_only_is_sent_to_the_vm(self):
        script = finish_script('A' * 512)
        self.assertIn('rsa_oaep_md:sha256', script)
        self.assertNotIn(TOKEN, script)
        self.assertIn('old==', script)
        with self.assertRaises(ValueError):
            finish_script('not-a-cipher')

    def test_product_download_is_short_lived_single_use_and_contains_only_verified_assets(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            assets = root / 'assets'; assets.mkdir()
            data = b'verified compiled product assets'
            (assets / 'workspace-overlay.tar.gz').write_bytes(data)
            config = {**configuration(), 'assets': str(assets), 'overlayHash': hashlib.sha256(data).hexdigest()}
            control = Control(config, root / 'state', verifier=Mock(), azure=Mock(), coder=Mock())
            control.save({'userId': USER, 'email': EMAIL, 'status': 'pending'})
            nonce = control.issue_download(USER)
            self.assertEqual(control.asset(nonce), data)
            with self.assertRaises(Fault):
                control.asset(nonce)
            with self.assertRaises(Fault):
                control.issue_download(OTHER)
            control.executor.shutdown()


class HttpBoundaryTests(unittest.TestCase):
    def test_rejects_browser_origin_owner_override_and_missing_auth_before_side_effects(self):
        control = Mock()
        control.prepare.return_value = {'schemaVersion': 1, 'userId': USER, 'status': 'pending', 'bridgeKeyHash': 'a' * 64}
        server = Server(('127.0.0.1', 0), control)
        worker = threading.Thread(target=server.serve_forever, daemon=True); worker.start()
        client = requests.Session(); client.trust_env = False
        url = 'http://127.0.0.1:' + str(server.server_port) + '/api/editorlm/workspace'
        try:
            cases = [({'Origin': 'https://app.editorlm.com', 'Authorization': 'Bearer ' + TOKEN}, {}),
                     ({'Authorization': 'Bearer ' + TOKEN}, {'userId': OTHER}), ({}, {})]
            for headers, body in cases:
                self.assertIn(client.post(url, headers=headers, json=body, timeout=5).status_code, (400, 403))
            control.prepare.assert_not_called()
            response = client.post(url, headers={'Authorization': 'Bearer ' + TOKEN}, json={}, timeout=5)
            self.assertEqual(response.status_code, 200)
            self.assertIn('no-store', response.headers['Cache-Control'])
            control.prepare.assert_called_once_with(TOKEN)
        finally:
            server.shutdown(); server.server_close(); client.close(); worker.join()


if __name__ == '__main__':
    unittest.main()
