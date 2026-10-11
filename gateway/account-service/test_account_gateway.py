import json
import re
import secrets
import unittest

import httpx
from fastapi.testclient import TestClient

from account_gateway import AccountFault, AccountGateway
from auth_provider import AuthFault, AuthSession
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserSessions
from email_signin import EmailSignIn
from test_auth import MemoryStore
from test_browser import BrowserProvider, USER
from web_app import create_app

SNAPSHOT = {"status": "active", "allowance_tokens": 2000000, "used_tokens": 100, "reserved_tokens": 50,
            "available_tokens": 1999850, "credit_request_pending": False, "provider_paused": False,
            "as_of": "2026-09-05T10:00:00+00:00", "admin_available": False, "closure": None}
USAGE = {"request_id": USER, "completed_at": SNAPSHOT["as_of"], "actual_tokens": 100, "usage_basis": "measured",
         "charged_tokens": 100, "is_recovery": False, "model": "text-embedding-3-large", "pricing_version": "fixture-v1",
         "input_microusd_per_million_tokens": 130000, "provider_cost_microusd": "13.0000000000000000", "cost_basis": "measured"}

def billing_snapshot(overview):
    return {"overview": overview, "plan_active": True, "next_change_at": None,
            "plan": {"assignment": None, "service_allowed": True, "legacy_fallback": True, "as_of": overview["as_of"]}}


