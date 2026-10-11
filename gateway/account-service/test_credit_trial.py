"""Credit trials retain verified identity, exact offers, consent and retry state."""
import copy
import html
import re
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient

from test_credit_account import envelope
import test_trial_identity as trial_fixtures
import test_website_signin as website_fixtures
from test_website_signin import CURRENT, OFFER, Trials, LEGAL
from trial_identity import TrialFault
from trial_service import TrialService
from web_app import create_app


def credit_offer(units="400125001", revision=1):
    return {key: value for key, value in OFFER.items() if key != "tokens"} | {
        "credit_units": units, "revision": revision, "duration_unit": "day", "duration_count": 14}


class CreditTrialServiceTests(unittest.TestCase):
    def setUp(self):
        trial_fixtures.TrialServiceTests.setUp(self)
        self.service = TrialService(self.store, self.provider, self.identity, ledger_unit="microcredits")
        self.approval["offer"] = credit_offer()
        self.result = envelope(state="trial_activated", assignment_id=self.approval["action_id"],
            plan_id=OFFER["plan_id"], revision=1, credit_units="400125001", starts_at=CURRENT["starts_at"], ends_at=CURRENT["ends_at"])

    def test_verified_identity_and_same_offer_reach_the_credit_function(self):
        result = self.service.activate("access", **self.approval)
        self.assertEqual(result["credit_units"], "400125001")
        query, values = self.calls[0]
        self.assertIn("editorlm_web.activate_credit_trial", query)
        self.assertEqual(values[:2], (self.user["id"], self.user["email"]))
        self.assertEqual(values[-2].obj, self.identity.verified_identity(self.user["email"]))
        self.assertEqual(values[5:7], (OFFER["plan_id"], 1))

    def test_website_cannot_mix_legacy_accounts_with_credit_trials(self):
        with self.assertRaisesRegex(ValueError, "accounting_contract_mismatch"):
            create_app(None, "https://app.editorlm.com", SimpleNamespace(ledger_unit="tokens"), trials=self.service)

    def test_preview_rejects_missing_units_float_or_mixed_token_fields(self):
        good = envelope(state="trial_available", offers=[credit_offer()], choice_required=False, terms_version="terms-1", privacy_version="privacy-1")
        self.result = good
        self.assertEqual(self.service.preview("access")["offers"][0]["credit_units"], "400125001")
        self.assertIn("preview_credit_trial", self.calls[-1][0])
        for invalid in [good | {"balance_unit": "tokens"}, good | {"units_per_credit": 1000000},
                        good | {"offers": [credit_offer() | {"credit_units": 400125001}]},
                        good | {"offers": [credit_offer() | {"tokens": 400}]}]:
            self.result = invalid
            with self.assertRaises(TrialFault):
                self.service.preview("access")

    def test_activation_never_accepts_a_different_grant_or_revision(self):
        good = self.result
        for changes in [{"credit_units": "400125002"}, {"credit_units": 400125001}, {"revision": 2},
                        {"tokens": 400}, {"balance_unit": "tokens"}, {"plan_id": self.user["id"]}]:
            self.result = good | changes
            with self.assertRaises(TrialFault):
                self.service.activate("access", **self.approval)
        before = len(self.calls)
        with self.assertRaises(TrialFault):
            self.service.activate("access", **(self.approval | {"offer": credit_offer() | {"tokens": 400}}))
        self.assertEqual(len(self.calls), before)

    def test_credit_transfer_preserves_dates_and_cannot_mint_a_new_grant(self):
        offer = credit_offer() | {"selection": "invitation"}
        self.result = envelope(state="trial_transferred", assignment_id=CURRENT["assignment_id"], plan_id=offer["plan_id"],
                               revision=1, credit_units="0", starts_at=CURRENT["starts_at"], ends_at=CURRENT["ends_at"])
        approval = self.approval | {"offer": offer, "current": CURRENT}
        self.assertEqual(self.service.transfer("access", **approval)["credit_units"], "0")
        self.assertIn("transfer_credit_trial", self.calls[-1][0])
        self.assertEqual(self.calls[-1][1][7].obj, CURRENT)
        self.result["credit_units"] = "1"
        with self.assertRaises(TrialFault):
            self.service.transfer("access", **approval)


class CreditTrials(Trials):
    ledger_unit = "microcredits"

    def __init__(self):
        super().__init__()
        self.offer = credit_offer()

    def preview(self, *args, **kwargs):
        return envelope(state="trial_available", offers=[copy.deepcopy(self.offer)], choice_required=False,
                        terms_version="v1", privacy_version="v1")

    def activate(self, access, **kwargs):
        self.activations.append(kwargs)
        return envelope(state="trial_activated", credit_units=kwargs["offer"]["credit_units"], ends_at=CURRENT["ends_at"])


