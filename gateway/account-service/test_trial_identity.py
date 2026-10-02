import hashlib
import json
import unittest
from contextlib import contextmanager
from datetime import datetime, timezone
from uuid import uuid4

from trial_identity import TrialFault, TrialIdentity, group_code_hash
from trial_service import TrialService


class TrialIdentityTests(unittest.TestCase):
    def test_normalization_preserves_plus_and_dots_and_keys_are_domain_separated(self):
        identity = TrialIdentity("v1", {"v1": b"a" * 32})
        normal = identity.verified_identity("User@example.invalid")
        self.assertEqual(normal, identity.verified_identity("user@EXAMPLE.INVALID"))
        self.assertNotEqual(normal, identity.verified_identity("us.er@example.invalid"))
        self.assertNotEqual(normal, identity.verified_identity("user+tag@example.invalid"))
        self.assertNotEqual(normal[0]["digest"], normal[0]["key_check"])
        self.assertNotEqual(normal[0]["digest"], hashlib.sha256(b"user@example.invalid").hexdigest())
        self.assertNotIn("example.invalid", json.dumps(normal))
        self.assertNotIn("a" * 32, repr(identity))

    def test_rotation_checks_all_retained_keys_and_missing_configuration_is_not_replaced(self):
        old = TrialIdentity("old", {"old": b"o" * 32})
        rotated = TrialIdentity("new", {"old": b"o" * 32, "new": b"n" * 32})
        items = rotated.verified_identity("one@example.invalid")
        self.assertIn(old.verified_identity("one@example.invalid")[0], items)
        for active, keys in [("absent", {"v1": b"a" * 32}), ("v1", {}), ("v1", {"v1": b"a"}),
                             ("v1", {"v1": "a" * 32}), ("bad key", {"bad key": b"a" * 32})]:
            with self.assertRaises(TrialFault):
                TrialIdentity(active, keys)

    def test_group_code_hash_rejects_invalid_input_instead_of_falling_back(self):
        self.assertIsNone(group_code_hash(None))
        self.assertEqual(len(group_code_hash("x" * 43)), 64)
        for code in ("", "12345", "x" * 44, " " + "x" * 43, True):
            with self.assertRaises(TrialFault):
                group_code_hash(code)


class TrialServiceTests(unittest.TestCase):
    def setUp(self):
        self.user = {"id": str(uuid4()), "email": "Verified@example.invalid", "email_confirmed_at": "2026-10-02T00:00:00Z"}
        self.calls = []
        self.result = {"state": "trial_activated"}
        self.provider = type("Provider", (), {"verified_user": lambda _, token: self.user})()
        owner = self

        class Connection:
            def execute(self, query, values):
                owner.calls.append((query, values))
                return self

            def fetchone(self):
                return (owner.result,)

        class Store:
            @contextmanager
            def transaction(self):
                yield type("Transaction", (), {"connection": Connection()})()

        self.store = Store()
        self.identity = TrialIdentity("v1", {"v1": b"k" * 32})
        self.service = TrialService(self.store, self.provider, self.identity)
        self.approval = dict(action_id=str(uuid4()), offer={"plan_id": str(uuid4()), "revision": 1, "selection": "default"},
                             terms_version="terms-1", privacy_version="privacy-1", accepted_at=datetime.now(timezone.utc))
        self.result.update(assignment_id=self.approval["action_id"], plan_id=self.approval["offer"]["plan_id"], revision=1,
                           tokens=500000, starts_at="2026-10-02T12:00:00Z", ends_at="2026-11-02T12:00:00Z")

    def test_only_verified_provider_identity_reaches_sql_and_client_cannot_choose_digest(self):
        self.service.activate("access", **self.approval)
        query, values = self.calls[0]
        self.assertEqual(values[:2], (self.user["id"], self.user["email"]))
        self.assertEqual(values[-2].obj, self.identity.verified_identity(self.user["email"]))
        self.assertIn("editorlm_web.activate_trial", query)
        self.assertNotIn("Verified", query)
        self.assertNotIn("k" * 32, repr(values))
        self.user["email_confirmed_at"] = None
        with self.assertRaises(TrialFault):
            self.service.activate("access", **self.approval)
        self.assertEqual(len(self.calls), 1)

    def test_missing_key_blocks_activation_but_not_existing_account_preview(self):
        service = TrialService(self.store, self.provider, None)
        self.result = {"state": "existing_account"}
        self.assertEqual(service.preview("access"), self.result)
        with self.assertRaises(TrialFault) as raised:
            service.activate("access", **self.approval)
        self.assertEqual(raised.exception.code, "trial_identity_unavailable")
        self.assertEqual(len(self.calls), 2)
        self.assertIn("report_trial_identity_failure", self.calls[1][0])
        self.assertEqual(self.calls[1][1], ("trial_identity_unavailable",))

    def test_transfer_preserves_dates_and_never_requires_or_forwards_eligibility_keys(self):
        from test_website_signin import CURRENT, OFFER
        offer = {**OFFER, "selection": "invitation"}
        service = TrialService(self.store, self.provider, None)
        self.result = {"state": "trial_transfer_available", "current": CURRENT, "offers": [offer], "choice_required": False,
                       "terms_version": "terms-1", "privacy_version": "privacy-1"}
        self.assertEqual(service.preview("access")["current"], CURRENT)
        self.result = {"state": "trial_transferred", "assignment_id": CURRENT["assignment_id"], "plan_id": offer["plan_id"],
                       "revision": 1, "starts_at": CURRENT["starts_at"], "ends_at": CURRENT["ends_at"], "tokens": 0}
        approval = {**self.approval, "offer": offer, "current": CURRENT}
        self.assertEqual(service.transfer("access", **approval)["tokens"], 0)
        self.assertIn("editorlm_web.transfer_trial", self.calls[-1][0])
        self.assertEqual(self.calls[-1][1][7].obj, CURRENT)
        self.assertNotIn("digest", repr(self.calls))
        self.result = {**self.result, "tokens": 1}
        with self.assertRaises(TrialFault):
            service.transfer("access", **approval)

    def test_invalid_terms_or_offer_never_reaches_database(self):
        for change in [{"terms_version": None}, {"accepted_at": datetime.now()}, {"offer": {}},
                       {"offer": {**self.approval["offer"], "revision": True}}]:
            with self.assertRaises(TrialFault):
                self.service.activate("access", **{**self.approval, **change})
        self.assertEqual(self.calls, [])

    def test_malformed_response_and_auth_outage_cannot_be_reported_as_success_or_zero_credit(self):
        from auth_provider import AuthFault
        for result in [{}, {"state": "trial_activated"}, {**self.result, "tokens": True},
                       {**self.result, "ends_at": "2026-09-01T00:00:00Z"}]:
            self.result = result
            with self.assertRaises(TrialFault):
                self.service.activate("access", **self.approval)
        for result in [{}, {"state": "trial_available", "offers": []}, {"state": "trial_available", "offers": [None]}]:
            self.result = result
            with self.assertRaises(TrialFault):
                self.service.preview("access")
        def unavailable(token):
            raise AuthFault()
        self.provider.verified_user = unavailable
        with self.assertRaises(TrialFault) as failure:
            self.service.preview("access")
        self.assertEqual(failure.exception.code, "trial_service_unavailable")
