from __future__ import annotations

import base64
import copy
import json
import secrets
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from urllib.parse import parse_qs, quote_plus, urlsplit

import httpx

from auth_provider import AuthFault, AuthProvider, AuthSession, pkce_challenge
from email_signin import EmailSignIn, SignInFault
from secret_records import RecordCipher, RecordFault, record_id


class MemoryStore:
    """Deterministic unit fixture; real PostgreSQL is tested by the live probe."""
    def __init__(self, clock, *, ledger_unit=None):
        self.ledger_unit = ledger_unit or getattr(self, "ledger_unit", "tokens")
        if self.ledger_unit not in {"tokens", "microcredits"}:
            raise ValueError("account_ledger_unit_invalid")
        self.clock, self.records, self.rates = clock, {}, {}
        self.lock = threading.RLock()

    def verify_authority(self):
        pass

    @contextmanager
    def transaction(self):
        with self.lock:
            snapshot = copy.deepcopy((self.records, self.rates))
            try:
                yield self
            except Exception:
                self.records, self.rates = snapshot
                raise

    def get(self, purpose, identifier):
        record = self.records.get((purpose, identifier))
        return copy.deepcopy(record[1]) if record and (record[0] is None or record[0] > self.clock()) else None

    def put(self, purpose, identifier, value, expires_at, *, account_id=None, replace=True):
        durable = {"browser_session"}
        if self.ledger_unit == "microcredits":
            durable.update({"credit_closure", "paddle_customer", "paddle_checkout"})
        if expires_at is None and purpose not in durable:
            raise ValueError("records_check: non-session records require expiry")
        if not replace and (purpose, identifier) in self.records:
            raise RuntimeError("duplicate_record")
        self.records[purpose, identifier] = (expires_at, copy.deepcopy(value))

    def delete(self, purpose, identifier):
        self.records.pop((purpose, identifier), None)

    def allow(self, identifier, limit, seconds):
        count, expiry = self.rates.get(identifier, (0, 0))
        if expiry <= self.clock():
            count, expiry = 0, self.clock() + seconds
        self.rates[identifier] = (count + 1, expiry)
        return count + 1 <= limit

    def rate_status(self, identifier):
        return self.rate_read(identifier)

    def rate_read(self, identifier, *, lock=False):
        import math
        count, expiry = self.rates.get(identifier, (0, 0))
        return (count, math.ceil(expiry-self.clock())) if expiry > self.clock() else (0, 0)


class FakeProvider:
    def __init__(self):
        self.sent = []
        self.exchanges = 0
        self.fail = False

    def send_email(self, email, state, challenge):
        self.sent.append((email, state, challenge))

    def close(self):
        pass

    def exchange_desktop(self, code, verifier, email):
        self.exchanges += 1
        if self.fail:
            raise AuthFault()
        return AuthSession("opaque-access", "opaque-refresh", 3600, "77000000-0000-4000-8000-000000000001")


