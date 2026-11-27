import json
import secrets
import unittest
from dataclasses import replace
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from account_gateway import AccountFault, AccountGateway
from auth_provider import AuthSession
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserSessions
from credit_values import credit_units, format_credit_units
from email_signin import EmailSignIn
from test_auth import MemoryStore
from test_browser import BrowserProvider, USER
from test_account_gateway import USAGE
from web_app import create_app


def envelope(**data):
    return {"balance_unit": "microcredits", "units_per_credit": "1000000", **data}


def snapshot():
    at = "2026-10-09T12:00:00Z"
    return envelope(overview={"status": "active", "allowance_credit_units": "400000001",
        "used_credit_units": "150", "reserved_credit_units": "50", "available_credit_units": "399999801",
        "credit_request_pending": False, "provider_paused": False, "admin_available": False, "closure": None, "as_of": at},
        plan={"assignment": {"assignment_id": USER, "plan_id": USER, "revision": 1, "name": "<Cloud trial>",
            "kind": "trial", "status": "active", "credit_units": "400000001", "starts_at": "2026-10-01T00:00:00Z",
            "ends_at": "2026-10-15T00:00:00Z", "capability_ids": []},
            "service_allowed": True, "legacy_fallback": False, "as_of": at}, plan_active=True, next_change_at=None)


