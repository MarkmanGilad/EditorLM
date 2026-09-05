import base64
import json
import unittest

import httpx

from deployment_smoke import SmokeIdentity, SUPABASE_ORIGIN, validate_public_key
from smoke_service import SmokeFailure

USER = "77000000-0000-4000-8000-000000000010"
EMAIL = "deployment@example.invalid"
PASSWORD = "synthetic-password-only"


class DeploymentSmokeTests(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.overrides = {}
        self.client = httpx.Client(transport=httpx.MockTransport(self.respond), follow_redirects=True)
        self.addCleanup(self.client.close)
        self.identity = SmokeIdentity(self.client, "sb_publishable_fixture", EMAIL, PASSWORD, USER)

    def respond(self, request):
        self.calls.append(request)
        path = request.url.path + (("?" + request.url.query.decode()) if request.url.query else "")
        if path in self.overrides:
            return self.overrides[path]
        if path == "/auth/v1/token?grant_type=password":
            self.assertEqual(json.loads(request.content), {"email": EMAIL, "password": PASSWORD})
            return httpx.Response(200, json={"access_token": "synthetic-access", "refresh_token": "never-retain-this"})
        if path == "/auth/v1/user":
            return httpx.Response(200, json={"id": USER, "email": EMAIL, "email_confirmed_at": "2026-09-05"})
        if path == "/rest/v1/rpc/get_current_editorlm_account":
            return httpx.Response(200, json=[{"status": "active"}])
        if path == "/rest/v1/rpc/get_editorlm_admin_context":
            return httpx.Response(400, json={"code": "P0001", "message": "admin_required"})
        if path == "/auth/v1/logout?scope=local":
            return httpx.Response(204)
        self.fail("Unexpected request path")

    def test_independent_non_admin_session_is_private_and_closed_locally(self):
        with self.identity.session() as token:
            self.assertEqual(token, "synthetic-access")
        self.assertEqual(len(self.calls), 5)
        for request in self.calls:
            self.assertTrue(str(request.url).startswith(SUPABASE_ORIGIN + "/"))
            self.assertNotIn(PASSWORD, str(request.url))
            self.assertEqual(request.headers["apikey"], "sb_publishable_fixture")
        self.assertNotIn("authorization", self.calls[0].headers)
        self.assertEqual(self.calls[-1].headers["authorization"], "Bearer synthetic-access")
        self.assertEqual(self.calls[-1].url.query, b"scope=local")
        self.assertNotIn("authorization", self.client.headers)
        self.assertNotIn("apikey", self.client.headers)
        self.assertFalse(hasattr(self.identity, "refresh_token"))

    def test_each_check_gets_a_new_session_without_rotating_shared_credentials(self):
        for _ in range(2):
            with self.identity.session():
                pass
        self.assertEqual(sum(request.url.query == b"grant_type=password" for request in self.calls), 2)
        self.assertEqual(sum(request.url.query == b"scope=local" for request in self.calls), 2)
        self.assertFalse(any(b"refresh_token" in request.content for request in self.calls))

    def test_privileged_and_non_public_keys_stop_before_network(self):
        role = base64.urlsafe_b64encode(b'{"role":"service_role"}').decode().rstrip("=")
        for key in ("sb_secret_fixture", "header." + role + ".sig", "invalid", "sb_publishable_bad\n"):
            with self.subTest(key=key), self.assertRaisesRegex(SmokeFailure, "smoke_public_key_invalid"):
                SmokeIdentity(self.client, key, EMAIL, PASSWORD, USER)
        self.assertEqual(self.calls, [])
        anon = base64.urlsafe_b64encode(b'{"role":"anon"}').decode().rstrip("=")
        validate_public_key("header." + anon + ".sig")

    def test_failed_login_has_no_smoke_or_cleanup_without_session(self):
        self.overrides["/auth/v1/token?grant_type=password"] = httpx.Response(400, json={"error": PASSWORD})
        with self.assertRaisesRegex(SmokeFailure, "^smoke_identity_signin_failed$"):
            with self.identity.session():
                self.fail("Login was rejected")
        self.assertEqual(len(self.calls), 1)

    def test_wrong_unverified_or_malformed_user_stops_and_logs_out_only_test_session(self):
        for user in ({"id": USER, "email": EMAIL}, {"id": "different", "email": EMAIL, "email_confirmed_at": "today"},
                     {"id": USER, "email": 42, "email_confirmed_at": "today"}):
            with self.subTest(user=user):
                self.calls.clear()
                self.overrides["/auth/v1/user"] = httpx.Response(200, json=user)
                with self.assertRaisesRegex(SmokeFailure, "^smoke_identity_mismatch$"):
                    with self.identity.session():
                        self.fail("Wrong identity")
                self.assertEqual(len(self.calls), 3)
                self.assertEqual(self.calls[-1].url.query, b"scope=local")

    def test_suspended_missing_or_unknown_account_is_not_an_active_smoke_identity(self):
        for account in ([], [{"status": "suspended"}], [{"status": "pending"}], {}, [{"status": "active"}] * 2):
            with self.subTest(account=account):
                self.overrides["/rest/v1/rpc/get_current_editorlm_account"] = httpx.Response(200, json=account)
                with self.assertRaisesRegex(SmokeFailure, "^smoke_identity_account_inactive$"):
                    with self.identity.session():
                        self.fail("Inactive identity")

    def test_admin_or_ambiguous_denial_is_refused(self):
        for response in (httpx.Response(200, json={"mfa_required": True}),
                         httpx.Response(200, json={"mfa_required": False}),
                         httpx.Response(403, json={"code": "42501", "message": "permission denied"}),
                         httpx.Response(400, json={"code": "P0001", "message": "other_failure"})):
            with self.subTest(status=response.status_code):
                self.overrides["/rest/v1/rpc/get_editorlm_admin_context"] = response
                with self.assertRaisesRegex(SmokeFailure, "^smoke_identity_must_be_non_admin$"):
                    with self.identity.session():
                        self.fail("Admin identity")

    def test_redirect_and_oversized_auth_response_are_never_trusted(self):
        for response, code in ((httpx.Response(302, headers={"location": "https://attacker.invalid"}), "smoke_identity_http_failure"),
                               (httpx.Response(200, content=b"x" * 131073, headers={"content-type": "application/json"}), "smoke_identity_response_invalid")):
            with self.subTest(code=code):
                self.calls.clear()
                self.overrides["/auth/v1/token?grant_type=password"] = response
                with self.assertRaisesRegex(SmokeFailure, "^" + code + "$"):
                    with self.identity.session():
                        self.fail("Bad response")
                self.assertEqual(len(self.calls), 1)

    def test_smoke_failure_still_cleans_up_but_cleanup_failure_is_not_success(self):
        with self.assertRaisesRegex(SmokeFailure, "^synthetic_smoke_failure$"):
            with self.identity.session():
                raise SmokeFailure("synthetic_smoke_failure")
        self.assertEqual(self.calls[-1].url.query, b"scope=local")
        self.overrides["/auth/v1/logout?scope=local"] = httpx.Response(503, json={"detail": PASSWORD})
        with self.assertRaisesRegex(SmokeFailure, "^smoke_identity_cleanup_failed$"):
            with self.identity.session():
                pass


if __name__ == "__main__":
    unittest.main()
