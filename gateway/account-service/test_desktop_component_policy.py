"""Synthetic release keys, entitlement grants and malformed component rows."""
import base64
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from desktop_downloads import component_catalog


def b64url(data):
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def fixture_key(case, folder):
    key = Ed25519PrivateKey.generate()
    file = Path(folder) / "component-trust.json"
    pem = key.public_key().public_bytes(Encoding.PEM, PublicFormat.SubjectPublicKeyInfo).decode("ascii")
    file.write_text(json.dumps({"schemaVersion": 1, "keys": [{"id": "fixture", "publicKey": pem}]}))
    case.enterContext(patch("desktop_component_policy.trust_file", return_value=file))
    return key


def release(key, platform, **changes):
    manifest = {"kind": "editorlm.desktop-components.v1", "platform": platform, "version": "2.7.48",
                "minBase": "2.7.41", "sha256": "d" * 64, "bytes": 1000, **changes}
    payload = json.dumps(manifest).encode()
    return {"state": "released", "envelope": {"keyId": "fixture", "payload": b64url(payload),
            "signature": b64url(key.sign(payload))}}


def base_installer(**changes):
    return {"state": "released", "signatureVerified": True, "notarized": True, "version": "2.7.45",
            "file": "EditorLM-Setup-2.7.45.pkg", "bytes": 5000, "sha256": "b" * 64, **changes}


class ComponentOfferTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.key = fixture_key(self, root)
        self.catalog = root / "components.json"
        self.bases = root / "installers.json"
        self.mac = release(self.key, "macos", minBase="2.7.45")
        self.win = release(self.key, "windows")
        self.bases.write_text(json.dumps({"macos": base_installer()}))
        self.enterContext(patch.dict(os.environ, {
            "EDITORLM_DESKTOP_PUBLIC_TRIAL": "true", "EDITORLM_DESKTOP_RELEASE_CATALOG": str(self.bases),
            "EDITORLM_DESKTOP_COMPONENT_CATALOG": str(self.catalog)}, clear=True))

    def offers(self, mac, win=None):
        self.catalog.write_text(json.dumps({"macos": mac, "windows": self.win if win is None else win}))
        return component_catalog()

    def test_signed_offers_are_independent_and_always_rechecked(self):
        self.assertEqual(set(self.offers(self.mac)), {"windows", "macos"})
        for bad in (None, [], "bad", {}, dict(self.mac, state="verified"), self.win, {"state":"released"},
                    release(Ed25519PrivateKey.generate(), "macos")):
            with self.subTest(row=type(bad)):
                self.assertEqual(set(self.offers(bad)), {"windows"})
        self.assertEqual(set(self.offers(self.mac, self.mac)), {"macos"})
        self.assertEqual(set(self.offers(self.mac, {"state":"released", "envelope":None})), {"macos"})

    def test_only_a_signed_notarized_compatible_mac_base_qualifies(self):
        for bad in ({"notarized":False}, {"signatureVerified":False}, {"state":"verified"},
                    {"version":"2.7.44","file":"EditorLM-Setup-2.7.44.pkg"},
                    {"version":"2.7.48","file":"EditorLM-Setup-2.7.48.pkg"}):
            with self.subTest(bad=bad):
                self.bases.write_text(json.dumps({"macos": base_installer(**bad)}))
                self.assertEqual(set(self.offers(self.mac)), {"windows"})
        self.bases.unlink()
        self.assertEqual(set(self.offers(self.mac)), {"windows"})

    def test_reject_damaged_or_incompatible_manifests(self):
        envelope = self.mac["envelope"]
        for bad in ({"keyId":"unknown"}, {"payload":envelope["payload"]+"="}, {"signature":"AA"},
                    {"signature":self.win["envelope"]["signature"]}, {"payload":"bad!"}, {"payload":None}):
            row = dict(self.mac, envelope=dict(envelope, **bad))
            self.assertEqual(set(self.offers(row)), {"windows"})
        for bad in ({"bytes":False}, {"bytes":0}, {"bytes":128*1024*1024+1}, {"bytes":1.2},
                    {"minBase":"2.7.46"}, {"minBase":"2.7.48"}, {"version":"2.7.045"},
                    {"sha256":"?"*64}, {"kind":"unknown"}):
            self.assertEqual(set(self.offers(release(self.key, "macos", **bad))), {"windows"})

    def test_missing_trust_does_not_return_any_offers(self):
        with patch("desktop_component_policy.trust_file", return_value=self.catalog.parent / "absent"):
            self.assertEqual(self.offers(self.mac), {})
