import re
import secrets
import unittest
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import parse_qs, urlsplit, unquote
from unittest.mock import Mock, patch

from fastapi.testclient import TestClient

from auth_provider import AuthSession, pkce_challenge
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserSessions
from desktop_routes import CONNECT_COOKIE
from desktop_signin import DesktopSignIn, DesktopFault
from email_signin import EmailSignIn
from ocr_consent_routes import OcrConsent
from secret_records import record_id
from test_auth import MemoryStore
from test_browser import USER
from test_website_signin import WebsiteProvider, Trials, LEGAL
from website_signin import WebsiteSignIn
from web_app import create_app


def create_client(fixture):
    fixture.app = create_app(EmailSignIn(fixture.store, fixture.provider, secrets.token_bytes(32), clock=lambda: fixture.now), fixture.origin,
                         trials=fixture.trials, website_options={"site_key": "0xValidSiteKey", "legal": LEGAL})
    fixture.client = TestClient(fixture.app, base_url=fixture.origin, follow_redirects=False, client=("203.0.113.7", 4000))
    fixture.client.__enter__()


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
        create_client(self)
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

    def bind(self, **overrides):
        response = self.start(**overrides)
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
        url = urlsplit(unquote(urlsplit(response.headers["location"]).fragment))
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
        self.bind(); proof = self.approve(); self.now += 301
        self.assertEqual(self.client.post("/api/desktop/redeem", json=proof).status_code, 410)
        self.assertEqual(self.provider.issued, 1)

    def test_handoff_page_is_clear_and_keeps_proof_out_of_requests(self):
        self.signed_browser(); self.bind(); self.approve()
        response = self.client.get("/auth/connect/complete")
        self.assertEqual(response.status_code, 200)
        self.assertIn("Close this tab — go to VS Code and continue there.", response.text)
        self.assertIn("סגור לשונית זו — עבור ל־VS Code והמשך שם.", response.text)
        self.assertIn('id="open-vscode" hidden', response.text)
        self.assertNotIn(self.state, response.text)
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertIn("script-src 'self'", response.headers["content-security-policy"])
        script = self.client.get("/assets/desktop-connect.js")
        self.assertEqual(script.status_code, 200)
        self.assertIn("history.replaceState", script.text)
        self.assertIn("location.href = target", script.text)

    def test_desktop_return_waits_for_open_and_does_not_shadow_the_form_script(self):
        response = self.client.get("/auth/connect/complete?client=editorlm")
        self.assertEqual(response.status_code, 200)
        self.assertIn("choose Open", response.text)
        self.assertIn("before closing this tab", response.text)
        self.assertIn("רק אחרי", response.text)
        self.assertNotIn("אפשר לסגור את הלשונית ולהמשיך בעורך", response.text)
        self.assertNotIn("VS Code", response.text)
        self.assertIn('id="open-vscode" hidden', response.text)
        self.assertIn('src="/assets/desktop-connect.js"', response.text)
        self.assertNotIn(self.state, response.text)
        form_script = self.client.get("/assets/desktop-handoff.js")
        self.assertIn('getElementById("desktop-handoff")', form_script.text)
        self.assertNotIn("location.href = target", form_script.text)

    def test_browser_approval_delay_has_five_minutes_but_proof_is_still_single_use(self):
        self.signed_browser(); self.bind(); proof = self.approve()
        self.now += 240
        self.assertEqual(self.client.post("/api/desktop/redeem", json=proof).status_code, 200)
        self.assertEqual(self.client.post("/api/desktop/redeem", json=proof).status_code, 410)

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

    def email_confirmation(self, *, native=False):
        self.bind(**({"callback_uri": "editorlm://account/sign-in"} if native else {}))
        self.client.get("/sign-in")
        page = self.client.get("/auth/website")
        csrf = re.search('name="csrf" value="([^"]+)"', page.text)[1]
        response = self.client.post("/auth/website/send", headers={"origin": self.origin}, data={
            "csrf": csrf, "email": "owner@example.invalid", "group": "",
            "cf-turnstile-response": secrets.token_urlsafe(64)})
        self.assertEqual(response.status_code, 303)
        self.client.get("/auth/website-complete", params={"state": self.provider.sent[-1][1], "code": "verified-website-code"})
        page = self.client.get("/auth/website")
        self.assertIn("Confirm sign-in and connect EditorLM", page.text)
        self.assertIn("EditorLM Desktop window" if native else "VS Code window 7", page.text)
        return {name: re.search('name="' + name + '" value="([^"]+)"', page.text)[1] for name in ("csrf", "connect")}

    def configure_setup_ocr(self):
        service = Mock(spec=OcrConsent)
        service.matches_review = OcrConsent.matches_review
        service.legal = LEGAL
        policy = dict(accepted=False, region="northeurope", policy_revision=1, terms_version="v1", privacy_version="v1")
        receipts = []
        def call(token, fields=None):
            if fields is not None:
                receipts.append((token, fields["action_id"]))
                policy["accepted"] = True
            return policy.copy()
        service.call.side_effect = call
        self.client.__exit__(None, None, None)
        with patch("ocr_consent_routes.register_ocr_consent_routes", return_value=service):
            create_client(self)
        return policy, receipts

    def test_native_setup_approves_ocr_once_before_handoff(self):
        policy, receipts = self.configure_setup_ocr()
        fields = self.email_confirmation(native=True)
        headers = {"origin": self.origin}
        response = self.client.post("/auth/website/finish", headers=headers, data=fields)
        self.assertEqual(response.headers["location"], "/auth/connect/view")
        def review():
            page = self.client.get("/auth/connect/view")
            self.assertIn("Microsoft Azure Document Intelligence", page.text)
            self.assertIn("Approve OCR and connect", page.text)
            return dict(re.findall(r'<input type="hidden" name="([^"]+)" value="([^"]+)">', page.text), consent="yes")
        fields = review()
        self.assertFalse(receipts)
        for change in ({"connect": "wrong"}, {"csrf": "wrong"}, {"consent": "no"}):
            self.assertEqual(self.client.post("/auth/connect/confirm", headers=headers, data=fields | change).status_code, 403)
        policy["policy_revision"] = 2
        self.assertEqual(self.client.post("/auth/connect/confirm", headers=headers, data=fields).headers["location"], "/auth/connect/view")
        self.assertFalse(receipts)
        fields = review()
        response = self.client.post("/auth/connect/confirm", headers=headers, data=fields)
        self.assertIn("editorlm%3A", response.headers["location"])
        proof = parse_qs(urlsplit(unquote(urlsplit(response.headers["location"]).fragment)).query)
        self.assertEqual(self.client.post("/api/desktop/redeem", json={"state": self.state, "code": proof["code"][0], "verifier": self.verifier}).status_code, 200)
        self.state = secrets.token_hex(32)
        self.assertNotIn("Approve OCR", self.bind(callback_uri="editorlm://account/sign-in").text)
        self.assertEqual(len(receipts), 1)

    def test_native_setup_can_connect_without_authorizing_ocr(self):
        _, receipts = self.configure_setup_ocr()
        self.signed_browser()
        page = self.bind(callback_uri="editorlm://account/sign-in")
        self.assertIn("Continue without enabling OCR", page.text)
        csrf = re.search('name="csrf" value="([^"]+)"', page.text)[1]
        response = self.client.post("/auth/connect/confirm", headers={"origin": self.origin}, data={"csrf": csrf})
        self.assertIn("editorlm%3A", response.headers["location"])
        self.assertFalse(receipts)

    def test_existing_account_combines_email_confirmation_and_app_connection(self):
        fields = self.email_confirmation()
        self.assertEqual(self.provider.issued, 0)
        response = self.client.post("/auth/website/finish", headers={"origin": self.origin}, data=fields)
        self.assertEqual(response.status_code, 303)
        self.assertTrue(response.headers["location"].startswith("/auth/connect/complete#vscode%3A"))
        proof = parse_qs(urlsplit(unquote(urlsplit(response.headers["location"]).fragment)).query)
        response = self.client.post("/api/desktop/redeem", json={"state": self.state, "code": proof["code"][0], "verifier": self.verifier})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.provider.issued, 1)
        self.assertEqual(response.json()["refreshToken"], "browser-refresh")

    def test_combined_confirmation_rejects_changed_target_before_email_exchange(self):
        fields = self.email_confirmation()
        response = self.client.post("/auth/website/finish", headers={"origin": self.origin}, data={**fields, "connect": "wrong"})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(self.provider.exchanges, 0)
        self.assertEqual(self.provider.issued, 0)

    def test_new_account_combines_trial_consent_and_connection_only_after_activation(self):
        self.activate_with_connection(native=False)

    def test_new_desktop_trial_offers_ocr_at_install_after_activation(self):
        _, receipts = self.configure_setup_ocr()
        self.activate_with_connection(native=True)
        self.assertFalse(receipts)

    def activate_with_connection(self, *, native):
        self.trials.existing = False
        fields = self.email_confirmation(native=native)
        response = self.client.post("/auth/website/finish", headers={"origin": self.origin}, data=fields)
        self.assertEqual(response.headers["location"], "/register/trial")
        page = self.client.get("/register/trial")
        self.assertIn("and connect EditorLM", page.text)
        self.assertEqual(self.provider.issued, 0)
        fields = {name: re.search('name="' + name + '" value="([^"]+)"', page.text)[1] for name in ("csrf", "connect", "review_id")}
        fields.update(selection="default", consent="no")
        response = self.client.post("/register/trial", headers={"origin": self.origin}, data=fields)
        self.assertEqual(response.status_code, 503)
        self.assertEqual(self.trials.activations, [])
        fields["consent"] = "yes"
        original = self.trials.activate
        def activated(*args, **kwargs):
            result = original(*args, **kwargs)
            self.trials.existing = True
            return result
        with patch.object(self.trials, "activate", side_effect=activated):
            response = self.client.post("/register/trial", headers={"origin": self.origin}, data=fields)
        if native:
            self.assertEqual(response.headers["location"], "/auth/connect/view")
            self.assertIn("Approve OCR and connect", self.client.get("/auth/connect/view").text)
        else:
            self.assertTrue(response.headers["location"].startswith("/auth/connect/complete#vscode%3A"))
        self.assertEqual(len(self.trials.activations), 1)
        self.assertEqual(self.provider.issued, 0)

    def expire_connection(self):
        cookie = self.client.cookies.get(CONNECT_COOKIE)
        with self.store.transaction() as tx:
            tx.delete("desktop_candidate", record_id(cookie))

    def test_stale_connection_does_not_block_website_confirmation_or_session(self):
        fields = self.email_confirmation()
        self.expire_connection()
        page = self.client.get("/auth/website")
        self.assertEqual(page.status_code, 200)
        self.assertNotIn('name="connect"', page.text)
        self.assertIsNone(self.client.cookies.get(CONNECT_COOKIE))
        response = self.client.post("/auth/website/finish", headers={"origin": self.origin}, data={"csrf": fields["csrf"]})
        self.assertEqual(response.headers["location"], "/register/trial")
        self.assertTrue(self.client.cookies.get(SESSION_COOKIE))

    def test_connection_expiring_after_confirmation_page_keeps_browser_signed_in(self):
        fields = self.email_confirmation()
        self.expire_connection()
        response = self.client.post("/auth/website/finish", headers={"origin": self.origin}, data=fields)
        self.assertEqual(response.status_code, 303)
        self.assertTrue(self.client.cookies.get(SESSION_COOKIE))
        self.assertIsNone(self.client.cookies.get(CONNECT_COOKIE))

    def test_handoff_failure_after_email_confirmation_keeps_browser_session(self):
        fields = self.email_confirmation()
        with patch.object(DesktopSignIn, "confirm", side_effect=DesktopFault()):
            response = self.client.post("/auth/website/finish", headers={"origin": self.origin}, data=fields)
        self.assertEqual(response.headers["location"], "/register/trial")
        self.assertTrue(self.client.cookies.get(SESSION_COOKIE))
        self.assertIsNone(self.client.cookies.get(CONNECT_COOKIE))
        self.assertEqual(self.provider.issued, 0)  # No delegated token before redemption.

    def test_handoff_failure_after_trial_activation_preserves_success(self):
        self.trials.existing = False
        self.signed_browser(); self.bind()
        page = self.client.get("/register/trial")
        fields = {name: re.search('name="' + name + '" value="([^"]+)"', page.text)[1] for name in ("csrf", "connect", "review_id")}
        fields.update(selection="default", consent="yes")
        with patch.object(DesktopSignIn, "confirm", side_effect=DesktopFault()):
            response = self.client.post("/register/trial", headers={"origin": self.origin}, data=fields)
        self.assertEqual(response.headers["location"], "/register/trial")
        self.assertEqual(len(self.trials.activations), 1)
        self.assertIsNone(self.client.cookies.get(CONNECT_COOKIE))
        self.assertIn("Your account is ready", self.client.get("/register/trial").text)

    def test_hebrew_combined_confirmation_has_no_english_connection_text(self):
        fields = self.email_confirmation()
        with patch.object(WebsiteSignIn, "view", return_value={"phase": "confirm", "email": "owner@example.invalid", "csrf": fields["csrf"], "locale": "he"}):
            page = self.client.get("/auth/website")
        self.assertIn("חיבור חשבון זה", page.text)
        self.assertNotIn("Connect this account", page.text)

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
