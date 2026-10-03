"""Production launch uses existing admin MFA, audited RPC and fixed legal versions."""
import json
from types import SimpleNamespace
import unittest
from uuid import uuid4

import httpx
import test_admin_web as fixtures


class TrialLaunchAdminTests(unittest.TestCase):
    post = fixtures.AdminWebTests.post
    elevate = fixtures.AdminWebTests.elevate
    confirmed = staticmethod(fixtures.PlanAdminTests.confirmed)

    def setUp(self):
        self.trials = SimpleNamespace(identity=object())
        self.website_options = {"site_key": "public-key-fixture", "legal": {
            "terms": {"version": "terms-fixture-v1", "url": "https://app.editorlm.com/legal/terms-fixture"},
            "privacy": {"version": "privacy-fixture-v1", "url": "https://app.editorlm.com/legal/privacy-fixture"},
        }}
        self.bad_receipt = False
        fixtures.PlanAdminTests.setUp(self)

    def rpc(self, request):
        name = request.url.path.rsplit("/", 1)[-1]
        if name != "admin_enable_editorlm_web_trials":
            return fixtures.PlanAdminTests.rpc(self, request)
        args, token = json.loads(request.content), request.headers["authorization"]
        self.calls.append((name, args, token))
        if not self.admin or token != "Bearer mfa-access":
            return httpx.Response(400, json={"message": "admin_mfa_required"})
        if name in self.faults:
            return httpx.Response(400, json={"message": self.faults[name]})
        return httpx.Response(200, json={"web_trial_mode": not self.bad_receipt,
            "terms_version": args["p_terms_version"], "privacy_version": args["p_privacy_version"]})

    def draft(self):
        return {"csrf": self.csrf, "action": "enable_trials", "action_id": str(uuid4()),
                "reason": "Approved coordinated trial launch", "terms_version": "terms-fixture-v1",
                "privacy_version": "privacy-fixture-v1"}

    def launches(self):
        return [(args, token) for name, args, token in self.calls if name == "admin_enable_editorlm_web_trials"]

    def test_launch_requires_mfa_origin_csrf_and_explicit_confirmation(self):
        self.assertEqual(self.post("/admin/plans/preview", self.draft()).status_code, 403)
        self.admin = True
        self.assertEqual(self.post("/admin/plans/preview", self.draft()).headers["location"], "/admin/mfa")
        self.elevate()
        draft = self.draft()
        self.assertEqual(self.client.post("/admin/plans/preview", data=draft).status_code, 403)
        self.assertEqual(self.post("/admin/plans/preview", {**draft, "csrf": "wrong"}).status_code, 403)
        preview = self.post("/admin/plans/preview", draft)
        self.assertEqual(preview.status_code, 200)
        self.assertIn("permanently replaces", preview.text)
        self.assertIn("terms-fixture-v1", preview.text)
        self.assertEqual(self.launches(), [])
        confirmed = self.confirmed(preview)
        self.assertEqual(self.post("/admin/plans/apply", {**confirmed, "confirmed": "no"}).status_code, 403)
        self.assertEqual(self.launches(), [])
        self.assertEqual(self.post("/admin/plans/apply", confirmed).status_code, 303)
        args, token = self.launches()[0]
        self.assertEqual(token, "Bearer mfa-access")
        self.assertEqual(args, {"p_terms_version": draft["terms_version"], "p_privacy_version": draft["privacy_version"],
                               "p_action_id": draft["action_id"], "p_reason": draft["reason"]})

    def test_changed_or_forged_legal_versions_are_rejected_before_rpc(self):
        self.elevate()
        confirmed = self.confirmed(self.post("/admin/plans/preview", self.draft()))
        forged = {**confirmed, "payload": json.dumps({"terms_version": "invented", "privacy_version": "privacy-fixture-v1"})}
        self.assertEqual(self.post("/admin/plans/apply", forged).status_code, 400)
        self.website_options["legal"]["terms"]["version"] = "terms-fixture-v2"
        self.assertEqual(self.post("/admin/plans/apply", confirmed).status_code, 400)
        self.assertEqual(self.launches(), [])

    def test_configuration_absence_and_sql_prerequisites_do_not_look_like_success(self):
        self.elevate()
        confirmed = self.confirmed(self.post("/admin/plans/preview", self.draft()))
        self.faults["admin_enable_editorlm_web_trials"] = "trial_launch_not_ready"
        response = self.post("/admin/plans/apply", confirmed)
        self.assertEqual(response.status_code, 400)
        self.assertIn("public default plan", response.text)
        self.calls.clear()
        self.website_options["legal"].clear()
        self.assertEqual(self.post("/admin/plans/apply", confirmed).status_code, 400)
        self.assertEqual(self.launches(), [])

    def test_unknown_or_invalid_result_keeps_operation_and_checks_receipt(self):
        self.elevate()
        confirmed = self.confirmed(self.post("/admin/plans/preview", self.draft()))
        self.bad_receipt = True
        response = self.post("/admin/plans/apply", confirmed)
        self.assertEqual(response.status_code, 503)
        self.assertEqual(self.confirmed(response)["action_id"], confirmed["action_id"])
        self.assertTrue(any(name == "admin_get_editorlm_plan_operation" for name, _, _ in self.calls))
        self.operation_state = "committed"
        self.assertEqual(self.post("/admin/plans/apply", confirmed).status_code, 303)
