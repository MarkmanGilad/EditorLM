import unittest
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
        version = store.load_project_tool_guide('windows').minimum_client_version
        self.headers = {"Authorization": "Bearer test", "X-EditorLM-Client-Version": version, "X-Client-Request-Id": str(uuid4())}

    def test_readiness_guidance_reaches_both_hosts_without_client_version_increase(self):
        with patch('app.authorize_skill_request', new=AsyncMock()):
            for host in ('codex', 'claude-code'):
                with self.subTest(host=host):
                    workflow = self.client.post('/v1/project-workflow/get', headers=self.headers,
                                                json={'host': host})
                    self.assertEqual(workflow.status_code, 200)
                    self.assertIn('At each such request, check the processing status', workflow.json()['body'])
                    self.assertIn('only once the agreed return point is reached', workflow.json()['body'])
                    guide = self.client.post('/v1/project-tools/get', headers=self.headers,
                                             json={'host': host, 'platform': 'windows'})
                    self.assertEqual(guide.status_code, 200)
                    self.assertIn('as writing evidence: complete sources only', guide.json()['body'])
            for name in ('editorlm-draft', 'editorlm-plan', 'editorlm-review'):
                response = self.client.post('/v1/skills/get', headers=self.headers, json={'name': name})
                self.assertEqual(response.status_code, 200)
                self.assertEqual(store.load(name).minimum_client_version, '2.1.11')

    def test_evidence_packet_requires_client_with_shared_document_pages(self):
        with patch('app.authorize_skill_request', new=AsyncMock()):
            for version in ('2.0.28', '2.1.5', '2.2.4'):
                with self.subTest(version=version):
                    old = self.client.post('/v1/skills/get', headers={**self.headers, 'X-EditorLM-Client-Version': version},
                                           json={'name': 'editorlm-evidence-packet'})
                    self.assertEqual(old.status_code, 409)
            current = self.client.post('/v1/skills/get', headers={**self.headers, 'X-EditorLM-Client-Version': '2.2.5'},
                                       json={'name': 'editorlm-evidence-packet'})
            self.assertEqual(current.status_code, 200)

    def test_context_is_core_only_by_default_and_medical_requires_authorization(self):
        for endpoint in ("/v1/project-workflow/get", "/v1/project-tools/get"):
            base = {"platform": "windows"} if "tools" in endpoint else {}
            with patch("app.authorize_skill_request", new=AsyncMock()), patch("capability_routes.rpc", new=AsyncMock(return_value="allowed")) as rpc:
                core = self.client.post(endpoint, headers=self.headers, json={**base, "host": "claude-code"})
                self.assertEqual(core.status_code, 200)
                self.assertNotIn("editorlm-medical-", core.json()["body"])
                self.assertNotIn("search_impairment_schedule", core.json()["body"])
                self.assertIn("claude-code", core.json()["body"])
                rpc.assert_not_called()
                enabled = self.client.post(endpoint, headers=self.headers, json={**base, "host": "claude-code", "capabilities": [{"id": "medical.il-disability", "version": "1.4.0"}]})
                self.assertEqual(enabled.status_code, 200)
                self.assertIn("search_impairment_schedule" if "tools" in endpoint else "editorlm-medical-", enabled.json()["body"])
                self.assertNotEqual(core.json()["sha256"], enabled.json()["sha256"])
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
        record = {"directory": "draft", "version": "1.0.0", "capability": "expertise.test"}
        with patch.dict(store.manifest["skills"], {"editorlm-custom-report": record}), patch("app.authorize_skill_request", new=AsyncMock()):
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
