"""Email-code sign-in beside the unchanged email link."""
import re
import secrets
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

import httpx
import psycopg
from fastapi.testclient import TestClient

from auth_provider import AuthFault, AuthProvider, AuthSession
from browser_routes import SESSION_COOKIE
from email_signin import EmailSignIn
from secret_records import record_id
from test_auth import MemoryStore
from test_browser import USER
import test_desktop_signin
import test_website_signin
from test_website_signin import LEGAL, Trials, WebsiteProvider
from browser_sessions import BrowserSessions
from urllib.parse import parse_qs, urlsplit, unquote
from website_configuration import website_configuration
from website_routes import WEBSITE_COOKIE
from website_signin import WebsiteSignIn
from web_app import create_app

CODE = "00123456"  # Leading zeros must survive as a string.


class CodeProvider(WebsiteProvider):
    def __init__(self):
        super().__init__()
        self.code_checks, self.code_failure, self.code_delay = [], None, 0

    def verify_email_code(self, email, code):
        self.code_checks.append((email, code))
        if self.code_delay:
            time.sleep(self.code_delay)
        if self.code_failure:
            raise AuthFault(self.code_failure)
        if code != CODE:
            raise AuthFault("authentication_code_rejected")
        return AuthSession("bootstrap-access", "bootstrap-refresh", 3600, USER)


