"""Sales administrator HTTP and response boundaries; all transport is synthetic."""
import copy
import html
import json
import secrets
import unittest

import httpx
from fastapi.testclient import TestClient

from account_gateway import AccountFault, AccountGateway
from auth_provider import AuthSession
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserSessions
from email_signin import EmailSignIn
from sales_admin_routes import PATH, amount_minor
from sales_catalog import SalesCatalog, definition, snapshot
from test_admin_web import hidden_fields
from test_auth import MemoryStore
from test_browser import BrowserProvider, USER, OTHER
from web_app import create_app


def proposal(**changes):
    return dict(environment="sandbox", kind="topup", name="Credits pack", billing_cycle="once", amount_minor="1000",
                credits="1000.000001", is_public=True, terms_version="sales-v1", privacy_version="privacy-v1",
                plan_id=None, plan_revision=None, capability_id=None, machine_resource=None, storage_gib=None) | changes


def price(**changes):
    return proposal() | dict(id=OTHER, revision=1, current_revision=1, published_revision=None, enabled=False, is_published=False,
        credit_units="1000000001", currency="USD", tax_mode="included", quantity_min=1, quantity_max=1, provider_confirmed=False,
        product_id=None, provider_price_id=None, definition_sha256="a" * 64) | changes


class SalesAdminTests(unittest.TestCase):
    def setUp(self):
        self.calls, self.mfa, self.failure, self.receipt = [], False, None, {"state": "not_confirmed"}
        self.row, self.result_override, self.list_override = price(), None, None
        self.gateway = AccountGateway("http://127.0.0.1", "sb_publishable_fixture", local_test=True,
            ledger_unit="microcredits", transport=httpx.MockTransport(self.rpc))
        self.addCleanup(self.gateway.close)
        self.catalog = SalesCatalog(self.gateway)
        now = 1000000
        store, provider = MemoryStore(lambda: now), BrowserProvider()
        sessions = BrowserSessions(store, provider, clock=lambda: now)
        with store.transaction() as tx:
            cookie = sessions.issue(tx, AuthSession("browser-access", "browser-refresh", 3600, USER), "en")
        self.csrf = sessions.read(cookie).csrf
        self.origin = "https://app.editorlm.com"
        self.client = self.enterContext(TestClient(create_app(EmailSignIn(store, provider, secrets.token_bytes(32), clock=lambda: now),
            self.origin, self.gateway), base_url=self.origin, follow_redirects=False))
        self.client.cookies.set(SESSION_COOKIE, cookie)

    def rpc(self, request):
        self.assertEqual(request.url.host, "127.0.0.1")
        self.assertEqual(request.headers["authorization"], "Bearer browser-access")
        name, args = request.url.path.rsplit("/", 1)[-1], json.loads(request.content)
        self.calls.append((name, args))
        if name == "get_editorlm_admin_context":
            return httpx.Response(200, json={"mfa_required": self.mfa})
        if "_operation" in name:
            return httpx.Response(200, json=self.receipt)
        if name == "admin_get_editorlm_sales_prices":
            rows = [copy.deepcopy(self.row)] if args["p_environment"] == self.row["environment"] else []
            rows = rows[args["p_offset"]:args["p_offset"] + args["p_limit"]]
            return httpx.Response(200, json=self.list_override or {"rows": rows, "total": int(args["p_environment"] == self.row["environment"]),
                "offset": args["p_offset"], "limit": args["p_limit"]})
        if name == "admin_get_editorlm_sales_price":
            return httpx.Response(200, json=self.row)
        if self.failure:
            return httpx.Response(400, json={"message": self.failure})
        if name == "admin_put_editorlm_sales_price":
            result = price(**definition(args["p_definition"])) | {"id": args["p_id"], "revision": args["p_expected_revision"] + 1,
                "current_revision": args["p_expected_revision"] + 1}
            from account_gateway import credit_amount
            result["credit_units"] = str(credit_amount(result["credits"], allow_zero=True))
        elif name == "admin_publish_editorlm_sales_price":
            result = self.row | {"published_revision": args["p_revision"], "enabled": args["p_enabled"], "is_published": args["p_enabled"]}
        else:
            raise AssertionError(name)
        return httpx.Response(200, json=self.result_override if self.result_override is not None else result)

    def post(self, suffix, data):
        return self.client.post(PATH + suffix, data=data, headers={"origin": self.origin})

    def draft(self, **changes):
        value = proposal()
        value.pop("amount_minor")
        value = {key: "" if item is None else str(item).lower() if type(item) is bool else str(item) for key, item in value.items()}
        return value | {"amount": "10.00", "csrf": self.csrf, "action": "draft", "id": OTHER, "expected_revision": "0",
                        "action_id": USER, "reason": "Reviewed sales price"} | changes

    @staticmethod
    def confirmed(response):
        return {key: html.unescape(value) for key, value in hidden_fields(response).items()}

    def test_catalog_separates_environments_and_unconfirmed_price_has_no_publication_form(self):
        response = self.client.get(PATH)
        self.assertEqual(response.status_code, 200)
        self.assertIn("Sandbox", response.text)
        self.assertIn("10.00", response.text)
        self.assertIn("1000.000001", response.text)
        self.assertIn("No prices in this environment", self.client.get(PATH + "?environment=live").text)
        edit = self.client.get(PATH + "?environment=sandbox&price=" + OTHER)
        self.assertIn("Awaiting Paddle confirmation", edit.text)
        self.assertNotIn('name="enabled"', edit.text)
        self.assertNotIn("browser-access", edit.text)
        self.assertEqual(self.client.get(PATH + "?environment=live&price=" + OTHER).status_code, 403)

    def test_new_forms_have_no_commercial_defaults_and_each_kind_identifies_its_benefit(self):
        for kind, expected in (("base", "plan_id"), ("capability", "capability_id"), ("storage", "storage_gib"), ("compute", "machine_resource"), ("topup", "credits"), ("service", "credits")):
            response = self.client.get(PATH + "?kind=" + kind)
            self.assertEqual(response.status_code, 200)
            self.assertIn('name="amount" type="text" maxlength="300" required value=""', response.text)
            self.assertIn('name="' + expected + '" type="text"', response.text)

    def test_preview_is_read_only_apply_uses_exact_money_credits_and_action(self):
        preview = self.post("/preview", self.draft(amount="25.50", credits="2750.000001"))
        self.assertEqual(preview.status_code, 200)
        self.assertFalse(any(name.startswith("admin_put") for name, _ in self.calls))
        confirmed = self.confirmed(preview)
        payload = json.loads(confirmed["payload"])
        self.assertEqual(payload["definition"]["amount_minor"], "2550")
        self.assertEqual(payload["definition"]["credits"], "2750.000001")
        response = self.post("/apply", confirmed)
        self.assertEqual(response.status_code, 303)
        name, args = self.calls[-1]
        self.assertEqual(name, "admin_put_editorlm_sales_price")
        self.assertEqual(args["p_definition"], payload["definition"])
        self.assertEqual(args["p_action_id"], USER)

    def test_mfa_csrf_origin_duplicates_and_extra_fields_prevent_mutation(self):
        self.mfa = True
        self.assertEqual(self.client.get(PATH).headers["location"], "/admin/mfa")
        self.assertEqual(self.post("/preview", self.draft()).headers["location"], "/admin/mfa")
        self.mfa = False
        self.assertEqual(self.post("/preview", self.draft(csrf="wrong")).status_code, 403)
        self.assertEqual(self.client.post(PATH + "/preview", data=self.draft(), headers={"origin": "https://wrong.invalid"}).status_code, 403)
        self.assertEqual(self.post("/preview", self.draft(provider_price_id="forged")).status_code, 403)
        self.assertEqual(self.post("/preview", self.draft(action=["draft", "publish"])).status_code, 403)
        self.assertFalse(any(name.startswith("admin_put") or name.startswith("admin_publish") for name, _ in self.calls))

    def test_invalid_money_and_credit_shapes_are_rejected_without_writes(self):
        for change in ({"amount":"1.001"}, {"amount":"1e2"}, {"amount":"0"}, {"amount":"-1"}, {"credits":"0.0000001"},
                       {"credits":"1000001"}, {"credits":"-1"}, {"credits":"0"}, {"kind":"service","credits":"1"},
                       {"billing_cycle":"year"}, {"plan_id":USER}, {"is_public":"yes"}):
            with self.subTest(change=change):
                self.assertEqual(self.post("/preview", self.draft(**change)).status_code, 400)
        self.assertFalse(any(name.startswith("admin_put") for name, _ in self.calls))

    def test_publication_requires_confirmed_version_and_shows_real_commercial_terms(self):
        data = {"csrf":self.csrf,"action":"publish","action_id":USER,"reason":"Reviewed publication", "id":OTHER,
                "revision":"1","expected_published_revision":"","enabled":"true"}
        self.assertEqual(self.post("/preview", data).status_code, 400)
        self.row.update(provider_confirmed=True, product_id="synthetic_product", provider_price_id="synthetic_price")
        preview = self.post("/preview", data)
        self.assertEqual(preview.status_code, 200)
        self.assertIn("10.00", preview.text)
        self.assertIn("1000.000001", preview.text)
        self.assertEqual(self.post("/apply", self.confirmed(preview)).status_code, 303)
        self.assertEqual(self.calls[-1][0], "admin_publish_editorlm_sales_price")
        self.assertFalse(any("confirm_sales_price" in name for name, _ in self.calls))

    def test_lost_reply_reads_exact_receipt_and_unknown_outcome_retries_same_operation(self):
        confirmed = self.confirmed(self.post("/preview", self.draft()))
        self.failure = "internal_failure"
        self.receipt = {"state":"committed","result":self.row}
        self.assertEqual(self.post("/apply", confirmed).status_code, 303)
        name, args = self.calls[-1]
        self.assertEqual(name, "admin_get_editorlm_sales_price_operation")
        self.assertEqual(args["p_action_id"], USER)
        self.assertEqual(args["p_definition"], json.loads(confirmed["payload"])["definition"])
        self.receipt = {"state":"not_confirmed"}
        uncertain = self.post("/apply", confirmed)
        self.assertEqual(uncertain.status_code, 503)
        self.assertEqual(self.confirmed(uncertain), confirmed)

    def test_domain_failure_does_not_enter_uncertain_recovery_and_mismatched_receipt_never_confirms(self):
        confirmed = self.confirmed(self.post("/preview", self.draft()))
        self.failure = "sales_price_revision_conflict"
        self.assertEqual(self.post("/apply", confirmed).status_code, 409)
        self.assertFalse(any("_operation" in name for name, _ in self.calls))
        self.failure = "internal_failure"
        for change in ({"id":USER},{"credits":"7","credit_units":"7000000"},{"amount_minor":"9"},{"environment":"live"},{"privacy_version":"wrong"}):
            self.receipt = {"state":"committed","result":self.row | change}
            self.assertEqual(self.post("/apply", confirmed).status_code, 503)

    def test_responses_reject_mixed_environments_wrong_units_duplicates_and_invalid_flags(self):
        for change in ({"quantity_min":True},{"credit_units":1000000001},{"credit_units":"1000"},{"tax_mode":"excluded"},
                       {"is_published":True},{"enabled":True},{"provider_confirmed":True},{"revision":True}):
            with self.assertRaisesRegex(AccountFault, "account_response_invalid"):
                snapshot(self.row | change)
        for row in (self.row | {"environment":"live"}, self.row | {"revision":1,"current_revision":2}):
            self.list_override = {"rows":[row],"offset":0,"limit":50,"total":1}
            with self.assertRaises(AccountFault):
                self.catalog.list("browser-access","sandbox")
        self.list_override = {"rows":[self.row,self.row],"offset":0,"limit":50,"total":2}
        with self.assertRaises(AccountFault):
            self.catalog.list("browser-access","sandbox")

    def test_annual_review_explains_monthly_credits_and_escapes_untrusted_content(self):
        preview = self.post("/preview", self.draft(kind="base", plan_id=USER, plan_revision="1", billing_cycle="year", name='<script>alert(1)</script>'))
        self.assertEqual(preview.status_code, 200)
        self.assertIn("allocated monthly, not all at once", preview.text)
        self.assertNotIn("<script>alert(1)</script>", preview.text)
        self.assertIn("&lt;script&gt;", preview.text)

    def test_draft_revision_and_immutable_identity_checked_before_review(self):
        self.assertEqual(self.post("/preview", self.draft(expected_revision="2")).status_code, 409)
        self.assertEqual(self.post("/preview", self.draft(expected_revision="1",environment="live")).status_code, 409)
        self.assertFalse(any(name.startswith("admin_put") for name, _ in self.calls))

    def test_legacy_contract_and_arbitrary_provider_rpc_have_no_authority(self):
        self.gateway.ledger_unit = "tokens"
        with self.assertRaisesRegex(AccountFault, "request_not_allowed"):
            self.catalog.list("browser-access", "sandbox")
        with self.assertRaisesRegex(AccountFault, "request_not_allowed"):
            self.gateway._rpc("confirm_sales_price", "browser-access", {})
        self.assertEqual(self.calls, [])

    def test_exact_currency_conversion_never_uses_float(self):
        for value, expected in (("0.01","1"),("10","1000"),("25.5","2550"),("9999999999.99","999999999999")):
            self.assertEqual(amount_minor(value), expected)


if __name__ == "__main__":
    unittest.main()
