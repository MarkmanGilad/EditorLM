import hashlib
import json
import unittest
from contextlib import contextmanager
from datetime import datetime, timezone
from uuid import uuid4

from trial_identity import TrialFault, TrialIdentity, group_code_hash, new_group_code, GROUP_CODE_ALPHABET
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

    def test_short_codes_normalize_case_without_changing_issued_long_codes(self):
        self.assertEqual(group_code_hash("ab2jk9"), group_code_hash("AB2JK9"))
        self.assertEqual(group_code_hash("aB2Jk9"), group_code_hash("AB2JK9"))
        for formatted in (" AB2JK9 ", "ab2-jk9", "a b2\tJk9\n"):
            self.assertEqual(group_code_hash(formatted), group_code_hash("AB2JK9"))
        legacy = "a-b_" + "x" * 39
        self.assertEqual(group_code_hash(legacy), hashlib.sha256(
            ("editorlm-trial-group-v1\0" + legacy).encode("ascii")).hexdigest())
        self.assertEqual(group_code_hash("x" * 43), hashlib.sha256(
            ("editorlm-trial-group-v1\0" + "x" * 43).encode("ascii")).hexdigest())
        self.assertNotEqual(group_code_hash("x" * 43), group_code_hash("X" * 43))
        for value in ("ABO234", "ABI234", "ABL234", "AB0234", "AB1234", "ＡB2JK9"):
            with self.assertRaises(TrialFault):
                group_code_hash(value)
        for _ in range(100):
            code = new_group_code()
            self.assertEqual(len(code), 6)
            self.assertTrue(all(char in GROUP_CODE_ALPHABET for char in code))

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
        service = TrialService(self.store, self.provider, None, rate_key=b"r" * 32)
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
        service = TrialService(self.store, self.provider, None, rate_key=b"r" * 32)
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