class CodeSignInTests(unittest.TestCase):
    form, send, complete = (test_website_signin.WebsiteTests.form, test_website_signin.WebsiteTests.send,
                             test_website_signin.WebsiteTests.complete)

    def setUp(self, code_entry=True, **options):
        self.now = 100000.0
        self.origin = "https://app.editorlm.com"
        self.store, self.provider, self.trials = MemoryStore(lambda: self.now), CodeProvider(), Trials()
        self.policy = {"web_trial_mode": True, "send_allowed": True, "create_user": True, "registration_open": True}
        self.patch = patch.object(WebsiteSignIn, "policy", side_effect=lambda email=None: self.policy)
        self.patch.start()
        self.flow = EmailSignIn(self.store, self.provider, secrets.token_bytes(32), clock=lambda: self.now)
        self.options = {"site_key": "0xValidSiteKey", "legal": LEGAL, "code_entry": code_entry, **options}
        self.client = self.new_client()
        self.client.__enter__()

    def new_client(self, ip="203.0.113.9"):
        return TestClient(create_app(self.flow, self.origin, trials=self.trials, website_options=dict(self.options)),
                          base_url=self.origin, follow_redirects=False, client=(ip, 34567))

    def tearDown(self):
        self.client.__exit__(None, None, None)
        self.patch.stop()

    def post(self, path, data, client=None):
        return (client or self.client).post(path, headers={"origin": self.origin}, data=data)

    def code(self, value=CODE, client=None, csrf=None):
        return self.post("/auth/website/code", {"csrf": csrf or self.csrf, "code": value}, client)

    def resend(self, token=None):
        return self.post("/auth/website/resend", {"csrf": self.csrf, "cf-turnstile-response": token or secrets.token_urlsafe(64)})

    def signin_record(self):
        return self.store.get("website_signin", record_id(self.client.cookies.get(WEBSITE_COOKIE)))

    def callback(self, client=None):
        return (client or self.client).get("/auth/website-complete", params={
            "state": self.provider.sent[-1][1], "code": "verified-website-code"})

    def test_email_cooldown_is_exact_preserves_form_and_does_not_send_again(self):
        self.form(); self.send()
        self.now += 40
        self.form()
        blocked = self.send()
        self.assertEqual(blocked.status_code, 429)
        self.assertEqual(blocked.headers['Retry-After'], '20')
        self.assertIn('data-signin-countdown="20"', blocked.text)
        self.assertIn('href="/auth/website"', blocked.text)
        self.assertEqual(len(self.provider.sent), 1)
        form = self.client.get('/auth/website')
        self.assertIn('data-email-cooldown="20"', form.text)
        self.assertIn('value="owner@example.invalid"', form.text)
        self.now += 21
        self.assertEqual(self.send().status_code, 303)
        self.assertEqual(len(self.provider.sent), 2)

    def test_code_entry_stays_available_while_resend_is_cooling_down(self):
        self.form(); self.send()
        form = self.client.get('/auth/website')
        self.assertIn('data-email-cooldown="60"', form.text)
        self.assertIn('action="/auth/website/code"', form.text)
        self.assertEqual(self.code().status_code, 303)
        self.assertEqual(len(self.provider.sent), 1)

    def test_shared_email_quota_reports_its_remaining_window(self):
        flows = self.open_flows(15, 'cooldown')
        self.now += 40
        self.form()
        blocked = self.send(email='new@example.invalid')
        self.assertEqual(blocked.status_code, 429)
        self.assertEqual(blocked.headers['Retry-After'], '260')
        form = self.client.get('/auth/website')
        self.assertIn('data-email-cooldown="260"', form.text)
        self.assertIn('data-cooldown-email=""', form.text)
        self.assertEqual(len(self.provider.sent), 15)
        for client, _ in flows: client.__exit__(None,None,None)

    # --- the existing link flow is not harmed -----------------------------

    def test_valid_code_completion_failure_is_not_reported_as_expired(self):
        self.form(); self.send()
        with patch.object(BrowserSessions, "issue", side_effect=psycopg.OperationalError("store unavailable")):
            with self.assertLogs("website_routes", level="WARNING") as logged:
                response = self.code()
        self.assertEqual(response.status_code, 503)
        self.assertIn("could not finish signing you in", response.text)
        self.assertNotIn("link expired", response.text)
        self.assertFalse(self.client.cookies.get(SESSION_COOKIE))
        self.assertEqual(self.provider.logouts, ["bootstrap-access"])
        self.assertNotIn(CODE, str(logged.output))
        self.assertNotIn("owner@example.invalid", str(logged.output))

    def test_pending_code_survives_recreating_application_with_the_same_store(self):
        self.form(); self.send()
        with self.new_client() as restarted:
            restarted.cookies.update(self.client.cookies)
            self.now += 40
            self.assertEqual(self.code(client=restarted).status_code, 303)
            self.assertTrue(restarted.cookies.get(SESSION_COOKIE))

    def test_grouped_code_keeps_leading_zeros_and_sends_only_digits_to_provider(self):
        self.form(); self.send()
        page = self.client.get("/auth/website")
        self.assertIn('placeholder="1234-5678"', page.text)
        self.assertIn('pattern="[0-9]{4}-?[0-9]{4}"', page.text)
        self.assertEqual(self.code("0012-3456").status_code, 303)
        self.assertEqual(self.provider.code_checks, [("owner@example.invalid", CODE)])

    def test_malformed_grouping_is_not_silently_normalized(self):
        self.form(); self.send()
        for code in ("00-123456", "0012--3456", "0012 3456", "0012-345x"):
            self.assertEqual(self.code(code).status_code, 303)
        self.assertEqual(self.provider.code_checks, [])

    def test_download_resume_after_email_sign_in(self):
        self.client.cookies.set("__Host-editorlm-download", "windows")
        self.form()
        self.send()
        done = self.code()
        self.assertEqual((done.status_code, done.headers["location"]), (303, "/download?platform=windows"))
        self.assertIn("__Host-editorlm-download=", done.headers["set-cookie"])

    def test_link_flow_still_completes_with_code_entry_enabled(self):
        self.form()
        finished = self.complete()
        self.assertEqual(finished.status_code, 303)
        self.assertEqual(finished.headers["location"], "/register/trial")
        self.assertEqual(self.provider.exchanges, 1)
        self.assertEqual(self.provider.code_checks, [])
        self.assertEqual(self.provider.logouts, [])
        self.assertTrue(self.client.cookies.get(SESSION_COOKIE))

    def test_waiting_page_offers_only_code_and_keeps_secrets_out(self):
        self.form()
        self.assertEqual(self.send().status_code, 303)
        page = self.client.get("/auth/website")
        self.assertIn('action="/auth/website/code"', page.text)
        self.assertIn('inputmode="numeric"', page.text)
        self.assertIn('autocomplete="one-time-code"', page.text)
        self.assertIn('id="email-code" autofocus', page.text)
        script = self.client.get('/assets/email-code.js')
        self.assertEqual(script.status_code, 200)
        self.assertEqual(script.headers['cache-control'], 'no-store')
        self.assertIn('form.requestSubmit(button)', script.text)
        self.assertIn("input.focus({ preventScroll: true })", script.text)
        self.assertIn('action="/auth/website/resend"', page.text)
        self.assertIn("Enter the code from the latest email here.", page.text)
        self.assertNotIn("open the link", page.text)
        self.assertIn("https://challenges.cloudflare.com", page.headers["content-security-policy"])
        self.assertNotIn(self.provider.sent[-1][1], page.text)  # The link state never appears.

    def test_waiting_page_reports_remaining_time_without_extending_or_resending_on_refresh(self):
        self.form()
        self.send()
        self.now += 123
        page = self.client.get("/auth/website")
        self.assertIn('id="signin-pending" data-flow-seconds="777"', page.text)
        self.assertIn('id="signin-expired" role="alert" hidden', page.text)
        self.now += 12
        self.assertIn('data-flow-seconds="765"', self.client.get("/auth/website").text)
        self.assertEqual(len(self.provider.sent), 1)
        self.assertEqual(self.resend().status_code, 303)
        self.assertIn('data-flow-seconds="900"', self.client.get("/auth/website").text)
        self.assertEqual(len(self.provider.sent), 2)

    def test_waiting_page_does_not_reveal_whether_an_email_was_sent(self):
        mask = lambda text: re.sub('name="csrf" value="[^"]+"', "", text)
        self.form()
        self.policy["send_allowed"] = False
        self.assertEqual(self.send().status_code, 303)
        self.assertEqual(self.provider.sent, [])
        denied = mask(self.client.get("/auth/website").text)
        self.now += 61
        self.policy.update(send_allowed=True)
        self.form()
        self.send()
        self.assertEqual(mask(self.client.get("/auth/website").text), denied)

    # --- code entry --------------------------------------------------------

    def test_code_completes_existing_session_path_and_consumes_the_link(self):
        self.client.cookies.set(SESSION_COOKIE, "old-browser-cookie", domain="app.editorlm.com", path="/")
        self.form()
        self.assertEqual(self.send().status_code, 303)
        response = self.code()
        self.assertEqual(response.status_code, 303)
        self.assertEqual(response.headers["location"], "/register/trial")
        self.assertEqual(self.provider.code_checks, [("owner@example.invalid", CODE)])
        self.assertEqual(self.provider.exchanges, 0)
        self.assertEqual(self.provider.logouts, [])
        self.assertNotEqual(self.client.cookies.get(SESSION_COOKIE), "old-browser-cookie")
        self.assertIsNone(self.client.cookies.get(WEBSITE_COOKIE))
        self.assertIn("500,000", self.client.get("/register/trial").text)
        for secret in ("bootstrap-access", "browser-access", "browser-refresh", CODE):
            self.assertNotIn(secret, response.text + str(response.headers))
        self.assertEqual(self.callback().status_code, 410)
        self.assertEqual(self.code().status_code, 410)
        self.assertEqual(len(self.provider.code_checks), 1)

    def test_cloud_website_owns_email_session_through_refresh_and_signout(self):
        self.store.ledger_unit = "microcredits"
        self.form()
        self.assertEqual(self.send().status_code, 303)
        self.assertEqual(self.code().status_code, 303)
        cookie = self.client.cookies.get(SESSION_COOKIE)
        sessions = BrowserSessions(self.store, self.provider, clock=lambda: self.now)
        original = sessions.read(cookie)
        self.assertFalse(original.needs_cloud_sign_in)
        self.assertEqual(original.access_token, "bootstrap-access")
        self.assertEqual(self.provider.issued, 0)
        self.assertEqual(self.provider.logouts, [])

        self.now += 3600
        rotated = AuthSession("renewed-access", "renewed-refresh", 3600, USER)
        with patch.object(self.provider, "refresh_email_session", create=True, return_value=rotated) as refresh:
            self.assertEqual(sessions.read(cookie).access_token, "renewed-access")
            refresh.assert_called_once_with("bootstrap-refresh", USER)
        self.assertFalse(sessions.read(cookie).needs_cloud_sign_in)
        sessions.sign_out(cookie, original.csrf)
        self.assertEqual(self.provider.logouts, ["renewed-access"])

    def test_login_and_registration_share_one_entry(self):
        page = self.form()
        self.assertIn("Log in or sign up to EditorLM", page.text)
        self.assertNotIn('href="/register"', page.text)
        self.assertEqual(self.client.get('/register').status_code, 303)
        page = self.client.get('/auth/website')
        self.assertIn("Log in or sign up to EditorLM", page.text)
        self.assertNotIn("Already registered? Log in", page.text)
        self.assertEqual(self.provider.sent, [])

    def test_desktop_registration_language_links_open_the_same_form(self):
        for param in ("lang", "locale"):
            self.assertEqual(self.client.get("/register?" + param + "=he").status_code, 303)
            # Public account pages are English-only, even for Hebrew desktop links.
            page = self.client.get("/auth/website")
            self.assertEqual(page.status_code, 200)
            self.assertIn("Log in or sign up to EditorLM", page.text)
            self.assertIn('name="email"', page.text)
        for query in ("lang=he&locale=en", "lang=he&lang=he", "lang=he&ref=unexpected"):
            self.assertEqual(self.client.get("/register?" + query).status_code, 400)
        self.assertEqual(self.provider.sent, [])

    def test_entered_email_replaces_a_different_valid_remembered_account(self):
        from test_browser import OTHER
        sessions = BrowserSessions(self.store, self.provider, clock=lambda: self.now)
        with self.store.transaction() as tx:
            old_cookie = sessions.issue(tx, AuthSession("old-access", "old-refresh", 3600, USER), "en")
        self.client.cookies.set(SESSION_COOKIE, old_cookie, domain="app.editorlm.com", path="/")
        self.form()
        self.assertEqual(self.send(email="other@example.invalid").status_code, 303)
        self.assertIn("Signing in as: other@example.invalid", self.client.get('/auth/website').text)
        with patch.object(self.provider, "verify_email_code", return_value=AuthSession("new-bootstrap", "new-refresh", 3600, OTHER)) as verify:
            self.assertEqual(self.code().status_code, 303)
        verify.assert_called_once_with("other@example.invalid", CODE)
        cookie = self.client.cookies.get(SESSION_COOKIE)
        self.assertNotEqual(cookie, old_cookie)
        record = self.store.get("browser_session", record_id(cookie))
        self.assertEqual(record['user_id'], OTHER)

    def test_link_first_then_code_shows_link_confirmation_without_verifying(self):
        self.form()
        self.send()
        self.assertEqual(self.callback().status_code, 303)
        response = self.code()
        self.assertEqual((response.status_code, response.headers["location"]), (303, "/auth/website"))
        self.assertIn("Confirm sign-in to: owner@example.invalid", self.client.get("/auth/website").text)
        self.assertEqual(self.provider.code_checks, [])
        self.assertEqual(self.post("/auth/website/finish", {"csrf": self.csrf}).status_code, 303)
        self.assertEqual(self.provider.exchanges, 1)

    def test_malformed_codes_never_reach_auth(self):
        self.form()
        self.send()
        for value in ("1234567", "123456789", "12a45678", "１２３４５６７８", ""):
            response = self.code(value)
            self.assertEqual(response.headers["location"], "/auth/website?notice=code_invalid", value)
        self.assertEqual(self.provider.code_checks, [])
        self.assertEqual(self.code(" " + CODE + " ").status_code, 303)  # Pasted spaces are trimmed.

    def test_code_failure_is_an_accessible_alert_with_registration_recovery(self):
        self.form()
        self.send()
        response = self.code("99999999")
        page = self.client.get(response.headers["location"])
        self.assertIn('role="alert" id="signin-feedback" tabindex="-1"', page.text)
        self.assertIn('aria-describedby="signin-feedback" aria-invalid="true"', page.text)
        self.assertIn("The code is incorrect or expired", page.text)
        self.assertIn("this email address is not registered", page.text)
        self.assertIn("Request a new code to sign in or register", page.text)
        self.assertNotIn('href="/register"', page.text)
        self.assertNotIn("99999999", page.text)
        resent = self.client.get("/auth/website?notice=resent")
        self.assertIn('role="status"', resent.text)
        self.assertNotIn('aria-invalid="true"', resent.text)

    def test_five_wrong_codes_lock_the_flow_and_resend_does_not_reset(self):
        self.form()
        self.send()
        for _ in range(5):
            response = self.code("99999999")
            self.assertEqual(response.headers["location"], "/auth/website?notice=code_invalid")
        for route in (response.headers["location"], "/auth/website", "/auth/website?notice=resent"):
            locked = self.client.get(route).text
            self.assertIn("Too many incorrect codes", locked)
            self.assertIn("Start again", locked)
            self.assertNotIn('id="email-code"', locked)
            self.assertNotIn('action="/auth/website/resend"', locked)
        response = self.code()
        self.assertEqual(response.headers["location"], "/auth/website?notice=code_locked")
        self.assertIn("Too many incorrect codes", self.client.get(response.headers["location"]).text)
        self.assertEqual(len(self.provider.code_checks), 5)
        self.now += 61
        self.assertEqual(self.resend().status_code, 303)
        self.assertEqual(self.code().headers["location"], "/auth/website?notice=code_locked")
        self.assertEqual(len(self.provider.code_checks), 5)
        # The link in the email still works after locked code entry.
        self.assertEqual(self.callback().status_code, 303)
        self.assertEqual(self.post("/auth/website/finish", {"csrf": self.csrf}).status_code, 303)

    def test_other_browser_and_wrong_csrf_cannot_use_the_code(self):
        self.form()
        self.send()
        with self.new_client() as other:
            self.assertEqual(self.code(client=other).status_code, 410)
        self.assertEqual(self.code(csrf=secrets.token_urlsafe(32)).status_code, 410)
        self.assertEqual(self.client.post("/auth/website/code", data={"csrf": self.csrf, "code": CODE}).status_code, 403)
        self.assertEqual(self.provider.code_checks, [])
        self.assertEqual(self.code().status_code, 303)

    def test_uncertain_verification_closes_code_entry_but_keeps_the_link(self):
        self.client.cookies.set(SESSION_COOKIE, "old-browser-cookie", domain="app.editorlm.com", path="/")
        self.form()
        self.send()
        self.provider.code_failure = "authentication_unavailable"
        response = self.code()
        self.assertEqual(response.headers["location"], "/auth/website?notice=code_uncertain")
        self.assertIn("could not be checked right now", self.client.get(response.headers["location"]).text)
        self.assertEqual(self.client.cookies.get(SESSION_COOKIE), "old-browser-cookie")
        self.provider.code_failure = None
        self.assertEqual(self.code().headers["location"], "/auth/website?notice=code_uncertain")
        self.assertEqual(len(self.provider.code_checks), 1)  # The code is never resubmitted.
        self.assertEqual(self.callback().status_code, 303)  # Auth alone judges the link.
        self.assertEqual(self.post("/auth/website/finish", {"csrf": self.csrf}).status_code, 303)
        self.assertEqual(self.provider.exchanges, 1)

    def test_new_email_after_uncertain_check_restores_code_entry_without_resetting_guesses(self):
        self.form()
        self.send()
        for _ in range(3):
            self.code("99999999")
        self.provider.code_failure = "authentication_unavailable"
        self.assertEqual(self.code().headers["location"], "/auth/website?notice=code_uncertain")
        self.provider.code_failure = None
        self.now += 61
        self.provider.send_failure = "authentication_unavailable"
        self.assertEqual(self.resend().status_code, 503)  # A failed send keeps code entry closed.
        self.assertEqual(self.code().headers["location"], "/auth/website?notice=code_uncertain")
        self.provider.send_failure = False
        self.now += 61
        self.assertEqual(self.resend().status_code, 303)
        self.assertEqual(self.signin_record()["code_attempts"], 4)
        self.assertEqual(self.code("99999999").headers["location"], "/auth/website?notice=code_invalid")
        self.assertEqual(self.code().headers["location"], "/auth/website?notice=code_locked")  # Five guesses in all.
        self.assertEqual(len(self.provider.code_checks), 5)

    def test_new_email_after_uncertain_check_accepts_the_new_code(self):
        self.form()
        self.send()
        self.provider.code_failure = "authentication_unavailable"
        self.code()
        for route in ("/auth/website", "/auth/website?notice=resent"):
            uncertain = self.client.get(route).text
            self.assertIn("could not be checked right now", uncertain)
            self.assertNotIn('id="email-code"', uncertain)
            self.assertIn('action="/auth/website/resend"', uncertain)
        self.provider.code_failure = None
        self.now += 61
        self.assertEqual(self.resend().status_code, 303)
        active = self.client.get("/auth/website?notice=code_locked").text
        self.assertIn('id="email-code"', active)
        self.assertNotIn("Too many incorrect codes", active)
        self.assertEqual(self.code().status_code, 303)
        self.assertEqual(self.client.cookies.get(WEBSITE_COOKIE), None)

    def test_first_sends_and_resends_share_one_provider_budget(self):
        flows = self.open_flows(15, "first")
        self.form()
        self.assertEqual(self.send(email="sixteenth@example.invalid").status_code, 429)
        self.assertEqual(len(self.provider.sent), 15)
        self.now += 61
        self.assertEqual(self.resend_flow(flows[0]), 429)
        self.now += 300
        self.form()
        self.assertEqual(self.send(email="next-window@example.invalid").status_code, 303)
        for client, _ in flows:
            client.__exit__(None, None, None)

    def test_provider_rate_limit_does_not_consume_a_guess(self):
        self.form()
        self.send()
        self.provider.code_failure = "authentication_rate_limited"
        response = self.code("99999999")
        self.assertEqual(response.headers["location"], "/auth/website?notice=rate_limited")
        self.assertIn("Wait a few minutes and try again.", self.client.get(response.headers["location"]).text)
        self.assertEqual(self.signin_record()["code_attempts"], 0)
        self.assertEqual(self.signin_record()["phase"], "sent")
        self.provider.code_failure = None
        self.assertEqual(self.code().status_code, 303)

    def test_parallel_submissions_verify_once(self):
        self.form()
        self.send()
        self.provider.code_delay = 0.2
        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(lambda _: self.code().status_code, range(2)))
        self.assertEqual(len(self.provider.code_checks), 1)
        self.assertEqual(sorted(results), [303, 303])
        self.assertEqual(self.provider.issued, 0)

    def test_service_wide_verify_budget_protects_the_shared_provider_quota(self):
        self.tearDown()
        self.setUp(verify_global=(3, 300))
        for index in range(4):
            self.form()
            self.send(email=f"person{index}@example.invalid")
            expected = "code_invalid" if index < 3 else "rate_limited"
            self.assertEqual(self.code("99999999").headers["location"], "/auth/website?notice=" + expected)
        self.assertEqual(len(self.provider.code_checks), 3)
        self.assertEqual(self.signin_record().get("code_attempts", 0), 0)  # A local wait is not a guess.
        self.now += 301
        self.assertEqual(self.code().status_code, 303)

    def test_per_email_limit_spans_new_flows(self):
        for _ in range(2):
            self.form()
            self.send()
            for _ in range(5):
                self.assertEqual(self.code("99999999").status_code, 303)
            self.now += 61  # One email per minute per address.
        self.form()
        self.send()
        self.assertEqual(self.code().headers["location"], "/auth/website?notice=rate_limited")  # A new flow cannot reset guessing.
        self.assertEqual(len(self.provider.code_checks), 10)

    def test_per_source_limit_spans_addresses(self):
        for index in range(3):
            self.form()
            self.send(email=f"person{index}@example.invalid")
            for _ in range(4 if index < 2 else 2):
                self.code("99999999")
        self.assertEqual(len(self.provider.code_checks), 10)
        self.assertEqual(self.code().headers["location"], "/auth/website?notice=rate_limited")

    def test_requests_rejected_by_own_limits_do_not_spend_the_service_budget(self):
        self.tearDown()
        self.setUp(verify_global=(12, 300))
        for _ in range(2):
            self.form()
            self.send()
            for _ in range(5):
                self.code("99999999")
            self.now += 61
        self.form()
        self.send()
        for _ in range(20):  # Rejected by the per-email limit; never locks, never spends.
            self.assertEqual(self.code().headers["location"], "/auth/website?notice=rate_limited")
        with self.new_client(ip="198.51.100.7") as other:
            self.client.__exit__(None, None, None)
            self.client = other
            self.form()
            self.send(email="someone-else@example.invalid")
            self.assertEqual(self.code().status_code, 303)
            self.assertEqual(self.client.cookies.get(WEBSITE_COOKIE), None)
        self.client = self.new_client()
        self.client.__enter__()

    def fence(self, *, stale):
        record = self.signin_record()
        record.update(phase="sending", sending="lost-resend", sending_until=self.now + (0 if stale else 120))
        with self.store.transaction() as tx:
            tx.put("website_signin", record_id(self.client.cookies.get(WEBSITE_COOKIE)), record, record["expires"])

    def test_in_progress_resend_fences_link_and_code(self):
        self.form()
        self.send()
        self.fence(stale=False)
        self.assertIn("A new email is being sent", self.client.get("/auth/website").text)
        response = self.callback()
        self.assertEqual((response.status_code, response.headers["location"]), (303, "/auth/website"))
        self.assertEqual(self.code().headers["location"], "/auth/website")
        self.assertEqual(self.signin_record()["phase"], "sending")
        self.assertEqual(self.provider.code_checks, [])
        self.now += 121  # The resend's final write never landed.
        self.assertEqual(self.callback().status_code, 303)
        self.assertEqual(self.post("/auth/website/finish", {"csrf": self.csrf}).status_code, 303)

    def test_lost_resend_write_does_not_strand_the_code(self):
        self.form()
        self.send()
        self.fence(stale=True)
        self.assertIn('action="/auth/website/code"', self.client.get("/auth/website").text)
        self.assertEqual(self.code().status_code, 303)

    def test_old_link_opened_during_resend_cannot_strand_the_new_email(self):
        self.form()
        self.send()
        old_state = self.provider.sent[-1][1]
        self.now += 61
        opened = []
        send = self.provider.send_website_email

        def sending(*args, **kwargs):
            # The user opens the previous email's link while the new one is sent.
            opened.append(self.client.get("/auth/website-complete", params={
                "state": old_state, "code": "verified-website-code"}))
            return send(*args, **kwargs)
        self.provider.send_website_email = sending
        self.assertEqual(self.resend().status_code, 303)
        self.assertEqual(opened[0].headers["location"], "/auth/website")  # Fenced, not consumed.
        self.assertEqual(self.signin_record()["phase"], "sent")
        self.assertEqual(self.callback().status_code, 303)  # The new email's link completes.
        self.assertEqual(self.post("/auth/website/finish", {"csrf": self.csrf}).status_code, 303)

    def open_flows(self, count, prefix):
        flows = []
        for index in range(count):
            client = self.new_client()
            client.__enter__()
            self.assertEqual(client.get("/sign-in").status_code, 303)
            csrf = re.search('name="csrf" value="([^"]+)"', client.get("/auth/website").text)[1]
            self.assertEqual(self.post("/auth/website/send", {"csrf": csrf, "email": f"{prefix}{index}@example.invalid", "group": "",
                                       "cf-turnstile-response": secrets.token_urlsafe(64)}, client).status_code, 303)
            flows.append((client, csrf))
        return flows

    def resend_flow(self, flow):
        client, csrf = flow
        return self.post("/auth/website/resend", {"csrf": csrf, "cf-turnstile-response": secrets.token_urlsafe(64)}, client).status_code

    def test_resend_has_its_own_small_service_budget(self):
        with patch("website_signin.RESEND_RESERVE", (100, 300)):
            flows = self.open_flows(6, "resend")
            self.now += 61
            self.assertEqual([self.resend_flow(flow) for flow in flows], [303] * 5 + [429])
        for client, _ in flows:
            client.__exit__(None, None, None)

    def test_resends_yield_when_link_sign_ins_are_busy(self):
        flows = self.open_flows(10, "busy")  # Ten link sign-ins in one window; none limited.
        self.now += 61
        self.assertEqual(self.resend_flow(flows[0]), 429)
        flows += self.open_flows(1, "eleventh")  # Sign-ins are never limited by the reserve.
        self.now += 300
        quiet = self.open_flows(1, "quiet")
        self.now += 61
        self.assertEqual(self.resend_flow(quiet[0]), 303)
        for client, _ in flows + quiet:
            client.__exit__(None, None, None)

    def test_flow_lasts_fifteen_minutes_from_the_send(self):
        self.form()
        self.now += 800
        self.send()
        self.assertEqual(self.client.cookies.get(WEBSITE_COOKIE) is not None, True)
        self.now += 800
        self.assertEqual(self.code().status_code, 303)
        self.form()
        self.now += 61
        self.send(email="late@example.invalid")
        self.now += 901
        self.assertEqual(self.code().status_code, 410)
        self.assertEqual(len(self.provider.code_checks), 1)

    # --- resend --------------------------------------------------------------

    def test_resend_keeps_the_flow_and_needs_a_fresh_human_check_and_limits(self):
        self.form()
        token = secrets.token_urlsafe(64)
        self.send(token=token)
        first = self.provider.sent[-1]
        self.assertEqual(self.resend().status_code, 429)  # One email per minute.
        self.now += 61
        self.assertEqual(self.resend(token=token).status_code, 429)  # A used human check.
        self.now += 61
        response = self.resend()
        self.assertEqual(response.headers["location"], "/auth/website?notice=resent")
        self.assertIn("Use only the latest email", self.client.get(response.headers["location"]).text)
        second = self.provider.sent[-1]
        self.assertEqual(len(self.provider.sent), 2)
        self.assertEqual((second[0], second[1], second[2]), (first[0], first[1], first[2]))
        self.assertEqual(self.signin_record()["phase"], "sent")
        self.assertEqual(self.callback().status_code, 303)  # The new link completes this flow.
        self.assertEqual(self.post("/auth/website/finish", {"csrf": self.csrf}).status_code, 303)

    def test_failed_resend_returns_to_waiting_without_extending(self):
        self.form()
        self.send()
        expires = self.signin_record()["expires"]
        self.now += 61
        self.provider.send_failure = "authentication_unavailable"
        self.assertEqual(self.resend().status_code, 503)
        self.assertEqual(self.signin_record()["phase"], "sent")
        self.assertEqual(self.signin_record()["expires"], expires)
        self.provider.send_failure = False
        self.assertEqual(self.code().status_code, 303)

    def test_resend_rejects_other_browser_and_completed_flows(self):
        self.form()
        self.send()
        self.now += 61
        with self.new_client() as other:
            self.assertEqual(other.post("/auth/website/resend", headers={"origin": self.origin}, data={
                "csrf": self.csrf, "cf-turnstile-response": secrets.token_urlsafe(64)}).status_code, 400)
        self.callback()
        self.assertEqual(self.resend().status_code, 400)
        self.assertEqual(len(self.provider.sent), 1)


