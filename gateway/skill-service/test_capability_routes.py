import unittest
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from test_capability_store import fixture, shared_core_fixture

try:
    from fastapi import HTTPException
    from fastapi.testclient import TestClient
    from app import app, store
except ModuleNotFoundError:
    TestClient = None


@unittest.skipIf(TestClient is None, "FastAPI service dependencies unavailable")
class CapabilityRouteTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        self.headers = {"Authorization": "Bearer test", "X-EditorLM-Client-Version": store.manifest["minimumClientVersion"],
                        "X-Client-Request-Id": str(uuid4())}

    def test_catalog_requires_authentication(self):
        self.assertEqual(self.client.get("/v1/capabilities/catalog").status_code, 401)

    def test_catalog_passes_client_compatibility_and_preserves_legacy_entries(self):
        for version, expected in [("2.7.8", 1), ("2.7.9", 2)]:
            headers = {**self.headers, "X-EditorLM-Client-Version": version}
            with patch("app.authorize_capability_transport_request", new=AsyncMock()), patch("capability_routes.rpc", new=AsyncMock(return_value=[fixture(), shared_core_fixture()])):
                result = self.client.get("/v1/capabilities/catalog", headers=headers)
            self.assertEqual(result.status_code, 200)
            self.assertEqual(len(result.json()["entries"]), expected)

    def test_catalog_returns_unchanged_signed_data(self):
        with patch("app.authorize_capability_transport_request", new=AsyncMock()), patch("capability_routes.rpc", new=AsyncMock(return_value=[fixture()])):
            result = self.client.get("/v1/capabilities/catalog?locale=he&category=expertise", headers=self.headers)
        self.assertEqual(result.status_code, 200)
        self.assertIn("no-store", result.headers["cache-control"])
        self.assertEqual(result.json()["entries"][0]["envelope"], fixture()["signed_envelope"])

    def test_catalog_failure_is_not_an_empty_catalog(self):
        with patch("app.authorize_capability_transport_request", new=AsyncMock()), patch("capability_routes.rpc", new=AsyncMock(return_value={"error": "private detail"})):
            result = self.client.get("/v1/capabilities/catalog", headers=self.headers)
        self.assertEqual(result.status_code, 503)
        self.assertEqual(result.json(), {"error": "capability_catalog_unavailable"})

    def test_authorize_rejects_project_content_and_revoked_release(self):
        with patch("app.authorize_capability_transport_request", new=AsyncMock()), patch("capability_routes.rpc", new=AsyncMock(return_value="capability_release_revoked")):
            payload = {"releases": [{"id": "medical.il-disability", "version": "1.0.0"}]}
            result = self.client.post("/v1/capabilities/authorize", headers=self.headers, json=payload)
            self.assertEqual(result.status_code, 403)
            self.assertEqual(result.json(), {"error": "capability_release_revoked"})
            result = self.client.post("/v1/capabilities/authorize", headers=self.headers, json={**payload, "project": "secret"})
            self.assertEqual(result.status_code, 400)

    def test_resolve_returns_eligible_exact_release_and_rejects_extra_input(self):
        with patch("app.authorize_capability_transport_request", new=AsyncMock()), patch("capability_routes.rpc", new=AsyncMock(return_value=[fixture()])):
            payload = {"releases": [{"id": "medical.il-disability"}], "os": "win32", "arch": "x64"}
            result = self.client.post("/v1/capabilities/resolve", headers=self.headers, json=payload)
            self.assertEqual(result.status_code, 200)
            self.assertEqual(result.json()["releases"][0]["version"], "1.0.0")
            self.assertEqual(self.client.post("/v1/capabilities/resolve", headers=self.headers, json={**payload, "url": "https://untrusted.invalid"}).status_code, 400)

    def test_asset_requires_fresh_authorization(self):
        with patch("app.authorize_capability_transport_request", new=AsyncMock()), patch("capability_routes.rpc", new=AsyncMock(return_value="capability_release_revoked")):
            result = self.client.get("/v1/capabilities/assets/medical.il-disability/1.0.0/law.json", headers=self.headers)
        self.assertEqual(result.status_code, 403)

    def test_medical_routes_require_exact_release_before_loading_content(self):
        for path, payload in self.medical_requests():
            with self.subTest(path=path), patch("app.authorize_skill_request", new=AsyncMock()), patch("app.store.load") as load, patch("app.schedule_store.lookup") as lookup, patch("capability_routes.rpc", new=AsyncMock()) as rpc:
                result = self.client.post(path, headers=self.headers, json=payload)
                self.assertEqual(result.status_code, 409)
                self.assertEqual(result.json()["error"], "capability_selection_required")
                load.assert_not_called()
                lookup.assert_not_called()
                rpc.assert_not_awaited()

    @staticmethod
    def medical_requests():
        return [("/v1/skills/get", {"name": name}) for name in
                ["editorlm-medical-committee-argument", "editorlm-medical-evidence-classification"]] + [
                    ("/v1/impairment-schedule/lookup", {"query": "test"})]

    def test_all_client_versions_require_explicit_medical_selection(self):
        for version in ["1.2.99", "1.3.21", "1.4.0"]:
            with self.subTest(version=version), patch("app.authorize_skill_request", new=AsyncMock()), patch("capability_routes.rpc", new=AsyncMock()) as rpc:
                result = self.client.post("/v1/skills/get", headers={**self.headers, "X-EditorLM-Client-Version": version}, json={"name": "editorlm-medical-committee-argument"})
                self.assertEqual(result.status_code, 409)
                rpc.assert_not_awaited()

    def test_supported_client_with_explicit_medical_version_is_authorized(self):
        for decision, expected in [("allowed", 200), ("capability_release_revoked", 403),
                                   ("capability_entitlement_required", 403), ("unauthenticated", 401),
                                   ("capability_release_not_found", 404), ({"unexpected": True}, 503)]:
            for path, payload in self.medical_requests():
                with self.subTest(decision=decision, path=path), patch("app.authorize_skill_request", new=AsyncMock()), patch("app.schedule_store.lookup", return_value={}), patch("capability_routes.rpc", new=AsyncMock(return_value=decision)) as rpc:
                    result = self.client.post(path, headers={**self.headers, "X-EditorLM-Capability-Version": "1.0.0"}, json=payload)
                    self.assertEqual(result.status_code, expected)
                    rpc.assert_awaited_once_with("Bearer test", "authorize_capability_request", {"requested_capability_id": "medical.il-disability", "requested_version": "1.0.0"})

    def test_pre_capability_client_is_rejected_before_medical_authorization(self):
        for path, payload in self.medical_requests():
            with self.subTest(path=path), patch("app.authorize_skill_request", new=AsyncMock()), patch("capability_routes.rpc", new=AsyncMock()) as rpc:
                result = self.client.post(path, headers={**self.headers, "X-EditorLM-Client-Version": "1.3.21", "X-EditorLM-Capability-Version": "1.0.0"}, json=payload)
                self.assertEqual(result.status_code, 409)
                self.assertEqual(result.json()["error"], "client_update_required")
                rpc.assert_not_awaited()

    def test_malformed_header_and_base_denial_fail_closed(self):
        for value in ["", "01.0.0", "latest", "1.0.0-beta", "1.0.0\n"]:
            with self.subTest(value=value), patch("app.authorize_skill_request", new=AsyncMock()), patch("capability_routes.rpc", new=AsyncMock()) as rpc:
                result = self.client.post("/v1/skills/get", headers={**self.headers, "X-EditorLM-Capability-Version": value}, json={"name": "editorlm-medical-committee-argument"})
                self.assertEqual(result.status_code, 400)
                rpc.assert_not_awaited()
        with patch("app.authorize_skill_request", new=AsyncMock(side_effect=HTTPException(403, "skill_entitlement_required"))), patch("capability_routes.rpc", new=AsyncMock()) as rpc:
            result = self.client.post("/v1/skills/get", headers=self.headers, json={"name": "editorlm-medical-committee-argument"})
            self.assertEqual(result.status_code, 403)
            rpc.assert_not_awaited()

    def test_core_skills_do_not_require_medical_selection(self):
        with patch("app.authorize_skill_request", new=AsyncMock()), patch("capability_routes.rpc", new=AsyncMock()) as rpc:
            result = self.client.post("/v1/skills/get", headers=self.headers, json={"name": "editorlm-draft"})
            self.assertEqual(result.status_code, 200)
            rpc.assert_not_awaited()

    def test_removed_project_subject_skill_is_unavailable(self):
        with patch("app.authorize_skill_request", new=AsyncMock()):
            result = self.client.post("/v1/skills/get", headers=self.headers, json={"name": "editorlm-project-subject"})
        self.assertEqual(result.status_code, 404)
        self.assertEqual(result.json()["error"], "skill_not_found")
