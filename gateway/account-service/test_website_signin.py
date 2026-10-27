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
CURRENT = {"assignment_id": "77000000-0000-4000-8000-000000000004", "plan_id": "77000000-0000-4000-8000-000000000005",
           "revision": 1, "name": "Current <trial>", "starts_at": "2026-10-01T12:00:00+00:00", "ends_at": "2026-11-01T12:00:00+00:00",
           "capability_ids": [], "transfer_sequence": 0}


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
        self.transfer_offer = None
        self.transfers = []
        self.transfer_failure = False

    def preview(self, access, group_code=None, *, general=False, source=None):
        if self.existing:
            return {"state": "existing_account"}
        if self.transfer_offer:
            return {"state": "trial_transfer_available", "offers": [self.transfer_offer], "choice_required": False,
                    "terms_version": "v1", "privacy_version": "v1", "current": CURRENT}
        if (group_code or self.preview_failure) and not general:
            raise TrialFault("trial_group_unavailable")
        return {"state": "trial_available", "offers": [OFFER], "choice_required": False,
                "terms_version": self.terms_version, "privacy_version": "v1"}

    def activate(self, access, **kwargs):
        self.activations.append(kwargs)
        return {"state": "trial_activated", "tokens": 500000}

    def transfer(self, access, **kwargs):
        self.transfers.append(kwargs)
        if self.transfer_failure:
            raise TrialFault(self.transfer_failure if isinstance(self.transfer_failure, str) else "trial_service_unavailable")
        return {"state": "trial_transferred", "tokens": 0, "ends_at": CURRENT["ends_at"]}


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

    def test_group_rate_limit_returns_retry_response(self):
        self.form()
        self.complete()
        with patch.object(self.trials, "preview", side_effect=TrialFault("trial_group_rate_limited")):
            response = self.client.get("/register/trial")
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.headers["Retry-After"], "900")
        self.assertIn("Too many incorrect group codes", response.text)

    def test_change_plan_explains_eligibility_before_entering_a_code(self):
        self.plan_form()
        response = self.client.get("/account/change-plan")
        self.assertIn("active trial eligible for transfer", response.text)
        self.assertIn("does not start a new trial or add tokens", response.text)

    def test_hebrew_plan_form_errors_and_rate_message_are_localized(self):
        from dataclasses import replace
        from browser_sessions import BrowserSessions
        self.plan_form()
        original = BrowserSessions.read
        def hebrew_session(instance, cookie):
            return replace(original(instance, cookie), locale="he")
        with patch.object(BrowserSessions, "read", hebrew_session):
            response = self.client.get("/account/change-plan")
            self.assertIn("שינוי תוכנית", response.text)
            self.assertIn("קוד קבוצה", response.text)
            self.assertIn("ניסיון פעיל", response.text)
            self.assertNotIn("Review plan change", response.text)
            response = self.plan_review("bad")
            self.assertIn("התוכנית שלך לא השתנתה", response.text)
            error = TrialFault("trial_group_rate_limited")
            error.retry_after, error.rate_scope = 600, "network"
            with patch.object(self.trials, "preview", side_effect=error):
                response = self.client.get("/account/change-plan/review")
            self.assertEqual(response.headers["Retry-After"], "600")
            self.assertIn("כתובת הרשת המשותפת", response.text)
            self.assertNotIn("Too many incorrect", response.text)

    def test_network_rate_message_uses_actual_wait_and_names_shared_address(self):
        self.form()
        self.complete()
        error = TrialFault("trial_group_rate_limited")
        error.retry_after, error.rate_scope = 1801, "network"
        with patch.object(self.trials, "preview", side_effect=error):
            response = self.client.get("/register/trial")
        self.assertEqual(response.headers["Retry-After"], "1801")
        self.assertIn("31 minutes", response.text)
        self.assertIn("shared network address", response.text)

    def test_global_emergency_message_does_not_blame_the_account(self):
        self.form()
        self.complete()
        error = TrialFault("trial_group_rate_limited")
        error.retry_after, error.rate_scope = 600, "emergency"
        with patch.object(self.trials, "preview", side_effect=error):
            response = self.client.get("/register/trial")
        self.assertIn("unusual activity", response.text)
        self.assertIn("10 minutes", response.text)
        self.assertNotIn("Too many incorrect", response.text)

    def test_group_preview_does_not_trust_a_caller_supplied_forwarded_address(self):
        self.form()
        self.complete()
        with patch.object(self.trials, "preview", wraps=self.trials.preview) as preview:
            self.client.get("/register/trial", headers={"x-forwarded-for": "8.8.8.8"})
        self.assertEqual(preview.call_args.kwargs["source"], "203.0.113.9")

    def new_client(self, ip="203.0.113.9"):
        return TestClient(create_app(self.flow, self.origin, trials=self.trials,
            website_options={"site_key": "0xValidSiteKey", "legal": LEGAL}), base_url=self.origin,
            follow_redirects=False, client=(ip, 34567))

    def test_cloud_activation_combines_explicit_consents_without_adding_plan_offers(self):
        from cloud_access import CloudConfiguration
        self.form(); self.complete()
        cloud = CloudConfiguration("https://cloud.example.invalid", USER, frozenset())
        app = create_app(self.flow, self.origin, trials=self.trials,
                         website_options={"site_key": "0xValidSiteKey", "legal": LEGAL}, cloud_options=cloud)
        with TestClient(app, base_url=self.origin, follow_redirects=False, client=("203.0.113.9", 34567)) as client:
            client.cookies.update(self.client.cookies)
            page = client.get("/register/trial")
            self.assertEqual(page.status_code, 200)
            self.assertEqual(page.text.count('name="selection"'), 1)
            self.assertIn('class="plan-strip" tabindex="0"', page.text)
            self.assertIn('name="tools_consent" value="yes" required', page.text)
            self.assertIn('name="costs_consent" value="yes" required', page.text)
            self.assertIn('account identifier, verified email and profile', page.text)
            fields = {name: re.search('name="' + name + '" value="([^"]+)"', page.text)[1] for name in ("csrf", "review_id")}
            fields.update(selection="default", consent="yes", tools_consent="yes", costs_consent="yes")
            approval_key = ("website_trial", record_id("cloud-onboarding:" + USER))
            for missing in ("tools_consent", "costs_consent"):
                response = client.post("/register/trial", headers={"origin": self.origin}, data={**fields, missing: "no"})
                self.assertEqual(response.status_code, 403)
                self.assertEqual(self.trials.activations, [])
                self.assertNotIn(approval_key, self.store.records)
            for name in ("consent", "csrf"):
                response = client.post("/register/trial", headers={"origin": self.origin}, data={**fields, name: "no"})
                self.assertGreaterEqual(response.status_code, 400)
                self.assertEqual(self.trials.activations, [])
            self.assertEqual(client.post("/register/trial", headers={"origin": "https://foreign.invalid"}, data=fields).status_code, 403)
            self.assertEqual(client.post("/register/trial", headers={"origin": self.origin}, data=fields).status_code, 303)
            self.assertEqual(len(self.trials.activations), 1)
            self.assertIn(approval_key, self.store.records)
            ready = client.get("/register/trial")
            self.assertEqual(ready.headers["location"], "/cloud/workspaces")

    def tearDown(self):
        self.client.__exit__(None, None, None)
        self.patch.stop()

    def test_direct_invitation_landing_opens_normal_form_without_signing_in(self):
        response = self.client.get('/auth/website?next=https://foreign.invalid')
        self.assertEqual((response.status_code, response.headers['location']), (303, '/sign-in#'))
        self.assertIn('Max-Age=0', response.headers['set-cookie'])
        self.assertNotIn(SESSION_COOKIE, response.headers['set-cookie'])
        self.assertEqual(self.client.get('/sign-in').status_code, 303)
        form = self.client.get('/auth/website')
        self.assertEqual(form.status_code, 200)
        self.assertIn('action="/auth/website/send"', form.text)
        self.assertFalse(self.client.cookies.get(SESSION_COOKIE))
        self.assertEqual(self.provider.sent, [])
        self.assertEqual(self.provider.exchanges, 0)
        self.assertEqual(self.trials.activations, [])

    def test_expired_form_recovers_without_reusing_its_confirmation(self):
        self.form()
        self.send()
        self.now += 901
        response = self.client.get('/auth/website')
        self.assertEqual((response.status_code, response.headers['location']), (303, '/sign-in#'))
        self.assertEqual(self.client.get('/auth/website-complete', params={
            'state': self.provider.sent[-1][1], 'code': 'verified-website-code'}).status_code, 410)
        self.assertEqual(self.provider.exchanges, 0)
        self.assertFalse(self.client.cookies.get(SESSION_COOKIE))

    def test_invalid_cookie_recovers_but_service_failure_does_not_loop(self):
        self.client.cookies.set(WEBSITE_COOKIE, 'invalid')
        self.assertEqual(self.client.get('/auth/website').headers['location'], '/sign-in#')
        with patch.object(WebsiteSignIn, 'view', side_effect=SignInFault('sign_in_unavailable')):
            response = self.client.get('/auth/website')
        self.assertEqual(response.status_code, 503)
        self.assertNotIn('location', response.headers)

    def test_live_form_and_email_request_survive_reopening_the_form(self):
        self.form()
        cookie = self.client.cookies.get(WEBSITE_COOKIE)
        self.send()
        response = self.client.get('/auth/website')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.client.cookies.get(WEBSITE_COOKIE), cookie)
        self.assertEqual(len(self.provider.sent), 1)
        self.assertEqual(self.provider.exchanges, 0)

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

    def plan_form(self):
        from auth_provider import AuthSession
        from browser_sessions import BrowserSessions
        sessions = BrowserSessions(self.store, self.provider, clock=lambda: self.now)
        with self.store.transaction() as tx:
            cookie = sessions.issue(tx, AuthSession("browser-access", "browser-refresh", 3600, USER), "en")
        self.client.cookies.set(SESSION_COOKIE, cookie)
        response = self.client.get("/account/change-plan")
        self.assertEqual(response.status_code, 200)
        self.assertIn('/assets/account.css', response.text)
        self.plan_csrf = re.search('name="csrf" value="([^"]+)"', response.text)[1]
        return response

    def plan_post(self, path, data):
        return self.client.post(path, headers={"origin": self.origin}, data=data)

    def plan_review(self, code="ab2jk9"):
        response = self.plan_post("/account/change-plan", {"csrf": self.plan_csrf, "group": code})
        self.assertEqual(response.status_code, 303)
        self.assertEqual(response.headers["location"], "/account/change-plan/review")
        return self.client.get(response.headers["location"])

    def plan_approval(self, response):
        return {**{name: re.search('name="' + name + '" value="([^"]+)"', response.text)[1]
                   for name in ("csrf", "review_id")}, "selection": "group", "consent": "yes"}

    def test_authenticated_plan_change_needs_no_email_and_only_transfers_after_consent(self):
        self.plan_form()
        self.trials.transfer_offer = {**OFFER, "selection": "group"}
        review = self.plan_review()
        self.assertEqual(review.status_code, 200)
        self.assertIn('action="/account/change-plan/confirm"', review.text)
        self.assertIn("no new grant is added", review.text)
        self.assertIn("Keep my current plan", review.text)
        self.assertEqual(self.trials.transfers, [])
        fields = self.plan_approval(review)
        self.assertEqual(self.plan_post("/account/change-plan/confirm", {**fields, "consent": "no"}).status_code, 409)
        self.assertEqual(self.trials.transfers, [])
        self.assertEqual(self.plan_post("/account/change-plan/confirm", fields).status_code, 303)
        success = self.client.get("/account/change-plan/review")
        self.assertIn("Your plan changed", success.text)
        self.assertIn(CURRENT["ends_at"], success.text)
        self.assertNotIn("tokens granted", success.text)
        self.assertEqual(self.trials.transfers[0]["group_code"], "ab2jk9")
        self.assertEqual(self.trials.transfers[0]["current"], CURRENT)
        self.assertEqual(self.provider.sent, [])
        self.assertEqual(self.trials.activations, [])
        self.assertEqual(self.plan_post("/account/change-plan/confirm", fields).status_code, 303)
        self.assertEqual(len(self.trials.transfers), 1)

    def test_plan_change_uses_database_allowed_purpose_and_isolated_key(self):
        self.plan_form()
        self.trials.transfer_offer = {**OFFER, "selection": "group"}
        original_put = self.store.put
        def checked_put(purpose, *args, **kwargs):
            self.assertIn(purpose, {"email_signin", "email_view", "desktop_handoff", "browser_flow",
                "browser_candidate", "browser_session", "mfa_setup", "website_signin", "website_trial",
                "desktop_signin", "desktop_candidate"})
            return original_put(purpose, *args, **kwargs)
        with patch.object(self.store, "put", side_effect=checked_put):
            review = self.plan_review()
            self.assertEqual(review.status_code, 200)
            approval = self.plan_post("/account/change-plan/confirm", self.plan_approval(review))
            self.assertEqual(approval.status_code, 303)
        keys = [key for purpose, key in self.store.records if purpose == "website_trial"]
        self.assertIn(record_id("plan-change:" + self.client.cookies.get(SESSION_COOKIE)), keys)
        self.assertNotIn(record_id(self.client.cookies.get(SESSION_COOKIE)), keys)

    def test_plan_change_rejects_unauthenticated_csrf_and_foreign_origin(self):
        self.assertEqual(self.client.get("/account/change-plan").status_code, 401)
        self.plan_form()
        fields = {"csrf": self.plan_csrf, "group": "AB2JK9"}
        self.assertEqual(self.client.post("/account/change-plan", data=fields).status_code, 403)
        self.assertEqual(self.plan_post("/account/change-plan", {**fields, "csrf": "bad"}).status_code, 400)
        self.assertEqual(self.trials.transfers, [])

    def test_plan_change_invalid_same_or_expired_offer_does_not_activate_trial(self):
        self.plan_form()
        self.assertEqual(self.plan_review("bad").status_code, 409)
        self.trials.existing = True
        self.assertEqual(self.plan_review().status_code, 409)
        self.trials.existing = False
        with patch.object(self.trials, "preview", return_value={"state": "trial_available"}):
            self.assertEqual(self.plan_review().status_code, 409)
        self.assertEqual(self.trials.activations, [])
        self.assertEqual(self.trials.transfers, [])

    def test_plan_change_uses_group_only_and_does_not_share_signup_approvals(self):
        self.plan_form()
        self.trials.transfer_offer = {**OFFER, "selection": "invitation"}
        self.assertEqual(self.plan_review().status_code, 409)
        self.trials.transfer_offer = {**OFFER, "selection": "group"}
        fields = self.plan_approval(self.plan_review())
        self.assertEqual(self.plan_post("/register/trial", fields).status_code, 503)
        self.assertEqual(self.plan_post("/account/change-plan/confirm", {**fields, "selection": "default"}).status_code, 409)
        self.assertEqual(self.trials.activations, [])
        self.assertEqual(self.trials.transfers, [])

    def test_plan_change_uncertain_result_preserves_review_and_blocks_new_code(self):
        self.plan_form()
        self.trials.transfer_offer = {**OFFER, "selection": "group"}
        fields = self.plan_approval(self.plan_review())
        self.trials.transfer_failure = True
        self.assertEqual(self.plan_post("/account/change-plan/confirm", fields).status_code, 503)
        self.assertEqual(self.plan_post("/account/change-plan", {"csrf": self.plan_csrf, "group": "CD3MN8"}).status_code, 409)
        self.trials.transfer_offer = {**self.trials.transfer_offer, "revision": 2}
        cached = self.client.get("/account/change-plan/review")
        self.assertIn(fields["review_id"], cached.text)
        self.trials.transfer_failure = False
        self.assertEqual(self.plan_post("/account/change-plan/confirm", fields).status_code, 303)
        self.assertEqual(self.trials.transfers[0], self.trials.transfers[1])

    def test_plan_change_stale_review_and_definite_rejection_allow_fresh_review(self):
        self.plan_form()
        self.trials.transfer_offer = {**OFFER, "selection": "group"}
        old = self.plan_approval(self.plan_review())
        self.trials.transfer_offer = {**self.trials.transfer_offer, "revision": 2}
        new = self.plan_approval(self.client.get("/account/change-plan/review"))
        self.assertNotEqual(old["review_id"], new["review_id"])
        self.assertEqual(self.plan_post("/account/change-plan/confirm", old).status_code, 409)
        self.assertEqual(self.trials.transfers, [])
        self.trials.transfer_failure = "trial_transfer_conflict"
        self.assertEqual(self.plan_post("/account/change-plan/confirm", new).status_code, 409)
        self.trials.transfer_failure = False
        self.assertEqual(self.plan_review("CD3MN8").status_code, 200)

    def test_plan_change_rate_limit_returns_retry_header(self):
        self.plan_form()
        with patch.object(self.trials, "preview", side_effect=TrialFault("trial_group_rate_limited")):
            response = self.plan_review()
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.headers["Retry-After"], "900")

    def test_plan_change_review_cannot_attach_an_old_offer_to_a_new_code(self):
        self.plan_form()
        self.trials.transfer_offer = {**OFFER, "selection": "group"}
        original = self.trials.preview
        def replace_code(*args, **kwargs):
            self.plan_post("/account/change-plan", {"csrf": self.plan_csrf, "group": "CD3MN8"})
            return original(*args, **kwargs)
        with patch.object(self.trials, "preview", side_effect=replace_code):
            self.assertEqual(self.plan_review().status_code, 409)
        self.assertEqual(self.trials.transfers, [])

    def test_privacy_link_is_in_signin_footer_in_both_languages(self):
        for locale in ("he", "en"):
            with self.subTest(locale=locale):
                page = self.form(locale=locale)
                notice = page.text.index('id="signin-privacy-notice"')
                self.assertGreater(notice, page.text.index('</form>'))
                self.assertNotIn("G.O. Markman Holdings LLC", page.text)
                self.assertIn('href="https://editorlm.com/privacy/v1"', page.text)

    def test_missing_privacy_blocks_fresh_and_cached_signup_without_sending_email(self):
        self.form()
        with patch.dict(LEGAL, {}, clear=True):
            fresh = self.client.get("/sign-in")
            self.assertEqual(fresh.status_code, 503)
            self.assertNotIn("set-cookie", fresh.headers)
            cached = self.client.get("/auth/website")
            self.assertEqual(cached.status_code, 503)
            self.assertNotIn('class="cf-turnstile"', cached.text)
            self.assertEqual(self.send().status_code, 503)
        self.assertEqual(self.provider.sent, [])

    def test_standalone_signup_consent_and_private_credentials(self):
        page = self.form(locale="he")
        self.assertIn('lang="en" dir="ltr"', page.text)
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
        review = re.search('name="review_id" value="([^"]+)"', page.text)[1]
        self.assertEqual(self.client.post("/register/trial", headers={"origin": self.origin}, data={
            "csrf": csrf, "selection": "default", "consent": "no", "review_id": review}).status_code, 503)
        self.assertEqual(self.trials.activations, [])
        for _ in range(2):
            self.assertEqual(self.client.post("/register/trial", headers={"origin": self.origin}, data={
                "csrf": csrf, "selection": "default", "consent": "yes", "review_id": review}).status_code, 303)
        self.assertEqual(len(self.trials.activations), 1)
        self.assertEqual(self.trials.activations[0]["terms_version"], "v1")
        session_cookie = self.client.cookies.get(SESSION_COOKIE)
        ready = self.client.get("/register/trial")
        self.assertIn("Your trial is active", ready.text)
        self.assertIn("You are already signed in", ready.text)
        self.assertIn('class="button" href="/account">Enter EditorLM', ready.text)
        self.assertNotIn('href="/sign-in"', ready.text)
        self.assertEqual(self.client.cookies.get(SESSION_COOKIE), session_cookie)
        # A newly registered account goes straight to the editor even when
        # absent from historical pilot lists, without a second email sign-in.
        from cloud_access import CloudConfiguration
        cloud = CloudConfiguration("https://cloud.example.invalid", USER, frozenset(),
                                   emails=frozenset({"pilot@example.invalid"}))
        app = create_app(self.flow, self.origin, trials=self.trials,
                         website_options={"site_key": "0xValidSiteKey", "legal": LEGAL}, cloud_options=cloud)
        with TestClient(app, base_url=self.origin, follow_redirects=False, client=("203.0.113.9", 34567)) as cloud_client:
            cloud_client.cookies.update(self.client.cookies)
            ready = cloud_client.get("/register/trial")
            self.assertEqual(ready.status_code, 303)
            self.assertEqual(ready.headers['location'], '/cloud/workspaces')
            self.assertEqual(cloud_client.cookies.get(SESSION_COOKIE), session_cookie)
            entry = cloud_client.get("/cloud")
            self.assertEqual(entry.status_code, 200)
            self.assertIn('href="/cloud/workspaces"', entry.text)
            self.assertIn('href="/sign-in?locale=en"', entry.text)
            switch = cloud_client.get('/sign-in?locale=en')
            self.assertEqual(switch.headers['location'], '/auth/website')
            fresh = cloud_client.get('/auth/website')
            self.assertIn('name="email"', fresh.text)
            self.assertNotIn('refresh', fresh.headers)
            self.assertEqual(cloud_client.get("/cloud/workspaces").status_code, 403)  # No billing gateway in this fixture.

    def test_transfer_has_explicit_consent_and_retries_the_same_review_without_activation(self):
        self.form(locale="he"); self.complete()
        self.trials.transfer_offer = {**OFFER, "selection": "invitation"}
        page = self.client.get("/register/trial")
        self.assertIn("Approve plan change", page.text)
        self.assertIn("no new grant is added", page.text)
        self.assertIn("Current &lt;trial&gt;", page.text)
        self.assertIn("Keep my current plan", page.text)
        fields = {name: re.search('name="' + name + '" value="([^"]+)"', page.text)[1] for name in ("csrf", "review_id")}
        fields.update(selection="invitation", consent="yes")
        self.assertEqual(self.trials.transfers, [])
        self.trials.transfer_failure = True
        post = lambda data: self.client.post("/register/trial", headers={"origin": self.origin}, data=data)
        self.assertEqual(post({**fields, "consent": "no"}).status_code, 503)
        self.assertEqual(self.trials.transfers, [])
        self.assertEqual(post(fields).status_code, 503)
        self.assertEqual(self.client.post("/register/review", headers={"origin": self.origin}, data={"csrf": fields["csrf"]}).status_code, 400)
        self.assertEqual(self.client.post("/register/general", headers={"origin": self.origin}, data={"csrf": fields["csrf"]}).status_code, 400)
        self.trials.transfer_offer = {**OFFER, "selection": "invitation", "revision": 2}
        with patch.dict(LEGAL["terms"], {"version": "v2", "url": "https://editorlm.com/terms/v2"}):
            refreshed = self.client.get("/register/trial")
        self.assertIn("https://editorlm.com/terms/v1", refreshed.text)
        self.assertNotIn("https://editorlm.com/terms/v2", refreshed.text)
        self.assertIn(fields["review_id"], refreshed.text)
        self.trials.transfer_failure = False
        self.assertEqual(post(fields).status_code, 303)
        self.assertEqual(self.trials.transfers[0], self.trials.transfers[1])
        self.assertEqual(self.trials.transfers[1]["current"], CURRENT)
        self.assertEqual(self.trials.transfers[1]["offer"]["revision"], 1)
        self.assertEqual(self.trials.activations, [])
        self.assertIn("Your plan changed", self.client.get("/register/trial").text)

    def test_definite_transfer_rejection_allows_a_new_explicit_review(self):
        self.form(); self.complete()
        self.trials.transfer_offer = {**OFFER, "selection": "invitation"}
        page = self.client.get("/register/trial")
        fields = {name: re.search('name="' + name + '" value="([^"]+)"', page.text)[1] for name in ("csrf", "review_id")}
        self.trials.transfer_failure = "trial_transfer_conflict"
        rejected = self.client.post("/register/trial", headers={"origin": self.origin}, data={**fields, "selection": "invitation", "consent": "yes"})
        self.assertEqual(rejected.status_code, 409)
        self.assertIn('action="/register/review"', rejected.text)
        self.trials.transfer_offer = {**self.trials.transfer_offer, "revision": 2}
        self.assertEqual(self.client.post("/register/review", headers={"origin": self.origin}, data={"csrf": fields["csrf"]}).status_code, 303)
        self.assertNotIn(fields["review_id"], self.client.get("/register/trial").text)
        self.assertEqual(len(self.trials.transfers), 1)

    def test_completion_of_an_old_action_does_not_replace_a_new_browser_review(self):
        self.form(); self.complete()
        self.trials.transfer_offer = {**OFFER, "selection": "invitation"}
        page = self.client.get("/register/trial")
        fields = {name: re.search('name="' + name + '" value="([^"]+)"', page.text)[1] for name in ("csrf", "review_id")}
        cookie = self.client.cookies.get(SESSION_COOKIE)
        original = self.trials.transfer
        def finish_after_new_review(access, **kwargs):
            with self.store.transaction() as tx:
                current = tx.get("website_trial", record_id(cookie))
                current["action"] = "new-review-sentinel"
                tx.put("website_trial", record_id(cookie), current, self.now + 900, account_id=USER)
            return original(access, **kwargs)
        with patch.object(self.trials, "transfer", side_effect=finish_after_new_review):
            self.assertEqual(self.client.post("/register/trial", headers={"origin": self.origin},
                data={**fields, "selection": "invitation", "consent": "yes"}).status_code, 303)
        with self.store.transaction() as tx:
            current = tx.get("website_trial", record_id(cookie))
        self.assertEqual(current["action"], "new-review-sentinel")
        self.assertIsNone(current.get("result"))

    def test_a_new_preview_cannot_replace_the_terms_an_older_form_approved(self):
        self.form(); self.complete()
        self.trials.transfer_offer = {**OFFER, "selection": "invitation"}
        old = self.client.get("/register/trial")
        fields = {name: re.search('name="' + name + '" value="([^"]+)"', old.text)[1] for name in ("csrf", "review_id")}
        self.trials.transfer_offer = {**self.trials.transfer_offer, "revision": 2, "name": "Changed terms"}
        new = self.client.get("/register/trial")
        self.assertNotIn(fields["review_id"], new.text)
        rejected = self.client.post("/register/trial", headers={"origin": self.origin}, data={**fields, "selection": "invitation", "consent": "yes"})
        self.assertEqual(rejected.status_code, 503)
        self.assertEqual(self.trials.transfers, [])
        self.assertEqual(self.trials.activations, [])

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
