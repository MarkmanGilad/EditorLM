"""Protected CI entry point for one immutable managed-service deployment.

Disabled unless explicitly enabled on this repository's main workflow. Settings
and credentials come only from the protected deployment environment, not args.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from contextlib import ExitStack
from pathlib import Path

import httpx

from deployment_guard import DeploymentFailure, DeploymentGuard, require, validate_commit
from deployment_render import RenderHosting
from deployment_smoke import SmokeIdentity
from deployment_snapshot import release_snapshot
from schedule_store import ScheduleStore
from skill_store import SkillStore
from smoke_service import run_smoke

REPOSITORY = Path(__file__).resolve().parents[2]


def validate_run(environment, repository=REPOSITORY):
    # These are fail-closed deployment guards, not a substitute for GitHub's
    # protected environments, branch review and tightly held hosting credentials.
    require(environment.get("EDITORLM_MANAGED_DEPLOY_ENABLED") == "true", "deployment_not_enabled")
    require(environment.get("GITHUB_ACTIONS") == "true"
            and environment.get("GITHUB_REPOSITORY") == "MarkmanGilad/EditorLM"
            and environment.get("GITHUB_REF") == "refs/heads/main"
            and environment.get("GITHUB_EVENT_NAME") in {"push", "workflow_dispatch"}, "deployment_ci_required")
    commit = environment.get("GITHUB_SHA")
    validate_commit(commit)
    child_env = {key: value for key, value in os.environ.items()
                 if key.upper() in {"PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP"}}
    child_env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull,
                     GIT_TERMINAL_PROMPT="0", GIT_NO_LAZY_FETCH="1")
    try:
        def git(*arguments):
            return subprocess.run(["git", *arguments], cwd=repository, env=child_env, check=True,
                                  stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=15,
                                  creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).stdout.strip()
        require(git("rev-parse", "HEAD") == commit and git("rev-parse", "refs/remotes/origin/main") == commit,
                "deployment_checkout_mismatch")
        require(not git("status", "--porcelain", "--untracked-files=normal"), "deployment_checkout_dirty")
    except DeploymentFailure:
        raise
    except Exception:
        raise DeploymentFailure("deployment_checkout_unavailable") from None
    return commit


class ReleaseVerifier:
    def __init__(self, repository, stack, identity, client, medical_version):
        require(isinstance(medical_version, str)
                and re.fullmatch(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)", medical_version),
                "deployment_medical_version_required")
        self.repository, self.stack, self.identity = repository, stack, identity
        self.client, self.medical_version, self.prepared = client, medical_version, {}

    def prepare(self, commit):
        validate_commit(commit)
        if commit not in self.prepared:
            try:
                root = self.stack.enter_context(release_snapshot(self.repository, commit))
                version = json.loads((root / "package.json").read_text(encoding="utf-8"))["version"]
                require(isinstance(version, str) and re.fullmatch(r"\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?", version),
                        "deployment_snapshot_version_invalid")
                service = root / "gateway/skill-service"
                store = SkillStore(service)
                # Reject incomplete local expectations before any deployment.
                for name in store.manifest["skills"]:
                    store.load(name)
                for host in ("codex", "claude-code"):
                    for capabilities in (set(), {"medical.il-disability"}):
                        store.load_project_workflow(capabilities, host)
                        store.load_project_tool_guide("windows", capabilities, host)
                ScheduleStore(service / "law").lookup(query="סוכרת", limit=1, view="structured")
                self.prepared[commit] = (service, version)
            except DeploymentFailure:
                raise
            except Exception:
                raise DeploymentFailure("deployment_snapshot_invalid") from None
        return self.prepared[commit]

    def __call__(self, commit):
        service, version = self.prepare(commit)
        with self.identity.session() as access_token:
            run_smoke(self.client, access_token, version, self.medical_version, root=service)


def report(event, deployment):
    print(json.dumps({"event": event, "deploymentId": deployment.id,
                      "commit": deployment.commit, "phase": deployment.phase.value}), flush=True)


def execute(environment, repository=REPOSITORY):
    commit = validate_run(environment, repository)
    # Three separate clients, no shared Authorization defaults, no proxies from
    # ambient environment, no redirects or transport-layer POST retries.
    with ExitStack() as stack:
        def client():
            return stack.enter_context(httpx.Client(timeout=httpx.Timeout(20, connect=10),
                                                    follow_redirects=False, trust_env=False))
        hosting = RenderHosting(client(), environment.get("EDITORLM_RENDER_API_KEY"),
                                environment.get("EDITORLM_MANAGED_RENDER_PLAN"))
        identity = SmokeIdentity(client(), environment.get("SUPABASE_PUBLISHABLE_KEY"),
                                 environment.get("EDITORLM_SMOKE_EMAIL"), environment.get("EDITORLM_SMOKE_PASSWORD"),
                                 environment.get("EDITORLM_SMOKE_USER_ID"))
        verifier = ReleaseVerifier(repository, stack, identity, client(),
                                   environment.get("EDITORLM_MANAGED_MEDICAL_VERSION"))
        verifier.prepare(commit)
        return DeploymentGuard(hosting, verifier, report=report).run(commit)


def main():
    try:
        require(len(sys.argv) == 1, "deployment_arguments_not_supported")
        result = execute(os.environ)
        print(json.dumps(result), flush=True)
        return 0
    except DeploymentFailure as error:
        print(json.dumps({"status": "failed", "code": error.code, "deploymentId": error.deployment_id}), file=sys.stderr)
    except KeyboardInterrupt:
        print('{"status":"failed","code":"deployment_interrupted_inspect_host"}', file=sys.stderr)
    except Exception:
        # Never include exception strings, traceback, auth responses, environment
        # values or HTTP request headers in a CI log.
        print('{"status":"failed","code":"deployment_failed_inspect_host"}', file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
