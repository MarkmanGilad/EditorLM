import unittest
from unittest.mock import AsyncMock, patch
from uuid import uuid4

try:
    from fastapi.testclient import TestClient
    from app import app, store
except ModuleNotFoundError:
    TestClient = None  # type: ignore[assignment,misc]
    app = None


@unittest.skipIf(TestClient is None, "FastAPI service dependencies are not installed in the local test runtime")
class ScheduleAppTests(unittest.TestCase):
    def setUp(self) -> None:
        assert TestClient is not None
        self.client = TestClient(app)
        self.headers = {
            "Authorization": "Bearer test-token",
            "X-EditorLM-Client-Version": store.manifest["minimumClientVersion"],
            "X-EditorLM-Capability-Version": "1.0.0",
            "X-Client-Request-Id": str(uuid4()),
        }

    def test_navigation_lists_require_capability_and_no_search_query(self):
        with patch("app.authorize_skill_request", new=AsyncMock()), patch("app.authorize_medical_capability", new=AsyncMock()) as authorize:
            chapters = self.client.post('/v1/impairment-schedule/lookup', headers=self.headers, json={'action': 'list_chapters', 'limit': 2})
            self.assertEqual(chapters.status_code, 200, chapters.text)
            chapter = chapters.json()['navigation']['items'][0]['chapter']
            sections = self.client.post('/v1/impairment-schedule/lookup', headers=self.headers, json={'action': 'list_sections', 'chapter': chapter, 'limit': 2})
            self.assertEqual(sections.status_code, 200, sections.text)
            self.assertIsNotNone(sections.json()['navigation']['nextCursor'])
            self.assertEqual(authorize.await_count, 2)

    def test_authenticated_lookup_returns_no_store_structured_result(self) -> None:
        with patch("app.authorize_skill_request", new=AsyncMock(return_value=None)), patch("capability_routes.rpc", new=AsyncMock(return_value="allowed")):
            result = self.client.post(
                "/v1/impairment-schedule/lookup",
                headers=self.headers,
                json={"query": "סוכרת", "limit": 3, "view": "structured"},
            )
        self.assertEqual(result.status_code, 200)
        self.assertIn("no-store", result.headers["cache-control"])
        self.assertEqual(result.json()["requestId"], self.headers["X-Client-Request-Id"])
        self.assertIn("structuredInterpretation", result.json())
        self.assertNotIn("sourceLocator", result.json())

    def test_source_lookup_requires_one_provision_id(self) -> None:
        with patch("app.authorize_skill_request", new=AsyncMock(return_value=None)), patch("capability_routes.rpc", new=AsyncMock(return_value="allowed")):
            result = self.client.post(
                "/v1/impairment-schedule/lookup",
                headers=self.headers,
                json={"query": "סוכרת", "view": "source"},
            )
        self.assertEqual(result.status_code, 400)
        self.assertEqual(result.json(), {"error": "source_view_requires_provision_id"})

    def test_schedule_endpoint_rejects_missing_authentication(self) -> None:
        result = self.client.post(
            "/v1/impairment-schedule/lookup",
            headers={key: value for key, value in self.headers.items() if key != "Authorization"},
            json={"query": "סוכרת"},
        )
        self.assertEqual(result.status_code, 401)
        self.assertEqual(result.json(), {"error": "unauthenticated"})

    def test_health_check_validates_both_local_stores_without_authentication(self) -> None:
        result = self.client.get("/healthz")
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.json()["status"], "ok")
        self.assertIn("skillCatalogRevision", result.json())
        self.assertIn("datasetVersion", result.json())
        self.assertEqual(result.headers["cache-control"], "no-store")

    def test_missing_optional_medical_data_does_not_disable_core_health(self) -> None:
        with patch("app.schedule_store", None), patch("app.authorize_skill_request", new=AsyncMock(return_value=None)), patch("capability_routes.rpc", new=AsyncMock(return_value="allowed")):
            self.assertEqual(self.client.get("/healthz").status_code, 200)
            core = self.client.post("/v1/skills/get", headers=self.headers, json={"name": "editorlm-project-subject"})
            self.assertEqual(core.status_code, 200)
            medical = self.client.post("/v1/impairment-schedule/lookup", headers=self.headers, json={"query": "test"})
            self.assertEqual(medical.status_code, 503)
            self.assertEqual(medical.json()["error"], "schedule_unavailable")


if __name__ == "__main__":
    unittest.main()