class CodeEntryDisabledTests(CodeSignInTests):
    """Deploying the code is a no-op for the current link flow until enabled."""

    def setUp(self, code_entry=False, **options):
        super().setUp(code_entry=code_entry, **options)

    def test_disabled_routes_do_nothing_and_page_is_unchanged(self):
        self.form()
        self.now += 600
        response = self.send()
        self.assertNotIn("set-cookie", response.headers)
        page = self.client.get("/auth/website")
        self.assertIn("If a sign-in link can be sent to this address, you will receive an email. Open it in this same browser.", page.text)
        self.assertNotIn("/auth/website/code", page.text)
        self.assertNotIn("/auth/website/resend", page.text)
        self.assertEqual(self.code().status_code, 404)
        self.assertEqual(self.resend().status_code, 404)
        self.assertEqual(self.provider.code_checks, [])
        self.assertEqual(len(self.provider.sent), 1)
        self.now += 301  # Flow still expires 900 seconds after the form opened.
        self.assertEqual(self.callback().status_code, 410)


def _disabled_sends_unlimited(self):
    for index in range(18):
        self.form()
        self.assertEqual(self.send(email=f"many{index}@example.invalid").status_code, 303)
    self.assertEqual(len(self.provider.sent), 18)  # Same limits as before the change.


