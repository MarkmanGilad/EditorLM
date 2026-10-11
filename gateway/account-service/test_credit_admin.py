"""Credit plan/grant HTTP boundaries; database tests verify persistence and races."""
import html
import json
import secrets
import unittest
from types import SimpleNamespace

import httpx
from fastapi.testclient import TestClient

from account_gateway import AccountFault, AccountGateway
from auth_provider import AuthSession
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserSessions
from email_signin import EmailSignIn
from test_admin_web import hidden_fields
from test_auth import MemoryStore
from test_browser import BrowserProvider, USER, OTHER
from test_credit_account import envelope
from web_app import create_app


class CreditAdminTests(unittest.TestCase):
    def setUp(self):
        self.calls, self.mfa, self.failure, self.receipt = [], False, None, {"state": "not_confirmed"}
        self.plan = {"id": OTHER, "track_id": USER, "name": "Configured trial", "kind": "trial", "credit_units": "400000001",
                     "duration_unit": "day", "duration_count": 14, "capability_ids": [], "is_public": True, "active": True, "revision": 1,
                     "deployment":"cloud", "machine_resource":"standard", "disk_gib":16}
        self.catalog = envelope(tracks=[{"id": USER, "name": "General", "revision": 1, "is_public": True, "active": True}],
            plans=[self.plan], capability_ids=[], account=None, history=[], default_trial_plan_id=OTHER, legacy_fallback_enabled=False)
        self.gateway = AccountGateway("http://127.0.0.1", "sb_publishable_fixture", local_test=True, ledger_unit="microcredits", transport=httpx.MockTransport(self.rpc))
        self.addCleanup(self.gateway.close)
        now = 1000000
        store, provider = MemoryStore(lambda: now), BrowserProvider()
        sessions = BrowserSessions(store, provider, clock=lambda: now)
        with store.transaction() as tx:
            cookie = sessions.issue(tx, AuthSession("browser-access", "browser-refresh", 3600, USER), "en")
        self.csrf = sessions.read(cookie).csrf
        self.origin = "https://app.editorlm.com"
        self.legal = {kind: {"version": "credit-" + kind + "-v1", "url": "https://app.editorlm.com/legal/credit-" + kind + "-v1",
                             "balance_unit": "microcredits"} for kind in ("terms", "privacy")}
        self.client = self.enterContext(TestClient(create_app(EmailSignIn(store, provider, secrets.token_bytes(32), clock=lambda: now), self.origin, self.gateway,
            trials=SimpleNamespace(identity=object(), ledger_unit="microcredits"), website_options={"site_key": "fixture-public", "legal": self.legal}),
            base_url=self.origin, follow_redirects=False))
        self.client.cookies.set(SESSION_COOKIE, cookie)

    def rpc(self, request):
        name, args = request.url.path.rsplit("/", 1)[-1], json.loads(request.content)
        self.calls.append((name, args))
        if name == "get_editorlm_admin_context":
            return httpx.Response(200, json={"mfa_required": self.mfa})
        if self.mfa:
            return httpx.Response(400, json={"message": "admin_mfa_required"})
        if name == "admin_get_editorlm_credit_plans":
            return httpx.Response(200, json=self.catalog)
        if name == "admin_lookup_editorlm_credit_account":
            return httpx.Response(200, json=None)
        if name == "admin_get_editorlm_credit_admin_operation":
            return httpx.Response(200, json=self.receipt)
        if self.failure:
            return httpx.Response(400, json={"message": self.failure})
        if name == "admin_enable_editorlm_credit_trials":
            return httpx.Response(200, json=envelope(web_trial_mode=True, terms_version=args["p_terms_version"], privacy_version=args["p_privacy_version"]))
        if name == "admin_grant_editorlm_credits":
            result = {"unit": "credits", "credits": args["p_credits"], "allocation_id": args["p_action_id"], "expires_at": args["p_expires_at"]}
        elif name == "admin_put_editorlm_credit_plan":
            after = {key[2:]: value for key, value in args.items() if key not in {"p_reason", "p_action_id", "p_expected_revision", "p_public"}}
            after.update(is_public=args["p_public"], revision=args["p_expected_revision"] + 1)
            result = {"unit": "credits", "id": args["p_id"], "revision": after["revision"], "before": None, "after": after}
        else:
            raise AssertionError("Unexpected RPC: " + name)
        return httpx.Response(200, json=result)

    def post(self, path, data):
        return self.client.post(path, data=data, headers={"origin": self.origin})

    def proposal(self, action="credit_plan"):
        common = {"csrf": self.csrf, "action": action, "action_id": USER, "reason": "Reviewed allocation"}
        if action == "credits":
            return common | {"account_id": OTHER, "credits": "0.000001", "expires_at": "2030-01-01T00:00:00Z"}
        return common | {"id": OTHER, "track_id": USER, "name": "New trial", "kind": "trial", "credits": "500.000001",
                         "duration_unit": "day", "duration_count": "14", "capability_ids": "", "public": "true", "active": "true", "expected_revision": "1",
                         "deployment":"cloud", "machine_resource":"standard", "disk_gib":"16"}

    def confirmed(self, response):
        return {key: html.unescape(value) for key, value in hidden_fields(response).items()}

    def test_catalog_displays_configured_amount_and_new_plan_has_no_default(self):
        page = self.client.get("/admin/plans")
        self.assertEqual(page.status_code, 200)
        self.assertIn("400.000001", page.text)
        self.assertIn('name="credits" type="text" value=""', page.text)
        self.assertNotIn('name="tokens"', page.text)
        self.assertNotIn('value="400"', page.text)
        edit = self.client.get("/admin/plans?plan=" + OTHER)
        self.assertIn('name="credits" type="text" value="400.000001"', edit.text)
        self.assertIn('name="machine_resource" type="text" value="standard"', edit.text)
        self.assertIn('name="disk_gib" type="number" value="16"', edit.text)

    def test_infrastructure_is_reviewed_and_returned_receipt_must_match_it(self):
        proposal = self.proposal() | {'disk_gib':'32'}
        preview = self.post('/admin/plans/preview',proposal)
        self.assertEqual(preview.status_code,200)
        confirmed = self.confirmed(preview)
        payload = json.loads(confirmed['payload'])
        self.assertEqual(payload['disk_gib'],32)
        self.assertEqual(payload['deployment'],'cloud')
        self.assertEqual(self.post('/admin/plans/apply',confirmed).status_code,303)
        _,args = self.calls[-1]
        self.assertEqual(args['p_disk_gib'],32)
        self.assertEqual(args['p_machine_resource'],'standard')
        result = {'unit':'credits','id':OTHER,'revision':2,'after':dict(payload,id=OTHER,is_public=True,revision=2)}
        for change in ({'disk_gib':16},{'machine_resource':'larger'},{'deployment':'customer'}):
            with self.assertRaises(AccountFault):
                self.gateway._credit_action_confirmation(result|{'after':result['after']|change},'credit_plan',payload,USER)

    def test_customer_plan_has_no_cloud_fields_and_invalid_infrastructure_never_writes(self):
        proposal = self.proposal() | {'deployment':'customer','machine_resource':'','disk_gib':'0'}
        preview = self.post('/admin/plans/preview',proposal)
        self.assertEqual(preview.status_code,200)
        self.assertEqual(self.post('/admin/plans/apply',self.confirmed(preview)).status_code,303)
        for change in ({'deployment':'cloud'},{'disk_gib':'16'},{'machine_resource':'standard'}):
            before=len(self.calls)
            response=self.post('/admin/plans/preview',proposal|change)
            self.assertEqual(response.status_code,400)
            self.assertFalse(any(name=='admin_put_editorlm_credit_plan' for name,_ in self.calls[before:]))

    def test_unpriced_machine_is_a_clear_plan_error_and_does_not_trigger_uncertain_retry(self):
        confirmed=self.confirmed(self.post('/admin/plans/preview',self.proposal()))
        self.failure='credit_rate_unavailable'
        response=self.post('/admin/plans/apply',confirmed)
        self.assertEqual(response.status_code,400)
        self.assertIn('enabled machine rate',response.text)
        self.assertFalse(any(name=='admin_get_editorlm_credit_admin_operation' for name,_ in self.calls))

    def test_preview_is_read_only_apply_sends_exact_credits_and_same_operation(self):
        for action in ("credit_plan", "credits"):
            preview = self.post("/admin/plans/preview", self.proposal(action))
            self.assertEqual(preview.status_code, 200)
            confirmed = self.confirmed(preview)
            mutations_before = len([name for name, _ in self.calls if name in {"admin_put_editorlm_credit_plan", "admin_grant_editorlm_credits"}])
            result = self.post("/admin/plans/apply", confirmed)
            self.assertEqual(result.status_code, 303)
            mutations = [(name, args) for name, args in self.calls if name in {"admin_put_editorlm_credit_plan", "admin_grant_editorlm_credits"}]
            self.assertEqual(len(mutations), mutations_before + 1)
            self.assertEqual(mutations[-1][1]["p_credits"], self.proposal(action)["credits"])
            self.assertEqual(mutations[-1][1]["p_action_id"], USER)
            self.assertNotIn("p_tokens", mutations[-1][1])

    def test_account_grants_and_plan_choices_use_credits_without_scaling_counts(self):
        self.catalog["account"] = {"id": OTHER, "status": "active", "assignment": None, "gifts": [],
            "credit": {"available_credit_units": "1000001", "reserved_credit_units": "1", "used_credit_units": "1",
                "allocations": [{"id": USER, "kind": "manual", "credit_units": "1000003", "available_credit_units": "1000001",
                                 "used_credit_units": "1", "reserved_credit_units": "1", "expires_at": "2030-01-01T00:00:00Z"}]}}
        page = self.client.get("/admin/plans?account=" + OTHER)
        self.assertEqual(page.status_code, 200)
        for shown in ("1.000003", "1.000001", "0.000001", "400.000001", 'name="credits"', 'value="credits"'):
            self.assertIn(shown, page.text)
        self.assertNotIn("tokens", page.text.lower())

    def test_paid_allocations_are_distinct_and_only_topups_allow_an_unset_end(self):
        lot = {"id": USER, "kind": "subscription", "credit_units": "1000000", "available_credit_units": "1000000",
               "used_credit_units": "0", "reserved_credit_units": "0", "expires_at": "2030-01-01T00:00:00Z"}
        self.catalog["account"] = {"id": OTHER, "status": "active", "assignment": None, "gifts": [],
            "credit": {"available_credit_units": "2000000", "reserved_credit_units": "0", "used_credit_units": "0",
                       "allocations": [lot, lot | {"id": OTHER, "kind": "topup", "expires_at": None}]}}
        page = self.client.get("/admin/plans?account=" + OTHER)
        self.assertEqual(page.status_code, 200)
        self.assertIn("Subscription", page.text)
        self.assertIn("Purchased credits", page.text)
        self.assertIn("While the subscription continues", page.text)
        self.assertNotIn("Manual gift</td>", page.text)
        lot["expires_at"] = None
        with self.assertRaises(AccountFault):
            self.gateway.admin_plans("fixture-access", OTHER)

    def test_explicit_zero_plan_is_valid_but_zero_gift_is_rejected_before_mutation(self):
        preview = self.post("/admin/plans/preview", self.proposal() | {"credits": "0"})
        self.assertEqual(preview.status_code, 200)
        self.assertEqual(self.post("/admin/plans/apply", self.confirmed(preview)).status_code, 303)
        before = len(self.calls)
        self.assertEqual(self.post("/admin/plans/preview", self.proposal("credits") | {"credits": "0"}).status_code, 400)
        self.assertFalse(any(name == "admin_grant_editorlm_credits" for name, _ in self.calls[before:]))

    def test_mfa_csrf_invalid_precision_and_wrong_unit_actions_do_not_mutate(self):
        self.mfa = True
        self.assertEqual(self.post("/admin/plans/preview", self.proposal()).status_code, 303)
        self.mfa = False
        self.assertEqual(self.post("/admin/plans/preview", self.proposal() | {"csrf": "invalid"}).status_code, 403)
        for amount in ("", "NaN", "1e2", "0.0000001", "-1"):
            self.assertNotEqual(self.post("/admin/plans/preview", self.proposal() | {"credits": amount}).status_code, 200)
        old = self.proposal(); old["action"] = "plan"; old["tokens"] = old.pop("credits")
        self.assertEqual(self.post("/admin/plans/preview", old).status_code, 403)
        self.assertFalse(any(name.startswith("admin_put_") for name, _ in self.calls))

    def test_uncertain_grant_uses_bound_receipt_and_does_not_recreate_a_gift(self):
        confirmed = self.confirmed(self.post("/admin/plans/preview", self.proposal("credits")))
        self.failure = "account_service_unavailable"
        self.receipt = {"state": "committed", "result": {"unit": "credits", "allocation_id": USER, "credits": "0.000001", "expires_at": "2030-01-01T00:00:00Z"}}
        self.assertEqual(self.post("/admin/plans/apply", confirmed).status_code, 303)
        name, args = self.calls[-1]
        self.assertEqual(name, "admin_get_editorlm_credit_admin_operation")
        self.assertEqual(args["p_payload"], json.loads(confirmed["payload"]))
        self.assertEqual(args["p_action_id"], USER)
        self.receipt["result"]["credits"] = "1"
        retry = self.post("/admin/plans/apply", confirmed)
        self.assertEqual(retry.status_code, 503)
        self.assertEqual(self.confirmed(retry)["action_id"], USER)

    def test_catalog_rejects_mixed_units_and_action_result_rejects_wrong_grant(self):
        self.catalog["plans"][0]["tokens"] = 400
        with self.assertRaises(AccountFault):
            self.gateway.admin_plans("fixture-access")
        data = {"account_id": OTHER, "credits": "0.000001", "expires_at": "2030-01-01T00:00:00Z"}
        for changed in ({"unit": "tokens"}, {"credits": "1"}, {"allocation_id": OTHER}, {"expires_at": "2029-01-01T00:00:00Z"}):
            result = {"unit": "credits", "credits": data["credits"], "allocation_id": USER, "expires_at": data["expires_at"]} | changed
            with self.assertRaises(AccountFault):
                self.gateway._credit_action_confirmation(result, "credits", data, USER)

    def test_credit_trial_launch_requires_marked_and_current_legal_versions(self):
        draft = {"csrf": self.csrf, "action": "enable_credit_trials", "action_id": USER, "reason": "Reviewed credit trial launch",
                 "terms_version": "credit-terms-v1", "privacy_version": "credit-privacy-v1"}
        preview = self.post("/admin/plans/preview", draft)
        self.assertEqual(preview.status_code, 200)
        confirmed = self.confirmed(preview)
        self.assertFalse(any(name == "admin_enable_editorlm_credit_trials" for name, _ in self.calls))
        self.assertEqual(self.post("/admin/plans/apply", confirmed).status_code, 303)
        before = len(self.calls)
        self.legal["terms"]["version"] = "credit-terms-v2"
        self.assertEqual(self.post("/admin/plans/apply", confirmed).status_code, 400)
        self.legal["terms"]["version"] = "credit-terms-v1"
        self.legal["privacy"].pop("balance_unit")
        self.assertEqual(self.post("/admin/plans/apply", confirmed).status_code, 400)
        self.assertFalse(any(name == "admin_enable_editorlm_credit_trials" for name, _ in self.calls[before:]))

    def test_unknown_credit_launch_retries_same_action_without_unbound_receipt_confirmation(self):
        draft = {"csrf": self.csrf, "action": "enable_credit_trials", "action_id": USER, "reason": "Reviewed credit trial launch",
                 "terms_version": "credit-terms-v1", "privacy_version": "credit-privacy-v1"}
        confirmed = self.confirmed(self.post("/admin/plans/preview", draft))
        self.failure = "account_service_unavailable"
        response = self.post("/admin/plans/apply", confirmed)
        self.assertEqual(response.status_code, 503)
        self.assertEqual(self.confirmed(response)["action_id"], USER)
        self.assertFalse(any("operation" in name for name, _ in self.calls))


if __name__ == "__main__":
    unittest.main()
