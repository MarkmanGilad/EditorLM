import base64
import json
import re
import secrets
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import httpx
from fastapi.testclient import TestClient
from starlette.requests import Request

from auth_provider import AuthFault, AuthProvider, AuthSession, pkce_challenge
from browser_routes import SESSION_COOKIE
from email_signin import EmailSignIn, SignInFault
from secret_records import record_id
from test_auth import MemoryStore
from test_browser import BrowserProvider, USER
from trial_identity import TrialFault
from website_configuration import website_configuration
from website_routes import WEBSITE_COOKIE, source_address
from website_signin import WebsiteSignIn
from web_app import create_app

LEGAL = {key: {"version": "v1", "url": "https://editorlm.com/" + key + "/v1"} for key in ("terms", "privacy")}
OFFER = {"selection": "default", "plan_id": "77000000-0000-4000-8000-000000000003", "revision": 1,
         "name": "Trial <safe>", "tokens": 500000, "duration_unit": "month", "duration_count": 1, "capability_ids": ["professional"]}


class WebsiteProvider(BrowserProvider):
    def __init__(self):
        super().__init__()
        self.sent, self.exchanges = [], 0
        self.send_failure = self.exchange_failure = False

    def send_website_email(self, email, state, challenge, captcha_token, *, create_user, send_allowed=True):
        if send_allowed:
            self.sent.append((email, state, challenge, captcha_token, create_user))
        if self.send_failure:
            raise AuthFault(self.send_failure)

    def exchange_desktop(self, code, verifier, email):
        self.exchanges += 1
        if self.exchange_failure:
            raise AuthFault()
        if code != "verified-website-code" or pkce_challenge(verifier) != self.sent[-1][2]:
            raise AuthFault("authentication_rejected")
        return AuthSession("bootstrap-access", "bootstrap-refresh", 3600, USER)


class Trials:
    def __init__(self):
        self.activations = []
        self.existing = False
        self.preview_failure = None
        self.terms_version = "v1"

    def preview(self, access, group_code=None, *, general=False):
        if self.existing:
            return {"state": "existing_account"}
        if (group_code or self.preview_failure) and not general:
            raise TrialFault("trial_group_unavailable")
        return {"state": "trial_available", "offers": [OFFER], "choice_required": False,
                "terms_version": self.terms_version, "privacy_version": "v1"}

    def activate(self, access, **kwargs):
        self.activations.append(kwargs)
        return {"state": "trial_activated", "tokens": 500000}


