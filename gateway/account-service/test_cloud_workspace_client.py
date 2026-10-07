import copy
import unittest
from unittest.mock import patch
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
        sessions = SimpleNamespace(read=lambda _: context, store=MemoryStore(time.time), clock=time.time)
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