class CreditAccountTests(unittest.TestCase):
    def gateway(self, handler):
        gateway = AccountGateway("http://127.0.0.1", "sb_publishable_fixture", local_test=True,
                                 ledger_unit="microcredits", transport=httpx.MockTransport(handler))
        self.addCleanup(gateway.close)
        return gateway

    def test_exact_wire_amounts_and_formatting_never_round_or_accept_floats(self):
        for wire, display in [("0", "0"), ("1", "0.000001"), ("400000001", "400.000001"),
                              ("9223372036854775807", "9,223,372,036,854.775807"),
                              ("-9223372036854775808", "-9,223,372,036,854.775808")]:
            self.assertEqual(format_credit_units(credit_units(wire, signed=True)), display)
        self.assertEqual(format_credit_units(1, signed=True), "+0.000001")
        for value in [1, 1.5, True, None, "01", "-0", "+1", "1e6", "0.1", " 1", "1\n",
                      "9223372036854775808", "-9223372036854775809"]:
            with self.subTest(value=value), self.assertRaises(ValueError):
                credit_units(value, signed=True)
        with self.assertRaises(ValueError):
            credit_units("-1")

    def test_credit_configuration_cannot_use_the_old_production_endpoint(self):
        with self.assertRaisesRegex(AccountFault, "account_configuration_invalid"):
            AccountGateway("https://kggaqypblwbpttlovtns.supabase.co/rest/v1", "sb_publishable_fixture",
                           ledger_unit="microcredits", transport=httpx.MockTransport(lambda _: None))

    def test_legacy_closure_is_not_executed_on_the_credit_contract(self):
        calls = []
        gateway = self.gateway(lambda request: calls.append(request) or httpx.Response(200, json={}))
        with self.assertRaises(AccountFault):
            gateway.overview("fixture-access")
        with self.assertRaises(AccountFault):
            gateway.close_account("fixture-access", USER, 400000001)
        self.assertEqual(calls, [])

    def test_snapshot_uses_explicit_units_and_preserves_existing_structural_checks(self):
        calls = []
        gateway = self.gateway(lambda request: calls.append(request) or httpx.Response(200, json=snapshot()))
        result = gateway.billing("fixture-access")
        self.assertEqual(calls[0].url.path, "/rpc/get_current_editorlm_credit_billing")
        self.assertEqual(result["overview"]["available_credit_units"], 399999801)
        self.assertEqual(result["plan"]["assignment"]["credit_units"], 400000001)
        self.assertNotIn("tokens", json.dumps(result))
        for change in [lambda d: d.pop("balance_unit"), lambda d: d.update(units_per_credit=1000000),
                       lambda d: d["overview"].update(used_credit_units=150),
                       lambda d: d["overview"].update(available_credit_units="399999800"),
                       lambda d: d["overview"].update(available_tokens=399999801),
                       lambda d: d["plan"].update(legacy_fallback=True),
                       lambda d: d["plan"].update(as_of="2026-10-09T12:00:01Z")]:
            invalid = snapshot(); change(invalid)
            with self.assertRaisesRegex(AccountFault, "account_response_invalid"):
                self.gateway(lambda request: httpx.Response(200, json=invalid)).billing("fixture-access")

    def test_history_validates_signed_precision_order_and_has_no_token_fallback(self):
        row = {"id": 2, "kind": "usage", "delta_credit_units": "-1", "reason": "Embedding", "created_at": USAGE["completed_at"]}
        payload = envelope(rows=[row])
        gateway = self.gateway(lambda request: httpx.Response(200, json=payload))
        self.assertEqual(gateway.history("fixture-access")[0]["delta_credit_units"], -1)
        for invalid in [envelope(rows=[row | {"delta_credit_units": -1}]), envelope(rows=[row, row]),
                        envelope(rows=[row | {"delta_tokens": -1}]), [row], envelope(rows=[row | {"delta_credit_units": "-0"}])]:
            with self.assertRaisesRegex(AccountFault, "account_response_invalid"):
                self.gateway(lambda request: httpx.Response(200, json=invalid)).history("fixture-access")
        with self.assertRaises(AccountFault):
            gateway.history("fixture-access", before=2)

    def test_usage_separates_measured_tokens_from_charged_credits(self):
        for units in ("0", "1", "3000"):
            payload = envelope(rows=[USAGE | {"charged_credit_units": units}])
            row = self.gateway(lambda request: httpx.Response(200, json=payload)).usage_history("fixture-access")[0]
            self.assertEqual(row["actual_tokens"], 100)
            self.assertEqual(row["charged_credit_units"], int(units))
        for row in [USAGE, USAGE | {"charged_credit_units": 1},
                    USAGE | {"charged_tokens": 0, "is_recovery": True, "charged_credit_units": "1"}]:
            with self.assertRaisesRegex(AccountFault, "account_response_invalid"):
                self.gateway(lambda request: httpx.Response(200, json=envelope(rows=[row]))).usage_history("fixture-access")

    def client(self, gateway, locale, *, account_options=None):
        now = 1000000
        store, provider = MemoryStore(lambda: now), BrowserProvider()
        sessions = BrowserSessions(store, provider, clock=lambda: now)
        with store.transaction() as tx:
            cookie = sessions.issue(tx, AuthSession("browser-access", "browser-refresh", 3600, USER), locale)
        if account_options is None:
            app = create_app(EmailSignIn(store, provider, secrets.token_bytes(32), clock=lambda: now), "https://app.editorlm.com", gateway)
        else:
            from fastapi import FastAPI
            from account_routes import register_account_routes
            from web_app import page
            app = FastAPI()
            register_account_routes(app, sessions, gateway, "https://app.editorlm.com", page, **account_options)
        # Sign-in currently pins English. Exercise the Hebrew renderer directly
        # without claiming that changing the site's locale policy is in scope.
        original_read = BrowserSessions.read
        self.enterContext(patch.object(BrowserSessions, "read", lambda service, value:
                                      replace(original_read(service, value), locale=locale)))
        client = TestClient(app, base_url="https://app.editorlm.com")
        client.cookies.set(SESSION_COOKIE, cookie)
        return client

    def test_account_and_usage_pages_render_exact_credits_in_both_languages(self):
        for locale in ("en", "he"):
            def handler(request):
                if request.url.path.endswith("get_current_editorlm_credit_billing"):
                    data = snapshot()
                elif request.url.path.endswith("get_editorlm_credit_ledger_history"):
                    data = envelope(rows=[{"id": 1, "kind": "usage", "delta_credit_units": "-1", "reason": "<Embedding>", "created_at": USAGE["completed_at"]}])
                elif request.url.path.endswith("get_current_editorlm_credit_usage_warnings"):
                    data = {"observed_at":"2026-10-09T12:00:00Z", "monthly_periods":[], "machine_balance":{"status":"not_applicable"},
                        "policy":{"revision":1,"effective_at":"2026-10-01T00:00:00Z",
                            "definition":{"monthly_percent":80,"remaining_minutes":120,"inactive_minutes":60}}}
                else:
                    self.assertTrue(request.url.path.endswith("get_editorlm_credit_usage_history"))
                    data = envelope(rows=[USAGE | {"charged_credit_units": "1"}])
                return httpx.Response(200, json=data)
            with self.client(self.gateway(handler), locale) as client:
                page = client.get("/account")
                self.assertEqual(page.status_code, 200)
                self.assertIn("399.999801", page.text)
                self.assertIn("-0.000001", page.text)
                self.assertIn("&lt;Embedding&gt;", page.text)
                self.assertIn("&lt;Cloud trial&gt;", page.text)
                self.assertNotIn("טוקנים" if locale == "he" else "tokens", page.text)
                usage = client.get("/account/usage")
                self.assertEqual(usage.status_code, 200)
                self.assertIn("נוכו 0.000001 קרדיטים" if locale == "he" else "0.000001 credits charged", usage.text)
                self.assertIn("100 טוקנים" if locale == "he" else "100 tokens", usage.text)

    def test_desktop_trial_has_no_payment_or_machine_actions_and_keeps_later_paid_management(self):
        for kind in ('trial', 'personal'):
            data = snapshot() | {'desktop_trial': True, 'desktop_access': True}
            data['plan']['assignment']['kind'] = kind
            def handler(request):
                if request.url.path.endswith('get_current_editorlm_credit_billing'):
                    value = data
                elif request.url.path.endswith('get_current_editorlm_credit_usage_warnings'):
                    value = {'observed_at':'2026-10-09T12:00:00Z', 'monthly_periods':[],
                        'machine_balance':{'status':'unavailable'}, 'policy':{'revision':1,
                            'effective_at':'2026-10-01T00:00:00Z', 'definition':{
                                'monthly_percent':80,'remaining_minutes':120,'inactive_minutes':60}}}
                else:
                    value = envelope(rows=[])
                return httpx.Response(200, json=value)
            with self.client(self.gateway(handler), 'en', account_options=dict(
                    plan_changes=True, purchases=True, portal=True, storage_status=True)) as client:
                response = client.get('/account')
                self.assertEqual(response.status_code, 200, response.text)
                for link in ('/account/purchases', '/account/payments', '/cloud/status', '/cloud/storage', '/account/change-plan'):
                    self.assertEqual('href="' + link + '"' in response.text, kind == 'personal')
                self.assertEqual('additional machine time' in response.text, kind == 'personal')
                self.assertEqual('mailto:gilad@markman.co.il' in response.text, kind == 'trial')

    def test_zero_and_expired_credit_pages_do_not_promise_local_file_access(self):
        for active in (True, False):
            data = snapshot()
            data["overview"].update(allowance_credit_units="200", available_credit_units="0")
            data["plan_active"] = active
            data["plan"]["service_allowed"] = False
            data["plan"]["assignment"]["status"] = "active" if active else "expired"
            gateway = self.gateway(lambda request: httpx.Response(200, json=data if request.url.path.endswith("get_current_editorlm_credit_billing") else envelope(rows=[])))
            with self.client(gateway, "en") as client:
                page = client.get("/account")
                self.assertEqual(page.status_code, 200)
                self.assertIn("No credits are currently available" if active else "No active plan", page.text)
                self.assertNotIn("Local files", page.text)

    def test_retrying_paid_plan_keeps_original_paid_end_and_does_not_require_another_trial(self):
        data = snapshot()
        data["plan"]["assignment"].update(kind="personal", status="retrying", ends_at="2026-10-08T00:00:00Z")
        for locale in ("en", "he"):
            gateway = self.gateway(lambda request: httpx.Response(200, json=data if request.url.path.endswith("get_current_editorlm_credit_billing") else envelope(rows=[])))
            self.assertEqual(gateway.billing("fixture-access")["plan"]["assignment"]["ends_at"], "2026-10-08T00:00:00Z")
            with self.client(gateway, locale) as client:
                page = client.get("/account")
                self.assertEqual(page.status_code, 200)
                self.assertIn("Payment retry in progress" if locale == "en" else "ניסיון גבייה בתהליך", page.text)
                self.assertIn("Paid through" if locale == "en" else "שולם עד", page.text)
                self.assertIn("399.999801", page.text)
                self.assertNotIn("No active plan", page.text)
        for change in ({"kind": "trial"}, {"kind": "company"}, {"starts_at": "2026-10-10T00:00:00Z", "ends_at": "2026-10-22T00:00:00Z"}):
            invalid = json.loads(json.dumps(data))
            invalid["plan"]["assignment"].update(change)
            with self.assertRaisesRegex(AccountFault, "account_response_invalid"):
                self.gateway(lambda request: httpx.Response(200, json=invalid)).billing("fixture-access")
        legacy = json.loads(json.dumps(data["plan"]))
        legacy["assignment"]["tokens"] = 1
        with self.assertRaisesRegex(AccountFault, "account_response_invalid"):
            AccountGateway._plan(legacy)


if __name__ == "__main__":
    unittest.main()