class GroupCodeRateTests(unittest.TestCase):
    def setUp(self):
        from test_auth import MemoryStore
        self.now = 100000.0
        self.store = MemoryStore(lambda: self.now)
        self.user = {"id": str(uuid4()), "email": "verified@example.invalid", "email_confirmed_at": "now"}
        self.provider = type("Provider", (), {"verified_user": lambda _, token: self.user})()
        self.service = TrialService(self.store, self.provider, None, rate_key=b"r" * 32)
        self.calls = []
        def call(query, values):
            self.calls.append((query, values))
            raise TrialFault("trial_group_unavailable")
        self.service._call = call

    def check(self, code="AB2JK9", expected="trial_group_unavailable"):
        with self.assertRaises(TrialFault) as raised:
            self.service.preview("access", code, source="203.0.113.20")
        self.assertEqual(raised.exception.code, expected)

    def test_failed_and_malformed_guesses_count_and_window_recovers(self):
        for _ in range(5):
            self.check()
            self.check("bad")
        self.assertEqual(len(self.calls), 5)
        self.check(expected="trial_group_rate_limited")
        self.now += 900
        self.check()
        self.assertEqual(len(self.calls), 6)

    def test_account_bucket_survives_new_service_and_access_token(self):
        for _ in range(10):
            self.check()
        another = TrialService(self.store, self.provider, None, rate_key=b"r" * 32)
        another._call = self.service._call
        with self.assertRaises(TrialFault) as raised:
            another.preview("different-access", "ab2jk9", source="203.0.113.20")
        self.assertEqual(raised.exception.code, "trial_group_rate_limited")
        self.assertEqual(len(self.calls), 10)

    def test_daily_layer_survives_short_windows(self):
        for _ in range(3):
            for _ in range(10):
                self.check()
            self.now += 3600
        self.check(expected="trial_group_rate_limited")
        self.now += 86400
        self.check()

    def test_network_limit_spans_accounts_and_recovers(self):
        for _ in range(30):
            self.user["id"] = str(uuid4())
            self.check()
        self.user["id"] = str(uuid4())
        self.check(expected="trial_group_rate_limited")
        self.now += 3600
        self.check()

    def test_global_alarm_does_not_block_and_emergency_recovers(self):
        with self.assertLogs("trial_service", level="WARNING") as messages:
            for i in range(3000):
                self.user["id"] = str(uuid4())
                with self.assertRaises(TrialFault) as raised:
                    self.service.preview("access", "AB2JK9", source=f"2001:db8::{i+1:x}")
                self.assertEqual(raised.exception.code, "trial_group_unavailable")
                if i == 299:
                    self.assertFalse(self.service.group_code_alert()["emergency"])
        self.assertEqual(messages.output, ["WARNING:trial_service:trial_group_attack_alert", "WARNING:trial_service:trial_group_emergency"])
        self.assertTrue(self.service.group_code_alert()["emergency"])
        self.user["id"] = str(uuid4())
        with self.assertRaises(TrialFault) as raised:
            self.service.preview("access", "AB2JK9", source="2001:db8::ffff")
        self.assertEqual(raised.exception.code, "trial_group_rate_limited")
        self.assertEqual(len(self.calls), 3000)
        self.now += 3600
        self.check()
        self.assertIsNone(self.service.group_code_alert())

    def test_success_reload_and_non_group_preview_do_not_spend_budget(self):
        self.service._call = lambda query, values: (self.calls.append((query, values)) or {"state": "existing_account"})
        for _ in range(50):
            self.service.preview("access", "ab2-jk9 ", source="203.0.113.20")
        self.assertEqual(self.calls[-1][1][2], group_code_hash("AB2JK9"))
        self.assertEqual(self.store.rates, {})
        for _ in range(10):
            self.service._call = lambda query, values: (_ for _ in ()).throw(TrialFault("trial_group_unavailable"))
            self.check()
        self.service._call = lambda query, values: {"state": "existing_account"}
        self.check(expected="trial_group_rate_limited")
        self.assertEqual(self.service.preview("access"), {"state": "existing_account"})

    def test_outage_and_ineligible_account_do_not_count_as_wrong_code(self):
        for error in ("trial_service_unavailable", "account_inactive", "trial_transfer_conflict"):
            self.service._call = lambda query, values: (_ for _ in ()).throw(TrialFault(error))
            self.check(expected=error)
        self.assertEqual(self.store.rates, {})

    def test_ipv4_mapped_ipv6_uses_the_same_network_budget(self):
        for _ in range(30):
            self.user["id"] = str(uuid4())
            self.check()
        self.user["id"] = str(uuid4())
        with self.assertRaises(TrialFault) as raised:
            self.service.preview("access", "AB2JK9", source="::ffff:203.0.113.20")
        self.assertEqual(raised.exception.code, "trial_group_rate_limited")
        self.assertEqual(raised.exception.rate_scope, "network")
        self.assertEqual(raised.exception.retry_after, 3600)

    def test_missing_untrusted_or_invalid_address_fails_closed_without_verifying(self):
        for source in (None, "bad", "203.0.113.20, 203.0.113.21"):
            with self.assertRaises(TrialFault) as raised:
                self.service.preview("access", "AB2JK9", source=source)
            self.assertEqual(raised.exception.code, "trial_service_unavailable")
        self.assertEqual(self.calls, [])
        self.check()
        self.assertNotIn("203.0.113.20", repr(self.store.rates))

    def test_parallel_guesses_share_the_same_atomic_budget(self):
        from concurrent.futures import ThreadPoolExecutor
        def attempt(_):
            try:
                self.service.preview("access", "AB2JK9", source="203.0.113.20")
            except TrialFault as error:
                return error.code
        with ThreadPoolExecutor(max_workers=8) as pool:
            outcomes = list(pool.map(attempt, range(24)))
        self.assertEqual(outcomes.count("trial_group_unavailable"), 10)
        self.assertEqual(outcomes.count("trial_group_rate_limited"), 14)
        self.assertEqual(len(self.calls), 10)

    def test_activation_and_transfer_cannot_bypass_preview_budget(self):
        from test_website_signin import CURRENT, OFFER
        for _ in range(10):
            self.check()
        approval = dict(action_id=str(uuid4()), offer={**OFFER, "selection": "group"},
            terms_version="v1", privacy_version="v1", accepted_at=datetime.now(timezone.utc), group_code="AB2JK9", source="203.0.113.20")
        self.service.identity = TrialIdentity("v1", {"v1": b"k" * 32})
        for method, extra in [(self.service.activate, {}), (self.service.transfer, {"current": CURRENT})]:
            with self.assertRaises(TrialFault) as raised:
                method("access", **approval, **extra)
            self.assertEqual(raised.exception.code, "trial_group_rate_limited")
        self.assertEqual(len(self.calls), 10)
