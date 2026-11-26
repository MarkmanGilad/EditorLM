import base64
from datetime import datetime, timedelta, timezone
import json
import unittest

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from desktop_lease import issue_desktop_lease


class DesktopEntitlementTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime.now(timezone.utc).replace(microsecond=0)
        self.signer = Ed25519PrivateKey.generate()
        self.plan = {"as_of": self.now.isoformat(), "administrator_access": False, "assignment": {
            "status": "active", "ends_at": (self.now + timedelta(days=30)).isoformat()}}
        self.billing = {"plan_active": True, "next_change_at": None, "overview": {"status": "active"},
                        "balance_unit": "microcredits", "plan": self.plan}

    def issue(self):
        lease = issue_desktop_lease(self.billing, "owner", self.signer, self.now)
        if lease is None:
            return None
        self.signer.public_key().verify(base64.urlsafe_b64decode(lease["signature"] + "=="), lease["payload"].encode())
        claims = json.loads(base64.urlsafe_b64decode(lease["payload"] + "==="))
        self.assertEqual((claims["sub"], claims["aud"]), ("owner", "editorlm-desktop"))
        return claims["exp"] - claims["iat"]

    def test_offline_limit_and_earlier_paid_or_trial_end(self):
        self.assertEqual(self.issue(), 72 * 3600)
        self.plan["assignment"]["ends_at"] = (self.now + timedelta(hours=2)).isoformat()
        self.assertEqual(self.issue(), 7200)
        self.billing["next_change_at"] = (self.now + timedelta(minutes=2)).isoformat()
        self.assertEqual(self.issue(), 120)

    def test_renewal_pending_and_administrator_are_limited_to_one_hour(self):
        self.plan["assignment"]["status"] = "retrying"
        self.assertEqual(self.issue(), 3600)
        self.plan.update(assignment=None, administrator_access=True)
        self.assertEqual(self.issue(), 3600)
        self.billing["next_change_at"] = (self.now + timedelta(minutes=5)).isoformat()
        self.assertEqual(self.issue(), 300)

    def test_revocation_suspension_and_legacy_never_grant_access(self):
        for value in ("expired", "revoked", "scheduled"):
            self.plan["assignment"]["status"] = value
            self.assertIsNone(self.issue())
        self.plan["assignment"]["status"] = "active"
        self.billing["overview"]["status"] = "suspended"
        self.assertIsNone(self.issue())
        self.billing["overview"]["status"] = "active"
        self.billing["balance_unit"] = "tokens"
        self.assertIsNone(self.issue())
