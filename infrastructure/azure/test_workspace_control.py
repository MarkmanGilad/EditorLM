import json
import hashlib
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import MagicMock, Mock, patch

import requests
from workspace_control import AUTH, BILLING, SCOPE, Handler, Coder, Control, Fault, Server, Verify, checked_configuration
from workspace_bootstrap import finish_script, initial_script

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

    def test_unverified_or_malformed_user_cannot_reach_billing_or_create_resources(self):
        for user in [{'id': USER, 'email': EMAIL}, {'id': USER, 'email': 'not-an-email', 'email_confirmed_at': 'yes'}]:
            with self.subTest(user=user):
                verifier, http = self.verifier(user)
                with self.assertRaises(Fault):
                    verifier.identity(TOKEN)
                self.assertEqual(http.call.call_count, 1)

    def test_verified_new_account_passes_both_checks_without_pilot_membership(self):
        verifier, http = self.verifier({'id': OTHER, 'email': 'New@example.com', 'email_confirmed_at': 'yes'})
        self.assertEqual(verifier.identity(TOKEN), (OTHER, 'new@example.com'))
        self.assertEqual(http.call.call_count, 2)
        self.assertEqual(checked_configuration({**configuration(), 'allowedEmails': []})['allowedEmails'], [])

    def test_inactive_account_is_rejected(self):
        verifier, _ = self.verifier(status='suspended')
        with self.assertRaises(Fault):
            verifier.identity(TOKEN)

    def test_bad_configuration_cannot_select_another_subscription_or_more_users(self):
        for change in [{'imageVersionId': 'https://other.invalid/image'}, {'allowedEmails': [EMAIL] * 21},
                       {'allowedEmails': [EMAIL, EMAIL.upper()]}]:
            with self.assertRaises(ValueError):
                checked_configuration({**configuration(), **change})

    def test_each_identity_check_discards_stale_sessions_and_closes_owned_connections(self):
        sessions = []
        for _ in range(2):
            session = MagicMock()
            responses = []
            for value in [{'id': USER, 'email': EMAIL, 'email_confirmed_at': 'yes'}, {'overview': {'status': 'active'}}]:
                response = MagicMock(); response.__enter__.return_value = response
                response.status_code = 200; response.headers = {}
                response.iter_content.return_value = [json.dumps(value).encode()]
                responses.append(response)
            # Reusing this connection after the two healthy checks simulates a
            # pooled connection lost while the workspace was idle.
            session.request.side_effect = [*responses, requests.ReadTimeout()]
            sessions.append(session)
        with patch('workspace_http.requests.Session', side_effect=sessions) as factory:
            verifier = Verify(configuration())
            self.assertEqual(verifier.identity(TOKEN), (USER, EMAIL))
            self.assertEqual(verifier.identity(TOKEN), (USER, EMAIL))
        self.assertEqual(factory.call_count, 2)
        for session in sessions: session.close.assert_called_once()

    def test_provider_outage_is_temporary_but_access_denial_is_not(self):
        verified = {'id': USER, 'email': EMAIL, 'email_confirmed_at': 'yes'}
        for responses, code, status in [
            ([(503, {}, {})], 'provider_unavailable', 503),
            ([(429, {}, {})], 'provider_unavailable', 503),
            ([(401, {}, {})], 'authentication_required', 401),
            ([(200, {}, verified), (503, {}, {})], 'provider_unavailable', 503),
            ([(200, {}, verified), (200, {}, {'overview': {'status': 'suspended'}})], 'cloud_access_unavailable', 403),
        ]:
            http = Mock(); http.call.side_effect = responses
            with self.subTest(responses=responses), self.assertRaises(Fault) as error:
                Verify(configuration(), http).identity(TOKEN)
            self.assertEqual((error.exception.code, error.exception.status), (code, status))
            self.assertEqual(http.call.call_count, len(responses))

    def test_both_provider_checks_fit_the_callers_read_budget(self):
        responses = []
        for value in [{'id': USER, 'email': EMAIL, 'email_confirmed_at': 'yes'}, {'overview': {'status': 'active'}}]:
            response = MagicMock()
            response.__enter__.return_value = response
            response.status_code = 200
            response.headers = {}
            response.iter_content.return_value = [json.dumps(value).encode()]
            responses.append(response)
        with patch('workspace_http.requests.Session') as session:
            session.return_value.request.side_effect = responses
            verifier = Verify(configuration())
            self.assertEqual(verifier.identity(TOKEN), (USER, EMAIL))
            calls = session.return_value.request.call_args_list
            self.assertEqual(len(calls), 2)
            self.assertLess(sum(sum(call.kwargs['timeout']) for call in calls), 35)



