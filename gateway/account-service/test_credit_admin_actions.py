import html
import json
import unittest
from dataclasses import replace
from unittest.mock import patch

import httpx

from account_gateway import AccountFault, credit_amount
from browser_sessions import BrowserSessions
from test_browser import USER, OTHER
import test_credit_admin
from test_credit_account import envelope


class CreditAdminActionTests(unittest.TestCase):
    def setUp(self):
        self.target = envelope(id=OTHER, email='<script>target</script>', status="active", skills_enabled=True,
            closure_requested=False, auth_cleanup_pending=None, available_credit_units="1000001", used_credit_units="2000001", reserved_credit_units="1")
        self.bad_receipt = False
        test_credit_admin.CreditAdminTests.setUp(self)

    def rpc(self, request):
        name, args = request.url.path.rsplit("/", 1)[-1], json.loads(request.content)
        if name not in {"admin_lookup_editorlm_credit_account", "admin_remove_editorlm_credits", "admin_set_editorlm_account_access"}:
            return test_credit_admin.CreditAdminTests.rpc(self, request)
        self.calls.append((name, args))
        if self.mfa:
            return httpx.Response(400, json={"message": "admin_mfa_required"})
        if self.failure:
            return httpx.Response(400, json={"message": self.failure})
        if name == "admin_lookup_editorlm_credit_account":
            return httpx.Response(200, json=self.target)
        if name == "admin_set_editorlm_account_access":
            return httpx.Response(200, json="applied")
        return httpx.Response(200, json=envelope(entry_id="7", removed_credit_units="2" if self.bad_receipt else str(credit_amount(args["p_credits"]))))

    def action(self, **changes):
        return dict(csrf=self.csrf, account_id=OTHER, action_id=USER, action="remove_credit", amount="0.000001",
                    reason="Reviewed credit adjustment", confirmation="") | changes

    def post(self, fields):
        return self.client.post("/admin/action", data=fields, headers={"origin": self.origin})

    def mutations(self):
        return [(name, args) for name, args in self.calls if name in {"admin_remove_editorlm_credits", "admin_set_editorlm_account_access"}]

    def test_details_are_exact_expiry_aware_credit_values_and_safe_in_both_languages(self):
        for language in ("en", "he"):
            original = BrowserSessions.read
            with patch.object(BrowserSessions, "read", lambda instance, *a, **kw: replace(original(instance, *a, **kw), locale=language)):
                page = self.client.get("/admin?account=" + OTHER)
            self.assertEqual(page.status_code, 200)
            for amount in ("1.000001", "2.000001", "0.000001"):
                self.assertIn(amount, page.text)
            self.assertIn("&lt;script&gt;target", page.text)
            self.assertNotIn("<script>target", page.text)
            self.assertNotIn("tokens", page.text.lower())
            self.assertNotIn("טוקנים", page.text)
            self.assertIn("קרדיטים" if language == "he" else "Remove credits", page.text)
            self.assertEqual(page.headers["cache-control"], "no-store")

    def test_removal_sends_exact_decimal_contract_and_rejects_forged_receipt(self):
        self.assertEqual(self.post(self.action()).status_code, 200)
        name, args = self.mutations()[-1]
        self.assertEqual(name, "admin_remove_editorlm_credits")
        self.assertEqual(args["p_credits"], "0.000001")
        self.assertNotIn("p_delta_tokens", args)
        self.bad_receipt = True
        self.assertEqual(self.post(self.action()).status_code, 503)

    def test_invalid_amounts_forged_gifts_origin_csrf_and_mfa_never_mutate(self):
        for value in ("", "0", "-1", "1e6", "01", "0.0000001", "9223372036854.775808"):
            self.assertEqual(self.post(self.action(amount=value)).status_code, 400, value)
        self.assertEqual(self.post(self.action(action="add_credit", amount="1")).status_code, 400)
        self.assertEqual(self.post(self.action(action="suspend", amount="1")).status_code, 400)
        self.assertEqual(self.post(self.action(csrf="wrong")).status_code, 403)
        self.assertEqual(self.client.post("/admin/action", data=self.action(), headers={"origin": "https://other.invalid"}).status_code, 403)
        self.mfa = True
        self.assertEqual(self.post(self.action()).status_code, 303)
        self.assertFalse(self.mutations())

    def test_uncertainty_preserves_action_and_amount_without_fabricating_balance(self):
        self.failure = "account_service_unavailable"
        fields = self.action(reason='<script>reason</script>')
        page = self.post(fields)
        self.assertEqual(page.status_code, 503)
        self.assertIn('name="action_id" value="' + USER + '"', page.text)
        self.assertIn('value="0.000001"', page.text)
        self.assertIn(html.escape(fields["reason"]), page.text)
        self.assertNotIn("Available credits", page.text)
        self.failure = None
        self.assertEqual(self.post(fields).status_code, 200)
        self.assertEqual([args["p_action_id"] for _, args in self.mutations()], [USER, USER])

    def test_lookup_fails_closed_on_wrong_units_and_retains_access_actions(self):
        self.target["balance_unit"] = "tokens"
        with self.assertRaises(AccountFault):
            self.gateway.admin_lookup("browser-access", OTHER)
        self.target["balance_unit"] = "microcredits"
        self.target["available_credit_units"] = 1
        with self.assertRaises(AccountFault):
            self.gateway.admin_lookup("browser-access", OTHER)
        self.target["available_credit_units"] = "-1"
        self.assertEqual(self.gateway.admin_lookup("browser-access", OTHER)["available_credit_units"], -1)
        for action in ("suspend", "reactivate", "disable_skills", "enable_skills"):
            self.assertEqual(self.post(self.action(action=action, amount="")).status_code, 200)
        self.assertTrue(all(name == "admin_set_editorlm_account_access" for name, _ in self.mutations()))


if __name__ == "__main__":
    unittest.main()
