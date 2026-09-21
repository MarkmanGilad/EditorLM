import unittest
from dataclasses import replace
import json
from pathlib import Path
from unittest.mock import AsyncMock, patch
from uuid import uuid4

try:
    from fastapi.testclient import TestClient
    from app import app, store
except ModuleNotFoundError:
    TestClient = None


@unittest.skipIf(TestClient is None, "FastAPI service dependencies unavailable")
class ManagedContextTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        version = json.loads((Path(__file__).resolve().parents[2] / "package.json").read_text(encoding="utf-8"))["version"]
        self.headers = {"Authorization": "Bearer test", "X-EditorLM-Client-Version": version, "X-Client-Request-Id": str(uuid4())}

    def test_all_cores_are_exact_and_reject_clients_below_their_floor(self):
        with patch("app.authorize_skill_request", new=AsyncMock()), patch("app.authorize_capability", new=AsyncMock()):
            for name, record in store.manifest["skills"].items():
                accepted = self.client.post('/v1/skills/get', headers=self.headers, json={'name': name})
                self.assertEqual(accepted.status_code, 200, accepted.text)
                self.assertEqual(accepted.json()['body'].encode(), (store.root / 'skills' / record['directory'] / 'SKILL.md').read_bytes())
                rejected = self.client.post('/v1/skills/get', headers={**self.headers, 'X-EditorLM-Client-Version': '0.0.0'}, json={'name': name})
                self.assertEqual(rejected.status_code, 409)
                self.assertEqual(rejected.json(), {'error': 'client_update_required'})

    def test_context_is_core_only_by_default_and_medical_requires_authorization(self):
        for endpoint in ("/v1/project-workflow/get",):
            base = {}
            with patch("app.authorize_skill_request", new=AsyncMock()), patch("capability_routes.rpc", new=AsyncMock(return_value="allowed")) as rpc:
                core = self.client.post(endpoint, headers=self.headers, json={**base, "host": "claude-code"})
                self.assertEqual(core.status_code, 200)
                self.assertNotIn("editorlm-medical-", core.json()["body"])
                self.assertNotIn("search_impairment_schedule", core.json()["body"])
                self.assertIn("claude-code", core.json()["body"])
                rpc.assert_not_called()
                enabled = self.client.post(endpoint, headers=self.headers, json={**base, "host": "claude-code", "capabilities": [{"id": "medical.il-disability", "version": "1.4.0"}]})
                self.assertEqual(enabled.status_code, 200)
                self.assertEqual(enabled.json()["context"]["capabilities"], [{"id": "medical.il-disability", "version": "1.4.0"}])
                self.assertEqual(core.json()["sha256"], enabled.json()["sha256"])
            with patch("app.authorize_skill_request", new=AsyncMock()), patch("capability_routes.rpc", new=AsyncMock(return_value="capability_release_revoked")):
                denied = self.client.post(endpoint, headers=self.headers, json={**base, "capabilities": [{"id": "medical.il-disability", "version": "1.4.0"}]})
                self.assertEqual(denied.status_code, 200)
                self.assertNotIn("editorlm-medical-", denied.json()["body"])
                self.assertNotIn("search_impairment_schedule", denied.json()["body"])
                self.assertEqual(denied.json()["context"]["capabilities"], [])
                self.assertEqual(denied.json()["droppedCapabilities"], [{"id": "medical.il-disability", "version": "1.4.0", "reason": "capability_release_revoked"}])

    def test_core_context_uses_base_skill_entitlement_without_release_authorization(self):
        with patch("app.authorize_skill_request", new=AsyncMock()), patch("capability_routes.rpc", new=AsyncMock(return_value="capability_release_revoked")) as rpc:
            result = self.client.post("/v1/project-workflow/get", headers=self.headers, json={
                "host": "codex", "capabilities": [{"id": "editorlm.core", "version": "1.4.0"}],
            })
            self.assertEqual(result.status_code, 200)
            self.assertEqual(result.json()["context"]["capabilities"], [{"id": "editorlm.core", "version": "1.4.0"}])
            rpc.assert_not_called()

    def test_future_optional_skill_uses_manifest_owner_not_name_prefix(self):
        record = {"directory": "draft", "version": "1.0.0", "capability": "expertise.test", "references": []}
        with patch.dict(store.manifest["skills"], {"editorlm-custom-report": record}), patch.dict(store._skills, {"editorlm-custom-report": replace(store.load("editorlm-draft"), name="editorlm-custom-report")}), patch("app.authorize_skill_request", new=AsyncMock()):
            missing = self.client.post("/v1/skills/get", headers=self.headers, json={"name": "editorlm-custom-report"})
            self.assertEqual(missing.status_code, 409)
            headers = {**self.headers, "X-EditorLM-Capability-Version": "2.0.0"}
            with patch("capability_routes.rpc", new=AsyncMock(return_value="allowed")) as rpc:
                allowed = self.client.post("/v1/skills/get", headers=headers, json={"name": "editorlm-custom-report"})
                self.assertEqual(allowed.status_code, 200)
                rpc.assert_awaited_once_with("Bearer test", "authorize_capability_request", {"requested_capability_id": "expertise.test", "requested_version": "2.0.0"})
            with patch("capability_routes.rpc", new=AsyncMock(return_value="capability_entitlement_required")):
                denied = self.client.post("/v1/skills/get", headers=headers, json={"name": "editorlm-custom-report"})
                self.assertEqual(denied.status_code, 403)
                self.assertNotIn("body", denied.json())

    def test_context_rejects_source_content_unknown_hosts_and_duplicate_packages(self):
        with patch("app.authorize_skill_request", new=AsyncMock()), patch("capability_routes.rpc", new=AsyncMock(return_value="allowed")):
            for payload in ({"project": "private source text"}, {"host": "unknown"}, {"capabilities": [{"id": "medical.il-disability", "version": "1.4.0"}] * 2}):
                result = self.client.post("/v1/project-workflow/get", headers=self.headers, json=payload)
                self.assertEqual(result.status_code, 400)



if __name__ == "__main__":
    unittest.main()
