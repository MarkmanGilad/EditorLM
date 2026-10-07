import unittest
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

from auth_provider import AuthFault, AuthSession
from browser_sessions import BrowserFault
from cloud_account_bridge import CloudAccountBridge
from secret_records import record_id
from test_auth import MemoryStore

USER = "77000000-0000-4000-8000-000000000001"
OTHER = "77000000-0000-4000-8000-000000000002"
KEY = "a" * 43


class CloudAccountBridgeTests(unittest.TestCase):
    def setUp(self):
        self.now, self.issued, self.active = 1000, 0, True
        self.owner, self.result_owner = USER, USER
        self.failure = False
        self.logouts = []
        self.store = MemoryStore(lambda: self.now)
        self.context = SimpleNamespace(user_id=USER)
        self.keys = {USER: record_id(KEY), OTHER: record_id("b" * 43)}
        self.bridge = CloudAccountBridge(SimpleNamespace(store=self.store, clock=lambda: self.now),
            SimpleNamespace(create_browser_session=self.issue, logout_local=self.logouts.append), self.read, self.keys)

    def read(self, cookie):
        self.assertEqual(cookie, "encrypted-browser-cookie")
        if not self.active:
            raise BrowserFault("request_not_allowed")
        return SimpleNamespace(user_id=self.owner, access_token="verified-access")

    def issue(self, access):
        self.assertEqual(access, "verified-access")
        self.issued += 1
        if self.failure:
            raise AuthFault("authentication_unavailable")
        return AuthSession("independent-access", "independent-refresh", 3600, self.result_owner)

    def prepare(self):
        self.bridge.prepare(self.context, "encrypted-browser-cookie")

    def test_bound_key_and_recent_website_entry_are_both_required(self):
        self.assertIsNone(self.bridge.redeem(KEY))
        self.prepare()
        for key in ["", "c" * 43, USER, "Bearer " + KEY]:
            with self.assertRaises(BrowserFault):
                self.bridge.redeem(key)
        self.assertIsNone(self.bridge.redeem("b" * 43))
        session = self.bridge.redeem(KEY)
        self.assertEqual(session.user_id, USER)
        self.assertEqual(session.refresh_token, "independent-refresh")
        self.assertIsNone(self.bridge.redeem(KEY))
        self.assertEqual(self.issued, 1)

    def test_expiration_and_key_rotation_invalidate_pending_approval(self):
        self.prepare()
        self.now += 301
        self.assertIsNone(self.bridge.redeem(KEY))
        self.prepare()
        self.keys[USER] = record_id("c" * 43)
        with self.assertRaises(BrowserFault):
            self.bridge.redeem("c" * 43)
        self.assertEqual(self.issued, 0)

    def test_revocation_or_changed_browser_identity_cannot_issue(self):
        for active, owner in [(False, USER), (True, OTHER)]:
            self.prepare()
            self.active, self.owner = active, owner
            with self.assertRaises(BrowserFault):
                self.bridge.redeem(KEY)
            self.assertIsNone(self.bridge.redeem(KEY))
        self.assertEqual(self.issued, 0)

    def test_concurrent_redemption_issues_once(self):
        self.prepare()
        with ThreadPoolExecutor(2) as executor:
            results = list(executor.map(lambda _: self.bridge.redeem(KEY), range(2)))
        self.assertEqual(sum(result is not None for result in results), 1)
        self.assertEqual(self.issued, 1)

    def test_uncertain_issue_cannot_replay_and_wrong_identity_is_revoked(self):
        self.prepare()
        self.failure = True
        with self.assertRaises(AuthFault):
            self.bridge.redeem(KEY)
        self.failure = False
        self.assertIsNone(self.bridge.redeem(KEY))
        self.prepare()
        self.result_owner = OTHER
        with self.assertRaises(AuthFault):
            self.bridge.redeem(KEY)
        self.assertEqual(self.logouts, ["independent-access"])

    def test_unconfigured_account_never_creates_handoff(self):
        self.context.user_id = "unconfigured"
        self.prepare()
        self.assertEqual(self.store.records, {})
