import json
import unittest
from unittest.mock import patch

import httpx

from deployment_guard import DeploymentFailure, DeploymentGuard, ObservationUnavailable, Phase
from deployment_render import MAX_RESPONSE_BYTES, OWNER_ID, PHASES, REPOSITORY, SERVICE_ID, RenderHosting

TOKEN = "rnd_synthetic_test_credential"
OLD, NEW, ROLLBACK = ("dep-" + character * 20 for character in "abc")
OLD_SHA, NEW_SHA = "a" * 40, "b" * 40


def service():
    return {"id": SERVICE_ID, "ownerId": OWNER_ID, "name": "editorlm-managed-service", "type": "web_service",
            "repo": REPOSITORY, "branch": "cloud-legacy", "rootDir": "gateway/skill-service",
            "suspended": "not_suspended", "autoDeploy": "no", "serviceDetails": {
                "env": "docker", "runtime": "docker", "region": "frankfurt", "plan": "0.5c-512mb",
                "numInstances": 1, "healthCheckPath": "/healthz", "buildPlan": "starter",
                "envSpecificDetails": {"dockerContext": ".", "dockerfilePath": "./Dockerfile", "dockerCommand": ""}}}


def deploy(identifier=OLD, sha=OLD_SHA, status="live"):
    return {"id": identifier, "commit": {"id": sha, "message": "UNTRUSTED COMMIT MESSAGE"}, "status": status}


def page(*deployments):
    return [{"deploy": value, "cursor": "opaque+/=" + str(index)} for index, value in enumerate(deployments)]


