import unittest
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

    def test_readiness_guidance_reaches_both_hosts_with_current_shared_delivery_contract(self):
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
                    self.assertEqual(guide.json()['topic'], None)
                    self.assertIn('Tool Policy and Topic Index', guide.json()['body'])
            for name in ('editorlm-draft', 'editorlm-plan', 'editorlm-review'):
                response = self.client.post('/v1/skills/get', headers=self.headers, json={'name': name})
                self.assertEqual(response.status_code, 200)
                self.assertEqual(store.load(name).minimum_client_version, '2.3.1')

    def test_early_canonical_text_policy_is_client_gated_in_both_hosts(self):
        with patch('app.authorize_skill_request', new=AsyncMock()):
            old_headers = {**self.headers, 'X-EditorLM-Client-Version': '2.2.48'}
            for host in ('codex', 'claude-code'):
                for endpoint, payload in (('/v1/project-workflow/get', {'host': host}),
                                          ('/v1/project-tools/get', {'host': host, 'platform': 'windows'})):
                    self.assertEqual(self.client.post(endpoint, headers=old_headers, json=payload).status_code, 409)
                    self.assertEqual(self.client.post(endpoint, headers=self.headers, json=payload).status_code, 200)
            for name in ('editorlm-corpus', 'editorlm-draft', 'editorlm-embedding', 'editorlm-source-processing',
                         'editorlm-resolve-unclear-sources', 'editorlm-review', 'editorlm-research'):
                self.assertEqual(self.client.post('/v1/skills/get', headers=old_headers, json={'name': name}).status_code, 409)
                self.assertEqual(self.client.post('/v1/skills/get', headers=self.headers, json={'name': name}).status_code, 200)

    def test_plan14_rejects_released_230_client_and_accepts_231(self):
        # 2.3.0 was already built before these source-state and review contracts.
        # A body-version floor alone cannot distinguish that installed client.
        changed_skills = (
            'editorlm-corpus', 'editorlm-draft', 'editorlm-embedding',
            'editorlm-evidence-review', 'editorlm-finalize',
            'editorlm-medical-committee-argument', 'editorlm-medical-evidence-classification',
            'editorlm-plan', 'editorlm-research', 'editorlm-resolve-unclear-sources',
            'editorlm-review', 'editorlm-source-processing',
        )
        old_headers = {**self.headers, 'X-EditorLM-Client-Version': '2.3.0'}
        new_headers = {**self.headers, 'X-EditorLM-Client-Version': '2.3.1'}
        with patch('app.authorize_skill_request', new=AsyncMock()), \
                patch('app.authorize_capability', new=AsyncMock()):
            requests = [('/v1/skills/get', {'name': name}) for name in changed_skills]
            for host in ('codex', 'claude-code'):
                requests.extend([
                    ('/v1/project-workflow/get', {'host': host}),
                    ('/v1/project-tools/get', {'host': host, 'platform': 'windows'}),
                ])
            for endpoint, payload in requests:
                with self.subTest(endpoint=endpoint, payload=payload):
                    old = self.client.post(endpoint, headers=old_headers, json=payload)
                    self.assertEqual(old.status_code, 409)
                    self.assertEqual(old.json()['error'], 'client_update_required')
                    current_headers = self.headers if endpoint == '/v1/project-tools/get' else new_headers
                    current = self.client.post(endpoint, headers=current_headers, json=payload)
                    self.assertEqual(current.status_code, 200)
                    self.assertEqual(current.json()['minimumClientVersion'], '2.4.4' if endpoint == '/v1/project-tools/get' else '2.3.1')
                    self.assertTrue(current.json()['body'])
            # Do not broaden the change to independent, unchanged managed bodies.
            for name in ('editorlm-evidence-packet', 'editorlm-handwriting-transcription',
                         'editorlm-project-subject', 'editorlm-github-projects'):
                with self.subTest(unchanged_skill=name):
                    response = self.client.post('/v1/skills/get', headers=old_headers,
                                                json={'name': name})
                    self.assertEqual(response.status_code, 200)
        self.assertEqual(store.manifest['minimumClientVersion'], '2.1.11')

    def test_alternative_creation_guidance_is_gated_for_both_hosts(self):
        with patch('app.authorize_skill_request', new=AsyncMock()):
            for host in ('codex', 'claude-code'):
                payload = {'host': host, 'platform': 'windows', 'topic': 'delivery-validation'}
                old = self.client.post('/v1/project-tools/get', headers={**self.headers, 'X-EditorLM-Client-Version': '2.2.21'}, json=payload)
                self.assertEqual(old.status_code, 409)
                current = self.client.post('/v1/project-tools/get', headers=self.headers, json=payload)
                self.assertEqual(current.status_code, 200)
                self.assertEqual(current.json()['topic'], 'delivery-validation')
                self.assertIn('Load before finalizing or validating a deliverable', current.json()['body'])
            # Skill delivery is host-independent; the endpoint rejects a host field.
            for name in ('editorlm-finalize', 'editorlm-draft', 'editorlm-plan', 'editorlm-review', 'editorlm-source-processing'):
                payload = {'name': name}
                with self.subTest(name=name):
                    old = self.client.post('/v1/skills/get', headers={**self.headers, 'X-EditorLM-Client-Version': '2.2.21'}, json=payload)
                    self.assertEqual(old.status_code, 409)
                    current = self.client.post('/v1/skills/get', headers=self.headers, json=payload)
                    self.assertEqual(current.status_code, 200)
                    self.assertIn('mode: "validate"', current.json()['body'])

    def test_github_skill_is_core_owned_complete_and_client_gated(self):
        self.assertEqual(store.capability_for('editorlm-github-projects'), 'editorlm.core')
        expected = store.load('editorlm-github-projects')
        with patch('app.authorize_skill_request', new=AsyncMock()):
            response = self.client.post('/v1/skills/get', headers=self.headers,
                json={'name': 'editorlm-github-projects'})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()['body'], expected.body)
            self.assertEqual(response.json()['sha256'], expected.sha256)
            old = self.client.post('/v1/skills/get', headers={**self.headers, 'X-EditorLM-Client-Version': '2.2.6'},
                json={'name': 'editorlm-github-projects'})
            self.assertEqual(old.status_code, 409)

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
                if "tools" in endpoint:
                    self.assertEqual(core.json()["sha256"], enabled.json()["sha256"])
                else:
                    self.assertIn("editorlm-medical-", enabled.json()["body"])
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

    def test_unified_review_guidance_requires_the_matching_client(self):
        with patch("app.authorize_skill_request", new=AsyncMock()):
            for host in ("codex", "claude-code"):
                requests = [
                    ("/v1/project-tools/get", {"host": host, "platform": "windows", "topic": "pdf-review"}),
                    ("/v1/skills/get", {"name": "editorlm-source-processing"}),
                    ("/v1/skills/get", {"name": "editorlm-resolve-unclear-sources"}),
                ]
                for endpoint, payload in requests:
                    with self.subTest(host=host, endpoint=endpoint, payload=payload):
                        old = self.client.post(endpoint, headers={**self.headers, "X-EditorLM-Client-Version": "2.2.11"}, json=payload)
                        self.assertEqual(old.status_code, 409)
                        self.assertNotIn("body", old.json())
                        current = self.client.post(endpoint, headers=self.headers, json=payload)
                        self.assertEqual(current.status_code, 200)
                        self.assertIn("PDF review" if endpoint.endswith("tools/get") else "editorlm_get_source_review_queue", current.json()["body"])
                        self.assertIn("unresolved", current.json()["body"])
                        self.assertNotIn("editorlm_get_source_unresolved_pages", current.json()["body"])

    def test_unified_render_guide_requires_sheet_capable_client(self):
        with patch("app.authorize_skill_request", new=AsyncMock()):
            for host in ("codex", "claude-code"):
                payload = {"host": host, "platform": "windows", "topic": "office-review"}
                old = self.client.post("/v1/project-tools/get", headers={**self.headers, "X-EditorLM-Client-Version": "2.2.12"}, json=payload)
                self.assertEqual(old.status_code, 409)
                self.assertNotIn("body", old.json())
                current = self.client.post("/v1/project-tools/get", headers=self.headers, json=payload)
                self.assertEqual(current.status_code, 200)
                self.assertIn("DOCX and XLSX occurrence review", current.json()["body"])
                self.assertNotIn("editorlm_get_source_contact_sheet", current.json()["body"])

    def test_embedding_modes_are_delivered_only_to_compatible_clients(self):
        with patch("app.authorize_skill_request", new=AsyncMock()):
            for endpoint, payload in [
                ("/v1/project-tools/get", {"host": "codex", "platform": "windows", "topic": "search-and-embedding"}),
                ("/v1/project-tools/get", {"host": "claude-code", "platform": "windows", "topic": "search-and-embedding"}),
                ("/v1/skills/get", {"name": "editorlm-embedding"}),
            ]:
                old = self.client.post(endpoint, headers={**self.headers, "X-EditorLM-Client-Version": "2.2.13"}, json=payload)
                self.assertEqual(old.status_code, 409)
                self.assertNotIn("body", old.json())
                current = self.client.post(endpoint, headers=self.headers, json=payload)
                self.assertEqual(current.status_code, 200)
                self.assertIn("editorlm_quote_embedding" if endpoint.endswith("tools/get") else "mode", current.json()["body"])
                self.assertNotIn("editorlm_estimate_embedding_tokens", current.json()["body"])

    def test_search_eligibility_contract_is_client_gated(self):
        with patch("app.authorize_skill_request", new=AsyncMock()):
            for endpoint, payload in [
                ("/v1/project-tools/get", {"host": "codex", "platform": "windows", "topic": "search-and-embedding"}),
                ("/v1/project-tools/get", {"host": "claude-code", "platform": "windows", "topic": "search-and-embedding"}),
                ("/v1/skills/get", {"name": "editorlm-embedding"}),
            ]:
                old = self.client.post(endpoint, headers={**self.headers, "X-EditorLM-Client-Version": "2.2.18"}, json=payload)
                self.assertEqual(old.status_code, 409)
                current = self.client.post(endpoint, headers=self.headers, json=payload)
                self.assertEqual(current.status_code, 200)
                self.assertIn("exclusions" if endpoint.endswith("tools/get") else "excludedSources", current.json()["body"])
                self.assertIn("No eligible candidates" if endpoint.endswith("tools/get") else "no_eligible_candidates", current.json()["body"])

    def test_status_record_contract_is_client_gated(self):
        with patch("app.authorize_skill_request", new=AsyncMock()):
            for endpoint, payload in [
                ("/v1/project-tools/get", {"host": "codex", "platform": "windows", "topic": "source-records"}),
                ("/v1/project-tools/get", {"host": "claude-code", "platform": "windows", "topic": "source-records"}),
                ("/v1/skills/get", {"name": "editorlm-corpus"}),
                ("/v1/skills/get", {"name": "editorlm-source-processing"}),
            ]:
                old = self.client.post(endpoint, headers={**self.headers, "X-EditorLM-Client-Version": "2.2.14"}, json=payload)
                self.assertEqual(old.status_code, 409)
                self.assertNotIn("body", old.json())
                current = self.client.post(endpoint, headers=self.headers, json=payload)
                self.assertEqual(current.status_code, 200)
                self.assertIn("scoped status" if endpoint.endswith("tools/get") else "refresh", current.json()["body"])
                self.assertIn("Record detail" if endpoint.endswith("tools/get") else "detail", current.json()["body"])
                self.assertNotIn("editorlm_get_source_record", current.json()["body"])

    def test_visual_review_unification_is_gated_and_has_no_retired_tool_calls(self):
        with patch("app.authorize_skill_request", new=AsyncMock()):
            for endpoint, payload in [
                ("/v1/project-tools/get", {"host": "codex", "platform": "windows", "topic": "pdf-review"}),
                ("/v1/project-tools/get", {"host": "claude-code", "platform": "windows", "topic": "pdf-review"}),
                ("/v1/skills/get", {"name": "editorlm-source-processing"}),
                ("/v1/skills/get", {"name": "editorlm-resolve-unclear-sources"}),
            ]:
                old = self.client.post(endpoint, headers={**self.headers, "X-EditorLM-Client-Version": "2.2.15"}, json=payload)
                self.assertEqual(old.status_code, 409)
                self.assertNotIn("body", old.json())
                current = self.client.post(endpoint, headers=self.headers, json=payload)
                self.assertEqual(current.status_code, 200)
                for removed in ("editorlm_get_source_visual_review", "editorlm_submit_source_visual_review"):
                    self.assertNotIn(removed, current.json()["body"])
                self.assertIn("queue returns one row per page" if endpoint.endswith("tools/get") else "nextCursor", current.json()["body"])

    def test_linked_image_routes_reach_both_hosts_and_the_composed_processing_skill(self):
        with patch("app.authorize_skill_request", new=AsyncMock()):
            for host in ("codex", "claude-code"):
                response = self.client.post("/v1/project-tools/get", headers=self.headers,
                                            json={"host": host, "platform": "windows", "topic": "coverage-and-proposals"})
                self.assertEqual(response.status_code, 200)
                body = response.json()["body"]
                self.assertIn("Coverage gaps and fallbacks", body)
                self.assertIn("retained evidence", body)
                self.assertIn("not OCR or page-review decisions", body)
            response = self.client.post("/v1/skills/get", headers=self.headers,
                                        json={"name": "editorlm-source-processing"})
            self.assertEqual(response.status_code, 200)
            body = response.json()["body"]
            self.assertIn("## Linked images in Markdown and HTML", body)
            self.assertIn("`domain_id`", body)
            self.assertIn("`source_location`", body)
            self.assertIn('mode: "agent_vision"', body)
            self.assertIn("Each original occurrence has its own identity", body)
            self.assertIn("rtf:4", body)
            self.assertIn("An image-only RTF has review work but no text to embed", body)
            self.assertIn("offer a focused visual check", body)
            self.assertIn("do not offer those as optional", body)
            response = self.client.post("/v1/skills/get", headers=self.headers,
                                        json={"name": "editorlm-resolve-unclear-sources"})
            self.assertEqual(response.status_code, 200)
            self.assertIn("These items do not use page-review submission", response.json()["body"])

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

    def test_topic_delivery_is_exact_and_unknown_topics_are_not_masked(self):
        with patch("app.authorize_skill_request", new=AsyncMock()):
            result = self.client.post("/v1/project-tools/get", headers=self.headers,
                                      json={"host": "codex", "platform": "windows", "topic": "pdf-review"})
            self.assertEqual(result.status_code, 200)
            self.assertEqual(result.json()["topic"], "pdf-review")
            self.assertIn("# Topic: PDF review", result.json()["body"])
            unknown = self.client.post("/v1/project-tools/get", headers=self.headers,
                                       json={"host": "codex", "platform": "windows", "topic": "unknown-topic"})
            self.assertEqual(unknown.status_code, 404)
            self.assertEqual(unknown.json()["error"], "project_tool_guide_topic_unknown")
            malformed = self.client.post("/v1/project-tools/get", headers=self.headers,
                                         json={"host": "codex", "platform": "windows", "topic": "bad_topic"})
            self.assertEqual(malformed.status_code, 400)


if __name__ == "__main__":
    unittest.main()
