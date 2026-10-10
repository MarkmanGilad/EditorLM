from __future__ import annotations

import secrets
import unittest
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import parse_qs, urlsplit

from auth_provider import AuthFault, AuthSession, pkce_challenge
from browser_handoff import BrowserHandoff
from browser_sessions import BrowserFault, BrowserSessions
from secret_records import opaque_token, record_id
from test_auth import MemoryStore
from totp_qr import pack_qr

USER = "77000000-0000-4000-8000-000000000001"
OTHER = "77000000-0000-4000-8000-000000000002"


class BrowserProvider:
    def __init__(self):
        self.issued = self.refreshed = 0
        self.fail_issue = self.fail_user = self.fail_refresh = None
        self.on_user = None
        self.logouts = []
        self.factors = []
        self.enrollments = self.verifications = 0

    def close(self):
        pass

    def verified_user(self, token):
        if self.on_user:
            self.on_user(token)
        if self.fail_user:
            raise AuthFault(self.fail_user)
        if token == "invalid":
            raise AuthFault("authentication_rejected")
        return {"id": OTHER if token == "other" else USER, "email": "owner@example.invalid",
                "email_confirmed_at": "2026-09-05T00:00:00Z", "factors": self.factors}

    def create_browser_session(self, access):
        self.issued += 1
        if self.fail_issue:
            raise AuthFault(self.fail_issue)
        return AuthSession("browser-access", "browser-refresh", 3600, USER)

    def refresh_browser(self, refresh, user):
        self.refreshed += 1
        if self.fail_refresh:
            raise AuthFault(self.fail_refresh)
        return AuthSession("rotated-access", "rotated-refresh", 3600, user)

    def logout_local(self, access):
        self.logouts.append(access)

    def enroll_totp(self, access):
        self.enrollments += 1
        return {"id": OTHER, "secret": "A" * 32, "uri": "otpauth://totp/fixture", "qr": pack_qr("<svg></svg>")}

    def verify_totp(self, access, factor, code, user):
        self.verifications += 1
        if code != "123456":
            raise AuthFault("authentication_rejected")
        return AuthSession("mfa-access", "mfa-refresh", 3600, user)