CodeEntryDisabledTests.test_disabled_first_sends_keep_existing_limits = _disabled_sends_unlimited


# Only the disabled-mode test and the link regression run in the disabled class.
for _name in [name for name in vars(CodeSignInTests) if name.startswith("test_")]:
    if _name != "test_link_flow_still_completes_with_code_entry_enabled":
        setattr(CodeEntryDisabledTests, _name, None)


class DesktopConnectionWithCodeEntryTests(test_desktop_signin.DesktopTests):
    """Installed app versions connect through the website. Every existing desktop
    test runs again here with code entry enabled; the code path connects too."""

    def setUp(self):
        super().setUp()
        self.client.__exit__(None, None, None)
        self.provider = CodeProvider()
        self.sessions = BrowserSessions(self.store, self.provider, clock=lambda: self.now)
        self.app = create_app(EmailSignIn(self.store, self.provider, secrets.token_bytes(32), clock=lambda: self.now), self.origin,
                             trials=self.trials, website_options={"site_key": "0xValidSiteKey", "legal": LEGAL, "code_entry": True})
        self.client = TestClient(self.app, base_url=self.origin, follow_redirects=False, client=("203.0.113.7", 4000))
        self.client.__enter__()

    def code_waiting(self, desktop_app=False):
        if desktop_app:
            self.client.get(self.start(callback_uri="editorlm://account/sign-in").json()["url"])
        else:
            self.bind()
        self.client.get("/sign-in")
        csrf = re.search('name="csrf" value="([^"]+)"', self.client.get("/auth/website").text)[1]
        self.client.post("/auth/website/send", headers={"origin": self.origin}, data={
            "csrf": csrf, "email": "owner@example.invalid", "group": "", "cf-turnstile-response": secrets.token_urlsafe(64)})
        page = self.client.get("/auth/website")
        self.assertIn("Sign in and connect EditorLM", page.text)
        label = "EditorLM Desktop window " + self.state[:8].upper() if desktop_app else "VS Code window 7"
        self.assertIn(label, page.text)
        return {name: re.search('name="' + name + '" value="([^"]+)"', page.text)[1] for name in ("csrf", "connect")}

    def test_desktop_start_while_waiting_for_email_reuses_the_same_code_and_requires_the_new_window(self):
        self.client.get("/register")
        csrf = re.search('name="csrf" value="([^"]+)"', self.client.get("/auth/website").text)[1]
        headers = {"origin": self.origin}
        self.client.post("/auth/website/send", headers=headers, data={
            "csrf": csrf, "email": "owner@example.invalid", "group": "", "cf-turnstile-response": secrets.token_urlsafe(64)})
        original = self.client.cookies.get(WEBSITE_COOKIE)
        response = self.bind(callback_uri="editorlm://account/sign-in")
        self.assertEqual(response.headers["location"], "/auth/website")
        page = self.client.get(response.headers["location"])
        self.assertEqual(self.client.cookies.get(WEBSITE_COOKIE), original)
        self.assertIn("EditorLM Desktop window " + self.state[:8].upper(), page.text)
        self.assertIn("Sign in and connect EditorLM", page.text)
        self.assertEqual(len(self.provider.sent), 1)
        # The previous tab did not name this window. It cannot connect it.
        old = self.client.post("/auth/website/code", headers=headers, data={"csrf": csrf, "code": CODE})
        self.assertEqual(old.status_code, 400)
        self.assertEqual(self.provider.code_checks, [])
        proof = re.search('name="connect" value="([^"]+)"', page.text)[1]
        done = self.client.post("/auth/website/code", headers=headers, data={"csrf": csrf, "connect": proof, "code": CODE})
        self.assertTrue(done.headers["location"].startswith("/auth/connect/complete?client=editorlm#"))
        self.assertEqual(len(self.provider.code_checks), 1)

    def test_desktop_start_ignores_an_expired_flow(self):
        self.client.get("/register")
        original = self.client.cookies.get(WEBSITE_COOKIE)
        self.now += 901
        response = self.bind(callback_uri="editorlm://account/sign-in")
        self.assertTrue(response.headers["location"].startswith("/sign-in?"))
        self.client.get(response.headers["location"])
        self.assertNotEqual(self.client.cookies.get(WEBSITE_COOKIE), original)
        self.assertIn('name="email"', self.client.get("/auth/website").text)
        self.assertEqual(self.provider.sent, [])

    def test_desktop_start_does_not_resume_a_locked_code_and_start_again_remains_explicit(self):
        fields = self.code_waiting(desktop_app=True)
        headers = {"origin": self.origin}
        for _ in range(5):
            self.client.post("/auth/website/code", headers=headers, data={**fields, "code": "99999999"})
        self.assertEqual(len(self.provider.code_checks), 5)
        self.assertTrue(self.client.get("/auth/connect/view").headers["location"].startswith("/sign-in?"))
        self.client.get("/sign-in")
        self.assertIn('name="email"', self.client.get("/auth/website").text)
        self.assertEqual(len(self.provider.sent), 1)

    def test_new_desktop_code_user_accepts_one_trial_and_returns_to_the_same_window_once(self):
        self.trials.existing = False
        headers = {"origin": self.origin}
        waiting = self.code_waiting(desktop_app=True)
        response = self.client.post("/auth/website/code", headers=headers, data={**waiting, "code": CODE})
        self.assertEqual(response.headers["location"], "/register/trial")
        page = self.client.get("/register/trial")
        self.assertIn("and connect EditorLM", page.text)
        self.assertEqual(self.provider.issued, 0)
        self.assertFalse(self.trials.activations)
        fields = {name: re.search('name="' + name + '" value="([^"]+)"', page.text)[1]
                  for name in ("csrf", "connect", "review_id")}
        fields.update(selection="default", consent="yes")
        activate = self.trials.activate

        def accepted(*args, **kwargs):
            result = activate(*args, **kwargs)
            self.trials.existing = True
            return result

        with patch.object(self.trials, "activate", side_effect=accepted):
            response = self.client.post("/register/trial", headers=headers, data=fields)
            self.client.post("/register/trial", headers=headers, data=fields)
        self.assertEqual(len(self.trials.activations), 1)
        self.assertEqual(self.provider.issued, 0)
        handoff = urlsplit(response.headers["location"])
        self.assertEqual((handoff.path, handoff.query), ("/auth/connect/complete", "client=editorlm"))
        target = urlsplit(unquote(handoff.fragment))
        self.assertEqual((target.scheme, target.netloc, target.path), ("editorlm", "account", "/sign-in"))
        params = parse_qs(target.query)
        self.assertEqual(params["state"], [self.state])
        proof = {"state": self.state, "verifier": self.verifier, "code": params["code"][0]}
        login = self.client.post("/api/desktop/redeem", json=proof)
        self.assertEqual(login.status_code, 200)
        self.assertEqual(login.json()["userId"], USER)
        self.assertEqual(self.client.post("/api/desktop/redeem", json=proof).status_code, 410)
        self.assertEqual(self.provider.issued, 1)

    def test_desktop_pilot_code_sign_in_returns_through_browser_handoff(self):
        fields = self.code_waiting(desktop_app=True)
        response = self.client.post("/auth/website/code", headers={"origin": self.origin}, data={**fields, "code": CODE})
        handoff = urlsplit(response.headers["location"])
        self.assertEqual((handoff.path, handoff.query), ("/auth/connect/complete", "client=editorlm"))
        target = urlsplit(unquote(handoff.fragment))
        self.assertEqual((target.scheme, target.netloc, target.path), ("editorlm", "account", "/sign-in"))
        proof = parse_qs(target.query)
        self.assertEqual(proof["state"], [self.state])
        self.assertEqual(self.client.post("/api/desktop/redeem", json={
            "state": self.state, "code": proof["code"][0], "verifier": self.verifier}).status_code, 200)

    def test_code_sign_in_connects_the_waiting_app_window(self):
        fields = self.code_waiting()
        response = self.client.post("/auth/website/code", headers={"origin": self.origin}, data={**fields, "code": CODE})
        self.assertTrue(response.headers["location"].startswith("/auth/connect/complete#vscode%3A"))
        proof = parse_qs(urlsplit(unquote(urlsplit(response.headers["location"]).fragment)).query)
        response = self.client.post("/api/desktop/redeem", json={"state": self.state, "code": proof["code"][0], "verifier": self.verifier})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.provider.exchanges, 0)
        self.assertEqual(len(self.provider.code_checks), 1)

    def test_code_with_changed_connection_target_is_rejected_before_auth(self):
        fields = self.code_waiting()
        response = self.client.post("/auth/website/code", headers={"origin": self.origin}, data={**fields, "connect": "wrong", "code": CODE})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(self.provider.code_checks, [])


