import copy
import unittest
from unittest.mock import Mock, patch
import httpx

from account_gateway import AccountFault
from cloud_workspace_client import ENDPOINT, checked_workspace, prepare_workspace
from cloud_access import register_cloud_routes
from test_cloud_access import CONFIG, USER


def ready():
    return {'schemaVersion': 1, 'userId': USER, 'status': 'ready', 'bridgeKeyHash': 'a' * 64,
            'url': 'https://editorlm--my-workspace--owner.workspaces.editorlm.com/'}


class WorkspaceClientTests(unittest.TestCase):
    def test_owner_response_is_verified_and_redirects_do_not_receive_credentials(self):
        seen = []
        def handle(request):
            seen.append(request)
            self.assertEqual(str(request.url), ENDPOINT)
            self.assertEqual(request.content, b'{}')
            return httpx.Response(302, headers={'location': 'https://other.invalid/'})
        with self.assertRaises(AccountFault):
            prepare_workspace('private-fixture-token', USER, transport=httpx.MockTransport(handle))
        self.assertEqual(len(seen), 1)
        self.assertEqual(prepare_workspace('token', USER, transport=httpx.MockTransport(lambda _: httpx.Response(200, json=ready()))), ready())

    def test_other_owners_non_workspace_hosts_queries_and_pending_urls_fail_closed(self):
        for change in [{'userId': 'other'}, {'url': 'https://other.invalid/'}, {'url': ready()['url'] + '?token=x'},
                       {'status': 'pending'}, {'bridgeKeyHash': 'private-credential'}, {'agentToken': 'secret'}]:
            with self.subTest(change=change), self.assertRaises(AccountFault):
                checked_workspace({**ready(), **change}, USER)

    def test_verified_response_after_twenty_seconds_is_not_cut_off_at_fifteen(self):
        def slow_verification(request):
            # Model a 20-second identity/billing check without sleeping in tests.
            if request.extensions['timeout']['read'] < 20:
                raise httpx.ReadTimeout('fixture timeout', request=request)
            return httpx.Response(200, json=ready())
        self.assertEqual(prepare_workspace('private-token', USER,
                         transport=httpx.MockTransport(slow_verification)), ready())

    def test_access_denial_and_invalid_response_are_not_treated_as_temporary(self):
        for status, code in [(401, 'request_not_allowed'), (403, 'request_not_allowed'),
                             (302, 'account_response_invalid'), (503, 'account_service_unavailable')]:
            with self.subTest(status=status), self.assertRaises(AccountFault) as error:
                prepare_workspace('private-token', USER,
                    transport=httpx.MockTransport(lambda _: httpx.Response(status, json={'error': 'private-provider-body'})))
            self.assertEqual(error.exception.code, code)
        with self.assertRaises(AccountFault) as error:
            prepare_workspace('private-token', USER,
                transport=httpx.MockTransport(lambda _: httpx.Response(200, content=b'{bad json', headers={'content-type': 'application/json'})))
        self.assertEqual(error.exception.code, 'account_response_invalid')