class AccountTests(unittest.TestCase):
    def test_credit_rate_wire_values_are_exact_and_unknown_shapes_are_rejected(self):
        row = {"kind": "machine", "resource": "standard", "revision": 1, "credits": "9223372036854.775807", "enabled": True, "per": "hour"}
        payload = {key: row[key] for key in ("kind", "resource", "credits", "enabled")} | {"expected_revision": 0}
        calls = []
        gateway = self.gateway(lambda request: calls.append(request) or httpx.Response(200, json=row))
        self.assertEqual(gateway.admin_plan_action('fixture-access', 'credit_rate', payload, USER, 'Price review'), row)
        self.assertEqual(json.loads(calls[0].content)['p_credits'], row['credits'])
        for changes in [{'credits': 30.1}, {'credits': '9223372036854.775808'}, {'credits': 'NaN'}, {'credits': '-1'},
                        {'credits': '0'}, {'credits': '0.0000001'}, {'enabled': 1}, {'expected_revision': True}]:
            with self.assertRaises(AccountFault):
                gateway.admin_plan_action('fixture-access', 'credit_rate', payload | changes, USER, 'Price review')
        self.assertEqual(len(calls), 1)
        for changes in [{'credits': '40'}, {'enabled': False}, {'revision': 2}, {'per': 'million_tokens'}, {'resource': 'other'}]:
            bad = self.gateway(lambda request, result=row | changes: httpx.Response(200, json=result))
            with self.assertRaisesRegex(AccountFault, 'account_response_invalid'):
                bad.admin_plan_action('fixture-access', 'credit_rate', payload, USER, 'Price review')

    def test_credit_rate_pages_validate_precision_order_and_pagination(self):
        row = {"kind": "machine", "resource": "standard", "revision": 1, "credits": "40", "enabled": True, "per": "hour"}
        good = {'rows': [row], 'total': 1, 'offset': 0, 'limit': 50}
        self.assertEqual(self.gateway(lambda request: httpx.Response(200, json=good)).admin_credit_rates('fixture-access'), good)
        for invalid in [good | {'rows': [row | {'credits': 40}]}, good | {'total': 0}, good | {'offset': True},
                        good | {'rows': [row | {'per': 'million_tokens'}]}, good | {'rows': []},
                        good | {'rows': [row, row], 'total': 2}]:
            with self.assertRaisesRegex(AccountFault, 'account_response_invalid'):
                self.gateway(lambda request, result=invalid: httpx.Response(200, json=result)).admin_credit_rates('fixture-access')

    def test_credit_price_recovery_binds_the_proposal_and_validates_the_committed_result(self):
        payload = {"kind": "machine", "resource": "standard", "credits": "40", "enabled": True, "expected_revision": 3}
        result = {key: payload[key] for key in ('kind', 'resource', 'credits', 'enabled')} | {'revision': 4, 'per': 'hour'}
        calls = []
        gateway = self.gateway(lambda request: calls.append(request) or httpx.Response(200, json={'state': 'committed', 'result': result}))
        self.assertEqual(gateway.admin_credit_rate_operation('fixture-access', payload, USER, 'Price review')['state'], 'committed')
        self.assertEqual(calls[0].url.path, '/rest/v1/rpc/admin_get_editorlm_credit_rate_operation')
        self.assertEqual(json.loads(calls[0].content), {'p_' + key: value for key, value in payload.items()}
                         | {'p_action_id': USER, 'p_reason': 'Price review'})
        for invalid in [{'state': 'committed'}, {'state': 'committed', 'result': result | {'credits': '41'}},
                        {'state': 'committed', 'result': result | {'revision': 5}}, {'state': 'unknown'}]:
            with self.assertRaisesRegex(AccountFault, 'account_response_invalid'):
                self.gateway(lambda request, value=invalid: httpx.Response(200, json=value)).admin_credit_rate_operation(
                    'fixture-access', payload, USER, 'Price review')

    def test_billing_reads_one_snapshot_and_rejects_invalid_balances_or_boundaries(self):
        calls = []
        data = billing_snapshot(SNAPSHOT)
        gateway = self.gateway(lambda request: calls.append(request) or httpx.Response(200, json=data))
        self.assertEqual(gateway.billing("fixture-access")["overview"], SNAPSHOT)
        self.assertEqual([request.url.path for request in calls], ["/rest/v1/rpc/get_current_editorlm_billing_v2"])
        for invalid in [None, {}, {**data, "plan_active": 1}, {**data, "overview": {**SNAPSHOT, "available_tokens": 0}},
                        {**data, "next_change_at": SNAPSHOT["as_of"]}, {**data, "next_change_at": "tomorrow"},
                        {**data, "plan": {**data["plan"], "as_of": "2026-09-06T10:00:00+00:00"}}]:
            gateway = self.gateway(lambda request, value=invalid: httpx.Response(200, json=value))
            with self.assertRaises(AccountFault):
                gateway.billing("fixture-access")

    def test_administrator_requires_consistent_server_role_and_has_no_trial_expiry_or_offer(self):
        data = {**billing_snapshot({**SNAPSHOT, "admin_available": True}), "plan": {
            "assignment": None, "administrator_access": True, "legacy_fallback": False,
            "service_allowed": True, "as_of": SNAPSHOT["as_of"]}}
        for invalid in [
                {**data, "plan_active": False}, {**data, "overview": SNAPSHOT},
                {**data, "overview": {**data["overview"], "status": "suspended"}},
                *[{**data, "plan": {**data["plan"], "administrator_access": value}} for value in (1, "true", None)],
                {**data, "plan": {**data["plan"], "legacy_fallback": True}}]:
            gateway = self.gateway(lambda request, value=invalid: httpx.Response(200, json=value))
            with self.assertRaises(AccountFault):
                gateway.billing("fixture-access")
        for locale in ("he", "en"):
            now = 1000000
            store, provider = MemoryStore(lambda: now), BrowserProvider()
            sessions = BrowserSessions(store, provider, clock=lambda: now)
            with store.transaction() as tx:
                cookie = sessions.issue(tx, AuthSession("browser-access", "browser-refresh", 3600, USER), locale)
            gateway = self.gateway(lambda request: httpx.Response(200, json=data if request.url.path.endswith("get_current_editorlm_billing_v2") else []))
            self.assertTrue(gateway.billing("fixture-access")["plan"]["administrator_access"])
            app = create_app(EmailSignIn(store, provider, secrets.token_bytes(32), clock=lambda: now), "https://app.editorlm.com", gateway)
            with TestClient(app, base_url="https://app.editorlm.com") as client:
                client.cookies.set(SESSION_COOKIE, cookie)
                page = client.get("/account")
                self.assertEqual(page.status_code, 200)
                self.assertIn("Administrator account", page.text)
                self.assertNotIn('href="/account/access-request"', page.text)
                self.assertNotIn("Ends:", page.text)
                self.assertIn('href="/admin"', page.text)
                self.assertIn('1,999,850', page.text)

    def test_account_page_distinguishes_trial_expiry_from_exhaustion_in_both_languages(self):
        assignment = {"assignment_id": USER, "plan_id": USER, "revision": 1, "name": '<Trial & fixture>', "kind": "trial",
                      "status": "active", "tokens": 500000, "starts_at": "2026-09-01T00:00:00Z",
                      "ends_at": "2026-10-01T00:00:00Z", "capability_ids": []}
        for locale in ("en", "he"):
            for active in (True, False):
                now = 1000000
                store, provider = MemoryStore(lambda: now), BrowserProvider()
                sessions = BrowserSessions(store, provider, clock=lambda: now)
                with store.transaction() as tx:
                    cookie = sessions.issue(tx, AuthSession("browser-access", "browser-refresh", 3600, USER), locale)
                overview = {**SNAPSHOT, "allowance_tokens": 150, "available_tokens": 0}
                data = {**billing_snapshot(overview), "plan_active": active, "plan": {
                    "assignment": {**assignment, "status": "active" if active else "expired"},
                    "service_allowed": active, "legacy_fallback": False, "as_of": overview["as_of"]}}
                gateway = self.gateway(lambda request: httpx.Response(200, json=data if request.url.path.endswith("get_current_editorlm_billing_v2") else []))
                app = create_app(EmailSignIn(store, provider, secrets.token_bytes(32), clock=lambda: now), "https://app.editorlm.com", gateway)
                with TestClient(app, base_url="https://app.editorlm.com") as client:
                    client.cookies.set(SESSION_COOKIE, cookie)
                    page = client.get("/account")
                    self.assertEqual(page.status_code, 200)
                    self.assertIn('&lt;Trial &amp; fixture&gt;', page.text)
                    self.assertIn('2026-10-01 00:00 UTC', page.text)
                    if active:
                        self.assertIn("Your plan is still active", page.text)
                        self.assertNotIn("No active plan", page.text)
                    else:
                        self.assertIn("No active plan", page.text)
                        self.assertIn("cached results remain", page.text)
                        self.assertNotIn("Your plan is still active", page.text)

    def test_plan_uses_a_separate_account_scoped_rpc_and_validates_response(self):
        calls = []
        assignment = {"assignment_id": USER, "plan_id": USER, "revision": 1, "name": "Trial", "kind": "trial",
                      "status": "active", "tokens": 500000, "starts_at": "2026-10-01T00:00:00Z",
                      "ends_at": "2026-11-01T00:00:00Z", "capability_ids": ["medical.il-disability"]}
        data = {"assignment": assignment, "service_allowed": True, "legacy_fallback": False, "as_of": SNAPSHOT["as_of"]}
        gateway = self.gateway(lambda request: calls.append(request) or httpx.Response(200, json=data))
        self.assertEqual(gateway.plan("fixture-access")["assignment"], assignment)
        self.assertEqual(calls[0].url.path, "/rest/v1/rpc/get_current_editorlm_plan")
        self.assertEqual(json.loads(calls[0].content), {})
        for invalid in [None, {}, {**data, "legacy_fallback": True}, {**data, "service_allowed": 1},
                        {**data, "assignment": {**assignment, "tokens": True}},
                        {**data, "assignment": {**assignment, "ends_at": assignment["starts_at"]}},
                        {**data, "assignment": {**assignment, "capability_ids": ["medical.il-disability"] * 2}}]:
            gateway = self.gateway(lambda request, value=invalid: httpx.Response(200, json=value))
            with self.assertRaises(AccountFault):
                gateway.plan("fixture-access")

    def gateway(self, handler):
        gateway = AccountGateway("https://kggaqypblwbpttlovtns.supabase.co/rest/v1", "sb_publishable_fixture",
                                 transport=httpx.MockTransport(handler))
        self.addCleanup(gateway.close)
        return gateway

    def test_usage_requires_exact_basis_and_consistent_charges_and_cursor(self):
        unknown = {**USAGE, "actual_tokens": None, "usage_basis": "unknown", "charged_tokens": 0, "cost_basis": "estimated"}
        for invalid in [None, {}, {**unknown, "actual_tokens": 0}, {**unknown, "charged_tokens": 1},
                        {**USAGE, "actual_tokens": None}, {**USAGE, "charged_tokens": 99}, {**USAGE, "is_recovery": True},
                        {**USAGE, "provider_cost_microusd": "NaN"}, {**USAGE, "provider_cost_microusd": 13},
                        {**USAGE, "cost_basis": "estimated"}, {**USAGE, "pricing_version": "bad\nprice"}]:
            gateway = self.gateway(lambda request: httpx.Response(200, json=[invalid]))
            with self.assertRaises(AccountFault):
                gateway.usage_history("fixture-access")
        gateway = self.gateway(lambda request: httpx.Response(200, json=[unknown]))
        row = gateway.usage_history("fixture-access")[0]
        self.assertIsNone(row["actual_tokens"])
        self.assertEqual(row["charged_tokens"], 0)
        with self.assertRaises(AccountFault):
            gateway.usage_history("fixture-access", before_at=USAGE["completed_at"])
        with self.assertRaises(AccountFault):
            gateway.usage_history("fixture-access", USAGE["completed_at"], USAGE["request_id"])
        for data in [[USAGE, USAGE], [USAGE] * 26]:
            gateway = self.gateway(lambda request: httpx.Response(200, json=data))
            with self.assertRaises(AccountFault):
                gateway.usage_history("fixture-access")

    def test_missing_malformed_and_inconsistent_balances_are_not_zero(self):
        for data in [None, {}, {**SNAPSHOT, "available_tokens": 0}, {**SNAPSHOT, "used_tokens": "100"},
                     {**SNAPSHOT, "reserved_tokens": True}, {**SNAPSHOT, "as_of": "today"}]:
            gateway = self.gateway(lambda request: httpx.Response(200, json=data))
            with self.assertRaises(AccountFault):
                gateway.overview("fixture-access")
        gateway = self.gateway(lambda request: httpx.Response(200, json=SNAPSHOT))
        self.assertEqual(gateway.overview("fixture-access")["available_tokens"], 1999850)

    def test_incomplete_closure_response_cannot_report_success(self):
        closure = {"action_id": USER, "confirmed_balance": 100, "cancelled_tokens": None,
                   "closed": True, "auth_cleanup_pending": True}
        for status, data in [("deleted", closure), ("active", {**closure, "cancelled_tokens": 100}),
                             ("closing", {**closure, "closed": False, "cancelled_tokens": 100}), ("deleted", None)]:
            gateway = self.gateway(lambda request: httpx.Response(200, json={**SNAPSHOT, "status": status, "closure": data}))
            with self.assertRaises(AccountFault):
                gateway.overview("fixture-access")

    def test_admin_rpc_arguments_are_narrow_and_typed(self):
        calls = []
        def handle(request):
            calls.append((request.url.path.rsplit("/", 1)[-1], json.loads(request.content)))
            return httpx.Response(200, json=9)
        gateway = self.gateway(handle)
        gateway.admin_action("access", USER, USER, "remove_credit", " Approved ", 100)
        self.assertEqual(calls, [("admin_adjust_editorlm_credit", {"p_account_id": USER, "p_action_id": USER,
                         "p_reason": "Approved", "p_delta_tokens": -100})])
        for amount in (0, -1, True, "100", 9223372036854775808):
            with self.assertRaisesRegex(AccountFault, "invalid_credit_operation"):
                gateway.admin_action("access", USER, USER, "add_credit", "Approved", amount)
        with self.assertRaisesRegex(AccountFault, "deletion_confirmation_required"):
            gateway.admin_action("access", USER, USER, "record_auth_cleanup", "Approved", confirmation="wrong")
        with self.assertRaisesRegex(AccountFault, "invalid_admin_action"):
            gateway.admin_action("access", USER, USER, "delete_auth_user", "Approved")
        self.assertEqual(len(calls), 1)

    def test_pinned_origin_publishable_key_and_fixed_rpc_allowlist(self):
        with self.assertRaises(AccountFault):
            AccountGateway("https://attacker.invalid", "sb_publishable_fixture")
        with self.assertRaises(AuthFault):
            AccountGateway("https://kggaqypblwbpttlovtns.supabase.co/rest/v1", "sb_secret_bad")
        def handle(request):
            self.assertEqual(request.headers["authorization"], "Bearer user-access")
            self.assertEqual(request.url.path, "/rest/v1/rpc/get_editorlm_account_overview")
            self.assertEqual(json.loads(request.content), {})
            return httpx.Response(200, json=SNAPSHOT)
        gateway = self.gateway(handle)
        gateway.overview("user-access")
        with self.assertRaises(AccountFault):
            gateway._rpc("delete_auth_user", "user-access", {})

    def test_provider_errors_are_allowlisted_and_history_ids_monotonic(self):
        for response in [httpx.Response(500, json={"message": "private-database-connection"}),
                         httpx.Response(302, headers={"location": "https://attacker.invalid"}),
                         httpx.Response(200, content=b"x" * 131073)]:
            gateway = self.gateway(lambda request: response)
            with self.assertRaises(AccountFault) as error:
                gateway.overview("fixture-access")
            self.assertNotIn("private", str(error.exception))
        row = {"id": 2, "kind": "signup_free_grant", "delta_tokens": 2000000, "reason": "Signup", "created_at": SNAPSHOT["as_of"]}
        gateway = self.gateway(lambda request: httpx.Response(200, json=[row, row]))
        with self.assertRaises(AccountFault):
            gateway.history("fixture-access")

    def test_account_page_is_cookie_scoped_escaped_and_not_zero_on_outage(self):
        now = 100000.0
        store, provider = MemoryStore(lambda: now), BrowserProvider()
        sessions = BrowserSessions(store, provider, clock=lambda: now)
        with store.transaction() as tx:
            cookie = sessions.issue(tx, AuthSession("browser-access", "browser-refresh", 3600, USER), "he")
        state = {"fail": False, "pending": False}
        action_ids = []
        def handle(request):
            self.assertEqual(request.headers["authorization"], "Bearer browser-access")
            if state["fail"]:
                return httpx.Response(503, json={"message": "connection-secret"})
            if request.url.path.endswith("get_current_editorlm_billing_v2"):
                return httpx.Response(200, json=billing_snapshot({**SNAPSHOT, "credit_request_pending": state["pending"]}))
            if request.url.path.endswith("get_editorlm_credit_history"):
                return httpx.Response(200, json=[{"id": 1, "kind": "signup_free_grant", "delta_tokens": 2000000,
                       "reason": '<script>alert("secret")</script>', "created_at": SNAPSHOT["as_of"]}])
            action_ids.append(json.loads(request.content)["p_action_id"])
            state["pending"] = True
            return httpx.Response(200, json=action_ids[-1])
        gateway = self.gateway(handle)
        from test_website_signin import Trials
        app = create_app(EmailSignIn(store, provider, secrets.token_bytes(32), clock=lambda: now), "https://app.editorlm.com", gateway, trials=Trials())
        with TestClient(app, base_url="https://app.editorlm.com", follow_redirects=False) as client:
            response = client.get("/account")
            self.assertEqual(response.status_code, 303)
            self.assertEqual(response.headers["location"], "/sign-in")
            client.cookies.set(SESSION_COOKIE, cookie)
            page = client.get("/account")
            self.assertEqual(page.status_code, 200)
            self.assertIn('lang="en" dir="ltr"', page.text)
            self.assertIn("1,999,850", page.text)
            self.assertIn('class="button secondary" href="/account/change-plan"', page.text)
            self.assertIn("Change plan", page.text)
            self.assertNotIn('<script>alert', page.text)
            self.assertIn('&lt;script&gt;', page.text)
            fields = {key: re.search(f'name="{key}" value="([^"]+)"', page.text)[1] for key in ("csrf", "action_id")}
            self.assertEqual(client.post("/account/request-credit", data=fields).status_code, 403)
            response = client.post("/account/request-credit", data=fields, headers={"origin": "https://app.editorlm.com"})
            self.assertEqual(response.status_code, 303)
            self.assertEqual(action_ids, [fields["action_id"]])
            self.assertNotIn('name="action_id"', client.get("/account").text)
            state["fail"] = True
            failed = client.get("/account")
            self.assertEqual(failed.status_code, 503)
            self.assertNotIn("connection-secret", failed.text)
            self.assertNotIn('class="balances"', failed.text)
            self.assertEqual(client.get("/account?before=2&before=3").status_code, 400)
            out = client.post("/account/sign-out", data={"csrf": fields["csrf"]}, headers={"origin": "https://app.editorlm.com"})
            self.assertEqual(out.status_code, 303)
            self.assertEqual(out.headers["location"], "/sign-in")
            self.assertEqual(provider.logouts, ["browser-access"])
            response = client.get("/account")
        self.assertEqual(response.status_code, 303)
        self.assertEqual(response.headers["location"], "/sign-in")


if __name__ == "__main__":
    unittest.main()
