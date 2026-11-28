import html
import re
import copy
import json
from types import SimpleNamespace
import unittest
import time
from test_auth import MemoryStore
from cloud_onboarding import approve, has_approval
from secret_records import record_id
from urllib.parse import parse_qs, urlsplit

from fastapi import FastAPI
from fastapi.testclient import TestClient

from browser_sessions import BrowserFault
from cloud_access import CLOUD_RETURN_COOKIE, CloudConfiguration, cloud_configuration, register_cloud_routes, cloud_return_response
from cloud_preferences import KEY
from web_app import SafeRequests, page

USER = "77000000-0000-4000-8000-000000000001"
OTHER = "77000000-0000-4000-8000-000000000002"
CLIENT = "77000000-0000-4000-8000-000000000003"
ORIGIN = "https://app.editorlm.com"
CONFIG = CloudConfiguration("https://cloud.example.invalid", CLIENT, frozenset({USER}), editors={USER: "https://editorlm--personal--owner.workspaces.editorlm.com"})
AUTHORIZATION = "a" * 32


class CloudAccessTests(unittest.TestCase):
    def setUp(self, configuration=CONFIG):
        self.context = SimpleNamespace(user_id=USER, access_token="private-token", csrf="csrf-fixture", locale="he", email="owner@example.invalid")
        self.metadata = {}
        self.saves = []
        self.signed_in = True
        self.status = "active"
        self.decisions = []
        self.details = {"client": {"id": CLIENT}, "user": {"id": USER},
                        "redirect_uri": CONFIG.callback, "scope": "openid profile email"}
        self.redirect = CONFIG.callback + "?code=opaque-code&state=opaque-state"
        sessions = SimpleNamespace(read=self.read_session, csrf_matches=lambda c, v: c.csrf == v, store=MemoryStore(time.time), clock=time.time)
        self.sessions = sessions
        approve(sessions, self.context, configuration, self.context.csrf, "yes", "yes")
        provider = SimpleNamespace(oauth_authorization_details=lambda *_: copy.deepcopy(self.details),
                                   oauth_authorization_decision=self.decision,
                                   verified_user=lambda _: {"id": self.context.user_id, "user_metadata": copy.deepcopy(self.metadata)},
                                   save_workspace_preferences=self.save_preferences)
        gateway = SimpleNamespace(billing=lambda _: {"overview": {"status": self.status}})
        self.app = FastAPI()
        self.app.add_middleware(SafeRequests, origin=ORIGIN)
        register_cloud_routes(self.app, sessions, provider, gateway, ORIGIN, page, configuration)
        self.client = TestClient(self.app, base_url=ORIGIN, follow_redirects=False)

    def test_connection_failure_logs_only_known_code_without_credentials(self):
        from unittest.mock import patch
        from dataclasses import replace
        from account_gateway import AccountFault
        self.setUp(replace(CONFIG, automatic_workspaces=True))
        for code, expected in [("account_response_invalid", "account_response_invalid"),
                               ("private-token-secret@example.invalid", "unclassified")]:
            with patch("cloud_access.prepare_workspace", side_effect=AccountFault(code)):
                with self.assertLogs("cloud_access", level="WARNING") as logs:
                    response = self.client.get("/cloud/workspaces")
            self.assertEqual(response.status_code, 503)
            self.assertEqual(len(logs.output), 1)
            self.assertRegex(logs.output[0], r"^WARNING:cloud_access:Cloud connection failed: " + expected + r" at cloud_access\.py:[0-9]+$")
            self.assertNotIn("private-token", response.text)

    def navigation_target(self, response):
        self.assertEqual(response.status_code, 200)
        self.assertNotIn('location', response.headers)
        self.assertIn('src="/assets/cloud-navigation.js"', response.text)
        self.assertRegex(response.text, r'<a id="cloud-continue" href="[^"]+" hidden></a>')
        self.assertNotIn('class="button"', response.text)
        self.assertNotIn('choose Continue', response.text)
        self.assertIn('lang="' + self.context.locale + '"', response.text)
        if self.context.locale == 'he':
            self.assertIn('יש להמתין. העורך ייפתח אוטומטית כשהסביבה תהיה מוכנה.', response.text)
        self.assertIn("form-action 'self' vscode:", response.headers['content-security-policy'])
        return html.unescape(re.search(r'id="cloud-continue" href="([^"]+)"', response.text)[1])

    def assert_editor_handoff(self, response):
        callback = urlsplit(self.navigation_target(response))
        self.assertEqual(callback.scheme + '://' + callback.netloc + callback.path, CONFIG.callback)
        fields = parse_qs(callback.query)
        self.assertEqual(set(fields), {'redirect'})
        application = urlsplit(fields['redirect'][0])
        self.assertEqual(application.netloc, '')
        self.assertEqual(application.path, '/api/v2/applications/auth-redirect')
        self.assertEqual(parse_qs(application.query), {'redirect_uri': [CONFIG.editors[USER]]})
        self.assertNotIn('private-token', response.text)

    def save_preferences(self, token, user_id, preferences):
        self.saves.append((token, user_id))
        self.metadata[KEY] = copy.deepcopy(preferences)

    def test_cloud_bridge_endpoint_requires_workspace_key_and_recent_owner_entry(self):
        from dataclasses import replace
        from auth_provider import AuthSession
        from secret_records import record_id
        from test_auth import MemoryStore
        import time
        config = replace(CONFIG, bridge_keys={USER: record_id("k" * 43)})
        self.setUp(config)
        # Register a complete fixture with the same production route checks.
        sessions = SimpleNamespace(read=self.read_session, csrf_matches=lambda c, v: c.csrf == v,
                                   store=MemoryStore(time.time), clock=time.time)
        approve(sessions, self.context, config, self.context.csrf, "yes", "yes")
        provider = SimpleNamespace(create_browser_session=lambda token: AuthSession("new-access", "new-refresh", 3600, USER))
        app = FastAPI(); app.add_middleware(SafeRequests, origin=ORIGIN)
        register_cloud_routes(app, sessions, provider, SimpleNamespace(billing=lambda _: {"overview": {"status": self.status}}), ORIGIN, page, config)
        client = TestClient(app, base_url=ORIGIN, follow_redirects=False)
        endpoint = '/api/cloud/account/redeem'
        headers = {'Authorization': 'Bearer ' + 'k' * 43}
        self.assertEqual(client.post(endpoint).status_code, 403)
        self.assertEqual(client.post(endpoint, headers=headers).status_code, 202)
        client.get('/cloud/open')
        self.assertEqual(client.post(endpoint, headers={**headers, 'Origin': ORIGIN}).status_code, 403)
        result = client.post(endpoint, headers=headers)
        self.assertEqual(result.json()['userId'], USER)
        self.assertIn('no-store', result.headers['cache-control'])
        self.assertEqual(client.post(endpoint, headers=headers).status_code, 202)
        client.get('/cloud/open'); self.status = 'suspended'
        self.assertEqual(client.post(endpoint, headers=headers).status_code, 403)

    def test_new_credit_cloud_requires_preapproval_even_after_desktop_signin(self):
        from account_deployment import AccountDeployment, NEW_CLOUD_ORIGIN
        from dataclasses import replace
        from unittest.mock import patch
        target = AccountDeployment("credits-new-azure", "a" * 20, "https://test-account.editorlm.com", "microcredits")
        config = replace(CONFIG, origin=NEW_CLOUD_ORIGIN, deployment=target, automatic_workspaces=True,
                         users=frozenset(), emails=frozenset({"approved@example.invalid"}))
        self.setUp(config)
        with patch("cloud_access.prepare_workspace") as provision:
            for route in ("/cloud", "/cloud/open", "/cloud/new", "/cloud/workspaces", "/cloud/preferences",
                          "/oauth/consent?authorization_id=" + AUTHORIZATION):
                self.assertEqual(self.client.get(route).status_code, 403, route)
            provision.assert_not_called()
            self.context.email = "APPROVED@example.invalid"
            self.assertEqual(self.client.get("/cloud").status_code, 200)

    def test_new_active_legacy_account_can_enter_without_pilot_membership(self):
        self.setUp(CloudConfiguration(CONFIG.origin, CLIENT, frozenset()))
        self.context.user_id = OTHER
        self.context.email = 'new@example.invalid'
        for route in ['/cloud/workspaces', '/cloud/new', '/cloud/open', '/cloud/preferences']:
            self.assertEqual(self.client.get(route).status_code, 200)
        self.assertEqual(cloud_return_response(SimpleNamespace(cookies={}), cloud_enabled=True).headers['location'], '/cloud/workspaces')

    def test_email_allowlist_configuration_is_bounded_and_not_a_domain_wildcard(self):
        environment = {'EDITORLM_CLOUD_ENABLED': 'true', 'EDITORLM_CLOUD_CODER_ORIGIN': CONFIG.origin,
                       'EDITORLM_CLOUD_OAUTH_CLIENT_ID': CLIENT, 'EDITORLM_CLOUD_ALLOWED_EMAILS': '["approved@example.invalid"]'}
        self.assertEqual(cloud_configuration(environment).emails, frozenset({'approved@example.invalid'}))
        for values in [['@example.invalid'], ['approved@example.invalid', 'APPROVED@example.invalid'], [' bad@example.invalid'], [str(i)+'@example.invalid' for i in range(51)]]:
            with self.assertRaises(ValueError):
                cloud_configuration(dict(environment, EDITORLM_CLOUD_ALLOWED_EMAILS=json.dumps(values)))

    def test_email_access_is_checked_from_session_not_query_or_profile(self):
        self.setUp(CloudConfiguration(CONFIG.origin, CLIENT, frozenset(), emails=frozenset({'approved@example.invalid'})))
        self.context.email = 'approved@example.invalid'
        self.assertEqual(self.client.get('/cloud/workspaces').status_code, 200)
        self.status = 'suspended'
        self.assertEqual(self.client.get('/cloud/workspaces').status_code, 403)
        self.status = 'active'
        self.context.email = 'unapproved@example.invalid'
        self.metadata['email'] = 'approved@example.invalid'
        self.assertEqual(self.client.get('/cloud/workspaces?email=approved@example.invalid').status_code, 200)
        self.assertEqual(self.client.get('/cloud/new').status_code, 200)
        # A caller cannot use the newly open access to select another owner's editor.
        self.assertEqual(self.client.get('/cloud/workspaces?owner=' + OTHER).status_code, 403)

    def test_unprepared_environment_waits_without_a_second_open_button(self):
        self.setUp(CloudConfiguration(CONFIG.origin, CLIENT, frozenset({USER})))
        for path in ['/cloud/workspaces', '/cloud/open', '/cloud/new']:
            response = self.client.get(path)
            self.assertEqual(response.status_code, 200)
            self.assertNotIn('location', response.headers)
            self.assertEqual(response.headers['refresh'], '15')
            self.assertIn('owner@example.invalid', response.text)
            self.assertNotIn('href="/cloud/open"', response.text)
            self.assertNotIn('href="/cloud/new"', response.text)

    def test_editor_destination_is_bound_to_the_verified_account(self):
        self.metadata['editor_url'] = 'https://evil.invalid'
        result = self.client.get('/cloud/open?user_id=' + OTHER)
        self.assert_editor_handoff(result)
        self.context.user_id = OTHER
        waiting = self.client.get('/cloud/open')
        self.assertEqual(waiting.status_code, 200)
        self.assertNotIn(CONFIG.editors[USER], waiting.text)
        environment = {'EDITORLM_CLOUD_ENABLED': 'true', 'EDITORLM_CLOUD_CODER_ORIGIN': CONFIG.origin,
                       'EDITORLM_CLOUD_OAUTH_CLIENT_ID': CLIENT, 'EDITORLM_CLOUD_PILOT_USER_IDS': json.dumps([USER])}
        for url in ['https://evil.invalid', 'https://a.workspaces.editorlm.com.evil.invalid', 'https://a.workspaces.editorlm.com/?token=x', 'https://user:pass@a.workspaces.editorlm.com']:
            with self.assertRaises(ValueError):
                cloud_configuration(dict(environment, EDITORLM_CLOUD_USER_EDITORS=json.dumps({USER: url})))

    def test_entry_offers_current_account_or_fresh_signin_without_auto_navigation(self):
        for locale in ['he', 'en']:
            self.context.locale = locale
            response = self.client.get('/cloud')
            self.assertEqual(response.status_code, 200)
            self.assertNotIn('location', response.headers)
            self.assertNotIn('refresh', response.headers)
            self.assertNotIn('/assets/cloud-navigation.js', response.text)
            self.assertIn('owner@example.invalid', response.text)
            self.assertIn('href="/cloud/workspaces"', response.text)
            self.assertIn('href="/sign-in?locale=' + locale + '"', response.text)
            self.assertIn('no-store', response.headers['cache-control'])
        self.assertEqual(self.decisions, [])

    def test_guest_entry_uses_unified_signin_and_workspace_stays_protected(self):
        self.signed_in = False
        response = self.client.get('/cloud')
        self.assertEqual(response.status_code, 303)
        self.assertEqual(response.headers['location'], '/sign-in')
        for path in ['/cloud/workspaces', '/cloud/new', '/cloud/open', '/cloud/preferences']:
            self.assertEqual(self.client.get(path).status_code, 401)

    def test_cloud_asks_for_email_signin_before_starting_with_old_oauth_cookie(self):
        from dataclasses import replace
        from unittest.mock import patch
        from account_deployment import AccountDeployment, NEW_CLOUD_ORIGIN
        target = AccountDeployment("credits-new-azure", "a" * 20, "https://test-account.editorlm.com", "microcredits")
        self.setUp(replace(CONFIG, origin=NEW_CLOUD_ORIGIN, deployment=target, automatic_workspaces=True))
        self.context.needs_cloud_sign_in = True
        with patch("cloud_access.prepare_workspace") as prepare:
            for path in ("/cloud", "/cloud/workspaces", "/oauth/consent?authorization_id=" + AUTHORIZATION):
                response = self.client.get(path)
                self.assertEqual(response.status_code, 303)
                self.assertEqual(response.headers["location"], "/sign-in")
            prepare.assert_not_called()

    def test_credit_entry_uses_verified_session_and_english_until_changed(self):
        from dataclasses import replace
        from account_deployment import AccountDeployment, NEW_CLOUD_ORIGIN
        target = AccountDeployment("credits-new-azure", "a" * 20, "https://test-account.editorlm.com", "microcredits")
        self.setUp(replace(CONFIG, origin=NEW_CLOUD_ORIGIN, deployment=target))
        chooser = self.client.get("/cloud")
        self.assertIn(self.context.email, chooser.text)
        self.assertIn('href="/sign-in?locale=', chooser.text)
        self.assertIn('href="/cloud/workspaces?owner=' + USER + '"', chooser.text)
        self.assertIn("cloud-navigation.js", self.client.get("/cloud/workspaces?owner=" + USER).text)
        self.assertEqual(self.client.get("/cloud?owner=" + OTHER).status_code, 403)
        self.assertIn("<option selected>English</option>", self.client.get("/cloud/preferences").text)
        self.metadata[KEY] = dict(version=1, language="Hebrew", agents=[], medical=False)
        self.assertIn("<option selected>Hebrew</option>", self.client.get("/cloud/preferences").text)
        self.status = "inactive"
        self.assertEqual(self.client.get("/cloud/workspaces?owner=" + USER).status_code, 403)
        self.signed_in = False
        self.assertEqual(self.client.get("/cloud").headers["location"], "/sign-in")

    def test_credit_entry_waits_for_approval_then_polls_preparation_and_capacity(self):
        from dataclasses import replace
        from unittest.mock import patch
        from account_deployment import AccountDeployment, NEW_CLOUD_ORIGIN
        target = AccountDeployment("credits-new-azure", "a" * 20, "https://test-account.editorlm.com", "microcredits")
        config = replace(copy.deepcopy(CONFIG), origin=NEW_CLOUD_ORIGIN, deployment=target, automatic_workspaces=True)
        self.setUp(config)
        with self.sessions.store.transaction() as tx:
            tx.delete("website_trial", record_id("cloud-onboarding:" + USER))
        with patch("cloud_access.prepare_workspace") as prepare:
            self.assertIn(self.context.email, self.client.get("/cloud").text)
            self.assertIn('action="/cloud/activate"', self.client.get("/cloud/workspaces?owner=" + USER).text)
            prepare.assert_not_called()
            approve(self.sessions, self.context, config, self.context.csrf, "yes", "yes")
            prepare.return_value = {"status": "pending", "bridgeKeyHash": "f" * 64}
            first = self.client.get("/cloud/workspaces?owner=" + USER)
            self.assertIn('/assets/cloud-project-wait.js', first.text)
            self.assertNotIn('Refresh', first.headers)
            next_url = html.unescape(re.search(r'data-next="([^"]+)"', first.text)[1])
            self.assertEqual(parse_qs(urlsplit(next_url).query)["owner"], [USER])
            poll = {"Accept": "application/json"}
            self.assertEqual(self.client.get(next_url, headers=poll).json(), {"delay": 3})
            prepare.return_value["reason"] = "capacity"
            self.assertEqual(self.client.get(next_url, headers=poll).json(), {"delay": 15})
            prepare.return_value.update(status="ready", url=CONFIG.editors[USER])
            self.assertTrue(self.client.get(next_url, headers=poll).json()["open"].startswith(config.callback + "?"))

    def test_starter_requires_separate_owner_bound_approval_on_new_cloud(self):
        from dataclasses import replace
        from account_deployment import AccountDeployment, NEW_CLOUD_ORIGIN
        from cloud_onboarding import approved_starter, consent_fields
        new = replace(CONFIG, origin=NEW_CLOUD_ORIGIN, deployment=AccountDeployment(
            "credits-new-azure", "a" * 20, "https://test-account.editorlm.com", "microcredits"))
        self.setUp(new)
        self.assertNotIn('name="starter"', consent_fields())
        self.assertIn('name="starter" value="yes">', consent_fields(starter=True))
        self.assertIsNone(approved_starter(self.sessions, self.context, new))
        form = dict(csrf=self.context.csrf, tools_consent="yes", costs_consent="yes", starter="yes")
        self.assertEqual(self.client.post("/cloud/activate", data={**form, "csrf":"wrong"}, headers={"Origin":ORIGIN}).status_code, 403)
        self.assertIsNone(approved_starter(self.sessions, self.context, new))
        self.assertEqual(self.client.post("/cloud/activate", data=form, headers={"Origin":ORIGIN}).status_code, 303)
        self.assertEqual(approved_starter(self.sessions, self.context, new)["hosts"], ["codex", "claude-code"])
        self.assertIsNone(approved_starter(self.sessions, self.context, CONFIG))
        self.context.user_id = OTHER
        self.assertIsNone(approved_starter(self.sessions, self.context, new))

    def test_ready_account_opens_its_editor_without_workspace_choices(self):
        for path in ['/cloud/workspaces', '/cloud/open', '/cloud/new']:
            response = self.client.get(path)
            self.assertEqual(response.status_code, 200)
            self.assert_editor_handoff(response)
            self.assertNotIn('private-token', response.text)
        self.assertEqual(self.saves, [])

    def test_preferences_are_saved_without_creating_another_environment(self):
        from urllib.parse import parse_qs, urlsplit
        response = self.client.get('/cloud/preferences')
        self.assertEqual(response.status_code, 200)
        self.assertNotIn(' checked', response.text)
        self.assertIn('תקנות הנכות', response.text)
        fields = {"csrf": self.context.csrf, "language": "Hebrew", "github-copilot": "on", "medical": "on"}
        response = self.client.post('/cloud/preferences', data=fields, headers={"Origin": ORIGIN})
        self.assertEqual(response.status_code, 303)
        self.assertEqual(self.saves, [("private-token", USER)])
        response = self.client.get('/cloud/new')
        parsed = urlsplit(self.navigation_target(response))
        self.assert_editor_handoff(response)
        self.assertNotIn('language', parse_qs(parsed.query))
        self.assert_editor_handoff(self.client.get('/cloud/open'))
        self.assertIn('name="medical" value="on" checked', self.client.get('/cloud/preferences').text)

    def test_preferences_reject_cross_account_and_invalid_input(self):
        valid = {"csrf": self.context.csrf, "language": "English"}
        for patch in [{"csrf": "bad"}, {"medical": "true"}, {"language": "<script>"}, {"role": "admin"}]:
            response = self.client.post('/cloud/preferences', data={**valid, **patch}, headers={"Origin": ORIGIN})
            self.assertGreaterEqual(response.status_code, 400)
        self.assertEqual(self.saves, [])
        self.context.user_id = OTHER
        self.assertEqual(self.client.post('/cloud/preferences', data=valid, headers={"Origin": ORIGIN}).status_code, 303)
        self.assertEqual(self.saves, [("private-token", OTHER)])
        self.assertEqual(self.client.post('/cloud/preferences', data={**valid, "user_id": USER}, headers={"Origin": ORIGIN}).status_code, 403)
        self.assertEqual(self.saves, [("private-token", OTHER)])

    def read_session(self, _):
        if not self.signed_in:
            raise BrowserFault("browser_sign_in_required")
        return self.context

    def decision(self, access, identity, action):
        self.decisions.append((access, identity, action))
        return {"redirect_url": self.redirect}

    def get(self):
        return self.client.get("/oauth/consent", params={"authorization_id": AUTHORIZATION})

    def post(self, **changes):
        fields = {"authorization_id": AUTHORIZATION, "decision": "approve", "csrf": self.context.csrf}
        fields.update(changes)
        return self.client.post("/oauth/consent", data=fields, headers={"Origin": ORIGIN})

    def test_explicit_consent_issues_only_provider_redirect_and_no_credentials_in_html(self):
        self.sessions.store.records.clear()
        response = self.get()
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("private-token", response.text)
        self.assertEqual(self.decisions, [])
        result = self.post()
        self.assertEqual(self.navigation_target(result), self.redirect)
        self.assertEqual(self.decisions, [("private-token", AUTHORIZATION, "approve")])

    def test_cross_account_client_callback_and_scope_mismatch_never_approve(self):
        valid = copy.deepcopy(self.details)
        for patch in [{"user": {"id": OTHER}}, {"client": {"id": OTHER}},
                      {"client": None}, {"scope": "openid email profile admin"},
                      {"scope": "openid email profile profile"}, {"redirect_uri": "https://evil.invalid/callback"}]:
            self.details = dict(valid, **patch)
            self.assertEqual(self.post().status_code, 503)
        self.assertEqual(self.decisions, [])

    def test_current_account_status_and_oidc_identity_checked_on_every_request(self):
        self.sessions.store.records.clear()
        self.assertEqual(self.get().status_code, 200)
        self.status = "suspended"
        self.assertEqual(self.post().status_code, 403)
        self.status = "active"
        self.context.user_id = OTHER
        self.assertEqual(self.client.get("/cloud/workspaces").status_code, 200)
        self.assertEqual(self.post().status_code, 503)  # The old OIDC request still belongs to USER.
        self.assertEqual(self.decisions, [])

    def test_no_sign_in_csrf_or_origin_bypass(self):
        self.signed_in = False
        response = self.get()
        self.assertEqual(response.status_code, 303)
        self.assertEqual(response.headers['location'], '/sign-in')
        self.assertIn(CLOUD_RETURN_COOKIE, response.headers['set-cookie'])
        self.assertIn('HttpOnly', response.headers['set-cookie'])
        self.assertIn('Secure', response.headers['set-cookie'])
        self.signed_in = True
        self.assertEqual(self.post(csrf="wrong").status_code, 403)
        self.assertEqual(self.client.post("/oauth/consent", headers={"Origin": "https://evil.invalid"}).status_code, 403)
        self.assertEqual(self.decisions, [])

    def test_login_return_starts_fresh_authorization_after_email_code(self):
        request = SimpleNamespace(cookies={CLOUD_RETURN_COOKIE: AUTHORIZATION})
        response = cloud_return_response(request, cloud_enabled=True)
        self.assertEqual(response.headers['location'], '/cloud/workspaces')
        self.assertIn('Max-Age=0', response.headers['set-cookie'])
        self.assertEqual(cloud_return_response(request, cloud_enabled=False).headers['location'], '/account')
        request.cookies[CLOUD_RETURN_COOKIE] = 'https://evil.invalid'
        self.assertEqual(cloud_return_response(request, cloud_enabled=True).headers['location'], '/cloud/workspaces')
        self.signed_in = False
        self.assertEqual(self.client.get('/oauth/consent?authorization_id=bad').status_code, 503)

    def test_redirect_validation_rejects_credentials_other_origins_and_repeated_state(self):
        for value in ["https://evil.invalid/?code=x&state=y", CONFIG.callback + "?code=x&state=a&state=b",
                      CONFIG.callback + "?code=x&state=y#fragment", CONFIG.callback + "?access_token=private-token&state=y"]:
            self.details = {"redirect_url": value}
            self.assertEqual(self.get().status_code, 503)
        self.assertEqual(self.decisions, [])

    def test_existing_consent_and_cancel_do_not_create_new_grants(self):
        self.details = {"redirect_url": self.redirect}
        self.assertEqual(self.navigation_target(self.get()), self.redirect)
        self.assertEqual(self.post(decision="deny").status_code, 200)
        self.assertEqual(self.decisions, [])

    def test_provider_deny_and_invalid_identifiers(self):
        self.redirect = CONFIG.callback + "?error=access_denied&state=opaque-state"
        self.assertEqual(self.navigation_target(self.post(decision="deny")), self.redirect)
        self.assertEqual(self.decisions[-1][2], "deny")
        self.decisions.clear()
        self.assertEqual(self.post(authorization_id="../../token").status_code, 503)
        self.assertEqual(self.decisions, [])

    def test_combined_approval_skips_only_matching_cloud_consent(self):
        self.assertEqual(self.navigation_target(self.get()), self.redirect)
        self.assertEqual(self.decisions, [("private-token", AUTHORIZATION, "approve")])
        self.decisions.clear()
        key = ('website_trial', record_id('cloud-onboarding:' + USER))
        expiry, approval = self.sessions.store.records[key]
        approval['client_id'] = OTHER
        self.sessions.store.records[key] = (expiry, approval)
        self.assertIn('action="/oauth/consent"', self.get().text)
        self.assertEqual(self.decisions, [])

    def test_usage_approval_requires_csrf_origin_and_both_explicit_choices(self):
        self.sessions.store.records.clear()
        response = self.client.get('/cloud/workspaces')
        self.assertIn('name="tools_consent"', response.text)
        self.assertIn('href="/sign-in?locale=he"', response.text)
        fields = {'csrf': self.context.csrf, 'tools_consent':'yes', 'costs_consent':'yes'}
        for changes in [{'csrf':'wrong'}, {'tools_consent':'no'}, {'costs_consent':'no'}]:
            response = self.client.post('/cloud/activate', data={**fields,**changes}, headers={'Origin':ORIGIN})
            self.assertEqual(response.status_code,403)
            self.assertFalse(has_approval(self.sessions,self.context,CONFIG))
        self.assertEqual(self.client.post('/cloud/activate',data=fields,headers={'Origin':'https://evil.invalid'}).status_code,403)
        self.assertEqual(self.client.post('/cloud/activate',data=fields,headers={'Origin':ORIGIN}).status_code,303)
        self.assertTrue(has_approval(self.sessions,self.context,CONFIG))
        self.context.user_id=OTHER
        self.assertFalse(has_approval(self.sessions,self.context,CONFIG))

    def test_disabled_feature_registers_no_routes_and_config_caps_pilot_at_twenty(self):
        self.assertIsNone(cloud_configuration({}))
        app = FastAPI()
        register_cloud_routes(app, None, None, None, ORIGIN, page, None)
        self.assertEqual(TestClient(app).get("/cloud").status_code, 404)
        environment = {"EDITORLM_CLOUD_ENABLED": "true", "EDITORLM_CLOUD_CODER_ORIGIN": CONFIG.origin,
                       "EDITORLM_CLOUD_OAUTH_CLIENT_ID": CLIENT, "EDITORLM_CLOUD_PILOT_USER_IDS": json.dumps([USER]), "EDITORLM_CLOUD_USER_EDITORS": json.dumps(CONFIG.editors)}
        self.assertEqual(cloud_configuration(environment), CONFIG)
        self.assertEqual(cloud_configuration(dict(environment, EDITORLM_CLOUD_PILOT_USER_IDS="[]")).users, frozenset())
        for values in [[USER, USER], [str(__import__('uuid').uuid4()) for _ in range(51)]]:
            with self.assertRaises(ValueError):
                cloud_configuration(dict(environment, EDITORLM_CLOUD_PILOT_USER_IDS=json.dumps(values)))


if __name__ == "__main__":
    unittest.main()
