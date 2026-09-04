import base64
import copy
import hashlib
import json
import unittest

from capability_store import catalog_response


def fixture():
    payload = {"schemaVersion": 1, "keyId": "test", "id": "medical.il-disability", "version": "1.0.0",
               "category": "expertise", "targets": [{"os": "win32", "arch": "x64"}],
               "minimumClientVersion": "1.4.0", "dependencies": [], "assets": [],
               "locales": {"he": {"title": "נכות", "description": "ועדות רפואיות"}}}
    data = json.dumps(payload).encode()
    # Transport-only fixture; it must never pass client signature verification.
    envelope = {"schemaVersion": 1, "keyId": "test", "payloadBase64": base64.b64encode(data).decode(),
                "sha256": hashlib.sha256(data).hexdigest(), "signatureBase64": base64.b64encode(bytes(64)).decode()}
    return {"capability_id": payload["id"], "version": "1.0.0", "category": "expertise",
            "release_status": "published", "signed_envelope": envelope}


class CapabilityStoreTests(unittest.TestCase):
    def test_preserves_envelope_and_filters_targets(self):
        row = fixture()
        result = catalog_response([row], category="expertise", os="win32", arch="x64")
        self.assertEqual(result["entries"][0]["envelope"], row["signed_envelope"])
        self.assertEqual(catalog_response([row], os="darwin")["entries"], [])
        self.assertEqual(catalog_response([row], category="provider")["entries"], [])

    def test_fingerprint_is_stable_and_changes_with_availability(self):
        row = fixture()
        first = catalog_response([row])["catalogVersion"]
        self.assertEqual(first, catalog_response([copy.deepcopy(row)])["catalogVersion"])
        row["release_status"] = "superseded"
        self.assertNotEqual(first, catalog_response([row])["catalogVersion"])

    def test_rejects_corruption_even_when_entry_would_be_filtered_out(self):
        row = fixture()
        row["signed_envelope"]["sha256"] = "wrong"
        with self.assertRaisesRegex(ValueError, "capability_catalog_unavailable"):
            catalog_response([row], category="provider")

    def test_rejects_identity_mismatch_and_duplicate_versions(self):
        row = fixture()
        with self.assertRaises(ValueError):
            catalog_response([row, row])
        row["version"] = "2.0.0"
        with self.assertRaises(ValueError):
            catalog_response([row])

    def test_rejects_invalid_envelopes_and_non_catalog_responses(self):
        for value in [None, {}, "error", [None], [{}]]:
            with self.assertRaises(ValueError):
                catalog_response(value)
        for field, value in [("payloadBase64", "%%%"), ("signatureBase64", "AA=="), ("keyId", "other"), ("schemaVersion", 2)]:
            row = fixture()
            row["signed_envelope"][field] = value
            with self.assertRaises(ValueError):
                catalog_response([row])

    def test_revoked_release_is_not_advertised(self):
        row = fixture()
        row["release_status"] = "revoked"
        with self.assertRaises(ValueError):
            catalog_response([row])


if __name__ == "__main__":
    unittest.main()