class EmailTests(unittest.TestCase):
    def setUp(self):
        self.now = 100000.0
        self.store = MemoryStore(lambda: self.now)
        self.provider = FakeProvider()
        self.flow = EmailSignIn(self.store, self.provider, secrets.token_bytes(32), clock=lambda: self.now)
        self.state, self.verifier = secrets.token_hex(32), secrets.token_urlsafe(48)
        self.flow.start("Owner@example.invalid", self.state, pkce_challenge(self.verifier))

    def ticket(self):
        self.view = self.flow.complete(self.state, "synthetic-auth-code")
        details = self.flow.view(self.view)
        url = self.flow.open_desktop(self.view, details["csrf"])
        self.assertEqual(urlsplit(url).fragment, "")
        self.assertNotIn("token", url)
        self.assertNotIn(self.verifier, url)
        return parse_qs(urlsplit(url).query)["code"][0]

    def test_success_waits_for_provider_and_consumes_once(self):
        code = self.ticket()
        self.assertFalse(self.flow.view(self.view)["complete"])
        result = self.flow.redeem(self.state, code, self.verifier)
        self.assertEqual(result.access_token, "opaque-access")
        self.assertTrue(self.flow.view(self.view)["complete"])
        with self.assertRaises(SignInFault):
            self.flow.redeem(self.state, code, self.verifier)
        self.assertEqual(self.provider.exchanges, 1)

    def test_wrong_desktop_cannot_consume_another_flow(self):
        code = self.ticket()
        for state, verifier in [(self.state, secrets.token_urlsafe(48)), (secrets.token_hex(32), self.verifier)]:
            with self.assertRaises(SignInFault):
                self.flow.redeem(state, code, verifier)
        self.flow.redeem(self.state, code, self.verifier)

    def test_sixty_second_handoff_expires_and_new_button_revokes_old_ticket(self):
        old = self.ticket()
        self.now += 60
        with self.assertRaises(SignInFault):
            self.flow.redeem(self.state, old, self.verifier)
        current = parse_qs(urlsplit(self.flow.open_desktop(self.view, self.flow.view(self.view)["csrf"])).query)["code"][0]
        with self.assertRaises(SignInFault):
            self.flow.redeem(self.state, old, self.verifier)
        self.flow.redeem(self.state, current, self.verifier)

    def test_provider_code_and_pending_state_have_separate_expiry(self):
        code = self.ticket()
        self.now += 300
        with self.assertRaises(SignInFault):
            self.flow.redeem(self.state, code, self.verifier)
        self.now += 600
        with self.assertRaises(SignInFault):
            self.flow.complete(self.state, "synthetic-auth-code")

    def test_csrf_bad_cookie_and_replayed_auth_callback(self):
        self.ticket()
        with self.assertRaises(SignInFault):
            self.flow.open_desktop(self.view, secrets.token_urlsafe(32))
        with self.assertRaises(SignInFault):
            self.flow.view(secrets.token_urlsafe(32))
        with self.assertRaises(SignInFault):
            self.flow.complete(self.state, "different-auth-code")

    def test_provider_timeout_is_not_replayed(self):
        code = self.ticket()
        self.provider.fail = True
        with self.assertRaises(AuthFault):
            self.flow.redeem(self.state, code, self.verifier)
        self.provider.fail = False
        with self.assertRaises(SignInFault):
            self.flow.redeem(self.state, code, self.verifier)
        self.assertFalse(self.flow.view(self.view)["complete"])
        self.assertEqual(self.provider.exchanges, 1)

    def test_concurrent_redemption_reaches_provider_once(self):
        code = self.ticket()
        def redeem():
            try:
                return self.flow.redeem(self.state, code, self.verifier)
            except SignInFault:
                return None
        with ThreadPoolExecutor(max_workers=2) as workers:
            result = list(workers.map(lambda _: redeem(), range(2)))
        self.assertEqual(sum(item is not None for item in result), 1)
        self.assertEqual(self.provider.exchanges, 1)

    def test_resend_limit_commits_and_does_not_reveal_account_existence(self):
        with self.assertRaisesRegex(SignInFault, "sign_in_rate_limited"):
            self.flow.start("owner@example.invalid", secrets.token_hex(32), pkce_challenge(self.verifier))
        self.assertEqual(len(self.provider.sent), 1)
        self.now += 60
        self.flow.start("owner@example.invalid", secrets.token_hex(32), pkce_challenge(self.verifier))
        self.assertEqual(len(self.provider.sent), 2)

    def test_malformed_inputs_never_reach_auth(self):
        for email, state, challenge in [("a@b\r\nCc: x", self.state, pkce_challenge(self.verifier)),
                                        ("a@b", "bad", pkce_challenge(self.verifier)), ("a@b", self.state, "bad")]:
            with self.assertRaises(SignInFault):
                self.flow.start(email, state, challenge)
        self.assertEqual(len(self.provider.sent), 1)


class SecretTests(unittest.TestCase):
    def test_cipher_is_bound_to_record_and_purpose_and_detects_tampering(self):
        cipher = RecordCipher("v1", {"v1": secrets.token_bytes(32)})
        identifier = record_id("one")
        value = {"refresh_token": "private-test-token"}
        sealed = cipher.seal("browser_session", identifier, value)
        self.assertNotIn("private-test-token", sealed)
        self.assertEqual(cipher.open("browser_session", identifier, sealed), value)
        for purpose, key, text in [("email_signin", identifier, sealed), ("browser_session", record_id("two"), sealed),
                                   ("browser_session", identifier, sealed[:-6] + "AAAAAA")]:
            with self.assertRaises(RecordFault):
                cipher.open(purpose, key, text)

    def test_retained_keys_allow_rotation_but_missing_key_fails_closed(self):
        old, new = secrets.token_bytes(32), secrets.token_bytes(32)
        identifier = record_id("one")
        sealed = RecordCipher("old", {"old": old}).seal("email_signin", identifier, {"state": "test"})
        self.assertEqual(RecordCipher("new", {"old": old, "new": new}).open("email_signin", identifier, sealed), {"state": "test"})
        with self.assertRaises(RecordFault):
            RecordCipher("new", {"new": new}).open("email_signin", identifier, sealed)