class ProviderBudgetTests(unittest.TestCase):
    """Local fixed windows must never exceed Auth's token bucket (burst 30, 30 per 300 s)."""

    def worst_case(self, limit, window):
        clock = [0.0]
        store = MemoryStore(lambda: clock[0])
        tokens, last, rejected = 30.0, 0.0, 0

        def burst(at, count):
            nonlocal tokens, last, rejected
            clock[0] = at
            for _ in range(count):
                if not store.allow("budget", limit, window):
                    return
                tokens = min(30.0, tokens + (at - last) * 30 / 300)
                last = at
                if tokens < 1:
                    rejected += 1
                else:
                    tokens -= 1
        # Adversary: open a window, wait to its last moment, spend the rest,
        # then spend the whole next window immediately after the boundary.
        start = 0.0
        while start < 7200:
            burst(start, 1)
            burst(start + window - 0.5, limit)
            burst(start + window, limit)
            start += 2 * window
        return rejected

    def test_service_budgets_stay_inside_the_provider_bucket(self):
        from website_signin import PROVIDER_SAFE_LIMIT, RESEND_GLOBAL, RESEND_RESERVE, SEND_GLOBAL, VERIFY_GLOBAL
        for limit, window in (VERIFY_GLOBAL, SEND_GLOBAL, RESEND_GLOBAL, RESEND_RESERVE):
            self.assertLessEqual(limit, PROVIDER_SAFE_LIMIT)
            self.assertGreaterEqual(window, 300)
            self.assertEqual(self.worst_case(limit, window), 0)
        self.assertEqual(self.worst_case(PROVIDER_SAFE_LIMIT, 300), 0)
        self.assertGreater(self.worst_case(20, 300), 0)  # The previous value could burst past Auth.