class WebsiteTests(unittest.TestCase):
    def setUp(self):
        self.now = 100000.0
        self.origin = "https://app.editorlm.com"
        self.store, self.provider, self.trials = MemoryStore(lambda: self.now), WebsiteProvider(), Trials()
        self.policy = {"web_trial_mode": True, "send_allowed": True, "create_user": True, "registration_open": True}
        self.patch = patch.object(WebsiteSignIn, "policy", side_effect=lambda email=None: self.policy)
        self.patch.start()
        self.flow = EmailSignIn(self.store, self.provider, secrets.token_bytes(32), clock=lambda: self.now)
        self.client = self.new_client()
        self.client.__enter__()

    def new_client(self, ip="203.0.113.9"):
        return TestClient(create_app(self.flow, self.origin, trials=self.trials,
            website_options={"site_key": "0xValidSiteKey", "legal": LEGAL}), base_url=self.origin,
            follow_redirects=False, client=(ip, 34567))

    def tearDown(self):
        self.client.__exit__(None, None, None)
        self.patch.stop()

    def form(self, *, locale="en", group=None):
        args = {"locale": locale}
        if group is not None:
            args["group"] = group
        self.assertEqual(self.client.get("/sign-in", params=args).status_code, 303)
        page = self.client.get("/auth/website")
        self.assertEqual(page.status_code, 200)
        self.csrf = re.search('name="csrf" value="([^"]+)"', page.text)[1]
        return page

    def send(self, *, token=None, email="owner@example.invalid", group=""):
        return self.client.post("/auth/website/send", headers={"origin": self.origin}, data={
            "csrf": self.csrf, "email": email, "group": group, "cf-turnstile-response": token or secrets.token_urlsafe(64)})

    def complete(self):
        self.assertEqual(self.send().status_code, 303)
        self.assertEqual(self.client.get("/auth/website-complete", params={
            "state": self.provider.sent[-1][1], "code": "verified-website-code"}).status_code, 303)
        return self.client.post("/auth/website/finish", headers={"origin": self.origin}, data={"csrf": self.csrf})

    def test_standalone_signup_consent_and_private_credentials(self):
        page = self.form(locale="he")
        self.assertIn('lang="he" dir="rtl"', page.text)
        self.assertIn("https://challenges.cloudflare.com", page.headers["content-security-policy"])
        finished = self.complete()
        self.assertEqual(finished.status_code, 303)
        self.assertEqual(self.provider.logouts, ["bootstrap-access"])
        self.assertEqual(self.provider.exchanges, 1)
        page = self.client.get("/register/trial")
        self.assertIn("500,000", page.text)
        self.assertIn("Trial &lt;safe&gt;", page.text)
        self.assertNotIn("challenges.cloudflare.com", page.headers["content-security-policy"])
        for secret in ("bootstrap-access", "browser-access", "browser-refresh", "verified-website-code"):
            self.assertNotIn(secret, finished.text + str(finished.headers) + page.text)
        csrf = re.search('name="csrf" value="([^"]+)"', page.text)[1]
        self.assertEqual(self.client.post("/register/trial", headers={"origin": self.origin}, data={
            "csrf": csrf, "selection": "default", "consent": "no"}).status_code, 503)
        self.assertEqual(self.trials.activations, [])
        for _ in range(2):
            self.assertEqual(self.client.post("/register/trial", headers={"origin": self.origin}, data={
                "csrf": csrf, "selection": "default", "consent": "yes"}).status_code, 303)
        self.assertEqual(len(self.trials.activations), 1)
        self.assertEqual(self.trials.activations[0]["terms_version"], "v1")
        self.assertIn("הניסיון הופעל", self.client.get("/register/trial").text)

    def test_different_browser_csrf_wrong_state_expiry_and_replay(self):
        self.form()
        self.assertEqual(self.send().status_code, 303)
        callback = {"state": self.provider.sent[-1][1], "code": "verified-website-code"}
        with self.new_client() as other:
            self.assertEqual(other.get("/auth/website-complete", params=callback).status_code, 410)
        self.assertEqual(self.client.get("/auth/website-complete", params={**callback, "state": "a" * 64}).status_code, 410)
        self.assertEqual(self.client.get("/auth/website-complete", params=callback).status_code, 303)
        self.assertEqual(self.client.post("/auth/website/finish", data={"csrf": self.csrf}).status_code, 403)
        good = lambda: self.client.post("/auth/website/finish", headers={"origin": self.origin}, data={"csrf": self.csrf})
        self.assertEqual(good().status_code, 303)
        self.assertEqual(good().status_code, 410)
        self.assertEqual(self.provider.exchanges, 1)
        self.now += 61
        self.form()
        self.assertEqual(self.send().status_code, 303)
        self.now += 901
        self.assertEqual(self.client.get("/auth/website-complete", params={
            "state": self.provider.sent[-1][1], "code": "verified-website-code"}).status_code, 410)

    def test_uncertain_exchange_cannot_replay_or_replace_existing_session(self):
        self.form()
        self.client.cookies.set(SESSION_COOKIE, "old-browser-cookie", domain="app.editorlm.com", path="/")
        self.provider.exchange_failure = True
        self.assertEqual(self.complete().status_code, 410)
        self.assertEqual(self.client.cookies.get(SESSION_COOKIE), "old-browser-cookie")
        self.provider.exchange_failure = False
        self.assertEqual(self.client.post("/auth/website/finish", headers={"origin": self.origin}, data={"csrf": self.csrf}).status_code, 410)
        self.assertEqual(self.provider.exchanges, 1)

    def test_source_and_email_limits_and_human_replay_survive_rejections(self):
        token = secrets.token_urlsafe(64)
        self.form()
        self.assertEqual(self.send(token=token).status_code, 303)
        self.form()
        self.assertEqual(self.send(email="different@example.invalid", token=token).status_code, 429)
        self.assertEqual(len(self.provider.sent), 1)
        for i in range(18):
            self.form()
            self.assertEqual(self.send(email=f"person{i}@example.invalid").status_code, 303)
        self.form()
        self.assertEqual(self.send(email="shared-network-extra@example.invalid").status_code, 429)
        self.assertEqual(len(self.provider.sent), 19)
        self.now += 61
        self.form()
        self.assertEqual(self.send(email="owner@example.invalid").status_code, 303)

    def test_failed_human_and_old_endpoint_cannot_send_unprotected_mail(self):
        self.form()
        self.provider.send_failure = "authentication_human_required"
        self.assertEqual(self.send().status_code, 400)
        self.assertEqual(self.provider.exchanges, 0)
        self.assertEqual(self.client.post("/api/sign-in/start", json={"email": "a@example.invalid",
            "state": "a" * 64, "challenge": "b" * 43}).status_code, 410)
        self.assertEqual(len(self.provider.sent), 1)

    def test_denied_email_looks_the_same_and_existing_login_does_not_need_terms(self):
        self.form()
        self.policy["send_allowed"] = False
        self.assertEqual(self.send().status_code, 303)
        self.assertEqual(self.provider.sent, [])
        denied = self.client.get("/auth/website").text
        self.now += 61
        self.policy.update(send_allowed=True, create_user=False, registration_open=False)
        self.form()
        self.assertEqual(self.send().status_code, 303)
        self.assertEqual(self.provider.sent[-1][-1], False)
        self.assertEqual(self.client.get("/auth/website").text, denied)
        self.client.get("/auth/website-complete", params={"state": self.provider.sent[-1][1], "code": "verified-website-code"})
        self.client.post("/auth/website/finish", headers={"origin": self.origin}, data={"csrf": self.csrf})
        self.trials.existing = True
        self.trials.terms_version = "missing"
        self.assertEqual(self.client.get("/register/trial").headers["location"], "/account")

    def test_invalid_human_verdict_cannot_reveal_account_existence(self):
        self.provider.send_failure = "authentication_human_required"
        for permitted, email in [(True, "known@example.invalid"), (False, "blocked@example.invalid")]:
            self.policy["send_allowed"] = permitted
            self.form()
            response = self.send(email=email)
            self.assertEqual(response.status_code, 400)
            self.assertIn("Human verification failed", response.text)

    def test_bad_group_needs_explicit_general_choice_and_terms_must_match(self):
        self.form(group="wrong")
        self.assertEqual(self.complete().status_code, 303)
        page = self.client.get("/register/trial")
        self.assertEqual(page.status_code, 409)
        csrf = re.search('name="csrf" value="([^"]+)"', page.text)[1]
        self.assertEqual(self.client.post("/register/general", headers={"origin": self.origin}, data={"csrf": csrf}).status_code, 303)
        self.assertEqual(self.client.get("/register/trial").status_code, 200)
        self.trials.terms_version = "not-published"
        self.assertEqual(self.client.get("/register/trial").status_code, 503)
        self.assertEqual(self.trials.activations, [])


