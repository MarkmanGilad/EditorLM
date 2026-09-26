import contextlib
import io
import json
import unittest
import warnings
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

try:
    import httpx
    from fastapi.testclient import TestClient
    from app import app, store
    import smoke_service as smoke
except ModuleNotFoundError:
    TestClient = None


class ObservedClient:
    """Exercise the real ASGI routes, optionally corrupting one wire response."""
    def __init__(self, client, endpoint=None, mutate=None):
        self.client, self.endpoint, self.mutate = client, endpoint, mutate
        self.calls = []

    @contextlib.contextmanager
    def stream(self, method, url, **kwargs):
        self.calls.append((method, url, kwargs))
        with self.client.stream(method, url, **kwargs) as response:
            body = json.loads(response.read())
            if self.endpoint and url.endswith(self.endpoint):
                self.mutate(body)
            yield httpx.Response(response.status_code, json=body,
                                 headers={"Content-Type": "application/json", "Cache-Control": "no-store, private"},
                                 request=response.request)


@unittest.skipIf(TestClient is None, "FastAPI service dependencies unavailable")
class SmokeServiceTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.version = json.loads((Path(__file__).resolve().parents[2] / "package.json").read_text(encoding="utf-8"))["version"]
        # Local managed contracts may target the next release before a VSIX bump.
        self.version = max(self.version, store.load_project_workflow().minimum_client_version,
                           *(store.load(name).minimum_client_version for name in store.manifest['skills']),
                           key=lambda version: tuple(map(int, version.split('.'))))
        self.auth = patch("app.authorize_skill_request", new=AsyncMock())
        self.rpc = patch("capability_routes.rpc", new=AsyncMock(return_value="allowed"))
        self.authorization = self.auth.start()
        self.capability_rpc = self.rpc.start()
        self.addCleanup(self.auth.stop)
        self.addCleanup(self.rpc.stop)

    def run_smoke(self, client=None, **kwargs):
        return smoke.run_smoke(client or self.client, "synthetic-test-token", self.version, "1.4.0", **kwargs)

    def test_all_reference_and_core_checks_use_real_routes_both_hosts_and_both_package_contexts(self):
        client = ObservedClient(self.client)
        result = self.run_smoke(client)
        self.assertEqual(result["status"], "passed")
        self.assertEqual(result["checks"], len(client.calls))
        self.assertGreater(len(client.calls), 25)
        self.assertEqual(result["clientVersion"], self.version)
        self.assertEqual(result["skillCatalogRevision"], store.manifest["skillCatalogRevision"])
        self.assertEqual(self.authorization.await_count, len(client.calls) - 1)
        self.assertNotIn("Authorization", client.calls[0][2]["headers"])
        contexts = set()
        for method, url, options in client.calls:
            self.assertTrue(url.startswith(smoke.ORIGIN + "/"))
            self.assertIs(options["follow_redirects"], False)
            if method == "POST":
                self.assertEqual(options["headers"]["X-EditorLM-Client-Version"], self.version)
                self.assertEqual(options["headers"]["Authorization"], "Bearer synthetic-test-token")
            payload = options.get("json") or {}
            if "host" in payload:
                contexts.add((payload["host"], bool(payload["capabilities"])))
        self.assertEqual(contexts, {("codex", False), ("codex", True), ("claude-code", False), ("claude-code", True), ("github-copilot", False), ("github-copilot", True)})
        self.assertNotIn("synthetic-test-token", json.dumps(result))
        self.assertNotIn("body", result)

    def test_readiness_and_processing_bodies_are_individually_verified(self):
        for name in ("editorlm-draft", "editorlm-plan", "editorlm-document-review", "editorlm-source-processing"):
            def corrupt(body):
                if body.get("name") == name:
                    body["body"] = "stale served instructions"
            with self.subTest(name=name), self.assertRaisesRegex(smoke.SmokeFailure, "^smoke_body_mismatch$"):
                self.run_smoke(ObservedClient(self.client, "/v1/skills/get", corrupt))

    def test_linux_line_endings_are_allowed_but_other_content_changes_are_not(self):
        from types import SimpleNamespace
        import hashlib
        now = datetime.now(timezone.utc)
        expected = SimpleNamespace(version="1.0.0", minimum_client_version="2.1.11", body="first\r\nsecond\r\n")
        for body, valid in (("first\r\nsecond\r\n", True), ("first\nsecond\n", True),
                            ("first \nsecond\n", False), ("first\nchanged\n", False)):
            response = dict(requestId="request", version="1.0.0", minimumClientVersion="2.1.11", body=body,
                            sha256=hashlib.sha256(body.encode()).hexdigest(), expiresAt=(now + timedelta(minutes=10)).isoformat())
            if valid:
                smoke.verify_body(response, expected, "request", now)
            else:
                with self.assertRaisesRegex(smoke.SmokeFailure, "smoke_body_mismatch"):
                    smoke.verify_body(response, expected, "request", now)

    def test_origin_is_pinned_before_any_request_or_secret_prompt(self):
        for target in ("https://example.invalid", smoke.ORIGIN + ".example.invalid", smoke.ORIGIN + "/redirect",
                       "https://user:secret@skills.editorlm.com", smoke.ORIGIN + "?x=1", "http://skills.editorlm.com"):
            with self.subTest(target=target), self.assertRaisesRegex(smoke.SmokeFailure, "^smoke_origin_invalid$"):
                self.run_smoke(Mock(), origin=target)
            with patch("smoke_service.getpass.getpass") as prompt, contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(smoke.main(["--service-url", target, "--medical-capability-version", "1.4.0"]), 1)
                prompt.assert_not_called()
        self.assertEqual(smoke.validate_target(smoke.ORIGIN + "/"), smoke.ORIGIN)

    def test_status_ok_does_not_hide_wrong_catalog_or_missing_medical_dataset(self):
        for field in ("skillCatalogRevision", "datasetVersion"):
            client = ObservedClient(self.client, "/healthz", lambda body: body.update({field: "wrong-release"}))
            with self.subTest(field=field), self.assertRaisesRegex(smoke.SmokeFailure, "^smoke_health_revision$"):
                self.run_smoke(client)
            self.assertEqual(len(client.calls), 1)
        with patch("app.schedule_store", None), self.assertRaisesRegex(smoke.SmokeFailure, "^smoke_health_revision$"):
            self.run_smoke()

    def test_managed_bodies_require_exact_local_release_expiry_digest_and_context(self):
        mutations = (
            (lambda body: body.update(requestId="wrong"), "smoke_request_mismatch"),
            (lambda body: body.update(version="0.0.0"), "smoke_version_mismatch"),
            (lambda body: body.update(minimumClientVersion="0.0.0"), "smoke_version_mismatch"),
            (lambda body: body.update(body="Wrong but complete guidance"), "smoke_body_mismatch"),
            (lambda body: body.update(sha256="0" * 64), "smoke_body_digest"),
            (lambda body: body.update(expiresAt=(datetime.now(timezone.utc) - timedelta(days=1)).isoformat()), "smoke_body_expiry"),
            (lambda body: body.update(expiresAt=(datetime.now(timezone.utc) + timedelta(days=2)).isoformat()), "smoke_body_expiry"),
            (lambda body: body.update(expiresAt="not-a-time"), "smoke_body_expiry"),
            (lambda body: body.update(expiresAt="2030-01-01T00:00:00"), "smoke_body_expiry"),
            (lambda body: body.update(context={"host": "wrong", "capabilities": []}), "smoke_context_mismatch"),
            (lambda body: body.update(droppedCapabilities=[{"id": "medical.il-disability"}]), "smoke_context_mismatch"),
        )
        for endpoint in ("/v1/project-workflow/get",):
            for mutation, code in mutations:
                with self.subTest(endpoint=endpoint, code=code), self.assertRaisesRegex(smoke.SmokeFailure, "^" + code + "$"):
                    self.run_smoke(ObservedClient(self.client, endpoint, mutation))

    def test_core_and_medical_skills_and_entitlements_are_checked(self):
        with self.assertRaisesRegex(smoke.SmokeFailure, "^smoke_skill_name$"):
            self.run_smoke(ObservedClient(self.client, "/v1/skills/get", lambda body: body.update(name="wrong-skill")))
        self.capability_rpc.return_value = "capability_release_revoked"
        with self.assertRaises(smoke.SmokeFailure):
            self.run_smoke()
        self.assertGreater(self.capability_rpc.await_count, 0)

    def test_schedule_requires_full_deterministic_payload_not_only_nonempty_results(self):
        mutations = (
            lambda body: body["structuredInterpretation"].update(results=[{"wrong": "nonempty"}]),
            lambda body: body.update(sourceSha256="0" * 64),
            lambda body: body.update(datasetVersion="wrong-version"),
            lambda body: body.update(unexpected="extra metadata"),
        )
        for index, mutation in enumerate(mutations):
            with self.subTest(index=index), self.assertRaisesRegex(smoke.SmokeFailure, "^smoke_schedule_digest$"):
                self.run_smoke(ObservedClient(self.client, "/v1/impairment-schedule/lookup", mutation))
        with self.assertRaisesRegex(smoke.SmokeFailure, "^smoke_request_mismatch$"):
            self.run_smoke(ObservedClient(self.client, "/v1/impairment-schedule/lookup", lambda body: body.update(requestId="wrong")))

    def test_http_failures_are_bounded_sanitized_and_never_redirect_or_retry(self):
        responses = [
            (302, {"Location": "https://example.invalid/steal"}, b"private-host synthetic-test-token", "smoke_http_failure"),
            (503, {}, b"private-host synthetic-test-token", "smoke_http_failure"),
            (200, {"Content-Type": "text/html"}, b"<html>private-host</html>", "smoke_response_type"),
            (200, {"Content-Type": "application/json-incorrect"}, b"{}", "smoke_response_type"),
            (200, {"Cache-Control": "private"}, b"{}", "smoke_cache_policy"),
            (200, {"Cache-Control": "not-no-store"}, b"{}", "smoke_cache_policy"),
            (200, {}, b"x" * (smoke.MAX_RESPONSE_BYTES + 1), "smoke_response_too_large"),
            (200, {}, b"private-not-json", "smoke_transport_or_json_failure"),
            (200, {}, b"[]", "smoke_response_shape"),
        ]
        for status, headers, body, code in responses:
            calls = []
            def respond(request):
                calls.append(request)
                return httpx.Response(status, headers={"Content-Type": "application/json", "Cache-Control": "no-store", **headers}, content=body)
            with self.subTest(code=code), httpx.Client(transport=httpx.MockTransport(respond), follow_redirects=True) as client:
                with self.assertRaisesRegex(smoke.SmokeFailure, "^" + code + "$"):
                    smoke.fetch_json(client, smoke.ORIGIN, "/test", {"Authorization": "Bearer synthetic-test-token"})
                self.assertEqual(len(calls), 1)
        def disconnected(request):
            raise httpx.ReadTimeout("synthetic-test-token private-host")
        with httpx.Client(transport=httpx.MockTransport(disconnected)) as client:
            with self.assertRaisesRegex(smoke.SmokeFailure, "^smoke_transport_or_json_failure$"):
                smoke.fetch_json(client, smoke.ORIGIN, "/test", {})

    def test_cli_uses_private_stdin_or_non_echoing_prompt_and_sanitizes_failure(self):
        with patch("smoke_service.sys.stdin", io.StringIO("synthetic-test-token\n")), patch("smoke_service.getpass.getpass") as prompt:
            with contextlib.redirect_stderr(io.StringIO()) as errors:
                self.assertEqual(smoke.main(["--medical-capability-version", "1.4.0"]), 1)
            self.assertEqual(errors.getvalue().strip(), "smoke_interactive_console_required")
            prompt.assert_not_called()
            read_text = Path.read_text
            package = Path(__file__).resolve().parents[2] / 'package.json'
            def release_read(path, *args, **kwargs):
                value = read_text(path, *args, **kwargs)
                if path == package:
                    manifest = json.loads(value)
                    manifest['version'] = self.version
                    return json.dumps(manifest)
                return value
            with patch("smoke_service.httpx.Client", return_value=self.client), patch.object(Path, 'read_text', release_read), contextlib.redirect_stdout(io.StringIO()) as output:
                self.assertEqual(smoke.main(["--medical-capability-version", "1.4.0", "--token-stdin"]), 0)
                self.assertGreater(json.loads(output.getvalue())["checks"], 25)
                self.assertNotIn("synthetic-test-token", output.getvalue())
        console = Mock()
        console.isatty.return_value = True
        with patch("smoke_service.sys.stdin", console), contextlib.redirect_stderr(io.StringIO()) as errors:
            with patch("smoke_service.getpass.getpass", side_effect=lambda *_: warnings.warn("synthetic-private", smoke.getpass.GetPassWarning)):
                self.assertEqual(smoke.main(["--medical-capability-version", "1.4.0"]), 1)
                self.assertEqual(errors.getvalue().strip(), "smoke_check_failed")


if __name__ == "__main__":
    unittest.main()