class ProviderTests(unittest.TestCase):
    def provider(self, handler):
        return AuthProvider("https://kggaqypblwbpttlovtns.supabase.co/auth/v1", "sb_publishable_fixture", "https://app.editorlm.com",
                            "77000000-0000-4000-8000-000000000001", "client-secret-fixture", transport=httpx.MockTransport(handler))

    def test_raw_email_contract(self):
        def handle(request):
            self.assertEqual(request.url.params["redirect_to"], "https://app.editorlm.com/auth/complete?state=" + "a" * 64)
            body = json.loads(request.content)
            self.assertNotIn("options", body)
            self.assertEqual(body["code_challenge_method"], "s256")
            self.assertEqual(body["code_challenge"], "b" * 43)
            self.assertNotIn("authorization", request.headers)
            return httpx.Response(200, json={})
        provider = self.provider(handle)
        try:
            provider.send_email("owner@example.invalid", "a" * 64, "b" * 43)
        finally:
            provider.close()

    def test_workspace_preferences_update_only_the_authenticated_users_preference_key(self):
        from cloud_preferences import KEY
        user_id = "77000000-0000-4000-8000-000000000001"
        values = {"version": 1, "language": "Hebrew", "agents": [], "medical": True}
        calls = []
        def handle(request):
            calls.append(request.method)
            self.assertEqual(request.url.path, '/auth/v1/user')
            self.assertEqual(request.headers['authorization'], 'Bearer owner-access')
            if request.method == 'PUT':
                self.assertEqual(json.loads(request.content), {'data': {KEY: values}})
            return httpx.Response(200, json={'id': user_id, 'email': 'owner@example.invalid',
                'email_confirmed_at': '2026-09-05', 'user_metadata': {'unrelated': 'preserved', KEY: values}})
        provider = self.provider(handle)
        self.addCleanup(provider.close)
        provider.save_workspace_preferences('owner-access', user_id, values)
        self.assertEqual(calls, ['GET', 'PUT'])
        calls.clear()
        with self.assertRaises(AuthFault):
            provider.save_workspace_preferences('owner-access', '77000000-0000-4000-8000-000000000002', values)
        self.assertEqual(calls, ['GET'])

    def test_oauth_uses_default_basic_auth_and_form_only_on_token_endpoint(self):
        user_id = "77000000-0000-4000-8000-000000000001"
        claims = base64.urlsafe_b64encode(json.dumps({"sub": user_id, "role": "authenticated", "aud": "authenticated"}).encode()).decode().rstrip("=")
        access = "header." + claims + ".signature"
        received = []
        def handle(request):
            received.append(request)
            self.assertEqual(request.url.host, "kggaqypblwbpttlovtns.supabase.co")
            self.assertEqual(request.url.query, b"")
            if request.url.path == "/auth/v1/oauth/token":
                credentials = base64.b64decode(request.headers["authorization"].removeprefix("Basic ")).decode()
                self.assertEqual(credentials, user_id + ":" + quote_plus("test:+/secret%"))
                self.assertEqual(request.headers["content-type"], "application/x-www-form-urlencoded")
                self.assertEqual(parse_qs(request.content.decode()), {"grant_type": ["refresh_token"], "refresh_token": ["old-refresh"]})
                self.assertNotIn(b"client_secret", request.content)
                self.assertNotIn(b"client_id", request.content)
                return httpx.Response(200, json={"access_token": access, "refresh_token": "new-refresh", "expires_in": 3600})
            self.assertEqual(request.url.path, "/auth/v1/user")
            self.assertEqual(request.headers["authorization"], "Bearer " + access)
            return httpx.Response(200, json={"id": user_id, "email": "owner@example.invalid", "email_confirmed_at": "2026-09-05"})
        provider = self.provider(handle)
        self.addCleanup(provider.close)
        provider.client_secret = "test:+/secret%"
        session = provider.refresh_browser("old-refresh", user_id)
        self.assertEqual(session.refresh_token, "new-refresh")
        provider.verified_user(session.access_token)
        self.assertEqual(len(received), 2)
        self.assertNotIn("authorization", provider.client.headers)

    def test_email_refresh_uses_the_first_party_endpoint(self):
        def handle(request):
            self.assertEqual(request.url.path, "/auth/v1/token")
            self.assertEqual(request.url.params["grant_type"], "refresh_token")
            self.assertEqual(json.loads(request.content), {"refresh_token": "email-refresh"})
            self.assertNotIn("authorization", request.headers)
            return httpx.Response(400, json={"error_code": "refresh_token_not_found"})

        provider = self.provider(handle)
        self.addCleanup(provider.close)
        with self.assertRaisesRegex(AuthFault, "authentication_session_rejected"):
            provider.refresh_email_session("email-refresh", "77000000-0000-4000-8000-000000000001")

    def test_oauth_refresh_classifies_only_definitive_session_failures(self):
        for payload, expected in [
            ({"error": "invalid_grant"}, "authentication_session_rejected"),
            *[({"error_code": code}, "authentication_session_rejected") for code in
              ("refresh_token_not_found", "refresh_token_already_used", "session_not_found", "session_expired")],
            ({"error": "invalid_client"}, "authentication_unavailable"),
            ({"error_code": "unexpected_failure"}, "authentication_unavailable"),
        ]:
            with self.subTest(payload=payload):
                provider = self.provider(lambda request: httpx.Response(400, json=payload))
                self.addCleanup(provider.close)
                with self.assertRaises(AuthFault) as error:
                    provider.refresh_browser("refresh-fixture", "77000000-0000-4000-8000-000000000001")
                self.assertEqual(error.exception.code, expected)

    def test_oauth_failure_never_follows_redirect_or_leaks_credentials(self):
        for status in (302, 401, 500):
            with self.subTest(status=status):
                calls = []
                def handle(request):
                    calls.append(request)
                    return httpx.Response(status, headers={"location": "https://attacker.invalid"},
                                          json={"error": "invalid_client", "detail": "client-secret-fixture"})
                provider = self.provider(handle)
                self.addCleanup(provider.close)
                with self.assertRaises(AuthFault) as error:
                    provider.refresh_browser("refresh-secret-fixture", "77000000-0000-4000-8000-000000000001")
                self.assertEqual(error.exception.code, "authentication_unavailable")
                self.assertNotIn("secret-fixture", str(error.exception))
                self.assertEqual(len(calls), 1)

    def test_external_redirect_large_payload_and_secret_error_are_not_forwarded(self):
        for response in [httpx.Response(302, headers={"location": "https://attacker.invalid"}),
                         httpx.Response(200, content=b"x" * 131073), httpx.Response(500, json={"error": "secret-fixture-do-not-log"})]:
            provider = self.provider(lambda request: response)
            try:
                with self.assertRaises(AuthFault) as error:
                    provider.verified_user("test-access")
                self.assertNotIn("secret-fixture", str(error.exception))
                self.assertNotIn("attacker", str(error.exception))
            finally:
                provider.close()

    def test_unverified_user_is_rejected(self):
        provider = self.provider(lambda request: httpx.Response(200, json={"id": "77000000-0000-4000-8000-000000000001", "email": "owner@example.invalid"}))
        try:
            with self.assertRaises(AuthFault):
                provider.verified_user("test-access")
        finally:
            provider.close()

    def test_large_authenticator_qr_is_bounded_and_fits_encrypted_session(self):
        from totp_qr import pack_qr, unpack_qr, MAX_SVG_BYTES
        import zlib
        import base64
        svg = '<svg xmlns="http://www.w3.org/2000/svg">' + '<rect x="1" y="2" width="3" height="4"/>' * 9000 + '</svg>'
        self.assertGreater(len(svg), 300000)
        provider = self.provider(lambda request: httpx.Response(200, json={"id": "77000000-0000-4000-8000-000000000002",
                     "totp": {"secret": "A" * 32, "uri": "otpauth://totp/EditorLM:fixture", "qr_code": svg}}))
        self.addCleanup(provider.close)
        factor = provider.enroll_totp("fixture-access")
        self.assertEqual(unpack_qr(factor["qr"]).decode(), svg)
        cipher = RecordCipher("test", {"test": secrets.token_bytes(32)})
        identifier = record_id("fixture-record")
        self.assertEqual(cipher.open("browser_session", identifier, cipher.seal("browser_session", identifier, factor)), factor)
        with self.assertRaises(ValueError):
            pack_qr("x" * (MAX_SVG_BYTES + 1))
        for packed in ("invalid", base64.b64encode(zlib.compress(b"x" * (MAX_SVG_BYTES + 1))).decode(),
                       base64.b64encode(zlib.compress(b"<svg/>") + b"trailing").decode()):
            with self.assertRaises(ValueError):
                unpack_qr(packed)

    def test_non_product_origin_cannot_receive_real_credentials(self):
        with self.assertRaises(AuthFault):
            AuthProvider("http://localhost:9999", "public", "https://app.editorlm.com",
                         "77000000-0000-4000-8000-000000000001", "secret")

    def test_service_role_key_cannot_be_used_as_the_publishable_key(self):
        import base64
        payload = base64.urlsafe_b64encode(b'{"role":"service_role"}').decode().rstrip("=")
        for key in ("sb_secret_test", "header." + payload + ".signature"):
            with self.assertRaises(AuthFault):
                AuthProvider("https://kggaqypblwbpttlovtns.supabase.co/auth/v1", key, "https://app.editorlm.com",
                             "77000000-0000-4000-8000-000000000001", "secret")


if __name__ == "__main__":
    unittest.main()
