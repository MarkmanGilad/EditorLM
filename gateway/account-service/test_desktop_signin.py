import re
import secrets
import unittest
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import parse_qs, urlsplit
from unittest.mock import patch

from fastapi.testclient import TestClient

from auth_provider import AuthSession, pkce_challenge
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserSessions
from desktop_routes import CONNECT_COOKIE
from email_signin import EmailSignIn
from secret_records import record_id
from test_auth import MemoryStore
from test_browser import USER
from test_website_signin import WebsiteProvider, Trials, LEGAL
from website_signin import WebsiteSignIn
from web_app import create_app


class DesktopTests(unittest.TestCase):
    def setUp(self):
        self.now = 100000.0
        self.origin = "https://app.editorlm.com"
        self.store, self.provider, self.trials = MemoryStore(lambda: self.now), WebsiteProvider(), Trials()
        self.trials.existing = True
        self.sessions = BrowserSessions(self.store, self.provider, clock=lambda: self.now)
        self.policy = {"web_trial_mode": True, "send_allowed": True, "create_user": True, "registration_open": True}
        self.patcher = patch.object(WebsiteSignIn, "policy", side_effect=lambda email=None: self.policy)
        self.patcher.start()
        self.app = create_app(EmailSignIn(self.store, self.provider, secrets.token_bytes(32), clock=lambda: self.now), self.origin,
                             trials=self.trials, website_options={"site_key": "0xValidSiteKey", "legal": LEGAL})
        self.client = TestClient(self.app, base_url=self.origin, follow_redirects=False, client=("203.0.113.7", 4000))
        self.client.__enter__()
        self.state, self.verifier = secrets.token_hex(32), secrets.token_urlsafe(48)

    def tearDown(self):
        self.client.__exit__(None, None, None)
        self.patcher.stop()

    def signed_browser(self):
        with self.store.transaction() as tx:
            cookie = self.sessions.issue(tx, AuthSession("original-browser-access", "original-browser-refresh", 3600, USER), "en")
        self.client.cookies.set(SESSION_COOKIE, cookie)
        return cookie

    def start(self, **overrides):
        return self.client.post("/api/desktop/start", json={"state": self.state, "challenge": pkce_challenge(self.verifier),
            "callback_uri": "vscode://editorlm.editorlm/auth-callback?windowId=7", "locale": "he", **overrides})

    def bind(self):
        response = self.start()
        self.assertEqual(response.status_code, 200)
        self.link = response.json()["url"]
        self.assertNotIn(self.verifier, self.link)
        bound = self.client.get(self.link)
        self.assertEqual(bound.status_code, 303)
        return self.client.get("/auth/connect/view")

    def approve(self):
        page = self.client.get("/auth/connect/view")
        self.assertEqual(page.status_code, 200)
        self.assertIn("owner@example.invalid", page.text)
        csrf = re.search('name="csrf" value="([^"]+)"', page.text)[1]
        response = self.client.post("/auth/connect/confirm", headers={"origin": self.origin}, data={"csrf": csrf})
        self.assertEqual(response.status_code, 303)
        url = urlsplit(response.headers["location"])
        self.assertEqual(url.scheme + "://" + url.netloc + url.path, "vscode://editorlm.editorlm/auth-callback")
        params = parse_qs(url.query)
        self.assertEqual(params["windowId"], ["7"])
        return {"state": self.state, "code": params["code"][0], "verifier": self.verifier}

    def test_explicit_account_confirmation_mints_independent_session_once(self):
        browser_cookie = self.signed_browser()
        page = self.bind()
        self.assertEqual(self.provider.issued, 0)
        self.assertIn('lang="en" dir="ltr"', page.text)
        proof = self.approve()
        self.assertEqual(self.provider.issued, 0)
        bad = self.client.post("/api/desktop/redeem", json={**proof, "verifier": secrets.token_urlsafe(48)})
        self.assertEqual(bad.status_code, 410)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: self.client.post("/api/desktop/redeem", json=proof), range(2)))
        self.assertEqual(sorted(r.status_code for r in results), [200, 410])
        result = next(r.json() for r in results if r.status_code == 200)
        self.assertEqual(result["refreshKind"], "account-oauth")
        self.assertEqual(result["userId"], USER)
        self.assertEqual(self.provider.issued, 1)
        with self.store.transaction() as tx:
            browser = tx.get("browser_session", record_id(browser_cookie))
        self.assertEqual(browser["refresh_token"], "original-browser-refresh")
        self.assertNotEqual(result["refreshToken"], browser["refresh_token"])

    def test_other_browser_and_wrong_callback_cannot_bind_or_redeem(self):
        self.signed_browser(); self.bind()
        with TestClient(self.app, base_url=self.origin, follow_redirects=False) as other:
            self.assertEqual(other.get(self.link).status_code, 410)
            self.assertEqual(other.get("/auth/connect/view").status_code, 410)
        self.assertEqual(self.client.get(self.link).status_code, 303)
        self.assertEqual(self.client.post("/auth/connect/confirm", data={"csrf": "wrong"}).status_code, 403)
        for callback in ["https://attacker.invalid", "vscode://other.extension/auth-callback?windowId=7",
                         "vscode://editorlm.editorlm/auth-callback?windowId=7&next=evil", "vscode://editorlm.editorlm/auth-callback?windowId=0"]:
            self.assertEqual(self.start(callback_uri=callback).status_code, 400)
        self.assertEqual(self.provider.issued, 0)

    def test_expired_and_uncertain_redemptions_do_not_replace_a_browser_session(self):
        self.signed_browser(); self.bind(); proof = self.approve()
        self.provider.fail_issue = "authentication_unavailable"
        self.assertEqual(self.client.post("/api/desktop/redeem", json=proof).status_code, 410)
        self.provider.fail_issue = None
        self.assertEqual(self.client.post("/api/desktop/redeem", json=proof).status_code, 410)
        self.assertEqual(self.provider.issued, 1)
        self.state = secrets.token_hex(32)
        self.bind(); proof = self.approve(); self.now += 61
        self.assertEqual(self.client.post("/api/desktop/redeem", json=proof).status_code, 410)
        self.assertEqual(self.provider.issued, 1)

    def test_login_and_trial_must_complete_before_the_app_confirmation(self):
        response = self.bind()
        self.assertEqual(response.status_code, 303)
        self.assertTrue(response.headers["location"].startswith("/sign-in"))
        self.signed_browser(); self.trials.existing = False
        self.assertEqual(self.client.get("/auth/connect/view").headers["location"], "/register/trial")
        page = self.client.get("/register/trial")
        csrf = re.search('name="csrf" value="([^"]+)"', page.text)[1]
        self.assertEqual(self.client.post("/auth/connect/confirm", headers={"origin": self.origin}, data={"csrf": csrf}).headers["location"], "/register/trial")
        self.assertEqual(self.provider.issued, 0)
        self.trials.existing = True
        self.assertEqual(self.client.get("/register/trial").headers["location"], "/auth/connect/view")
        self.assertEqual(self.client.get("/auth/connect/view").status_code, 200)

    def test_closed_cutover_and_refresh_error_contract(self):
        self.policy["web_trial_mode"] = False
        self.assertEqual(self.start().status_code, 503)
        for code, expected in [("authentication_session_rejected", 401), ("authentication_unavailable", 503)]:
            self.provider.fail_refresh = code
            result = self.client.post("/api/desktop/refresh", json={"refresh_token": "desktop-refresh", "user_id": USER})
            self.assertEqual(result.status_code, expected)
            self.assertEqual(result.json()["error_code"], "session_expired" if expected == 401 else "account_service_unavailable")
        self.provider.fail_refresh = None
        good = self.client.post("/api/desktop/refresh", json={"refresh_token": "desktop-refresh", "user_id": USER})
        self.assertEqual(good.status_code, 200)
        self.assertEqual(good.json()["refresh_token"], "rotated-refresh")


if __name__ == "__main__":
    unittest.main()
