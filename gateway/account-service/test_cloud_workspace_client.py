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
    def test_only_exact_new_controller_terminal_failure_stops_automatic_retry(self):
        from account_deployment import AccountDeployment
        target=AccountDeployment('credits-new-azure','abcdefghijklmnopqrst','https://test-account.editorlm.com','microcredits')
        for deployment,body,expected in ((target,{'error':'workspace_start_failed'},'workspace_start_failed'),
                (None,{'error':'workspace_start_failed'},'account_service_unavailable'),
                (target,{'error':'workspace_service_unavailable'},'account_service_unavailable'),
                (target,{'error':'workspace_start_failed','detail':'private'},'account_service_unavailable')):
            with self.subTest(deployment=deployment,body=body),self.assertRaises(AccountFault) as raised:
                prepare_workspace('private-token',USER,deployment=deployment,
                    transport=httpx.MockTransport(lambda _:httpx.Response(503,json=body)))
            self.assertEqual(raised.exception.code,expected)

    def test_http_diagnostic_excludes_headers_body_and_credentials(self):
        for status, content_type, is_json in [(400, "application/json", True), (200, "private-header", False)]:
            with self.assertLogs("cloud_workspace_client", level="WARNING") as logs:
                with self.assertRaises(AccountFault):
                    prepare_workspace("private-token", USER, transport=httpx.MockTransport(
                        lambda _: httpx.Response(status, content=b"private-body", headers={"content-type":content_type})))
            self.assertEqual(logs.output, [f"WARNING:cloud_workspace_client:Workspace response rejected: status={status} json={is_json}"])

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

    def test_legacy_target_rejects_new_integration_workspace_name(self):
        value=ready();value['url']=value['url'].replace('my-workspace','integration-workspace')
        with self.assertRaises(AccountFault):checked_workspace(value,USER)

    def test_capacity_response_is_bounded_and_never_contains_a_url(self):
        pending = {key: value for key, value in ready().items() if key != 'url'}
        pending.update(status='pending', reason='capacity')
        self.assertEqual(checked_workspace(pending, USER), pending)
        for change in [{'url': ready()['url']}, {'reason': 'anything'}, {'status': 'ready'}]:
            with self.assertRaises(AccountFault): checked_workspace({**pending, **change}, USER)

    def test_release_replacement_is_a_bounded_pending_response(self):
        pending = {key: value for key, value in ready().items() if key != 'url'}
        pending.update(status='pending', reason='release-update')
        self.assertEqual(checked_workspace(pending, USER), pending)
        with self.assertRaises(AccountFault):
            checked_workspace({**pending, 'url': ready()['url']}, USER)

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
                             (402, 'workspace_start_denied'),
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
        from cloud_onboarding import approve
        sessions.csrf_matches = lambda c,v: c.csrf == v
        approve(sessions,context,configuration,context.csrf,"yes","yes")
        self.sessions = sessions
        app = FastAPI()
        app.add_middleware(SafeRequests, origin='https://app.editorlm.com')
        register_cloud_routes(app, sessions, SimpleNamespace(), SimpleNamespace(billing=lambda _: {'overview': {'status': self.status}}),
                              'https://app.editorlm.com', page, configuration)
        self.client = TestClient(app, base_url='https://app.editorlm.com', follow_redirects=False)

    def test_terminal_setup_failure_stops_browser_polling_and_requires_explicit_retry(self):
        with patch('cloud_access.prepare_workspace',side_effect=AccountFault('workspace_start_failed')) as prepare:
            response=self.client.get('/cloud/workspaces?connection_retry=0')
        self.assertEqual(response.status_code,503)
        self.assertNotIn('refresh',response.headers)
        self.assertNotIn('Preparing your editor',response.text)
        self.assertIn('Automatic waiting has stopped',response.text)
        self.assertIn('href="/cloud/workspaces"',response.text)
        self.assertNotIn('private-token',response.text)
        prepare.assert_called_once()

    def test_new_environment_waits_then_redirects_without_another_user_action(self):
        pending = {key: value for key, value in ready().items() if key != 'url'}
        pending['status'] = 'pending'
        with patch('cloud_access.prepare_workspace', return_value=pending):
            response = self.client.get('/cloud/open')
        self.assertEqual(response.status_code, 200)
        self.assertIn('Preparing your editor', response.text)
        self.assertIn('First-time setup, or starting again after a long period of inactivity, can take a few minutes.', response.text)
        self.assertIn('class="cloud-spinner" aria-hidden="true"', response.text)
        self.assertIn('role="status"', response.text)
        self.assertTrue(response.headers['Refresh'].startswith('15; url=/cloud/workspaces?preparation_started='))
        with patch('cloud_access.prepare_workspace', return_value=ready()):
            response = self.client.get('/cloud/open')
        self.assertEqual(response.status_code, 200)
        self.assertIn('src="/assets/cloud-navigation.js"', response.text)
        self.assertIn('editorlm--my-workspace--owner.workspaces.editorlm.com', response.text)
        self.assertNotIn('private-token', response.text)
        self.assertIn('cloud-spinner', response.text)
        self.assertIn('Please wait. Your editor will open automatically when the environment is ready.', response.text)
        self.assertNotIn('class="button"', response.text)
        self.assertNotIn('Refresh', response.headers)

    def test_hebrew_preparation_explains_the_wait_and_stops_on_failure(self):
        self.sessions.read.return_value.locale = 'he'
        pending = {key: value for key, value in ready().items() if key != 'url'}
        pending['status'] = 'pending'
        with patch('cloud_access.prepare_workspace', return_value=pending):
            response = self.client.get('/cloud/workspaces')
        self.assertIn('הפעלה ראשונה, או חזרה לאחר הפסקה ארוכה בשימוש, עשויות להימשך כמה דקות.', response.text)
        self.assertIn('מכינים את הסביבה ברקע…', response.text)
        self.assertIn('dir="rtl"', response.text)
        self.assertIn('cloud-spinner', response.text)
        with patch('cloud_access.prepare_workspace', side_effect=AccountFault()):
            response = self.client.get('/cloud/workspaces?connection_retry=3')
        self.assertEqual(response.status_code, 503)
        self.assertNotIn('cloud-spinner', response.text)

    def test_bookmarked_editor_requires_its_account_before_any_wake(self):
        with patch('cloud_access.prepare_workspace', return_value=ready()) as prepare:
            response = self.client.get('/cloud/open?owner=another-account')
            self.assertEqual(response.status_code, 403)
            prepare.assert_not_called()
            response = self.client.get('/cloud/open?owner=' + USER + '&owner=' + USER)
            self.assertEqual(response.status_code, 403)
            prepare.assert_not_called()
            self.assertEqual(self.client.get('/cloud/open?owner=' + USER).status_code, 200)
            prepare.assert_called_once()

    def test_temporary_retry_retains_the_bookmarked_owner_restriction(self):
        with patch('cloud_access.prepare_workspace', side_effect=AccountFault()):
            response=self.client.get('/cloud/open?owner='+USER)
        self.assertIn('owner='+USER,response.headers['Refresh'])
        with patch('cloud_access.prepare_workspace') as prepare:
            response=self.client.get('/cloud/workspaces?connection_retry=1&owner=another-account')
        self.assertEqual(response.status_code,403);prepare.assert_not_called()

    def test_start_denial_stops_polling_and_offers_account_and_manual_retry(self):
        for locale, title in [('en', 'Cannot start your editor'), ('he', 'לא ניתן להפעיל את העורך')]:
            with self.subTest(locale=locale):
                self.sessions.read.return_value.locale = locale
                with patch('cloud_access.prepare_workspace', side_effect=AccountFault('workspace_start_denied')) as prepare:
                    response = self.client.get('/cloud/workspaces?connection_retry=1')
                self.assertEqual(response.status_code, 402)
                self.assertIn(title, response.text)
                self.assertNotIn('Refresh', response.headers)
                self.assertNotIn('cloud-spinner', response.text)
                self.assertIn('href="/account"', response.text)
                self.assertIn('href="/cloud/workspaces"', response.text)
                prepare.assert_called_once()

    def test_capacity_wait_keeps_polling_without_an_editor_redirect(self):
        pending = {key: value for key, value in ready().items() if key != 'url'}
        pending.update(status='pending', reason='capacity')
        with patch('cloud_access.prepare_workspace', return_value=pending):
            response = self.client.get('/cloud/open')
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.headers['Refresh'].startswith('15; url=/cloud/workspaces?preparation_started='))
        self.assertIn('capacity becomes available', response.text)
        self.assertIn('Waiting for an available environment…', response.text)
        self.assertIn('cloud-spinner', response.text)
        self.assertNotIn('Preparing your environment in the background', response.text)
        self.assertNotIn('editorlm--', response.text)

    def test_pending_poll_deadline_survives_refresh_outage_and_stops_before_wake(self):
        pending = {key: value for key, value in ready().items() if key != 'url'}
        pending['status'] = 'pending'
        with patch('cloud_access.time.time', return_value=1000), patch('cloud_access.prepare_workspace', return_value=pending):
            first = self.client.get('/cloud/workspaces?owner=' + USER)
        target = first.headers['Refresh'].split('url=', 1)[1]
        self.assertIn('preparation_started=1000', target)
        self.assertIn('owner=' + USER, target)
        with patch('cloud_access.time.time', return_value=1599), patch('cloud_access.prepare_workspace', side_effect=AccountFault()):
            retry = self.client.get(target)
        self.assertIn('preparation_started=1000', retry.headers['Refresh'])
        for locale, title in [('en', 'Editor preparation timed out'), ('he', 'הכנת העורך לא הושלמה בזמן')]:
            self.sessions.read.return_value.locale = locale
            with patch('cloud_access.time.time', return_value=1600), patch('cloud_access.prepare_workspace') as prepare:
                ended = self.client.get(retry.headers['Refresh'].split('url=', 1)[1])
            self.assertEqual(ended.status_code, 504)
            self.assertIn(title, ended.text)
            self.assertNotIn('Refresh', ended.headers)
            self.assertNotIn('cloud-spinner', ended.text)
            prepare.assert_not_called()
        with patch('cloud_access.prepare_workspace', return_value=ready()) as prepare:
            restarted = self.client.get('/cloud/workspaces')
        self.assertEqual(restarted.status_code, 200)
        prepare.assert_called_once()

    def test_invalid_poll_deadlines_cannot_create_an_automatic_loop(self):
        for value in ('x', '-1', '9' * 100, '999999999999', '1000&preparation_started=1000'):
            with patch('cloud_access.prepare_workspace') as prepare:
                response = self.client.get('/cloud/workspaces?preparation_started=' + value)
            self.assertEqual(response.status_code, 504)
            self.assertNotIn('Refresh', response.headers)
            prepare.assert_not_called()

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
