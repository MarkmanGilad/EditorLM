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
from test_desktop_component_policy import fixture_key, release, base_installer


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

    def test_mac_component_offer_is_independent_of_school_and_does_not_replace_the_installer(self):
        from tempfile import TemporaryDirectory
        from pathlib import Path
        app, provider, gateway = FastAPI(), Mock(), Mock()
        provider.verified_user.return_value = {"id":"ordinary", "email":"test@example.test"}
        gateway.billing.return_value = dict(self.billing, desktop_access=True)
        register_desktop_lease(app, provider, gateway)
        with TemporaryDirectory() as folder:
            key = fixture_key(self, folder)
            installers = Path(folder) / "installers"
            components = Path(folder) / "components"
            installers.write_text(json.dumps({"macos": base_installer()}))
            mac, win = release(key, "macos", minBase="2.7.45"), release(key, "windows")
            components.write_text(json.dumps({"macos": mac, "windows": win}))
            config = {"EDITORLM_DESKTOP_PUBLIC_TRIAL":"true",
                      "EDITORLM_DESKTOP_LEASE_PRIVATE_KEY":base64.b64encode(self.signer.private_bytes_raw()).decode(),
                      "EDITORLM_DESKTOP_RELEASE_CATALOG":str(installers),
                      "EDITORLM_DESKTOP_COMPONENT_CATALOG":str(components)}
            with patch.dict(os.environ, config, clear=True), TestClient(app) as client:
                def request():
                    return client.post("/api/desktop/entitlement", headers={"Authorization":"Bearer member"})
                data = request().json()
                self.assertEqual(data["components"], {"macos":mac["envelope"],"windows":win["envelope"]})
                self.assertEqual(data["releases"]["macos"]["version"], "2.7.45")
                components.write_text(json.dumps({"macos": win, "windows": win}))
                self.assertEqual(request().json()["components"], {"windows":win["envelope"]})
                gateway.billing.return_value["plan_active"] = False
                self.assertEqual(request().status_code, 403)

    def test_private_updates_use_the_verified_desktop_user_and_recheck_each_request(self):
        from tempfile import TemporaryDirectory
        from pathlib import Path
        app, provider, gateway = FastAPI(), Mock(), Mock()
        owner = "11111111-1111-4111-8111-111111111111"
        other = "22222222-2222-4222-8222-222222222222"
        gateway.billing.return_value = dict(self.billing, desktop_access=True)
        register_desktop_lease(app, provider, gateway)
        with TemporaryDirectory() as folder:
            private = Path(folder) / "private.json"
            envelope = release(fixture_key(self, folder), "windows", version="2.7.47")["envelope"]
            private.write_text(json.dumps({"windows":{"state":"released","envelope":envelope}}))
            config = {"EDITORLM_DESKTOP_PUBLIC_TRIAL":"true",
                      "EDITORLM_DESKTOP_LEASE_PRIVATE_KEY":base64.b64encode(self.signer.private_bytes_raw()).decode(),
                      "EDITORLM_SCHOOL_MCP_USER_IDS":owner, "EDITORLM_SCHOOL_WINDOWS_COMPONENT_CATALOG":str(private)}
            with patch.dict(os.environ, config, clear=True), TestClient(app) as client:
                def check(user, expected):
                    provider.verified_user.return_value = {"id":user, "email":"same@example.test"}
                    data = client.post("/api/desktop/entitlement", headers={"Authorization":"Bearer member",
                                       "X-Desktop-Owner":owner}).json()
                    self.assertEqual(data["components"], expected)
                check(owner, {"windows":envelope})
                check(other, {})
                os.environ["EDITORLM_SCHOOL_MCP_USER_IDS"] = other
                check(owner, {})
                check(other, {"windows":envelope})
                os.environ["EDITORLM_SCHOOL_MCP_USER_IDS"] = "*"
                check(other, {})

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