class ConfigurationTests(unittest.TestCase):
    def test_flag_defaults_off_and_invalid_values_never_stop_the_service(self):
        self.assertFalse(website_configuration({})[1]["code_entry"])
        self.assertTrue(website_configuration({"EDITORLM_SIGNIN_EMAIL_CODE": "enabled"})[1]["code_entry"])
        with self.assertLogs(level="ERROR"):
            self.assertFalse(website_configuration({"EDITORLM_SIGNIN_EMAIL_CODE": "yes"})[1]["code_entry"])


class ProviderVerifyTests(unittest.TestCase):
    def provider(self, handler):
        return AuthProvider("https://kggaqypblwbpttlovtns.supabase.co/auth/v1", "sb_publishable_fixture", "https://app.editorlm.com",
                            "77000000-0000-4000-8000-000000000001", "client-secret-fixture", transport=httpx.MockTransport(handler))

    def test_posts_type_email_and_binds_the_session_to_the_flow_email(self):
        import base64, json
        claims = base64.urlsafe_b64encode(json.dumps({"sub": USER}).encode()).decode().rstrip("=")
        access = "h." + claims + ".s"
        seen = []

        def handler(request):
            seen.append((request.method, request.url.path, request.content))
            if request.url.path.endswith("/verify"):
                return httpx.Response(200, json={"access_token": access, "refresh_token": "r", "expires_in": 3600})
            return httpx.Response(200, json={"id": USER, "email": "Owner@Example.invalid", "email_confirmed_at": "2026-10-06T00:00:00Z"})

        session = self.provider(handler).verify_email_code("owner@example.invalid", CODE)
        self.assertEqual(session.user_id, USER)
        method, path, body = seen[0]
        self.assertEqual((method, path), ("POST", "/auth/v1/verify"))
        self.assertEqual(json.loads(body), {"type": "email", "email": "owner@example.invalid", "token": CODE})

    def test_failed_identity_check_logs_out_the_new_session(self):
        seen = []

        def handler(request):
            seen.append(request.url.path)
            if request.url.path.endswith("/verify"):
                return httpx.Response(200, json={"access_token": "a.b.c", "refresh_token": "r", "expires_in": 3600})
            if request.url.path.endswith("/user"):
                return httpx.Response(200, json={"id": USER, "email": "other@example.invalid", "email_confirmed_at": "2026-10-06T00:00:00Z"})
            return httpx.Response(204)
        with self.assertRaises(AuthFault):
            self.provider(handler).verify_email_code("owner@example.invalid", CODE)
        self.assertEqual(seen, ["/auth/v1/verify", "/auth/v1/user", "/auth/v1/logout"])

    def test_rejection_rate_limit_and_wrong_email(self):
        for status, expected in ((403, "authentication_code_rejected"), (400, "authentication_code_rejected"),
                                 (429, "authentication_rate_limited"), (500, "authentication_unavailable")):
            provider = self.provider(lambda request: httpx.Response(status, json={"error_code": "otp_expired"}))
            with self.assertRaises(AuthFault) as error:
                provider.verify_email_code("owner@example.invalid", CODE)
            self.assertEqual(error.exception.code, expected)
        calls = []
        provider = self.provider(lambda request: calls.append(request) or httpx.Response(500))
        for bad in ("1234567", "12a45678", 12345678):
            with self.assertRaises(AuthFault):
                provider.verify_email_code("owner@example.invalid", bad)
        self.assertEqual(calls, [])

        def other_user(request):
            if request.url.path.endswith("/verify"):
                return httpx.Response(200, json={"access_token": "a.b.c", "refresh_token": "r", "expires_in": 3600})
            return httpx.Response(200, json={"id": USER, "email": "other@example.invalid", "email_confirmed_at": "2026-10-06T00:00:00Z"})
        with self.assertRaises(AuthFault) as error:
            self.provider(other_user).verify_email_code("owner@example.invalid", CODE)
        self.assertEqual(error.exception.code, "authentication_rejected")


if __name__ == "__main__":
    unittest.main()
