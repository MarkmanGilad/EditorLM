import html
import json
import unittest
from uuid import uuid4

import httpx
import test_admin_web as fixtures
from browser_routes import SESSION_COOKIE
from auth_provider import AuthSession
from test_browser import USER, OTHER


class AccessRequestTests(unittest.TestCase):
    post = fixtures.AdminWebTests.post
    elevate = fixtures.AdminWebTests.elevate

    def setUp(self):
        self.request_row = None
        self.queue = []
        fixtures.AdminWebTests.setUp(self)

    def rpc(self, request):
        name = request.url.path.rsplit("/", 1)[-1]
        if name not in {"request_editorlm_trial_access", "get_current_editorlm_trial_request", "admin_get_editorlm_trial_requests", "admin_close_editorlm_trial_request"}:
            return fixtures.AdminWebTests.rpc(self, request)
        args = json.loads(request.content); token = request.headers["authorization"]
        self.calls.append((name, args, token))
        if name.startswith("admin_") and (not self.admin or token != "Bearer mfa-access"):
            return httpx.Response(400, json={"message": "admin_mfa_required"})
        if name in self.faults:
            return httpx.Response(400, json={"message": self.faults[name]})
        if name == "get_current_editorlm_trial_request":
            return httpx.Response(200, content=json.dumps(self.request_row), headers={"content-type": "application/json"})
        if name == "admin_get_editorlm_trial_requests":
            return httpx.Response(200, json=self.queue)
        if name == "admin_close_editorlm_trial_request":
            return httpx.Response(200, json={"request_id": args["p_request_id"], "status": "declined"})
        self.request_row = {"id": args["p_action_id"], "status": "pending", "created_at": "2026-10-02T10:00:00Z", "resolved_at": None}
        return httpx.Response(200, json=args["p_action_id"])

    def test_request_is_reachable_without_tokens_and_cannot_choose_a_target_account(self):
        self.assertIn('href="/account/access-request"', self.client.get("/account").text)
        page = self.client.get("/account/access-request")
        self.assertEqual(page.status_code, 200)
        fields = fixtures.hidden_fields(page)
        for values in [{**fields, "csrf": "wrong"}, {**fields, "account_id": OTHER}, {**fields, "action_id": "bad"}]:
            self.assertEqual(self.post("/account/access-request", values).status_code, 403)
        self.assertFalse(any(name == "request_editorlm_trial_access" for name, _, _ in self.calls))
        self.assertEqual(self.post("/account/access-request", fields).status_code, 303)
        pending = self.client.get("/account/access-request")
        self.assertIn("awaiting review", pending.text)
        self.assertNotIn('name="action_id"', pending.text)
        self.assertFalse(any(name in {"request_editorlm_credit", "admin_grant_editorlm_tokens"} for name, _, _ in self.calls))

    def test_uncertain_submission_keeps_its_action_and_does_not_claim_success(self):
        fields = fixtures.hidden_fields(self.client.get("/account/access-request"))
        self.faults["request_editorlm_trial_access"] = "private response"
        failed = self.post("/account/access-request", fields)
        self.assertEqual(failed.status_code, 503)
        self.assertNotIn("private response", failed.text)
        self.assertNotIn("awaiting review", failed.text)
        self.assertEqual(fixtures.hidden_fields(failed), fields)
        self.faults.clear()
        self.assertEqual(self.post("/account/access-request", fixtures.hidden_fields(failed)).status_code, 303)
        attempts = [args for name, args, _ in self.calls if name == "request_editorlm_trial_access"]
        self.assertEqual(attempts[0], attempts[1])

    def test_daily_limit_is_explained_and_hebrew_request_status_is_english(self):
        fields = fixtures.hidden_fields(self.client.get("/account/access-request"))
        self.faults["request_editorlm_trial_access"] = "trial_request_rate_limited"
        self.assertEqual(self.post("/account/access-request", fields).status_code, 429)
        self.faults.clear()
        with self.store.transaction() as tx:
            cookie = self.sessions.issue(tx, AuthSession("browser-access", "browser-refresh", 3600, USER), "he")
        self.client.cookies.set(SESSION_COOKIE, cookie)
        self.request_row = {"id": str(uuid4()), "status": "resolved", "created_at": "2026-10-02T10:00:00Z", "resolved_at": "2026-10-02T11:00:00Z"}
        page = self.client.get("/account/access-request")
        self.assertIn('lang="en" dir="ltr"', page.text)
        self.assertIn("Check the current plan and token balance", page.text)

    def test_queue_requires_mfa_escapes_identity_and_closure_needs_preview_and_reason(self):
        self.assertEqual(self.client.get("/admin/requests").status_code, 403)
        self.admin = True
        self.assertEqual(self.client.get("/admin/requests").headers["location"], "/admin/mfa")
        self.elevate()
        self.queue = [{"id": USER, "account_id": OTHER, "created_at": "2026-10-02T10:00:00Z", "email": '<img src=x>@example.invalid'}]
        page = self.client.get("/admin/requests")
        self.assertIn("&lt;img", page.text)
        self.assertNotIn("<img src=x>", page.text)
        self.assertIn("/admin/plans?account=" + OTHER, page.text)
        fields = fixtures.hidden_fields(page)
        fields["reason"] = "No extension approved"
        preview = self.post("/admin/plans/preview", fields)
        self.assertEqual(preview.status_code, 200)
        self.assertFalse(any(name == "admin_close_editorlm_trial_request" for name, _, _ in self.calls))
        confirmation = {key: html.unescape(value) for key, value in fixtures.hidden_fields(preview).items()}
        self.assertEqual(self.post("/admin/plans/apply", confirmation).headers["location"], "/admin/requests")
        self.faults["admin_close_editorlm_trial_request"] = "trial_request_already_handled"
        self.assertEqual(self.post("/admin/plans/apply", confirmation).status_code, 409)

    def test_queue_rejects_partial_cursors_and_never_trusts_a_malformed_status(self):
        self.elevate()
        self.assertEqual(self.client.get("/admin/requests?after_id=" + USER).status_code, 403)
        self.assertFalse(any(name == "admin_get_editorlm_trial_requests" for name, _, _ in self.calls))
        self.request_row = {"id": USER, "status": "resolved", "created_at": "2026-10-02T10:00:00Z", "resolved_at": None}
        self.assertEqual(self.client.get("/account/access-request").status_code, 503)


if __name__ == "__main__":
    unittest.main()
