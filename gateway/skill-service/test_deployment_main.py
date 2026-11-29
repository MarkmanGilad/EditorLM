import contextlib
import io
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, Mock, patch

import deployment_main as runner
from deployment_guard import DeploymentFailure

SHA = "a" * 40


def ci():
    return {"EDITORLM_MANAGED_DEPLOY_ENABLED": "true", "GITHUB_ACTIONS": "true",
            "GITHUB_REPOSITORY": "MarkmanGilad/EditorLM", "GITHUB_REF": "refs/heads/cloud-legacy",
            "GITHUB_EVENT_NAME": "push", "GITHUB_SHA": SHA}


class DeploymentEntryPointTests(unittest.TestCase):
    def test_disabled_wrong_repository_branch_or_event_stops_before_git_or_network(self):
        cases = [("EDITORLM_MANAGED_DEPLOY_ENABLED", "false"), ("GITHUB_ACTIONS", "false"),
                 ("GITHUB_REPOSITORY", "someone/fork"), ("GITHUB_REF", "refs/pull/1/merge"),
                 ("GITHUB_EVENT_NAME", "pull_request"), ("GITHUB_EVENT_NAME", "pull_request_target"),
                 ("GITHUB_SHA", "main")]
        for name, value in cases:
            with self.subTest(name=name), patch("deployment_main.subprocess.run") as git, patch("deployment_main.httpx.Client") as client:
                with self.assertRaises(DeploymentFailure):
                    runner.execute({**ci(), name: value})
                git.assert_not_called()
                client.assert_not_called()

    def test_git_reads_do_not_inherit_ci_credentials(self):
        outputs = [SHA, SHA, ""]
        def git(*args, **kwargs):
            self.assertNotIn("EDITORLM_RENDER_API_KEY", kwargs["env"])
            self.assertNotIn("EDITORLM_SMOKE_PASSWORD", kwargs["env"])
            self.assertEqual(kwargs["env"]["GIT_NO_LAZY_FETCH"], "1")
            return Mock(stdout=outputs.pop(0))
        with patch.dict(os.environ, {"EDITORLM_RENDER_API_KEY": "synthetic-secret", "EDITORLM_SMOKE_PASSWORD": "synthetic-password"}), patch("deployment_main.subprocess.run", side_effect=git):
            self.assertEqual(runner.validate_run(ci()), SHA)

    def test_real_git_checkout_requires_exact_clean_main_and_preserves_dirty_work(self):
        with tempfile.TemporaryDirectory(prefix="editorlm-ci-checkout-test-") as folder:
            root = Path(folder)
            environment = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1",
                           "GIT_AUTHOR_NAME": "Synthetic", "GIT_COMMITTER_NAME": "Synthetic",
                           "GIT_AUTHOR_EMAIL": "test@example.invalid", "GIT_COMMITTER_EMAIL": "test@example.invalid"}
            def git(*args):
                return subprocess.run(["git", *args], cwd=root, env=environment, check=True, capture_output=True,
                                      text=True, timeout=15, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).stdout.strip()
            git("init", "--quiet")
            document = root / "fixture.txt"
            document.write_text("original\n", encoding="utf-8")
            git("add", ".")
            git("commit", "--quiet", "-m", "synthetic release")
            commit = git("rev-parse", "HEAD")
            git("update-ref", "refs/remotes/origin/cloud-legacy", commit)
            environment = {**ci(), "GITHUB_SHA": commit}
            self.assertEqual(runner.validate_run(environment, root), commit)
            with self.assertRaisesRegex(DeploymentFailure, "deployment_checkout_mismatch"):
                runner.validate_run(ci(), root)
            document.write_text("preserve my changes\n", encoding="utf-8")
            with self.assertRaisesRegex(DeploymentFailure, "deployment_checkout_dirty"):
                runner.validate_run(environment, root)
            self.assertEqual(document.read_text(encoding="utf-8"), "preserve my changes\n")
            self.assertEqual(git("rev-parse", "HEAD"), commit)

    def test_verifier_prepares_actual_assets_once_and_uses_private_session_for_each_smoke(self):
        with contextlib.ExitStack() as stack, patch("deployment_main.release_snapshot", return_value=contextlib.nullcontext(runner.REPOSITORY)) as snapshot:
            identity = MagicMock()
            identity.session.return_value.__enter__.return_value = "synthetic-private-access-token"
            client = Mock()
            verifier = runner.ReleaseVerifier(runner.REPOSITORY, stack, identity, client, "1.4.0")
            service, version = verifier.prepare(SHA)
            self.assertEqual(service, runner.REPOSITORY / "gateway/skill-service")
            identity.session.assert_not_called()
            with patch("deployment_main.run_smoke") as smoke:
                verifier(SHA)
                verifier(SHA)
            snapshot.assert_called_once_with(runner.REPOSITORY, SHA)
            self.assertEqual(identity.session.call_count, 2)
            self.assertEqual(identity.session.return_value.__exit__.call_count, 2)
            smoke.assert_called_with(client, "synthetic-private-access-token", version, "1.4.0", root=service)

    def test_smoke_failure_still_closes_session_and_invalid_snapshot_never_authenticates(self):
        with contextlib.ExitStack() as stack, patch("deployment_main.release_snapshot", return_value=contextlib.nullcontext(runner.REPOSITORY)):
            identity = MagicMock()
            verifier = runner.ReleaseVerifier(runner.REPOSITORY, stack, identity, Mock(), "1.4.0")
            with patch("deployment_main.run_smoke", side_effect=RuntimeError("synthetic error")), self.assertRaises(RuntimeError):
                verifier(SHA)
            identity.session.return_value.__exit__.assert_called_once()
        with contextlib.ExitStack() as stack, patch("deployment_main.release_snapshot", side_effect=DeploymentFailure("deployment_snapshot_failed")):
            identity = MagicMock()
            verifier = runner.ReleaseVerifier(runner.REPOSITORY, stack, identity, Mock(), "1.4.0")
            with self.assertRaisesRegex(DeploymentFailure, "deployment_snapshot_failed"):
                verifier(SHA)
            identity.session.assert_not_called()
        for version in (None, "latest", "1.4.0\n", "01.4.0"):
            with self.assertRaisesRegex(DeploymentFailure, "deployment_medical_version_required"):
                runner.ReleaseVerifier(None, None, None, None, version)

    def test_execute_wires_three_private_clients_candidate_preflight_and_guard(self):
        clients = [MagicMock() for _ in range(3)]
        for client in clients:
            client.__enter__.return_value = client
        environment = {**ci(), "EDITORLM_RENDER_API_KEY": "render-secret", "EDITORLM_MANAGED_RENDER_PLAN": "0.5c-512mb",
                       "SUPABASE_PUBLISHABLE_KEY": "sb_publishable_fixture", "EDITORLM_SMOKE_EMAIL": "fixture@example.invalid",
                       "EDITORLM_SMOKE_PASSWORD": "smoke-private-password", "EDITORLM_SMOKE_USER_ID": "pinned-user-id",
                       "EDITORLM_MANAGED_MEDICAL_VERSION": "1.4.0"}
        with patch("deployment_main.validate_run", return_value=SHA), patch("deployment_main.httpx.Client", side_effect=clients) as factory, patch("deployment_main.RenderHosting") as hosting, patch("deployment_main.SmokeIdentity") as identity, patch("deployment_main.ReleaseVerifier") as verifier, patch("deployment_main.DeploymentGuard") as guard:
            guard.return_value.run.return_value = {"status": "verified"}
            self.assertEqual(runner.execute(environment), {"status": "verified"})
            hosting.assert_called_once_with(clients[0], "render-secret", "0.5c-512mb")
            identity.assert_called_once_with(clients[1], "sb_publishable_fixture", "fixture@example.invalid", "smoke-private-password", "pinned-user-id")
            verifier.return_value.prepare.assert_called_once_with(SHA)
            guard.assert_called_once_with(hosting.return_value, verifier.return_value, report=runner.report)
            guard.return_value.run.assert_called_once_with(SHA)
            self.assertEqual(factory.call_count, 3)
            for call in factory.call_args_list:
                self.assertIs(call.kwargs["follow_redirects"], False)
                self.assertIs(call.kwargs["trust_env"], False)
            for client in clients:
                client.__exit__.assert_called_once()

    def test_candidate_preflight_failure_prevents_hosted_reads_and_writes(self):
        with patch("deployment_main.validate_run", return_value=SHA), patch("deployment_main.httpx.Client"), patch("deployment_main.RenderHosting") as hosting, patch("deployment_main.SmokeIdentity"), patch("deployment_main.ReleaseVerifier") as verifier, patch("deployment_main.DeploymentGuard") as guard:
            verifier.return_value.prepare.side_effect = DeploymentFailure("deployment_snapshot_invalid")
            with self.assertRaisesRegex(DeploymentFailure, "deployment_snapshot_invalid"):
                runner.execute(ci())
            self.assertEqual(hosting.return_value.mock_calls, [])
            guard.assert_not_called()

    def test_cli_never_prints_raw_error_or_auth_values_and_returns_failure_after_rollback(self):
        cases = [(RuntimeError("PRIVATE SECRET"), "deployment_failed_inspect_host"),
                 (KeyboardInterrupt(), "deployment_interrupted_inspect_host"),
                 (DeploymentFailure("deployment_rolled_back", "dep-" + "c" * 20), "deployment_rolled_back")]
        for error, expected in cases:
            with self.subTest(expected=expected), patch.object(sys, "argv", ["deployment_main.py"]), patch("deployment_main.execute", side_effect=error), contextlib.redirect_stderr(io.StringIO()) as output:
                self.assertEqual(runner.main(), 1)
            self.assertIn(expected, output.getvalue())
            self.assertNotIn("PRIVATE SECRET", output.getvalue())
            self.assertNotIn("Traceback", output.getvalue())
        with patch.object(sys, "argv", ["deployment_main.py", "PRIVATE ARGUMENT"]), patch("deployment_main.execute") as execute, contextlib.redirect_stderr(io.StringIO()) as output:
            self.assertEqual(runner.main(), 1)
        execute.assert_not_called()
        self.assertNotIn("PRIVATE ARGUMENT", output.getvalue())


if __name__ == "__main__":
    unittest.main()