class RenderTests(unittest.TestCase):
    def hosting(self, handler):
        self.requests = []
        def transport(request):
            self.requests.append(request)
            self.assertEqual(str(request.url).split("/v1/")[0], "https://api.render.com")
            self.assertTrue(request.url.path.startswith("/v1/services/" + SERVICE_ID))
            self.assertEqual(request.headers["authorization"], "Bearer " + TOKEN)
            return handler(request)
        client = httpx.Client(transport=httpx.MockTransport(transport), follow_redirects=True)
        self.addCleanup(client.close)
        self.assertNotIn("authorization", client.headers)
        return RenderHosting(client, TOKEN, "0.5c-512mb")

    def test_requires_exact_service_configuration_and_detects_change_during_run(self):
        configured = service()
        hosting = self.hosting(lambda request: httpx.Response(200, json=configured))
        hosting.assert_ready()
        hosting.assert_ready()
        configured["serviceDetails"]["buildPlan"] = "performance"
        with self.assertRaisesRegex(DeploymentFailure, "deployment_configuration_changed"):
            hosting.assert_ready()
        self.assertTrue(all(request.method == "GET" for request in self.requests))

    def test_mismatched_suspended_auto_deploy_and_unapproved_configuration_are_refused(self):
        cases = [
            ("id", "srv-elsewhere"), ("ownerId", "another-owner"), ("name", "another-service"),
            ("type", "static_site"), ("repo", REPOSITORY + ".attacker.invalid"), ("branch", "feature"),
            ("rootDir", "gateway/account-service"), ("imagePath", "registry.invalid/image"),
            ("suspended", "suspended"), ("autoDeploy", "yes"),
            ("serviceDetails.plan", "free"), ("serviceDetails.env", "python"),
            ("serviceDetails.runtime", "python"), ("serviceDetails.region", "oregon"),
            ("serviceDetails.numInstances", True), ("serviceDetails.numInstances", 2),
            ("serviceDetails.healthCheckPath", "/"), ("serviceDetails.disk", {"id": "disk-other"}),
            ("serviceDetails.autoscaling", {"enabled": True}), ("serviceDetails.maintenanceMode", {"enabled": True}),
            ("serviceDetails.envSpecificDetails.dockerContext", "../other"),
            ("serviceDetails.envSpecificDetails.dockerfilePath", "OtherDockerfile"),
            ("serviceDetails.envSpecificDetails.dockerCommand", "another-command"),
            ("serviceDetails.envSpecificDetails.preDeployCommand", "a-command"),
        ]
        for field, value in cases:
            with self.subTest(field=field):
                data = service()
                parent = data
                *ancestors, key = field.split(".")
                for ancestor in ancestors:
                    parent = parent[ancestor]
                parent[key] = value
                hosting = self.hosting(lambda request: httpx.Response(200, json=data))
                with self.assertRaises(DeploymentFailure):
                    hosting.assert_ready()
                self.assertEqual(len(self.requests), 1)
                self.assertEqual(self.requests[0].method, "GET")

    def test_history_finds_old_live_behind_failed_build_and_follows_opaque_cursor(self):
        pages = [page(deploy(NEW, NEW_SHA, "build_failed")), page(deploy()), []]
        # Distinct opaque cursors; URI encoding must preserve + / = as query data.
        pages[1][0]["cursor"] = "next+/="
        hosting = self.hosting(lambda request: httpx.Response(200, json=pages.pop(0)))
        current = hosting.current()
        self.assertEqual((current.id, current.commit, current.phase), (OLD, OLD_SHA, Phase.LIVE))
        self.assertEqual(self.requests[1].url.params["cursor"], "opaque+/=0")
        self.assertEqual(self.requests[2].url.params["cursor"], "next+/=")

    def test_unknown_busy_duplicate_or_ambiguous_history_never_returns_current(self):
        cases = [
            ([], "deployment_live_ambiguous"),
            (page(deploy(status="new_unknown_status")), "deployment_status_unknown"),
            (page(deploy(status="queued")), "deployment_already_in_progress"),
            (page(deploy(), deploy(NEW, NEW_SHA)), "deployment_live_ambiguous"),
            (page(deploy(), deploy()), "deployment_history_unstable"),
            ([{"deploy": deploy(), "cursor": "\n"}], "deployment_history_cursor_invalid"),
            ([{"deploy": {"id": OLD, "status": "live"}, "cursor": "valid"}], "deployment_response_invalid"),
        ]
        for response, error in cases:
            with self.subTest(error=error):
                hosting = self.hosting(lambda request: httpx.Response(200, json=response))
                with self.assertRaisesRegex(DeploymentFailure, error):
                    hosting.current()

    def test_history_is_bounded_and_never_ignores_remaining_pages(self):
        hosting = self.hosting(lambda request: httpx.Response(200, json=page(deploy())))
        with patch("deployment_render.MAX_HISTORY_PAGES", 1), self.assertRaisesRegex(DeploymentFailure, "deployment_history_limit"):
            hosting.current()
        self.assertEqual(len(self.requests), 1)

    def test_all_documented_statuses_map_to_explicit_phases(self):
        for status, phase in PHASES.items():
            with self.subTest(status=status):
                hosting = self.hosting(lambda request: httpx.Response(200, json=deploy(status=status)))
                self.assertEqual(hosting.observe(OLD).phase, phase)

    def test_posts_use_exact_commit_or_previous_build_and_request_scoped_auth(self):
        hosting = self.hosting(lambda request: httpx.Response(201, json=deploy(NEW, NEW_SHA, "created")))
        hosting.trigger(NEW_SHA)
        hosting.rollback(OLD)
        self.assertEqual(json.loads(self.requests[0].content), {"commitId": NEW_SHA, "clearCache": "do_not_clear"})
        self.assertEqual(json.loads(self.requests[1].content), {"deployId": OLD})
        self.assertTrue(str(self.requests[1].url).endswith("/rollback"))
        self.assertNotIn(TOKEN, str(self.requests[0].url))

    def test_uncertain_writes_are_never_retried_or_redirected(self):
        responses = [httpx.Response(202), httpx.Response(503, text=TOKEN),
                     httpx.Response(307, headers={"location": "https://attacker.invalid/"}),
                     httpx.Response(201, json={"id": NEW, "status": "live"}),
                     httpx.Response(201, json={"id": 123}), httpx.Response(201, text=TOKEN),
                     httpx.Response(201, content=b"x" * (MAX_RESPONSE_BYTES + 1), headers={"content-type": "application/json"})]
        for response in responses:
            with self.subTest(status=response.status_code):
                hosting = self.hosting(lambda request: response)
                with self.assertRaisesRegex(DeploymentFailure, "deployment_write_uncertain") as error:
                    hosting.trigger(NEW_SHA)
                self.assertNotIn(TOKEN, str(error.exception))
                self.assertEqual(len(self.requests), 1)
        def timeout(request):
            raise httpx.ReadTimeout(TOKEN, request=request)
        hosting = self.hosting(timeout)
        with self.assertRaisesRegex(DeploymentFailure, "deployment_write_uncertain"):
            hosting.rollback(OLD)
        self.assertEqual(len(self.requests), 1)

    def test_only_status_reads_classify_transient_errors_for_retry(self):
        for status in (408, 429, 500, 502, 503, 504):
            with self.subTest(status=status):
                hosting = self.hosting(lambda request: httpx.Response(status, text=TOKEN))
                with self.assertRaises(ObservationUnavailable):
                    hosting.observe(OLD)
                with self.assertRaises(DeploymentFailure):
                    hosting.assert_ready()
        for status in (200, 302, 401, 403, 404):
            hosting = self.hosting(lambda request: httpx.Response(status, text=TOKEN))
            with self.assertRaises(DeploymentFailure):
                hosting.observe(OLD)

    def test_input_cannot_change_origin_path_or_request_auth(self):
        hosting = self.hosting(lambda request: self.fail("Must not send a request"))
        for value in ("../other", "https://attacker.invalid", OLD + "\n", None, 123):
            with self.subTest(value=value):
                with self.assertRaises(DeploymentFailure):
                    hosting.observe(value)
                with self.assertRaises(DeploymentFailure):
                    hosting.rollback(value)
                with self.assertRaises(DeploymentFailure):
                    hosting.trigger(value)
        for token in ("", TOKEN + "\r\nInjected: value", None):
            with self.assertRaises(DeploymentFailure):
                RenderHosting(None, token, "0.5c-512mb")
        with self.assertRaises(DeploymentFailure):
            RenderHosting(None, TOKEN, "")

    def test_real_adapter_and_guard_complete_semantic_rollback_sequence(self):
        history = [deploy()]
        writes, checked = [], []
        def handler(request):
            path = request.url.path
            if request.method == "POST":
                writes.append((path.rsplit("/", 1)[-1], json.loads(request.content)))
                identifier, sha = (NEW, NEW_SHA) if path.endswith("/deploys") else (ROLLBACK, OLD_SHA)
                for value in history:
                    if value["status"] == "live":
                        value["status"] = "deactivated"
                history.insert(0, deploy(identifier, sha, "live"))
                return httpx.Response(201, json=deploy(identifier, sha, "created"))
            if path.endswith(SERVICE_ID):
                return httpx.Response(200, json=service())
            if path.endswith("/deploys"):
                return httpx.Response(200, json=[] if "cursor" in request.url.params else page(*history))
            return httpx.Response(200, json=next(value for value in history if path.endswith(value["id"])))
        hosting = self.hosting(handler)
        def verify(commit):
            checked.append(commit)
            if commit == NEW_SHA:
                raise RuntimeError("synthetic semantic failure " + TOKEN)
        guard = DeploymentGuard(hosting, verify)
        with self.assertRaisesRegex(DeploymentFailure, "deployment_rolled_back") as error:
            guard.run(NEW_SHA)
        self.assertEqual(error.exception.deployment_id, ROLLBACK)
        self.assertEqual(checked, [OLD_SHA, NEW_SHA, OLD_SHA])
        self.assertEqual(writes, [("deploys", {"commitId": NEW_SHA, "clearCache": "do_not_clear"}),
                                  ("rollback", {"deployId": OLD})])
        self.assertNotIn(TOKEN, str(error.exception))


if __name__ == "__main__":
    unittest.main()
