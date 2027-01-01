"""HTTP boundary tests; the separate live suite verifies real Auth and SQL."""
import copy
import html
import json
import re
import secrets
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch
from uuid import uuid4

import httpx
from fastapi.testclient import TestClient

from account_gateway import AccountGateway
from auth_provider import AuthSession
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserSessions
from email_signin import EmailSignIn
from test_account_gateway import SNAPSHOT, USAGE, billing_snapshot
from test_auth import MemoryStore
from test_browser import BrowserProvider, USER, OTHER
from web_app import create_app


def hidden_fields(response):
    return dict(re.findall(r'<input type="hidden" name="([^"]+)" value="([^"]*)"', response.text))


class AdminWebTests(unittest.TestCase):
    def setUp(self):
        self.origin = "https://app.editorlm.com"
        self.now = 100000.0
        self.provider = BrowserProvider()
        self.store = MemoryStore(lambda: self.now)
        self.sessions = BrowserSessions(self.store, self.provider, clock=lambda: self.now)
        with self.store.transaction() as tx:
            self.cookie = self.sessions.issue(tx, AuthSession("browser-access", "browser-refresh", 3600, USER), "en")
        self.csrf = self.sessions.read(self.cookie).csrf
        self.admin = False
        self.calls = []
        self.faults = {}
        self.snapshot = copy.deepcopy(SNAPSHOT)
        self.usage_rows = []
        self.target = {"id": OTHER, "email": "target@example.invalid", "status": "active", "skills_enabled": True,
                       "closure_requested": False, "auth_cleanup_pending": None,
                       "allowance_tokens": 2000000, "used_tokens": 100, "reserved_tokens": 50}
        self.closure_result = {"state": "closed_auth_cleanup_pending", "cancelled_tokens": 1999900}
        gateway = AccountGateway("https://kggaqypblwbpttlovtns.supabase.co/rest/v1", "sb_publishable_fixture",
                                 transport=httpx.MockTransport(self.rpc))
        self.gateway = gateway
        service = EmailSignIn(self.store, self.provider, secrets.token_bytes(32), clock=lambda: self.now)
        self.client = TestClient(create_app(service, self.origin, gateway, trials=getattr(self, "trials", None),
                                                website_options=getattr(self, "website_options", None)), base_url=self.origin, follow_redirects=False)
        self.client.__enter__()
        self.addCleanup(self.client.__exit__, None, None, None)
        self.client.cookies.set(SESSION_COOKIE, self.cookie)

    def rpc(self, request):
        name = request.url.path.rsplit("/", 1)[-1]
        args = json.loads(request.content)
        token = request.headers["authorization"]
        self.calls.append((name, args, token))
        if name in self.faults:
            return httpx.Response(400, json=self.faults[name] if isinstance(self.faults[name], dict) else {"message": self.faults[name]})
        if name == "get_editorlm_admin_context":
            return httpx.Response(200, json={"mfa_required": token != "Bearer mfa-access"}) if self.admin else httpx.Response(400, json={"message": "admin_required"})
        if name.startswith("admin_") and (not self.admin or token != "Bearer mfa-access"):
            return httpx.Response(400, json={"message": "admin_mfa_required"})
        result = {"get_editorlm_account_overview": self.snapshot, "get_current_editorlm_billing_v2": billing_snapshot(self.snapshot), "get_editorlm_credit_history": [], "get_editorlm_usage_history": self.usage_rows,
                  "admin_lookup_editorlm_account": self.target, "admin_adjust_editorlm_credit": 5,
                  "admin_set_editorlm_account_access": "applied", "admin_record_editorlm_auth_cleanup": "recorded",
                  "request_editorlm_account_closure": self.closure_result}[name]
        return httpx.Response(200, json=result)

    def post(self, path, data, **kwargs):
        return self.client.post(path, data=data, headers={"origin": self.origin}, **kwargs)

    def test_usage_page_separates_unknown_usage_from_no_charge_and_exact_cost(self):
        self.usage_rows = [{**USAGE, "actual_tokens": None, "usage_basis": "unknown", "charged_tokens": 0,
                            "cost_basis": "estimated", "provider_cost_microusd": "10000000", "pricing_version": "<fixture>"}]
        self.assertIn('href="/account/usage"', self.client.get("/account").text)
        response = self.client.get("/account/usage")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertIn("Provider usage not reported", response.text)
        self.assertIn("No charge", response.text)
        self.assertIn("Estimated provider cost", response.text)
        self.assertIn("USD 10</bdi>", response.text)
        self.assertIn("&lt;fixture&gt;", response.text)
        self.assertNotIn("0 tokens", response.text)
        self.assertNotIn("browser-access", response.text)
        self.usage_rows = [{**USAGE, "is_recovery": True, "charged_tokens": 0}]
        response = self.client.get("/account/usage")
        self.assertIn("Recovery — no charge", response.text)
        self.assertIn("100 tokens", response.text)
        self.assertIn("USD 0.000013", response.text)
        self.faults["get_editorlm_usage_history"] = "private-provider-detail"
        response = self.client.get("/account/usage")
        self.assertEqual(response.status_code, 503)
        self.assertNotIn("private-provider-detail", response.text)
        self.assertNotIn("No completed", response.text)

    def test_usage_page_rejects_unscoped_and_malformed_cursors_and_requires_browser(self):
        for query in ["?before_id=" + USER, "?before_at=bad&before_id=" + USER,
                      "?before_at=2026-09-05&before_id=" + USER, "?account_id=" + OTHER,
                      "?before_id=" + USER + "&before_id=" + OTHER]:
            self.assertEqual(self.client.get("/account/usage" + query).status_code, 400)
        self.assertFalse(any(name == "get_editorlm_usage_history" for name, _, _ in self.calls))
        self.client.cookies.clear()
        self.assertEqual(self.client.get("/account/usage").status_code, 401)

    def test_usage_pagination_uses_both_cursor_parts_and_hebrew_session_page_is_english_and_keeps_unknown_explicit(self):
        self.usage_rows = [{**USAGE, "request_id": f"77000000-0000-4000-8000-{number:012d}"} for number in range(25, 0, -1)]
        response = self.client.get("/account/usage")
        self.assertEqual(response.status_code, 200)
        older = html.unescape(re.search(r'href="(/account/usage\?[^"]+)"', response.text)[1])
        self.usage_rows = []
        self.assertEqual(self.client.get(older).status_code, 200)
        self.assertEqual(self.calls[-1][1], {"p_before_at": USAGE["completed_at"],
                                          "p_before_request_id": "77000000-0000-4000-8000-000000000001", "p_limit": 25})
        with self.store.transaction() as tx:
            cookie = self.sessions.issue(tx, AuthSession("browser-access", "browser-refresh", 3600, USER), "he")
        self.client.cookies.clear()
        self.client.cookies.set(SESSION_COOKIE, cookie)
        self.usage_rows = [{**USAGE, "actual_tokens": None, "usage_basis": "unknown", "cost_basis": "estimated", "charged_tokens": 0}]
        response = self.client.get("/account/usage")
        self.assertEqual(response.status_code, 200)
        self.assertIn('lang="en" dir="ltr"', response.text)
        self.assertIn("Provider usage not reported", response.text)
        self.assertIn("No charge", response.text)

    def elevate(self):
        self.admin = True
        self.assertEqual(self.post("/admin/mfa/enroll", {"csrf": self.csrf}).status_code, 303)
        fields = hidden_fields(self.client.get("/admin/mfa"))
        self.assertEqual(self.post("/admin/mfa/verify", {**fields, "code": "123456"}).status_code, 303)

    def action(self, **values):
        return {"csrf": self.csrf, "account_id": OTHER, "action_id": str(uuid4()), "action": "add_credit",
                "amount": "100", "reason": "Approved fixture grant", "confirmation": "", **values}

    def test_group_attack_alert_requires_admin_mfa_and_clears_when_window_ends(self):
        reads = []
        alert = {"failures": 300, "retry_after": 3600, "emergency": False}
        def read_alert():
            reads.append(True)
            return alert
        trials = type("Trials", (), {"group_code_alert": staticmethod(read_alert)})()
        flow = EmailSignIn(self.store, self.provider, secrets.token_bytes(32), clock=lambda: self.now)
        with TestClient(create_app(flow, self.origin, self.gateway, trials=trials),
                        base_url=self.origin, follow_redirects=False) as client:
            client.cookies.set(SESSION_COOKIE, self.cookie)
            self.assertEqual(client.get("/admin").status_code, 403)
            self.admin = True
            self.assertEqual(client.get("/admin").status_code, 303)
            self.assertEqual(reads, [])
            self.elevate()
            response = client.get("/admin")
            self.assertEqual(response.status_code, 200)
            self.assertIn("Group-code security alert", response.text)
            self.assertNotIn("Emergency blocking is active", response.text)
            alert["emergency"] = True
            self.assertIn("Emergency blocking is active", client.get("/admin").text)
            alert = None
            self.assertNotIn("Group-code security alert", client.get("/admin").text)

    def test_admin_mfa_gates_get_and_direct_post_before_any_target_access(self):
        for path in ("/admin", "/admin/mfa"):
            self.assertEqual(self.client.get(path).status_code, 403)
        self.assertEqual(self.post("/admin/action", self.action()).status_code, 403)
        self.admin = True
        self.assertEqual(self.client.get("/admin").headers["location"], "/admin/mfa")
        self.assertEqual(self.post("/admin/lookup", {"csrf": self.csrf, "query": OTHER}).headers["location"], "/admin/mfa")
        self.assertEqual(self.post("/admin/action", self.action()).headers["location"], "/admin/mfa")
        self.assertFalse(any(name.startswith("admin_") for name, _, _ in self.calls))

    def test_mfa_qr_secret_only_in_protected_no_store_page_and_role_revocation_applies(self):
        self.admin = True
        self.assertEqual(self.client.post("/admin/mfa/enroll", data={"csrf": self.csrf}).status_code, 403)
        self.assertEqual(self.post("/admin/mfa/enroll", {"csrf": "wrong"}).status_code, 403)
        self.assertEqual(self.provider.enrollments, 0)
        self.assertEqual(self.post("/admin/mfa/enroll", {"csrf": self.csrf}).status_code, 303)
        page = self.client.get("/admin/mfa")
        self.assertEqual(page.headers["cache-control"], "no-store")
        self.assertIn("data:image/svg+xml;base64,", page.text)
        self.assertNotIn("<svg>", page.text)
        self.assertNotIn("browser-access", page.text)
        fields = hidden_fields(page)
        self.assertIn("could not be verified", self.post("/admin/mfa/verify", {**fields, "code": "000000"}).text)
        self.assertEqual(self.post("/admin/mfa/verify", {**fields, "code": "123456"}).status_code, 303)
        self.assertNotIn("A" * 32, self.client.get("/admin").text)
        self.admin = False
        self.assertEqual(self.client.get("/admin").status_code, 403)
        self.assertEqual(self.post("/admin/action", self.action()).status_code, 403)
        self.assertFalse(any(name == "admin_adjust_editorlm_credit" for name, _, _ in self.calls))

    def test_admin_lookup_escapes_target_and_rechecks_sql_mfa(self):
        self.elevate()
        self.target["email"] = '<img src=x onerror="alert(1)">'
        page = self.post("/admin/lookup", {"csrf": self.csrf, "query": OTHER})
        self.assertEqual(page.status_code, 200)
        self.assertIn("&lt;img", page.text)
        self.assertNotIn('<img src=x', page.text)
        self.faults["admin_lookup_editorlm_account"] = "admin_mfa_required"
        self.assertEqual(self.post("/admin/lookup", {"csrf": self.csrf, "query": OTHER}).status_code, 403)

    def test_dispute_blocks_reactivation_with_review_message(self):
        self.elevate()
        self.target['status'] = 'suspended'
        self.faults['admin_set_editorlm_account_access'] = 'payment_dispute_review_required'
        response = self.post('/admin/action', self.action(action='reactivate', amount=''))
        self.assertEqual(response.status_code, 400)
        self.assertIn('payment dispute must be resolved', response.text)
        self.assertNotIn('Change applied.', response.text)
        self.assertEqual(sum(name == 'admin_set_editorlm_account_access' for name, _, _ in self.calls), 1)

    def test_admin_timeout_keeps_same_action_without_inventing_account_data(self):
        self.elevate()
        self.faults.update(admin_adjust_editorlm_credit="connection-secret", admin_lookup_editorlm_account="connection-secret")
        fields = self.action(reason='<script>private</script>')
        page = self.post("/admin/action", fields)
        self.assertEqual(page.status_code, 503)
        self.assertEqual(hidden_fields(page)["action_id"], fields["action_id"])
        self.assertNotIn("connection-secret", page.text)
        self.assertNotIn("Available tokens", page.text)
        self.assertNotIn('<script>private', page.text)
        self.assertIn("&lt;script&gt;private", page.text)
        self.faults.clear()
        self.assertEqual(self.post("/admin/action", fields).status_code, 200)
        ids = [args["p_action_id"] for name, args, _ in self.calls if name == "admin_adjust_editorlm_credit"]
        self.assertEqual(ids, [fields["action_id"], fields["action_id"]])

    def test_admin_bad_amounts_and_cross_origin_never_mutate(self):
        self.elevate()
        for amount in ("0", "", "-1", "1.5", "9223372036854775808"):
            with self.subTest(amount=amount):
                self.assertEqual(self.post("/admin/action", self.action(amount=amount)).status_code, 400)
        self.assertEqual(self.post("/admin/action", self.action(csrf="wrong")).status_code, 403)
        self.assertEqual(self.client.post("/admin/action", data=self.action(), headers={"origin": "https://evil.invalid"}).status_code, 403)
        self.assertFalse(any(name == "admin_adjust_editorlm_credit" for name, _, _ in self.calls))

    def test_legacy_gift_form_routes_admin_to_expiring_grants(self):
        self.elevate()
        page = self.post("/admin/lookup", {"csrf": self.csrf, "query": OTHER})
        self.assertIn('value="" selected', page.text)
        self.assertNotIn('value="add_credit"', page.text)
        self.assertIn('/admin/plans?account=' + OTHER, page.text)
        self.faults["admin_adjust_editorlm_credit"] = "expiring_grant_required"
        rejected = self.post("/admin/action", self.action())
        self.assertEqual(rejected.status_code, 400)
        self.assertIn("New token gifts require an expiry", rejected.text)
        self.assertNotIn("Change applied", rejected.text)

    def test_cleanup_requires_typed_target_and_preserves_confirmation_after_outage(self):
        self.elevate()
        self.target.update(status="deleted", closure_requested=True, auth_cleanup_pending=True)
        fields = self.action(action="record_auth_cleanup", amount="", confirmation="wrong")
        self.assertEqual(self.post("/admin/action", fields).status_code, 400)
        self.assertFalse(any(name == "admin_record_editorlm_auth_cleanup" for name, _, _ in self.calls))
        fields["confirmation"] = OTHER
        self.faults.update(admin_record_editorlm_auth_cleanup="connection-secret", admin_lookup_editorlm_account="connection-secret")
        failed = self.post("/admin/action", fields)
        self.assertEqual(failed.status_code, 503)
        self.assertIn(f'name="confirmation" required autocomplete="off" value="{OTHER}"', failed.text)
        self.assertNotIn('value="add_credit"', failed.text)
        self.faults.clear()
        self.assertEqual(self.post("/admin/action", fields).status_code, 200)

    def test_closure_needs_explicit_consent_origin_and_csrf(self):
        page = self.client.get("/account/close")
        self.assertIn('type="checkbox" name="confirm" value="yes" required', page.text)
        self.assertIn("1,999,900", page.text)
        fields = hidden_fields(page)
        for payload in (fields, {**fields, "confirm": "no"}, {**fields, "confirm": "yes", "csrf": "wrong"}):
            self.assertEqual(self.post("/account/close", payload).status_code, 403)
        self.assertEqual(self.client.post("/account/close", data={**fields, "confirm": "yes"}).status_code, 403)
        self.assertFalse(any(name == "request_editorlm_account_closure" for name, _, _ in self.calls))
        closed = self.post("/account/close", {**fields, "confirm": "yes"})
        self.assertIn("operator still needs to remove the sign-in identity", closed.text)
        self.assertIn("Your local files are unchanged", closed.text)

    def test_closure_balance_change_requires_review_and_uncertainty_preserves_approved_action(self):
        fields = {**hidden_fields(self.client.get("/account/close")), "confirm": "yes"}
        self.faults["request_editorlm_account_closure"] = "closure_balance_changed"
        changed = self.post("/account/close", fields)
        self.assertEqual(changed.status_code, 409)
        self.assertIn("Review closure", changed.text)
        self.assertNotIn('name="action_id"', changed.text)
        self.faults["request_editorlm_account_closure"] = "connection-secret"
        failed = self.post("/account/close", fields)
        self.assertEqual(failed.status_code, 503)
        self.assertEqual(hidden_fields(failed), fields)
        self.assertNotIn("Keep account", failed.text)
        self.assertNotIn("connection-secret", failed.text)
        self.faults.clear()
        self.closure_result = {"state": "account_closure_pending_requests"}
        pending = self.post("/account/close", fields)
        self.assertEqual(hidden_fields(pending), fields)
        self.assertIn("New service work is blocked", pending.text)
        self.assertNotIn("Keep account", pending.text)

    def test_recorded_closure_resumes_original_action_and_closed_page_never_reposts(self):
        closure = {"action_id": str(uuid4()), "confirmed_balance": 1999900, "cancelled_tokens": None,
                   "closed": False, "auth_cleanup_pending": True}
        self.snapshot.update(status="closing", closure=closure)
        page = self.client.get("/account/close")
        self.assertEqual(hidden_fields(page)["action_id"], closure["action_id"])
        self.assertNotIn('type="checkbox"', page.text)
        self.snapshot.update(status="deleted", allowance_tokens=100, reserved_tokens=0, available_tokens=0)
        closure.update(closed=True, cancelled_tokens=1999900)
        page = self.client.get("/account/close")
        self.assertIn("Account closed", page.text)
        self.assertNotIn('name="action_id"', page.text)
        self.assertFalse(any(name == "request_editorlm_account_closure" for name, _, _ in self.calls))