class CoderIsolationTests(unittest.TestCase):
    def coder(self, isolated=False):
        value = Coder({'deploymentTarget': 'dedicated-test'}, token=TOKEN, isolated=isolated)
        self.addCleanup(value.http.session.close)
        value.http.call = Mock(return_value=(200, {}, {'ok': True}))
        return value

    def test_api_and_closure_keep_prototype_and_fresh_instances_separate(self):
        for isolated, port in ((False, 3000), (True, 3001)):
            with self.subTest(isolated=isolated):
                coder = self.coder(isolated)
                coder.call('GET', '/users/me')
                coder.closure_workspace(OTHER, delete=True)
                calls = coder.http.call.call_args_list
                self.assertEqual([call.args[1] for call in calls], [
                    f'http://127.0.0.1:{port}/api/v2/users/me',
                    f'http://127.0.0.1:{port}/api/v2/workspaces/{OTHER}/builds'])
                self.assertTrue(all(call.kwargs['headers'] == {'Coder-Session-Token': TOKEN} for call in calls))

    def test_isolated_instance_failure_never_retries_prototype(self):
        coder = self.coder(True)
        coder.http.call.return_value = (503, {}, None)
        with self.assertRaises(Fault): coder.call('GET', '/users/me')
        coder.http.call.assert_called_once()
        self.assertIn('127.0.0.1:3001/', coder.http.call.call_args.args[1])

    def test_only_new_coder_authentication_rejection_is_distinguished(self):
        for isolated, status, expected in ((True,401,'coder_authentication_failed'),
                (False,401,'coder_request_failed'),(True,403,'coder_request_failed'),
                (True,503,'coder_request_failed')):
            with self.subTest(isolated=isolated,status=status):
                coder=self.coder(isolated)
                coder.http.call.return_value=(status,{}, {'message':'private-provider-details'})
                with self.assertRaises(Fault) as raised:coder.call('GET','/users/me')
                self.assertEqual(raised.exception.code,expected)
                self.assertNotIn('private',str(raised.exception))
                coder.http.call.assert_called_once()

    def test_isolation_requires_new_target_and_explicit_credential_before_io(self):
        with patch('workspace_control.Path.read_text', side_effect=AssertionError('legacy secret forbidden')), \
                patch('workspace_control.Http') as http:
            for config, token, isolated in (({}, TOKEN, True), (None, TOKEN, True),
                    ({'deploymentTarget': 'dedicated-test'}, None, True),
                    ({'deploymentTarget': 'dedicated-test'}, '', True),
                    ({'deploymentTarget': 'dedicated-test'}, TOKEN, 1),
                    ({'deploymentTarget': 'dedicated-test'}, TOKEN, 'true')):
                with self.subTest(config=config, isolated=isolated), self.assertRaises(Fault) as error:
                    Coder(config, token=token, isolated=isolated)
                self.assertEqual(error.exception.code, 'coder_target_invalid')
            http.assert_not_called()

    def test_create_and_activate_cli_use_same_isolated_instance_as_api(self):
        coder = self.coder(True)
        coder._token_provider = Mock(side_effect=['create-' + TOKEN, 'activate-' + TOKEN])
        owner = {'id': OTHER, 'email': EMAIL, 'username': 'new-member', 'login_type': 'oidc',
                 'roles': [], 'status': 'dormant'}
        workspace = {'id': OTHER, 'name': 'integration-workspace', 'owner_id': OTHER,
                     'template_id': OTHER, 'deleted': False,
                     'latest_build': {'id': USER, 'workspace_id': OTHER, 'job': {'status': 'succeeded'}}}
        coder._workspace_items = Mock(side_effect=[[], [owner], []])
        coder.call = Mock(side_effect=[[{'id': OTHER}], {**owner, 'status': 'active'}, workspace, workspace,
            {'resources': [{'type': 'coder_agent', 'name': 'main', 'instances': [{'attributes': {'token': 'agent'}}]}]}])
        with patch('workspace_control.subprocess.run', return_value=Mock(returncode=0)) as run:
            self.assertEqual(coder.workspace(USER, EMAIL, OTHER)[2], 'agent')
        self.assertEqual(run.call_count, 2)
        self.assertEqual([call.args[0][2] for call in run.call_args_list], ['create', 'activate'])
        for call, prefix in zip(run.call_args_list, ('create-', 'activate-')):
            self.assertEqual(call.kwargs['env']['CODER_URL'], 'http://127.0.0.1:3001')
            self.assertEqual(call.kwargs['env']['CODER_SESSION_TOKEN'], prefix + TOKEN)