class BrowserTests(unittest.TestCase):
    def setUp(self):
        self.now = 100000.0
        self.store = MemoryStore(lambda: self.now)
        self.provider = BrowserProvider()
        self.sessions = BrowserSessions(self.store, self.provider, clock=lambda: self.now)
        self.flow = BrowserHandoff(self.store, self.provider, self.sessions, "https://app.editorlm.com", clock=lambda: self.now)
        self.state, self.verifier = secrets.token_hex(32), secrets.token_urlsafe(48)

    def test_office_handoff_reuses_same_account_without_dashboard(self):
        url = self.flow.start("desktop-access", self.state, pkce_challenge(self.verifier), "office", "en")
        ticket = parse_qs(urlsplit(url).query)["code"][0]
        result = self.flow.bind(self.state, ticket, self.session_cookie())
        self.assertTrue(result['existing'])
        self.assertEqual(result['target'], '/account/office/connect')
        with self.assertRaises(BrowserFault):
            self.flow.bind(self.state, ticket, self.session_cookie())

    def start(self):
        url = self.flow.start("desktop-access", self.state, pkce_challenge(self.verifier), "account", "en")
        self.assertNotIn(self.verifier, url)
        self.assertNotIn("desktop-access", url)
        return parse_qs(urlsplit(url).query)["code"][0]

    def candidate(self):
        self.cookie = self.flow.bind(self.state, self.start())["cookie"]
        self.view = self.flow.view(self.cookie)
        return self.view["code"]

    def session_cookie(self):
        with self.store.transaction() as tx:
            return self.sessions.issue(tx, AuthSession("browser-access", "browser-refresh", 3600, USER), "en")

    def stored(self, cookie):
        with self.store.transaction() as tx:
            return tx.get("browser_session", record_id(cookie))

    def test_browser_and_desktop_proofs_required_then_finish_once(self):
        code = self.candidate()
        details = self.flow.inspect("desktop-access", self.state, code, self.verifier)
        self.assertEqual(details["number"], self.view["number"])
        self.assertRegex(details["number"], r"^[0-9]{6}$")
        with self.assertRaises(BrowserFault):
            self.flow.finish(self.cookie, self.view["csrf"])
        self.flow.confirm("desktop-access", self.state, code, self.verifier, approved=True)
        self.assertEqual(self.flow.view(self.cookie)["phase"], "ready")
        self.assertNotIn("session", self.flow.view(self.cookie))
        self.assertNotIn("browser-refresh", str(self.flow.view(self.cookie)))
        for cookie, csrf in [(opaque_token(), self.view["csrf"]), (self.cookie, opaque_token())]:
            with self.assertRaises(BrowserFault):
                self.flow.finish(cookie, csrf)
        result = self.flow.finish(self.cookie, self.view["csrf"])
        self.assertEqual(result["target"], "/account")
        self.assertEqual(self.sessions.read(result["cookie"]).user_id, USER)
        with self.assertRaises(BrowserFault):
            self.flow.finish(self.cookie, self.view["csrf"])
        self.assertEqual(self.provider.issued, 1)

    def test_wrong_user_state_code_verifier_or_bool_cannot_confirm(self):
        code = self.candidate()
        for access, state, value, verifier in [("other", self.state, code, self.verifier),
                ("desktop-access", secrets.token_hex(32), code, self.verifier),
                ("desktop-access", self.state, opaque_token(), self.verifier),
                ("desktop-access", self.state, code, secrets.token_urlsafe(48))]:
            with self.assertRaises(BrowserFault):
                self.flow.confirm(access, state, value, verifier, approved=True)
        with self.assertRaises(BrowserFault):
            self.flow.confirm("desktop-access", self.state, code, self.verifier, approved="yes")
        self.assertEqual(self.provider.issued, 0)
        self.flow.confirm("desktop-access", self.state, code, self.verifier, approved=True)

    def test_cancel_and_failed_provider_cannot_mint_on_replay(self):
        for approved in (False, True):
            with self.subTest(approved=approved):
                self.setUp()
                code = self.candidate()
                self.provider.fail_issue = "authentication_unavailable"
                if approved:
                    with self.assertRaisesRegex(BrowserFault, "account_service_unavailable"):
                        self.flow.confirm("desktop-access", self.state, code, self.verifier, approved=True)
                else:
                    self.flow.confirm("desktop-access", self.state, code, self.verifier, approved=False)
                self.provider.fail_issue = None
                with self.assertRaises(BrowserFault):
                    self.flow.confirm("desktop-access", self.state, code, self.verifier, approved=True)
                self.assertEqual(self.provider.issued, int(approved))

    def test_duplicate_concurrent_confirm_and_finish_issue_only_one_session(self):
        code = self.candidate()
        def confirm(_):
            try:
                self.flow.confirm("desktop-access", self.state, code, self.verifier, approved=True)
                return True
            except BrowserFault:
                return False
        def finish(_):
            try:
                return self.flow.finish(self.cookie, self.view["csrf"])
            except BrowserFault:
                return None
        with ThreadPoolExecutor(max_workers=2) as workers:
            self.assertEqual(sum(workers.map(confirm, range(2))), 1)
            self.assertEqual(sum(item is not None for item in workers.map(finish, range(2))), 1)
        self.assertEqual(self.provider.issued, 1)

    def test_start_bind_and_confirmation_expire_after_sixty_seconds(self):
        ticket = self.start()
        self.now += 60
        with self.assertRaises(BrowserFault):
            self.flow.bind(self.state, ticket)
        self.setUp()
        code = self.candidate()
        self.now += 60
        with self.assertRaises(BrowserFault):
            self.flow.confirm("desktop-access", self.state, code, self.verifier, approved=True)
        self.assertEqual(self.provider.issued, 0)

    def test_unavailable_old_browser_session_does_not_block_fresh_desktop_handoff(self):
        cookie = self.session_cookie()
        self.now += 3600
        ticket = self.start()
        self.provider.fail_refresh = "authentication_unavailable"
        bound = self.flow.bind(self.state, ticket, cookie)
        self.assertFalse(bound["existing"])
        candidate = self.flow.view(bound["cookie"])
        self.assertRegex(candidate["number"], r"^[0-9]{6}$")
        self.assertEqual(self.provider.issued, 0)
        self.assertIsNotNone(self.stored(cookie), "Do not revoke the old session on a transient failure")
        with self.assertRaises(BrowserFault):
            self.flow.finish(bound["cookie"], candidate["csrf"])
        self.flow.confirm("desktop-access", self.state, candidate["code"], self.verifier, approved=True)
        self.assertEqual(self.flow.finish(bound["cookie"], candidate["csrf"])["target"], "/account")
        self.assertEqual(self.provider.issued, 1)

    def test_existing_same_user_browser_reuses_session_and_consumes_link(self):
        cookie = self.session_cookie()
        ticket = self.start()
        self.assertEqual(self.flow.bind(self.state, ticket, cookie), {"existing": True, "target": "/account"})
        self.assertEqual(self.provider.issued, 0)
        with self.assertRaises(BrowserFault):
            self.flow.bind(self.state, ticket, cookie)
        self.assertEqual(self.stored(cookie)["refresh_token"], "browser-refresh")
        self.state = secrets.token_hex(32)
        localized = self.flow.start("desktop-access", self.state, pkce_challenge(self.verifier), "account", "he")
        ticket = parse_qs(urlsplit(localized).query)["code"][0]
        self.flow.bind(self.state, ticket, cookie)
        self.assertEqual(self.sessions.read(cookie).locale, "en")
        self.assertEqual(self.provider.issued, 0)

    def test_other_browser_account_requires_explicit_confirmation(self):
        with self.store.transaction() as tx:
            cookie = self.sessions.issue(tx, AuthSession("other", "other-refresh", 3600, OTHER), "en")
        self.assertFalse(self.flow.bind(self.state, self.start(), cookie)["existing"])
        self.assertEqual(self.stored(cookie)["refresh_token"], "other-refresh")

    def test_start_rate_limit_commits_and_redirect_target_is_fixed(self):
        for _ in range(10):
            self.flow.start("desktop-access", secrets.token_hex(32), pkce_challenge(self.verifier), "account", "en")
        with self.assertRaisesRegex(BrowserFault, "browser_rate_limited"):
            self.start()
        self.now += 60
        self.start()
        with self.assertRaisesRegex(BrowserFault, "request_not_allowed"):
            self.flow.start("desktop-access", secrets.token_hex(32), pkce_challenge(self.verifier), "//evil.invalid", "en")

    def test_concurrent_refresh_rotates_once_and_keeps_csrf(self):
        cookie = self.session_cookie()
        csrf = self.stored(cookie)["csrf"]
        self.now += 3600
        with ThreadPoolExecutor(max_workers=2) as workers:
            values = list(workers.map(lambda _: self.sessions.read(cookie), range(2)))
        self.assertEqual(self.provider.refreshed, 1)
        self.assertTrue(all(value.csrf == csrf and value.access_token == "rotated-access" for value in values))

    def test_post_refresh_user_outage_preserves_new_credentials(self):
        cookie = self.session_cookie()
        self.now += 3600
        self.provider.fail_user = "authentication_unavailable"
        with self.assertRaisesRegex(BrowserFault, "account_service_unavailable"):
            self.sessions.read(cookie)
        self.assertEqual(self.stored(cookie)["refresh_token"], "rotated-refresh")
        self.provider.fail_user = None
        self.sessions.read(cookie)
        self.assertEqual(self.provider.refreshed, 1)

    def test_refresh_client_outage_retains_cookie_but_revoked_session_is_removed(self):
        cookie = self.session_cookie()
        self.now += 3600
        self.provider.fail_refresh = "authentication_unavailable"
        with self.assertRaisesRegex(BrowserFault, "account_service_unavailable"):
            self.sessions.read(cookie)
        self.assertEqual(self.stored(cookie)["refresh_token"], "browser-refresh")
        self.provider.fail_refresh = "authentication_session_rejected"
        with self.assertRaisesRegex(BrowserFault, "browser_sign_in_required"):
            self.sessions.read(cookie)
        self.assertIsNone(self.stored(cookie))

    def test_stale_user_failure_cannot_erase_concurrent_mfa_credentials(self):
        cookie = self.session_cookie()
        def replace(access):
            with self.store.transaction() as tx:
                current = tx.get("browser_session", record_id(cookie))
                current.update(access_token="mfa-access", refresh_token="mfa-refresh")
                tx.put("browser_session", record_id(cookie), current, None)
            raise AuthFault("authentication_rejected")
        self.provider.on_user = replace
        with self.assertRaisesRegex(BrowserFault, "browser_sign_in_required"):
            self.sessions.read(cookie)
        self.assertEqual(self.stored(cookie)["refresh_token"], "mfa-refresh")

    def test_sign_out_requires_csrf_and_logs_out_only_browser_session(self):
        cookie = self.session_cookie()
        with self.assertRaisesRegex(BrowserFault, "request_not_allowed"):
            self.sessions.sign_out(cookie, opaque_token())
        self.sessions.sign_out(cookie, self.stored(cookie)["csrf"])
        self.assertIsNone(self.stored(cookie))
        self.assertEqual(self.provider.logouts, ["browser-access"])

    def test_mfa_requires_csrf_factor_and_valid_code_then_saves_rotated_credentials(self):
        cookie = self.session_cookie()
        csrf = self.stored(cookie)["csrf"]
        with self.assertRaises(BrowserFault):
            self.sessions.enroll_totp(cookie, opaque_token())
        pending = self.sessions.enroll_totp(cookie, csrf)
        self.assertEqual(pending, self.sessions.enroll_totp(cookie, csrf))
        self.assertEqual(self.provider.enrollments, 1)
        with self.assertRaisesRegex(BrowserFault, "mfa_factor_unavailable"):
            self.sessions.verify_totp(cookie, csrf, USER, "123456")
        with self.assertRaisesRegex(BrowserFault, "mfa_code_invalid"):
            self.sessions.verify_totp(cookie, csrf, pending["id"], "000000")
        self.sessions.verify_totp(cookie, csrf, pending["id"], "123456")
        self.assertEqual(self.stored(cookie)["refresh_token"], "mfa-refresh")
        self.assertNotIn("pending_mfa", self.stored(cookie))
        self.assertNotIn(("mfa_setup", record_id(cookie)), self.store.records)
        self.assertNotIn("mfa-access", repr(self.sessions.read(cookie)))

    def test_failed_mfa_attempts_commit_across_rollbacks_and_other_sessions(self):
        cookie = self.session_cookie()
        csrf = self.stored(cookie)["csrf"]
        pending = self.sessions.enroll_totp(cookie, csrf)
        for _ in range(10):
            with self.assertRaisesRegex(BrowserFault, "mfa_code_invalid"):
                self.sessions.verify_totp(cookie, csrf, pending["id"], "000000")
        self.provider.factors = [{"id": pending["id"], "factor_type": "totp", "status": "verified"}]
        other_cookie = self.session_cookie()
        with self.assertRaisesRegex(BrowserFault, "mfa_try_later"):
            self.sessions.verify_totp(other_cookie, self.stored(other_cookie)["csrf"], pending["id"], "123456")
        self.assertEqual(self.provider.verifications, 10)
        self.now += 300
        self.sessions.verify_totp(other_cookie, self.stored(other_cookie)["csrf"], pending["id"], "123456")
        self.assertEqual(self.provider.verifications, 11)

    def test_pending_mfa_expires_without_exposing_key_or_reenrolling_verified_factor(self):
        cookie = self.session_cookie()
        csrf = self.stored(cookie)["csrf"]
        pending = self.sessions.enroll_totp(cookie, csrf)
        self.assertNotIn("pending_mfa", self.stored(cookie))
        self.assertEqual(self.store.records["mfa_setup", record_id(cookie)][0], self.now + 300)
        self.now += 300
        self.assertIsNone(self.sessions.pending_totp(cookie))
        self.assertNotIn("pending_mfa", self.stored(cookie))
        self.assertNotIn(("mfa_setup", record_id(cookie)), self.store.records)
        with self.assertRaisesRegex(BrowserFault, "mfa_factor_unavailable"):
            self.sessions.verify_totp(cookie, csrf, pending["id"], "123456")
        self.provider.factors = [{"id": pending["id"], "factor_type": "totp", "status": "verified"}]
        with self.assertRaisesRegex(BrowserFault, "mfa_already_enrolled"):
            self.sessions.enroll_totp(cookie, csrf)
        self.assertEqual(self.provider.enrollments, 1)

    def test_sign_out_removes_only_its_own_pending_setup_and_session(self):
        cookie, other = self.session_cookie(), self.session_cookie()
        for selected in (cookie, other):
            self.sessions.enroll_totp(selected, self.stored(selected)["csrf"])
        self.sessions.sign_out(cookie, self.stored(cookie)["csrf"])
        self.assertNotIn(("mfa_setup", record_id(cookie)), self.store.records)
        self.assertIsNone(self.stored(cookie))
        self.assertIsNotNone(self.sessions.pending_totp(other))
        self.assertIsNotNone(self.stored(other))

    def test_failed_mfa_enrollment_is_rate_limited_even_after_transaction_rollback(self):
        from auth_provider import AuthFault
        def unavailable(access):
            self.provider.enrollments += 1
            raise AuthFault("authentication_unavailable")
        self.provider.enroll_totp = unavailable
        for _ in range(3):
            cookie = self.session_cookie()
            with self.assertRaisesRegex(BrowserFault, "mfa_setup_unavailable"):
                self.sessions.enroll_totp(cookie, self.stored(cookie)["csrf"])
        with self.assertRaisesRegex(BrowserFault, "mfa_try_later"):
            self.sessions.enroll_totp(cookie, self.stored(cookie)["csrf"])
        self.assertEqual(self.provider.enrollments, 3)


if __name__ == "__main__":
    unittest.main()
