import re
import secrets
import unittest
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

from fastapi.testclient import TestClient

from auth_provider import pkce_challenge, AuthSession
from browser_sessions import BrowserFault, BrowserSessions
from browser_routes import SESSION_COOKIE
from email_signin import EmailSignIn
from test_auth import MemoryStore
from test_browser import BrowserProvider
from web_app import create_app


class BrowserWebTests(unittest.TestCase):
    def setUp(self):
        self.origin = "https://app.editorlm.com"
        self.now = 100000.0
        self.store = MemoryStore(lambda: self.now)
        self.provider = BrowserProvider()
        service = EmailSignIn(self.store, self.provider, secrets.token_bytes(32), clock=lambda: self.now)
        self.client = TestClient(create_app(service, self.origin), base_url=self.origin, follow_redirects=False)
        self.client.__enter__()
        self.state, self.verifier = secrets.token_hex(32), secrets.token_urlsafe(48)
        self.headers = {"authorization": "Bearer desktop-access"}

    def tearDown(self):
        self.client.__exit__(None, None, None)

    def bind(self, locale="en"):
        start = self.client.post("/api/browser/start", headers=self.headers, json={"state": self.state,
                                 "challenge": pkce_challenge(self.verifier), "locale": locale})
        self.assertEqual(start.status_code, 200)
        bound = self.client.get(start.json()["url"])
        self.assertEqual(bound.status_code, 303)
        self.assertEqual(bound.headers["location"], "/auth/browser/view")
        self.assertIn("HttpOnly", bound.headers["set-cookie"])
        self.assertIn("Secure", bound.headers["set-cookie"])
        view = self.client.get("/auth/browser/view")
        self.assertEqual(view.status_code, 200)
        self.csrf = re.search('name="csrf" value="([^"]+)"', view.text)[1]
        callback = re.search('href="(vscode:[^"]+)"', view.text)[1].replace("&amp;", "&")
        code = parse_qs(urlsplit(callback).query)["code"][0]
        self.proof = {"state": self.state, "code": code, "verifier": self.verifier}
        self.assertNotIn(self.verifier, view.text)
        self.assertNotIn("browser-refresh", view.text)
        return view

    def test_complete_handoff_sends_only_opaque_cookie_to_browser(self):
        self.bind()
        inspected = self.client.post("/api/browser/inspect", headers=self.headers, json=self.proof)
        self.assertEqual(inspected.status_code, 200)
        self.assertRegex(inspected.json()["number"], r"^[0-9]{6}$")
        confirmed = self.client.post("/api/browser/confirm", headers=self.headers, json={**self.proof, "approved": True})
        self.assertEqual(confirmed.json(), {"status": "approved"})
        self.assertEqual(self.client.get("/auth/browser/status").json(), {"phase": "ready"})
        finished = self.client.post("/auth/browser/finish", headers={"origin": self.origin}, data={"csrf": self.csrf})
        self.assertEqual(finished.status_code, 303)
        self.assertEqual(finished.headers["location"], "/account")
        self.assertIn(SESSION_COOKIE, finished.headers["set-cookie"])
        self.assertIn("Path=/;", finished.headers["set-cookie"])
        self.assertNotIn("Domain=", finished.headers["set-cookie"])
        self.assertNotIn("browser-refresh", str(finished.headers))
        self.assertEqual(self.client.get("/auth/browser/status").status_code, 410)
        # Same browser/verified account: no extra prompt or OAuth session.
        self.state = secrets.token_hex(32)
        url = self.client.post("/api/browser/start", headers=self.headers, json={"state": self.state,
                               "challenge": pkce_challenge(self.verifier)}).json()["url"]
        self.assertEqual(self.client.get(url).headers["location"], "/account")
        self.assertEqual(self.provider.issued, 1)

    def test_office_existing_identity_redirects_straight_to_microsoft_without_html(self):
        from office_service import OfficeService
        from test_office import MemoryOfficeStore, FakeOffice, USER, OTHER
        office_store, office_provider = MemoryOfficeStore(), FakeOffice()
        office_store.verify_authority = lambda: None
        office_provider.close = lambda: None
        office = OfficeService(office_store, office_provider, None, clock=lambda: office_store.now)
        gateway = SimpleNamespace(overview=lambda token: {'status': 'active'}, close=lambda: None)
        service = EmailSignIn(self.store, self.provider, secrets.token_bytes(32), clock=lambda: self.now)
        sessions = BrowserSessions(self.store, self.provider, clock=lambda: self.now)
        with self.store.transaction() as tx:
            owner_cookie = sessions.issue(tx, AuthSession('browser-access', 'refresh', 3600, USER), 'en')
            other_cookie = sessions.issue(tx, AuthSession('other', 'refresh-other', 3600, OTHER), 'en')
        with TestClient(create_app(service, self.origin, gateway=gateway, office=office), base_url=self.origin, follow_redirects=False) as client:
            client.cookies.set(SESSION_COOKIE, owner_cookie)
            def start():
                return client.post('/api/browser/start', headers=self.headers, json={
                    'state': secrets.token_hex(32), 'challenge': pkce_challenge(self.verifier), 'target': 'office'}).json()['url']
            url = start()
            result = client.get(url)
            self.assertEqual(result.status_code, 303)
            self.assertEqual(urlsplit(result.headers['location']).hostname, 'login.microsoftonline.com')
            self.assertEqual(result.content, b'', 'No auto-submit HTML or account page is rendered')
            self.assertEqual(client.get(url).status_code, 410, 'Native handoff remains one-use')
            office_store.now += 11
            gateway.overview = lambda token: {'status': 'suspended'}
            self.assertEqual(client.get(start()).status_code, 403)
            gateway.overview = lambda token: {'status': 'active'}
            url = start()
            client.cookies.clear()
            client.cookies.set(SESSION_COOKIE, other_cookie)
            self.assertEqual(client.get(url).headers['location'], '/auth/browser/view', 'Wrong browser identity must still be confirmed')

    def test_cross_origin_missing_bearer_wrong_cookie_and_duplicate_fields_fail(self):
        self.assertEqual(self.client.post("/api/browser/start", json={"state": self.state,
                         "challenge": pkce_challenge(self.verifier)}).status_code, 401)
        self.bind()
        self.assertEqual(self.client.post("/api/browser/confirm", headers={**self.headers, "origin": "https://evil.invalid"},
                         json={**self.proof, "approved": True}).status_code, 403)
        self.assertEqual(self.client.post("/api/browser/confirm", headers=self.headers,
                         json={**self.proof, "approved": "true"}).status_code, 400)
        self.client.post("/api/browser/confirm", headers=self.headers, json={**self.proof, "approved": True})
        for headers, data in [({}, {"csrf": self.csrf}), ({"origin": self.origin}, {"csrf": "wrong"}),
                               ({"origin": self.origin, "content-type": "application/x-www-form-urlencoded"}, "csrf=x&csrf=y")]:
            body = {"content": data} if isinstance(data, str) else {"data": data}
            self.assertIn(self.client.post("/auth/browser/finish", headers=headers, **body).status_code, (403, 410))
        self.client.cookies.clear()
        self.assertEqual(self.client.post("/auth/browser/finish", headers={"origin": self.origin}, data={"csrf": self.csrf}).status_code, 410)

    def test_old_cookie_refresh_failure_still_displays_new_matching_number(self):
        self.bind()
        self.client.post("/api/browser/confirm", headers=self.headers, json={**self.proof, "approved": True})
        self.client.post("/auth/browser/finish", headers={"origin": self.origin}, data={"csrf": self.csrf})
        self.now += 3600
        self.state = secrets.token_hex(32)
        self.provider.fail_refresh = "authentication_unavailable"
        page = self.bind()
        self.assertRegex(page.text, r'class="match-number" dir="ltr">[0-9]{6}</div>')
        self.assertEqual(self.provider.issued, 1, "No new session before desktop approval")
        self.assertEqual(self.client.post("/auth/browser/finish", headers={"origin": self.origin}, data={"csrf": self.csrf}).status_code, 410)

    def test_hebrew_request_page_is_english_with_one_action_and_no_inline_code(self):
        view = self.bind("he")
        self.assertIn('lang="en" dir="ltr"', view.text)
        self.assertEqual(view.text.count('class="button"'), 1)
        self.assertIn('src="/assets/browser-handoff.js"', view.text)
        self.assertNotIn("unsafe-inline", view.headers["content-security-policy"])
        self.assertEqual(view.headers["referrer-policy"], "strict-origin")
        self.assertEqual(view.headers["cache-control"], "no-store")
        self.assertEqual(self.client.get("/assets/browser-handoff.js").status_code, 200)

    def test_expiry_and_cancellation_show_one_recovery_action(self):
        self.bind()
        self.client.post("/api/browser/confirm", headers=self.headers, json={**self.proof, "approved": False})
        self.assertEqual(self.client.get("/auth/browser/status").json(), {"phase": "cancelled"})
        view = self.client.get("/auth/browser/view")
        self.assertEqual(view.status_code, 410)
        self.assertIn("Choose My Account", view.text)
        self.assertEqual(self.provider.issued, 0)
        self.now += 90
        self.assertEqual(self.client.get("/auth/browser/status").status_code, 410)

    def test_browser_errors_distinguish_expiry_service_and_auth_without_secrets(self):
        for code, status, title in [
            ("browser_link_expired", 410, "Account link expired or already used"),
            ("account_service_unavailable", 503, "Account service temporarily unavailable"),
            ("browser_sign_in_required", 401, "Reconnect this browser"),
            ("request_not_allowed", 403, "Account request rejected"),
            ("browser_rate_limited", 429, "Too many account requests"),
        ]:
            def fail(code=code):
                raise BrowserFault(code)
            self.client.app.add_api_route("/account/fixture-" + code, fail, methods=["GET"])
            result = self.client.get("/account/fixture-" + code)
            self.assertEqual(result.status_code, status)
            self.assertIn(title, result.text)
            self.assertIn("No confirmation is pending in VS Code", result.text)
            self.assertIn("Error: " + code, result.text)
            self.assertNotIn("browser-refresh", result.text)
            self.assertNotIn("desktop-access", result.text)
            self.assertEqual(result.headers["cache-control"], "no-store")
            if status in {429, 503}:
                self.assertEqual(result.headers["Retry-After"], "60")


if __name__ == "__main__":
    unittest.main()
