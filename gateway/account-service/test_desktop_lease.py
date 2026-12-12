import base64
from datetime import datetime, timedelta, timezone
import json
import os
import unittest
from unittest.mock import Mock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from desktop_lease import issue_desktop_lease, register_desktop_lease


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

    def test_optional_catalog_failures_do_not_hide_sibling_updates_or_suppress_access(self):
        app, provider, gateway = FastAPI(), Mock(), Mock()
        provider.verified_user.return_value = {"id":"fixture"}
        gateway.billing.return_value = dict(self.billing, desktop_access=True)
        register_desktop_lease(app, provider, gateway)
        config = {"EDITORLM_DESKTOP_PUBLIC_TRIAL":"true",
                  "EDITORLM_DESKTOP_LEASE_PRIVATE_KEY":base64.b64encode(self.signer.private_bytes_raw()).decode()}
        installers = {"macos":{"version":"1.2.3"}}
        components = {"windows":{"envelope":{"payload":"test","signature":"test"}}}
        with patch.dict(os.environ, config, clear=True), TestClient(app) as client:
            for bad_releases, bad_components in ((True,False), (False,True), (True,True), (False,False)):
                with self.subTest(releases=bad_releases, components=bad_components), \
                     patch("desktop_downloads.available_installers", side_effect=ValueError() if bad_releases else None,
                           return_value=installers), \
                     patch("desktop_downloads.component_catalog", side_effect=AttributeError() if bad_components else None,
                           return_value=components):
                    response = client.post("/api/desktop/entitlement", headers={"authorization":"Bearer member"})
                    self.assertEqual(response.status_code, 200)
                    data = response.json()
                    self.signer.public_key().verify(base64.urlsafe_b64decode(data["signature"]+"=="),data["payload"].encode())
                    self.assertEqual(data["releases"], {} if bad_releases else installers)
                    self.assertEqual(data["components"], {} if bad_components else {"windows":components["windows"]["envelope"]})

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