class PlanAdminTests(unittest.TestCase):
    post = AdminWebTests.post
    elevate = AdminWebTests.elevate

    def setUp(self):
        self.catalog = {"tracks": [{"id": USER, "name": "General", "is_public": True, "active": True, "revision": 1}],
                        "plans": [{"id": OTHER, "track_id": USER, "name": "Trial <unsafe>", "kind": "trial", "tokens": 500000,
                                   "duration_unit": "month", "duration_count": 1, "capability_ids": ["medical.il-disability"],
                                   "is_public": True, "active": True, "revision": 1}],
                        "capability_ids": ["medical.il-disability"], "account": None, "history": [],
                        "default_trial_plan_id": OTHER, "legacy_fallback_enabled": True}
        self.operation_state = "not_confirmed"
        self.offers = []
        self.rates = [{"kind": "embedding", "resource": "text-embedding-3-large", "revision": 2,
                       "credits": "30", "enabled": True, "per": "million_tokens"}]
        AdminWebTests.setUp(self)

    def rpc(self, request):
        name = request.url.path.rsplit("/", 1)[-1]
        if name not in {"admin_get_editorlm_plans", "admin_put_editorlm_track", "admin_put_editorlm_plan", "admin_get_editorlm_plan_operation", "admin_grant_editorlm_tokens",
                        "admin_get_editorlm_trial_offers", "admin_create_editorlm_trial_group", "admin_create_editorlm_trial_invitation", "admin_revoke_editorlm_trial_offer",
                        "admin_get_editorlm_credit_rates", "admin_put_editorlm_credit_rate", "admin_get_editorlm_credit_rate_operation"}:
            return AdminWebTests.rpc(self, request)
        args, token = json.loads(request.content), request.headers["authorization"]
        self.calls.append((name, args, token))
        if not self.admin or token != "Bearer mfa-access":
            return httpx.Response(400, json={"message": "admin_mfa_required"})
        if name in self.faults:
            return httpx.Response(400, json=self.faults[name] if isinstance(self.faults[name], dict) else {"message": self.faults[name]})
        if name == "admin_get_editorlm_plans":
            return httpx.Response(200, json=self.catalog)
        if name == "admin_get_editorlm_credit_rates":
            offset, limit = args["p_offset"], args["p_limit"]
            return httpx.Response(200, json={"rows": self.rates[offset:offset + limit], "offset": offset, "limit": limit, "total": len(self.rates)})
        if name == "admin_get_editorlm_credit_rate_operation":
            return httpx.Response(200, json={"state": self.operation_state, "result":
                {key: args["p_" + key] for key in ("kind", "resource", "credits", "enabled")}
                | {"revision": args["p_expected_revision"] + 1, "per": {"embedding": "million_tokens", "machine": "hour", "ocr": "thousand_pages"}[args["p_kind"]]}})
        if name == "admin_put_editorlm_credit_rate":
            return httpx.Response(200, json={key: args["p_" + key] for key in ("kind", "resource", "credits", "enabled")}
                                  | {"revision": args["p_expected_revision"] + 1,
                                     "per": {"embedding": "million_tokens", "machine": "hour", "ocr": "thousand_pages"}[args["p_kind"]]})
        if name == "admin_get_editorlm_trial_offers":
            return httpx.Response(200, json=self.offers)
        if name in {"admin_create_editorlm_trial_group", "admin_create_editorlm_trial_invitation"}:
            group = name.endswith("group")
            return httpx.Response(200, json={"group_id" if group else "invitation_id": args["p_action_id"],
                "plan_id": args["p_plan_id"], "expires_at": args["p_expires_at"],
                **({"max_redemptions": args["p_max_redemptions"]} if group else {})})
        if name == "admin_revoke_editorlm_trial_offer":
            return httpx.Response(200, json={"offer_id": args["p_id"], "revoked": True, "revision": args["p_expected_revision"] + 1})
        if name == "admin_get_editorlm_plan_operation":
            return httpx.Response(200, json={"state": self.operation_state})
        if name == "admin_grant_editorlm_tokens":
            return httpx.Response(200, json={"allocation_id": args["p_action_id"], "tokens": args["p_tokens"], "expires_at": args["p_expires_at"]})
        return httpx.Response(200, json={"id": args["p_id"], "revision": 1})

    def draft_track(self, **overrides):
        return {"csrf": self.csrf, "action": "track", "action_id": str(uuid4()), "reason": "Requested track",
                "id": str(uuid4()), "name": "General <safe>", "public": "true", "active": "true", "expected_revision": "0", **overrides}

    def draft_rate(self, **overrides):
        return {"csrf": self.csrf, "action": "credit_rate", "action_id": str(uuid4()), "reason": "Review new usage price",
                "kind": "embedding", "resource": "text-embedding-3-large", "credits": "31.000001",
                "enabled": "true", "expected_revision": "2", **overrides}

    def test_ocr_rate_uses_thousand_page_units_through_catalog_preview_and_confirmation(self):
        self.admin = True
        self.elevate()
        self.rates = [{"kind": "ocr", "resource": "azure-read", "revision": 1,
                       "credits": "300.000001", "enabled": True, "per": "thousand_pages"}]
        catalog = self.client.get('/admin/credit-rates')
        self.assertEqual(catalog.status_code, 200)
        self.assertIn('Per thousand pages', catalog.text)
        self.assertIn('OCR: credits per thousand pages', catalog.text)
        preview = self.post('/admin/plans/preview', self.draft_rate(kind='ocr', resource='azure-read',
                            credits='300.000001', expected_revision='1'))
        self.assertEqual(preview.status_code, 200)
        self.assertIn('Per thousand pages', preview.text)
        self.assertFalse(any(name == 'admin_put_editorlm_credit_rate' for name, _, _ in self.calls))
        applied = self.post('/admin/plans/apply', self.confirmed(preview))
        self.assertEqual(applied.status_code, 303)
        sent = next(args for name, args, _ in self.calls if name == 'admin_put_editorlm_credit_rate')
        self.assertEqual((sent['p_kind'], sent['p_resource'], sent['p_credits'], sent['p_expected_revision']),
                         ('ocr', 'azure-read', '300.000001', 1))

    def test_ocr_rate_cannot_be_displayed_with_machine_or_token_units(self):
        from account_gateway import AccountFault
        for unit in ('hour', 'million_tokens', 'pages', None):
            with self.subTest(unit=unit), self.assertRaises(AccountFault):
                AccountGateway._credit_rate({'kind': 'ocr', 'resource': 'azure-read', 'revision': 1,
                                             'credits': '300', 'enabled': True, 'per': unit})

    def test_credit_price_requires_mfa_origin_csrf_and_preserves_exact_confirmation(self):
        self.assertEqual(self.client.get("/admin/credit-rates").status_code, 403)
        self.admin = True
        self.assertEqual(self.client.get("/admin/credit-rates").headers["location"], "/admin/mfa")
        self.elevate()
        self.assertIn('/admin/credit-rates', self.client.get('/admin/plans').text)
        catalog = self.client.get('/admin/credit-rates')
        self.assertEqual(catalog.status_code, 200)
        self.assertIn('text-embedding-3-large', catalog.text)
        self.assertIn('Per million tokens', catalog.text)
        self.assertNotIn('value="400"', catalog.text)
        self.assertEqual(self.client.post('/admin/plans/preview', data=self.draft_rate()).status_code, 403)
        self.assertEqual(self.post('/admin/plans/preview', self.draft_rate(csrf='bad')).status_code, 403)
        preview = self.post('/admin/plans/preview', self.draft_rate())
        self.assertEqual(preview.status_code, 200)
        self.assertIn('31.000001', preview.text)
        self.assertIn('Per million tokens', preview.text)
        self.assertFalse(any(name == 'admin_put_editorlm_credit_rate' for name, _, _ in self.calls))
        fields = self.confirmed(preview)
        self.assertEqual(json.loads(fields['payload'])['credits'], '31.000001')
        self.assertEqual(self.post('/admin/plans/apply', {**fields, 'confirmed': 'no'}).status_code, 403)
        response = self.post('/admin/plans/apply', fields)
        self.assertEqual(response.status_code, 303)
        self.assertEqual(response.headers['location'], '/admin/credit-rates')
        sent = next(args for name, args, _ in self.calls if name == 'admin_put_editorlm_credit_rate')
        self.assertEqual(sent['p_credits'], '31.000001')
        self.assertEqual(sent['p_expected_revision'], 2)

    def test_credit_price_uncertainty_keeps_receipt_and_stale_price_requires_review(self):
        self.elevate()
        fields = self.confirmed(self.post('/admin/plans/preview', self.draft_rate()))
        self.faults['admin_put_editorlm_credit_rate'] = 'unknown-private-failure'
        response = self.post('/admin/plans/apply', fields)
        self.assertEqual(response.status_code, 503)
        self.assertEqual(self.confirmed(response)['action_id'], fields['action_id'])
        self.assertNotIn('unknown-private-failure', response.text)
        self.operation_state = 'committed'
        response = self.post('/admin/plans/apply', fields)
        self.assertEqual(response.headers['location'], '/admin/credit-rates')
        self.faults['admin_put_editorlm_credit_rate'] = 'credit_rate_revision_conflict'
        response = self.post('/admin/plans/apply', fields)
        self.assertEqual(response.status_code, 409)
        self.assertIn('/admin/credit-rates', response.text)

    def test_credit_price_rejects_precision_and_forged_unit_before_writing(self):
        self.elevate()
        for changes in [{'credits': '1e3'}, {'credits': '0.0000001'}, {'credits': '0'}, {'resource': '<script>'},
                        {'kind': 'embedding_usage'}, {'enabled': 'maybe'}, {'expected_revision': '2147483647'}]:
            response = self.post('/admin/plans/preview', self.draft_rate(**changes))
            self.assertGreaterEqual(response.status_code, 400)
        self.assertEqual(self.post('/admin/plans/preview', self.draft_rate(per='hour')).status_code, 403)
        for query in ['?offset=-1', '?offset=1000001', '?offset=0&offset=1', '?price=30']:
            self.assertEqual(self.client.get('/admin/credit-rates' + query).status_code, 403)
        self.assertFalse(any(name == 'admin_put_editorlm_credit_rate' for name, _, _ in self.calls))

    @staticmethod
    def confirmed(response):
        return {key: html.unescape(value) for key, value in hidden_fields(response).items()}

    def test_plan_pages_and_direct_actions_require_admin_mfa_and_exact_origin_csrf(self):
        self.assertEqual(self.client.get("/admin/plans").status_code, 403)
        self.admin = True
        self.assertEqual(self.client.get("/admin/plans").headers["location"], "/admin/mfa")
        self.assertEqual(self.post("/admin/plans/preview", self.draft_track()).headers["location"], "/admin/mfa")
        self.elevate()
        self.assertEqual(self.client.post("/admin/plans/preview", data=self.draft_track()).status_code, 403)
        self.assertEqual(self.post("/admin/plans/preview", self.draft_track(csrf="wrong")).status_code, 403)
        self.assertFalse(any(name == "admin_put_editorlm_track" for name, _, _ in self.calls))

    def test_catalog_and_confirmation_escape_names_and_preview_does_not_mutate(self):
        self.elevate()
        response = self.client.get("/admin/plans?plan=" + OTHER)
        self.assertEqual(response.status_code, 200)
        self.assertIn("Trial &lt;unsafe&gt;", response.text)
        self.assertIn('type="checkbox" name="capability_ids"', response.text)
        self.assertNotIn("editorlm.core", response.text)
        preview = self.post("/admin/plans/preview", self.draft_track())
        self.assertEqual(preview.status_code, 200)
        self.assertIn("General &lt;safe&gt;", preview.text)
        self.assertFalse(any(name == "admin_put_editorlm_track" for name, _, _ in self.calls))
        confirmed = self.confirmed(preview)
        self.assertEqual(self.post("/admin/plans/apply", confirmed).status_code, 303)
        call = next(args for name, args, _ in self.calls if name == "admin_put_editorlm_track")
        self.assertEqual(call["p_name"], "General <safe>")
        self.assertEqual(call["p_action_id"], confirmed["action_id"])

    def test_assignment_review_shows_current_and_proposed_terms_and_rejects_stale_selection(self):
        self.elevate()
        self.catalog["account"] = {"id": USER, "status": "active",
            "assignment": {"name": "Prior <plan>", "ends_at": "2026-10-02T15:00:00+03:00"},
            "credit": {"available_tokens": 0, "reserved_tokens": 0, "used_tokens": 0, "allocations": []}}
        draft = {"csrf": self.csrf, "action": "assign", "action_id": str(uuid4()), "reason": "Review access",
                 "account_id": USER, "plan_id": OTHER, "expected_revision": "1"}
        preview = self.post("/admin/plans/preview", draft)
        self.assertEqual(preview.status_code, 200)
        for phrase in ("Prior &lt;plan&gt;", "Trial &lt;unsafe&gt;", "medical.il-disability", "2026-10-02T12:00:00Z", "does not grant tokens"):
            self.assertIn(phrase, preview.text)
        self.assertEqual(json.loads(self.confirmed(preview)["payload"]),
                         {"account_id": USER, "plan_id": OTHER, "expected_revision": 1})
        self.catalog["plans"][0]["revision"] = 2
        stale = self.post("/admin/plans/preview", draft)
        self.assertEqual(stale.status_code, 409)
        self.assertNotIn("Confirm this change", stale.text)
        self.assertFalse(any(name == "admin_assign_editorlm_plan" for name, _, _ in self.calls))

    def test_duplicate_security_fields_and_invalid_boolean_are_rejected_before_mutation(self):
        from urllib.parse import urlencode
        self.elevate()
        encoded = urlencode(self.draft_track()) + "&action=track"
        response = self.client.post("/admin/plans/preview", content=encoded,
                                    headers={"origin": self.origin, "content-type": "application/x-www-form-urlencoded"})
        self.assertEqual(response.status_code, 403)
        self.assertEqual(self.post("/admin/plans/preview", self.draft_track(public="maybe")).status_code, 403)
        preview = self.post("/admin/plans/preview", self.draft_track())
        fields = self.confirmed(preview)
        fields["confirmed"] = "no"
        self.assertEqual(self.post("/admin/plans/apply", fields).status_code, 403)
        self.assertFalse(any(name == "admin_put_editorlm_track" for name, _, _ in self.calls))

    def test_free_token_gift_requires_explicit_expiry_and_keeps_one_operation(self):
        self.elevate()
        self.catalog["account"] = {"id": OTHER, "status": "active", "assignment": None, "gifts": [],
                                   "credit": {"available_tokens": 12345, "reserved_tokens": 100, "used_tokens": 5,
                                              "allocations": [{"id": USER, "kind": "manual", "tokens": 12450,
                                                               "available_tokens": 12345, "reserved_tokens": 100, "used_tokens": 5,
                                                               "expires_at": "2027-01-01T12:00:00Z"}]}}
        response = self.client.get("/admin/plans?account=" + OTHER)
        self.assertIn("Token gift with expiry", response.text)
        self.assertIn("12,345", response.text)
        self.assertIn("2027-01-01T12:00:00Z", response.text)
        fields = {"csrf": self.csrf, "action": "tokens", "action_id": str(uuid4()), "reason": "Extension gift",
                  "account_id": OTHER, "tokens": "12345", "expires_at": "2027-01-01T12:00:00Z"}
        preview = self.post("/admin/plans/preview", fields)
        self.assertEqual(preview.status_code, 200)
        self.assertIn("2027-01-01T12:00:00Z", preview.text)
        self.assertFalse(any(name == "admin_grant_editorlm_tokens" for name, _, _ in self.calls))
        confirmed = self.confirmed(preview)
        self.assertEqual(self.post("/admin/plans/apply", confirmed).status_code, 303)
        args = next(args for name, args, _ in self.calls if name == "admin_grant_editorlm_tokens")
        self.assertEqual(args["p_tokens"], 12345)
        self.assertEqual(args["p_expires_at"], fields["expires_at"])
        self.assertEqual(args["p_action_id"], fields["action_id"])
        del fields["expires_at"]
        self.assertEqual(self.post("/admin/plans/preview", fields).status_code, 403)

    def test_date_fields_use_utc_pickers_and_accept_picker_values(self):
        self.elevate()
        self.assertIn('name="expires_at" type="datetime-local"', self.client.get("/admin/offers").text)
        self.catalog["account"] = {"id": OTHER, "status": "active", "gifts": [],
                                   "assignment": {"id": USER, "plan_id": OTHER, "name": "Trial", "kind": "trial", "revoked": False,
                                                  "ends_at": "2026-11-03T10:15:42Z"},
                                   "credit": {"available_tokens": 0, "reserved_tokens": 0, "used_tokens": 0, "allocations": []}}
        response = self.client.get("/admin/plans?account=" + OTHER)
        self.assertNotRegex(response.text, r'name="(expires_at|new_end|ends_at)" type="text"')
        self.assertIn('name="expires_at" type="datetime-local"', response.text)
        self.assertIn('name="new_end" type="datetime-local" value="2026-11-03T10:15"', response.text)
        fields = {"csrf": self.csrf, "action": "tokens", "action_id": str(uuid4()), "reason": "Picker gift",
                  "account_id": OTHER, "tokens": "10", "expires_at": "2027-01-01T12:30"}
        preview = self.post("/admin/plans/preview", fields)
        self.assertEqual(preview.status_code, 200)
        self.assertEqual(json.loads(self.confirmed(preview)["payload"])["expires_at"], "2027-01-01T12:30:00Z")
        group = {"csrf": self.csrf, "action": "group", "action_id": str(uuid4()), "reason": "Picker group",
                 "name": "Group", "plan_id": OTHER, "expires_at": "2027-01-01T12:30:15", "max_redemptions": "5"}
        self.assertEqual(json.loads(self.confirmed(self.post("/admin/plans/preview", group))["payload"])["expires_at"], "2027-01-01T12:30:15Z")
        self.assertEqual(self.post("/admin/plans/preview", {**fields, "expires_at": "2027-01-01 12:30"}).status_code, 403)

    def test_unknown_result_queries_original_receipt_and_preserves_the_action_id(self):
        self.elevate()
        fields = self.confirmed(self.post("/admin/plans/preview", self.draft_track()))
        self.faults["admin_put_editorlm_track"] = "private-service-error"
        failed = self.post("/admin/plans/apply", fields)
        self.assertEqual(failed.status_code, 503)
        self.assertEqual(self.confirmed(failed)["action_id"], fields["action_id"])
        self.assertNotIn("private-service-error", failed.text)
        self.assertTrue(any(name == "admin_get_editorlm_plan_operation" and args["p_action_id"] == fields["action_id"] for name, args, _ in self.calls))
        self.operation_state = "committed"
        self.assertEqual(self.post("/admin/plans/apply", fields).status_code, 303)
        self.faults["admin_put_editorlm_track"] = "plan_revision_conflict"
        self.assertEqual(self.post("/admin/plans/apply", fields).status_code, 409)

    def test_hebrew_session_plan_management_and_confirmation_are_english(self):
        self.elevate()
        with self.store.transaction() as tx:
            cookie = self.sessions.issue(tx, AuthSession("mfa-access", "browser-refresh", 3600, USER), "he")
        self.client.cookies.clear()
        self.client.cookies.set(SESSION_COOKIE, cookie)
        self.csrf = self.sessions.read(cookie).csrf
        view = self.client.get("/admin/plans")
        self.assertEqual(view.status_code, 200)
        self.assertIn('lang="en" dir="ltr"', view.text)
        self.assertIn("Professional packages", view.text)
        preview = self.post("/admin/plans/preview", self.draft_track())
        self.assertIn("Reason", preview.text)
        self.assertIn("Confirm this change", preview.text)

    def test_group_code_is_random_shown_after_commit_and_sent_to_sql_only_as_hash(self):
        from trial_identity import group_code_hash
        self.assertEqual(self.client.get("/admin/offers").status_code, 403)
        self.elevate()
        page = self.client.get("/admin/offers")
        self.assertEqual(page.status_code, 200)
        self.assertIn("Create group code", page.text)
        self.assertIn("Trial &lt;unsafe&gt;", page.text)
        draft = {"csrf": self.csrf, "action": "group", "action_id": str(uuid4()), "reason": "Invite researchers",
                 "name": "Group <unsafe>", "plan_id": OTHER, "expires_at": "2027-01-01T12:00:00Z", "max_redemptions": "10"}
        self.assertEqual(self.post("/admin/plans/preview", {**draft, "code": "a" * 43}).status_code, 403)
        preview = self.post("/admin/plans/preview", draft)
        self.assertEqual(preview.status_code, 200)
        fields = self.confirmed(preview)
        payload = json.loads(fields["payload"])
        self.assertRegex(payload["code"], r"^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$")
        self.assertFalse(any(name == "admin_create_editorlm_trial_group" for name, _, _ in self.calls))
        created = self.post("/admin/plans/apply", fields)
        self.assertEqual(created.status_code, 200)
        self.assertIn(payload["code"], created.text)
        self.assertIn("group=" + payload["code"], created.text)
        self.assertIn("Group &lt;unsafe&gt;", created.text)
        args = next(args for name, args, _ in self.calls if name == "admin_create_editorlm_trial_group")
        self.assertNotIn(payload["code"], json.dumps(args))
        self.assertEqual(args["p_code_hash"], group_code_hash(payload["code"]))
        self.assertEqual(args["p_action_id"], fields["action_id"])
        self.assertEqual(args["p_max_redemptions"], 10)

    def test_offer_list_requires_mfa_and_rejects_duplicate_or_partial_cursors(self):
        self.admin = True
        self.assertEqual(self.client.get("/admin/offers").headers["location"], "/admin/mfa")
        self.elevate()
        self.assertEqual(self.client.get("/admin/offers?before_id=" + USER + "&before_id=" + OTHER).status_code, 403)
        for query in ["?before_id=" + USER, "?before_at=bad&before_id=" + USER,
                      "?before_at=2026-10-01T12:00:00Z&before_id=bad"]:
            self.assertEqual(self.client.get("/admin/offers" + query).status_code, 403)
        self.assertFalse(any(name == "admin_get_editorlm_trial_offers" for name, _, _ in self.calls))

    def test_group_code_collision_generates_new_review_without_ambiguous_retry(self):
        self.elevate()
        draft = {"csrf": self.csrf, "action": "group", "action_id": str(uuid4()), "reason": "Requested group",
                 "name": "Group", "plan_id": OTHER, "expires_at": "2027-01-01T12:00:00Z", "max_redemptions": "5"}
        fields = self.confirmed(self.post("/admin/plans/preview", draft))
        old = json.loads(fields["payload"])["code"]
        self.faults["admin_create_editorlm_trial_group"] = {"code": "23505",
            "message": 'duplicate key value violates unique constraint "editorlm_trial_groups_code_hash_key"'}
        failed = self.post("/admin/plans/apply", fields)
        self.assertEqual(failed.status_code, 409)
        replacement = self.confirmed(failed)
        self.assertNotEqual(json.loads(replacement["payload"])["code"], old)
        self.assertNotEqual(replacement["action_id"], fields["action_id"])
        del self.faults["admin_create_editorlm_trial_group"]
        self.assertEqual(self.post("/admin/plans/apply", replacement).status_code, 200)

    def test_uncertain_group_creation_retains_code_and_action_for_safe_retry(self):
        self.elevate()
        draft = {"csrf": self.csrf, "action": "group", "action_id": str(uuid4()), "reason": "Requested group",
                 "name": "Group", "plan_id": OTHER, "expires_at": "2027-01-01T12:00:00Z", "max_redemptions": "5"}
        fields = self.confirmed(self.post("/admin/plans/preview", draft))
        self.faults["admin_create_editorlm_trial_group"] = "unknown-private-error"
        failed = self.post("/admin/plans/apply", fields)
        self.assertEqual(failed.status_code, 503)
        self.assertNotIn("unknown-private-error", failed.text)
        self.assertEqual(self.confirmed(failed), fields)
        del self.faults["admin_create_editorlm_trial_group"]
        self.assertEqual(self.post("/admin/plans/apply", self.confirmed(failed)).status_code, 200)
        attempts = [args for name, args, _ in self.calls if name == "admin_create_editorlm_trial_group"]
        self.assertEqual(attempts[0], attempts[1])

    def test_personal_invitation_normalizes_email_and_revoke_keeps_revision(self):
        self.elevate()
        draft = {"csrf": self.csrf, "action": "invitation", "action_id": str(uuid4()), "reason": "Requested invitation",
                 "email": "Person+Trial@Example.invalid", "plan_id": OTHER, "expires_at": "2027-01-01T12:00:00Z"}
        fields = self.confirmed(self.post("/admin/plans/preview", draft))
        created = self.post("/admin/plans/apply", fields)
        self.assertEqual(created.status_code, 200)
        self.assertIn("No email was sent", created.text)
        args = next(args for name, args, _ in self.calls if name == "admin_create_editorlm_trial_invitation")
        self.assertEqual(args["p_email"], "person+trial@example.invalid")
        self.offers = [{"kind": "invitation", "id": USER, "created_at": "2026-10-01T12:00:00Z", "name": "person+trial@example.invalid",
                        "plan_id": OTHER, "plan_name": "Trial", "expires_at": "2027-01-01T12:00:00Z", "revision": 2,
                        "revoked": False, "redemptions": 0, "max_redemptions": 1}]
        expiry = datetime.fromisoformat(draft["expires_at"].replace("Z", "+00:00"))
        for seconds, status, can_revoke in ((-1, "Active", True), (0, "Expired", False), (1, "Expired", False)):
            with self.subTest(seconds_from_expiry=seconds):
                with patch("offer_admin_routes.datetime", wraps=datetime) as clock:
                    clock.now.return_value = expiry + timedelta(seconds=seconds)
                    page = self.client.get("/admin/offers")
                clock.now.assert_called_once_with(timezone.utc)
                self.assertEqual(page.status_code, 200)
                self.assertIn(f">{status}</span>", page.text)
                self.assertEqual("Revoke future use" in page.text, can_revoke)
        revoke = {"csrf": self.csrf, "action": "revoke_offer", "action_id": str(uuid4()), "reason": "Owner request",
                  "kind": "invitation", "id": USER, "expected_revision": "2"}
        confirmed = self.confirmed(self.post("/admin/plans/preview", revoke))
        response = self.post("/admin/plans/apply", confirmed)
        self.assertEqual(response.headers["location"], "/admin/offers")
        args = next(args for name, args, _ in self.calls if name == "admin_revoke_editorlm_trial_offer")
        self.assertEqual(args["p_expected_revision"], 2)


if __name__ == "__main__":
    unittest.main()