class AutomaticWorkspaceTests(unittest.TestCase):
    def setUp(self):
        import time
        from types import SimpleNamespace
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from test_auth import MemoryStore
        from web_app import SafeRequests, page
        configuration = copy.deepcopy(CONFIG)
        object.__setattr__(configuration, 'automatic_workspaces', True)
        self.status = 'active'
        context = SimpleNamespace(user_id=USER, email='owner@example.invalid', access_token='private-token', locale='en', csrf='csrf')
        sessions = SimpleNamespace(read=Mock(return_value=context), store=MemoryStore(time.time), clock=time.time)
        self.sessions = sessions
        app = FastAPI()
        app.add_middleware(SafeRequests, origin='https://app.editorlm.com')
        register_cloud_routes(app, sessions, SimpleNamespace(), SimpleNamespace(billing=lambda _: {'overview': {'status': self.status}}),
                              'https://app.editorlm.com', page, configuration)
        self.client = TestClient(app, base_url='https://app.editorlm.com', follow_redirects=False)

    def test_new_environment_waits_then_redirects_without_another_user_action(self):
        pending = {key: value for key, value in ready().items() if key != 'url'}
        pending['status'] = 'pending'
        with patch('cloud_access.prepare_workspace', return_value=pending):
            response = self.client.get('/cloud/open')
        self.assertEqual(response.status_code, 200)
        self.assertIn('Preparing your editor', response.text)
        self.assertEqual(response.headers['Refresh'], '15')
        with patch('cloud_access.prepare_workspace', return_value=ready()):
            response = self.client.get('/cloud/open')
        self.assertEqual(response.status_code, 200)
        self.assertIn('src="/assets/cloud-navigation.js"', response.text)
        self.assertIn('editorlm--my-workspace--owner.workspaces.editorlm.com', response.text)
        self.assertNotIn('private-token', response.text)

    def test_unauthorized_account_never_calls_provisioner(self):
        self.status = 'suspended'
        with patch('cloud_access.prepare_workspace') as prepare:
            response = self.client.get('/cloud/open')
        self.assertEqual(response.status_code, 403)
        prepare.assert_not_called()


    def test_timeout_retries_automatically_then_uses_only_verified_editor(self):
        with patch('cloud_access.prepare_workspace', side_effect=[AccountFault(), ready()]):
            waiting = self.client.get('/cloud/workspaces')
            self.assertEqual(waiting.status_code, 200)
            self.assertEqual(waiting.headers['Refresh'], '5; url=/cloud/workspaces?connection_retry=1')
            self.assertIn('Connecting to EditorLM', waiting.text)
            self.assertNotIn('private-token', waiting.text)
            self.assertNotIn('editorlm--', waiting.text)
            completed = self.client.get('/cloud/workspaces?connection_retry=1')
            self.assertEqual(completed.status_code, 200)
            self.assertNotIn('Refresh', completed.headers)
            self.assertIn('editorlm--my-workspace--owner.workspaces.editorlm.com', completed.text)

    def test_outage_retries_stop_and_manual_retry_remains(self):
        with patch('cloud_access.prepare_workspace', side_effect=AccountFault()):
            for attempt in (0, 1, 2):
                response = self.client.get('/cloud/workspaces?connection_retry=' + str(attempt))
                self.assertEqual(response.headers['Refresh'], '5; url=/cloud/workspaces?connection_retry=' + str(attempt + 1))
            for query in ('3', '-1', '999', 'x', '1&connection_retry=1'):
                response = self.client.get('/cloud/workspaces?connection_retry=' + query)
                self.assertEqual(response.status_code, 503)
                self.assertNotIn('Refresh', response.headers)
                self.assertIn('Try again', response.text)

    def test_access_is_rechecked_and_suspension_blocks_next_attempt(self):
        with patch('cloud_access.prepare_workspace', side_effect=AccountFault()) as prepare:
            self.assertIn('Refresh', self.client.get('/cloud/workspaces').headers)
            self.status = 'suspended'
            denied = self.client.get('/cloud/workspaces?connection_retry=1')
            self.assertEqual(denied.status_code, 403)
            self.assertNotIn('Refresh', denied.headers)
            self.assertEqual(prepare.call_count, 1)

    def test_denied_or_malformed_control_response_never_uses_saved_editor(self):
        for code, status in [('request_not_allowed', 403), ('account_response_invalid', 503)]:
            with patch('cloud_access.prepare_workspace', side_effect=AccountFault(code)):
                response = self.client.get('/cloud/workspaces')
            self.assertEqual(response.status_code, status)
            self.assertNotIn('Refresh', response.headers)
            self.assertNotIn('editorlm--', response.text)

    def test_entry_retry_preserves_account_choice_and_never_auto_signs_in(self):
        from browser_sessions import BrowserFault
        self.sessions.read.side_effect = BrowserFault('account_service_unavailable')
        response = self.client.get('/cloud')
        self.assertEqual(response.headers['Refresh'], '5; url=/cloud?connection_retry=1')
        self.sessions.read.side_effect = BrowserFault('browser_sign_in_required')
        response = self.client.get('/cloud/workspaces?connection_retry=1')
        self.assertEqual(response.status_code, 401)
        self.assertNotIn('Refresh', response.headers)