class StateTests(unittest.TestCase):
    def test_ready_record_is_bound_to_verified_subject_and_never_exposes_raw_key(self):
        with tempfile.TemporaryDirectory() as directory:
            verifier = Mock(); verifier.identity.return_value = (USER, EMAIL)
            azure, coder = Mock(), Mock()
            azure.power.return_value = 'running'
            coder.call.side_effect = [{'id': OTHER, 'name': 'my-workspace', 'owner_id': OTHER, 'latest_build': {'id': OTHER}},
                {'id': OTHER, 'email': EMAIL, 'status': 'active', 'login_type': 'oidc'},
                [{'agents': [{'status': 'connected', 'apps': [{'slug': 'editorlm', 'health': 'healthy'}]}]}]]
            control = Control(configuration(), directory, verifier=verifier, azure=azure, coder=coder)
            control.save({'userId': USER, 'email': EMAIL, 'status': 'ready', 'key': TOKEN,
                          'bridgeKeyHash': 'a' * 64, 'checkedAt': 10**12, 'workspaceId': OTHER,
                          'vmName': 'editorlm-ws-77000000', 'computeOwnerId': USER,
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

    def test_converter_sized_overlay_bootstraps_and_downloads_but_limit_and_digest_remain_enforced(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            assets = root / 'assets'; assets.mkdir()
            (assets / 'install-workspace-overlay.sh').write_text('python3 - "$ARCHIVE"\n# Coder is fixed\n')
            data = b'x' * 1_100_000
            archive = assets / 'workspace-overlay.tar.gz'; archive.write_bytes(data)
            digest = hashlib.sha256(data).hexdigest()
            self.assertIn(digest, initial_script(assets, digest, TOKEN))
            control = Control({**configuration(), 'assets': str(assets), 'overlayHash': digest},
                              root / 'state', verifier=Mock(), azure=Mock(), coder=Mock())
            try:
                control.save({'userId': USER, 'email': EMAIL, 'status': 'pending'})
                self.assertEqual(control.asset(control.issue_download(USER)), data)
                from workspace_bootstrap import MAX_OVERLAY_BYTES
                for rejected in [b'tampered', b'x' * (MAX_OVERLAY_BYTES + 1)]:
                    archive.write_bytes(rejected)
                    expected = hashlib.sha256(rejected).hexdigest() if len(rejected) > MAX_OVERLAY_BYTES else digest
                    control.configuration['overlayHash'] = expected
                    with self.assertRaisesRegex(ValueError, 'workspace_overlay_invalid'):
                        initial_script(assets, expected, TOKEN)
                    with self.assertRaises(Fault) as error:
                        control.asset(control.issue_download(USER))
                    self.assertEqual(error.exception.code, 'workspace_overlay_invalid')
            finally:
                control.executor.shutdown()


class HttpBoundaryTests(unittest.TestCase):
    def test_machine_update_route_rejects_browser_and_does_not_use_account_auth(self):
        control=Mock();control.release_broker.poll.return_value={'schemaVersion':1,'status':'current'}
        server=Server(('127.0.0.1',0),control)
        worker=threading.Thread(target=server.serve_forever,daemon=True);worker.start()
        client=requests.Session();client.trust_env=False
        url='http://127.0.0.1:'+str(server.server_port)+'/api/editorlm/workspace/update-check'
        try:
            headers={'Authorization':'Bearer '+'m'*43}
            response=client.post(url,json={},headers={**headers,'Origin':'https://test-cloud.editorlm.com'},timeout=5)
            self.assertEqual(response.status_code,403)
            control.release_broker.poll.assert_not_called()
            response=client.post(url,json={},headers=headers,timeout=5)
            self.assertEqual(response.status_code,200)
            self.assertIn('no-store',response.headers['Cache-Control'])
            control.release_broker.poll.assert_called_once_with('m'*43,{})
            control.prepare.assert_not_called();control.verify.identity.assert_not_called()
            control.release_broker=None
            self.assertEqual(client.post(url,json={},headers=headers,timeout=5).status_code,503)
        finally:server.shutdown();server.server_close();client.close();worker.join()

    def test_maintenance_admission_is_internal_read_only_and_rejects_unknown_state(self):
        control=Mock();control.admit_editor.return_value=False
        server=Server(('127.0.0.1',0),control)
        worker=threading.Thread(target=server.serve_forever,daemon=True);worker.start()
        client=requests.Session();client.trust_env=False
        url='http://127.0.0.1:'+str(server.server_port)+'/internal/editor-admission'
        host='editorlm--integration-workspace--office-test.test-workspaces.editorlm.com'
        try:
            response=client.get(url,headers={'X-EditorLM-Host':host},timeout=5)
            self.assertEqual(response.status_code,403);self.assertEqual(response.json(),{})
            control.admit_editor.assert_called_once_with(host)
            control.admit_editor.reset_mock()
            self.assertEqual(client.get(url,headers={'Origin':'https://app.editorlm.com','X-EditorLM-Host':host},timeout=5).status_code,403)
            control.admit_editor.assert_not_called()
            control.admit_editor.return_value=True
            self.assertEqual(client.get(url,headers={'X-EditorLM-Host':host},timeout=5).status_code,200)
            control.admit_editor.side_effect=RuntimeError('unknown')
            self.assertEqual(client.get(url,headers={'X-EditorLM-Host':host},timeout=5).status_code,503)
            control.prepare.assert_not_called();control.ready.assert_not_called()
        finally:server.shutdown();server.server_close();client.close();worker.join()

    def test_disconnected_caller_does_not_raise_or_log_provider_credentials(self):
        import io
        from contextlib import redirect_stdout
        handler = object.__new__(Handler)
        handler.send_response = Mock()
        handler.send_header = Mock()
        handler.end_headers = Mock()
        handler.wfile = Mock()
        handler.wfile.write.side_effect = BrokenPipeError()
        output = io.StringIO()
        with redirect_stdout(output):
            handler.reply(503, {'error': 'provider_unavailable'})
        self.assertTrue(handler.close_connection)
        self.assertIn('disconnected', output.getvalue())
        self.assertNotIn(TOKEN, output.getvalue())

    def test_idle_callback_is_nonce_only_and_cannot_choose_a_vm(self):
        control=Mock();control.lifecycle_manager.confirm.return_value={'decision':'cancel'}
        server=Server(('127.0.0.1',0),control)
        worker=threading.Thread(target=server.serve_forever,daemon=True);worker.start()
        client=requests.Session();client.trust_env=False
        url='http://127.0.0.1:'+str(server.server_port)+'/api/editorlm/workspace/idle-ready'
        try:
            for headers,body in [({'Origin':'https://app.editorlm.com'},{'state':'held'}),({}, {'state':'held','vm':'another'}),({}, {'state':[]} )]:
                response=client.post(url,headers={'Authorization':'Bearer '+TOKEN,**headers},json=body,timeout=5)
                self.assertIn(response.status_code,(400,403))
            control.lifecycle_manager.confirm.assert_not_called()
            r=client.post(url,headers={'Authorization':'Bearer '+TOKEN},json={'state':'busy'},timeout=5)
            self.assertEqual(r.json(),{'decision':'cancel'})
            control.lifecycle_manager.confirm.assert_called_once_with(TOKEN,'busy')
            control.prepare.assert_not_called()
        finally:server.shutdown();server.server_close();client.close();worker.join()

    def test_root_wake_gate_is_read_only_and_never_returns_credentials(self):
        control=Mock();control.records.return_value=[{'userId':USER,'status':'pending','url':'https://owner.workspaces.editorlm.com/'}]
        server=Server(('127.0.0.1',0),control)
        worker=threading.Thread(target=server.serve_forever,daemon=True);worker.start()
        client=requests.Session();client.trust_env=False
        url='http://127.0.0.1:'+str(server.server_port)+'/internal/editor-state'
        try:
            r=client.get(url,headers={'X-EditorLM-Host':'owner.workspaces.editorlm.com'},timeout=5)
            self.assertEqual(r.status_code,401);self.assertEqual(r.headers['X-EditorLM-Owner'],USER)
            self.assertEqual(r.content,b'');control.prepare.assert_not_called()
            control.records.return_value[0]['status']='ready';control.ready.return_value=True
            self.assertEqual(client.get(url,headers={'X-EditorLM-Host':'owner.workspaces.editorlm.com'},timeout=5).status_code,200)
            self.assertEqual(client.get(url,headers={'Origin':'https://app.editorlm.com'},timeout=5).status_code,403)
        finally:server.shutdown();server.server_close();client.close();worker.join()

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