class WebsiteBoundaryTests(unittest.TestCase):
    def test_proxy_chain_ignores_untrusted_forgery(self):
        def request(peer, xff):
            return Request({"type": "http", "client": (peer, 42), "headers": [(b"x-forwarded-for", xff.encode())]})
        self.assertEqual(source_address(request("203.0.113.1", "1.1.1.1"), ("10.0.0.0/8",)), "203.0.113.1")
        self.assertEqual(source_address(request("10.1.2.3", "1.1.1.1, 203.0.113.1, 10.4.5.6"), ("10.0.0.0/8",)), "203.0.113.1")
        with self.assertRaises(SignInFault):
            source_address(request("10.1.2.3", "bad"), ("10.0.0.0/8",))

    def test_optional_trial_configuration_never_fabricates_keys_or_legal_consent(self):
        with self.assertLogs("website_configuration", level="ERROR"):
            identity, options = website_configuration({})
        self.assertIsNone(identity)
        self.assertEqual(options["legal"], {})
        env = {"EDITORLM_TRIAL_IDENTITY_KEYS": json.dumps({"v1": base64.b64encode(b"x" * 32).decode()}),
               "EDITORLM_TRIAL_ACTIVE_KEY": "v1", "EDITORLM_TRIAL_LEGAL_DOCUMENTS": json.dumps(LEGAL)}
        identity, options = website_configuration(env)
        self.assertEqual(identity.active_key, "v1")
        self.assertEqual(options["legal"], LEGAL)
        with self.assertRaises(ValueError):
            website_configuration({**env, "EDITORLM_ACCOUNT_TRUSTED_PROXIES": "0.0.0.0/0"})

    def test_auth_captcha_enforced_by_provider_and_single_use_token_forwarded_once(self):
        calls = []
        enabled = True
        def handler(request):
            calls.append(request)
            if request.url.path.endswith("/token"):
                solved = json.loads(request.content).get("gotrue_meta_security", {}).get("captcha_token") == "solved"
                return httpx.Response(400, json={"error_code": "captcha_failed" if enabled and not solved else "validation_failed"})
            return httpx.Response(200, json={})
        provider = AuthProvider("http://127.0.0.1:8000/auth/v1", "sb_publishable_fixture", "http://127.0.0.1:8100",
                                USER, "secret", transport=httpx.MockTransport(handler), local_test=True)
        try:
            provider.send_website_email("a@example.invalid", "a" * 64, "b" * 43, "single-token", create_user=False)
            self.assertEqual(len(calls), 2)
            body = json.loads(calls[1].content)
            self.assertEqual(body["gotrue_meta_security"], {"captcha_token": "single-token"})
            self.assertFalse(body["create_user"])
            self.assertIn("/auth/website-complete?state=", parse_qs(calls[1].url.query.decode())["redirect_to"][0])
            provider.send_website_email("blocked@example.invalid", "a" * 64, "b" * 43, "solved", create_user=False, send_allowed=False)
            self.assertEqual(len(calls), 4)
            self.assertTrue(calls[-1].url.path.endswith("/token"))
            self.assertNotIn("email", json.loads(calls[-1].content))
            with self.assertRaisesRegex(AuthFault, "authentication_human_required"):
                provider.send_website_email("blocked@example.invalid", "a" * 64, "b" * 43, "invalid", create_user=False, send_allowed=False)
            enabled = False
            with self.assertRaisesRegex(AuthFault, "authentication_human_unavailable"):
                provider.send_website_email("a@example.invalid", "a" * 64, "b" * 43, "new-token", create_user=True)
            self.assertEqual(len(calls), 7)
        finally:
            provider.close()


if __name__ == "__main__":
    unittest.main()
