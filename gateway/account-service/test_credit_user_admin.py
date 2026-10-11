"""Explicit credit dashboard contracts and the actual MFA-protected HTTP route."""
import html
import json
import re
import unittest
from dataclasses import replace
from unittest.mock import patch

import httpx

from account_gateway import AccountFault
from browser_sessions import BrowserSessions
from credit_values import aggregate_units, credit_units, format_aggregate_credits
from test_credit_admin import CreditAdminTests
from test_credit_account import envelope
from test_user_admin_web import account_row, SUMMARY


class CreditUserAdminTests(unittest.TestCase):
    def setUp(self):
        self.rows = [account_row(plan_kind="personal", plan_status="retrying", email='<img src=x onerror="x">')]
        for key in ("available_tokens", "used_tokens", "reserved_tokens", "used_7d", "cost_microusd"):
            self.rows[0].pop(key)
        self.rows[0].update(available_credit_units="400000001", used_credit_units="2500002", reserved_credit_units="1",
                            used_7d_credit_units="1000001", embedding_cost_microusd="240512")
        self.total = 1
        self.summary = envelope(**{k: v for k, v in SUMMARY.items() if k not in {"month_tokens", "month_cost_microusd"}},
                                retrying=1, month_credit_units="1234567", month_embedding_cost_microusd="160494")
        self.contract = envelope()
        CreditAdminTests.setUp(self)

    def rpc(self, request):
        name, args = request.url.path.rsplit("/", 1)[-1], json.loads(request.content)
        if name not in {"admin_list_editorlm_credit_accounts", "admin_get_editorlm_credit_user_summary"}:
            return CreditAdminTests.rpc(self, request)
        self.calls.append((name, args))
        if self.mfa:
            return httpx.Response(400, json={"message": "admin_mfa_required"})
        return httpx.Response(200, json=self.summary if name.endswith("summary") else
            {**self.contract, "rows": self.rows, "total": self.total, "offset": args["p_offset"], "limit": args["p_limit"]})

    def listed(self):
        return [args for name, args in self.calls if name == "admin_list_editorlm_credit_accounts"]

    def test_http_formats_exact_credits_escaped_labels_and_embedding_only_costs(self):
        page = self.client.get("/admin/users")
        self.assertEqual(page.status_code, 200, page.text)
        self.assertIn('/admin/resource-costs?account='+self.rows[0]['id'],page.text)
        self.assertEqual(page.headers["cache-control"], "no-store")
        for label in ("400.000001", "2.500002", "1.000001", "1.234567", "$0.16", "$0.24", "Available credits",
                      "Payment retry in progress", "Paid through:", "Estimated embedding cost", "machine time and OCR", "&lt;img"):
            self.assertIn(label, page.text)
        self.assertNotIn("<img src=x", page.text)
        self.assertNotIn("tokens", page.text.lower())
        self.assertNotIn('value="400"', page.text)
        self.assertIn('name="threshold" inputmode="decimal" maxlength="14" value=""', page.text)
        self.assertNotIn("available_tokens", self.gateway.admin_users("browser-access")["rows"][0])

    def test_mfa_precedes_any_dashboard_read(self):
        self.mfa = True
        response = self.client.get("/admin/users")
        self.assertEqual(response.status_code, 303)
        self.assertEqual(response.headers["location"], "/admin/mfa")
        self.assertFalse(self.listed())
        self.assertNotIn("admin_get_editorlm_credit_user_summary", [name for name, _ in self.calls])

    def test_threshold_round_trip_never_rescales_pagination_and_has_no_default(self):
        self.total = 150
        response = self.client.get("/admin/users?filter=low_balance&threshold=1234.000001&sort=available&page=2")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.listed()[-1]["p_threshold"], 1234000001)
        self.assertIn('value="1234.000001"', response.text)
        next_url = re.search(r'<a href="([^"]+)"[^>]*>Next page</a>', response.text).group(1)
        self.assertEqual(self.client.get(html.unescape(next_url)).status_code, 200)
        self.assertEqual(self.listed()[-1]["p_threshold"], 1234000001)
        self.assertEqual(self.listed()[-1]["p_offset"], 100)
        for value in ("", "-1", "01", "1e2", "1.0000001", "1000000.000001", "1,000", "1&threshold=2"):
            with self.subTest(value=value):
                count = len(self.listed())
                self.assertEqual(self.client.get("/admin/users?filter=low_balance&threshold=" + value).status_code, 403)
                self.assertEqual(len(self.listed()), count)
        self.assertEqual(self.client.get("/admin/users?filter=low_balance&threshold=0").status_code, 200)
        self.assertEqual(self.listed()[-1]["p_threshold"], 0)
        self.assertEqual(self.client.get("/admin/users?filter=retrying").status_code, 200)
        self.assertEqual(self.listed()[-1]["p_filter"], "retrying")

    def test_gateway_rejects_wrong_units_floats_noncanonical_and_out_of_range_fields(self):
        for invalid in ({}, {"balance_unit": "tokens", "units_per_credit": "1000000"}, envelope(units_per_credit=1000000)):
            self.contract = invalid
            with self.assertRaises(AccountFault):
                self.gateway.admin_users("browser-access")
        self.contract = envelope()
        for key in ("available_credit_units", "used_credit_units", "reserved_credit_units", "used_7d_credit_units", "embedding_cost_microusd"):
            original = self.rows[0][key]
            for value in (1, True, 0.1, "01", "1e6", "1.0", "1\n"):
                self.rows[0][key] = value
                with self.subTest(key=key, value=value), self.assertRaises(AccountFault):
                    self.gateway.admin_users("browser-access")
            self.rows[0][key] = original
        self.rows[0]["available_credit_units"] = "-9223372036854775808"
        self.assertIn("-9,223,372,036,854.775808", self.client.get("/admin/users").text)
        self.rows[0]["plan_kind"] = "trial"
        with self.assertRaises(AccountFault):
            self.gateway.admin_users("browser-access")

    def test_aggregate_can_exceed_int64_without_weakening_financial_amounts(self):
        large = "18446744073709551614"
        self.summary["month_credit_units"] = large
        self.summary["month_embedding_cost_microusd"] = large
        page = self.client.get("/admin/users")
        self.assertEqual(page.status_code, 200)
        self.assertIn("18,446,744,073,709.551614", page.text)
        self.assertIn("$18,446,744,073,709.55", page.text)
        with self.assertRaises(ValueError):
            credit_units(large)
        self.assertEqual(format_aggregate_credits(aggregate_units(large)), "18,446,744,073,709.551614")
        for value in ("-1", "0.0", True, "1" * 41):
            self.summary["month_credit_units"] = value
            with self.assertRaises(AccountFault):
                self.gateway.admin_user_summary("browser-access")

    def test_hebrew_labels_use_credits_and_retry_paid_through(self):
        original = BrowserSessions.read
        with patch.object(BrowserSessions, "read", lambda instance, *a, **kw: replace(original(instance, *a, **kw), locale="he")):
            page = self.client.get("/admin/users")
        self.assertEqual(page.status_code, 200)
        for label in ("קרדיטים פנויים", "קרדיטים החודש", "ניסיון גבייה חוזר", "שולם עד:", "עלות הטמעה משוערת"):
            self.assertIn(label, page.text)
        self.assertNotIn("טוקנים", page.text)


if __name__ == "__main__":
    unittest.main()