class CreditTrialWebsiteTests(unittest.TestCase):
    setUp = website_fixtures.WebsiteTests.setUp
    tearDown = website_fixtures.WebsiteTests.tearDown
    form = website_fixtures.WebsiteTests.form
    send = website_fixtures.WebsiteTests.send
    complete = website_fixtures.WebsiteTests.complete

    def new_client(self):
        self.trials = CreditTrials()
        self.legal = {kind: item | {"balance_unit": "microcredits"} for kind, item in LEGAL.items()}
        return TestClient(create_app(self.flow, self.origin, trials=self.trials,
            website_options={"site_key": "0xValidSiteKey", "legal": self.legal}), base_url=self.origin,
            follow_redirects=False, client=("203.0.113.9", 34567))

    def approval(self, page):
        fields = {key: html.unescape(value) for key, value in re.findall(r'<input type="hidden" name="([^"]+)" value="([^"]*)"', page.text)}
        return fields | {"selection": "default", "consent": "yes"}

    def activate(self, fields):
        return self.client.post("/register/trial", headers={"origin": self.origin}, data=fields)

    def test_credit_signup_discloses_azure_before_email_and_verification(self):
        for locale in ("he", "en"):
            with self.subTest(locale=locale):
                page = self.form(locale=locale)
                self.assertEqual(page.status_code, 200)
                notice = re.search(r'<p id="signin-privacy-notice">(.*?)</p>', page.text).group(1)
                self.assertIn("Microsoft Azure", notice)
                self.assertIn("Supabase", notice)
                self.assertIn("Resend", notice)
                self.assertIn("Cloudflare Turnstile", notice)
                self.assertNotIn("Render", notice)
                self.assertIn('href="https://editorlm.com/privacy/v1"', notice)
                self.assertLess(page.text.index(notice), page.text.index('name="email"'))
                self.assertLess(page.text.index(notice), page.text.index('class="cf-turnstile"'))

    def test_display_and_grant_use_exact_configured_quantity_and_never_promise_hours(self):
        self.form(); self.complete()
        page = self.client.get("/register/trial")
        self.assertEqual(page.status_code, 200)
        self.assertIn("400.125001 credits; 14 days", page.text)
        self.assertIn("no number of hours is promised", page.text)
        self.assertNotIn("Local files", page.text)
        self.assertNotIn("tokens", page.text)
        fields = self.approval(page)
        self.assertEqual(self.activate(fields).status_code, 303)
        result = self.client.get("/register/trial")
        self.assertIn("400.125001 credits granted", result.text)
        self.assertEqual(self.activate(fields).status_code, 303)
        self.assertEqual(len(self.trials.activations), 1)

    def test_changed_offer_requires_new_review_before_grant(self):
        self.form(); self.complete()
        old = self.approval(self.client.get("/register/trial"))
        self.trials.offer = credit_offer("500000001", 2)
        new = self.approval(self.client.get("/register/trial"))
        self.assertNotEqual(old["review_id"], new["review_id"])
        self.assertEqual(self.activate(old).status_code, 409)
        self.assertEqual(len(self.trials.activations), 0)
        self.assertEqual(self.activate(new).status_code, 303)
        self.assertEqual(self.trials.activations[0]["offer"]["credit_units"], "500000001")

    def test_unmarked_legal_documents_cannot_authorize_a_credit_trial(self):
        self.legal["terms"].pop("balance_unit")
        self.form(); self.complete()
        page = self.client.get("/register/trial")
        self.assertEqual(page.status_code, 503)
        self.assertNotIn('name="consent"', page.text)
        self.assertEqual(self.trials.activations, [])

    def test_historical_and_review_terms_cannot_be_relabeled_as_credit_terms(self):
        self.form(); self.complete()
        original = dict(self.legal["terms"])
        for url in ("https://editorlm.com/legal/trial-terms-2026-10-03-v1",
                    "https://editorlm.com/legal/%74rial-terms-2026-10-03-v1",
                    "https://editorlm.com/legal/cloud-trial-terms-2026-10-10-draft1",
                    "https://editorlm.com/legal/06_Cloud_Trial_Terms_Candidate_HE_EN.html"):
            with self.subTest(url=url):
                self.legal["terms"] = original | {"url": url}
                page = self.client.get("/register/trial")
                self.assertEqual(page.status_code, 503)
                self.assertNotIn('name="consent"', page.text)
                self.assertEqual(self.trials.activations, [])

    def test_review_privacy_blocks_cached_signup_before_sending_email(self):
        self.form()
        self.legal["privacy"]["url"] = "https://editorlm.com/legal/cloud-trial-privacy-2026-10-10-draft1"
        page = self.client.get("/auth/website")
        self.assertEqual(page.status_code, 503)
        self.assertNotIn('name="email"', page.text)
        self.assertEqual(self.send().status_code, 503)
        self.assertEqual(self.provider.sent, [])

    def test_document_change_after_review_requires_fresh_consent_before_first_activation(self):
        self.form(); self.complete()
        old = self.approval(self.client.get("/register/trial"))
        self.legal["terms"]["url"] = "https://editorlm.com/terms/current-credit-terms"
        self.assertEqual(self.activate(old).status_code, 503)
        self.assertEqual(self.trials.activations, [])
        page = self.client.get("/register/trial")
        self.assertIn(self.legal["terms"]["url"], page.text)
        new = self.approval(page)
        self.assertNotEqual(new["review_id"], old["review_id"])
        self.assertEqual(self.activate(new).status_code, 303)
        self.assertEqual(len(self.trials.activations), 1)

    def test_uncertain_activation_retains_original_offer_consent_and_operation(self):
        self.form(); self.complete()
        fields = self.approval(self.client.get("/register/trial"))
        with patch.object(self.trials, "activate", side_effect=TrialFault("trial_service_unavailable")) as failed:
            self.assertEqual(self.activate(fields).status_code, 503)
        original = failed.call_args.kwargs
        original_terms_url = self.legal["terms"]["url"]
        self.legal["terms"]["url"] = "https://editorlm.com/terms/changed-after-acceptance"
        self.trials.offer = credit_offer("600000000", 3)
        retry = self.client.get("/register/trial")
        self.assertIn("400.125001", retry.text)
        self.assertIn(original_terms_url, retry.text)
        self.assertNotIn(self.legal["terms"]["url"], retry.text)
        self.assertEqual(self.activate(self.approval(retry)).status_code, 303)
        saved = self.trials.activations[0]
        for key in ("action_id", "accepted_at", "offer", "terms_version", "privacy_version"):
            self.assertEqual(saved[key], original[key])


if __name__ == "__main__":
    unittest.main()
