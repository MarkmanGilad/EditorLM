"""Fixed-target Render adapter; no configuration mutations or write retries.

Wire contracts: https://api-docs.render.com/openapi/render-public-api-1.json
Reviewed 2026-09-05. The approved plan is compared, never applied to Render.
"""
from __future__ import annotations

import json
import re

import httpx

from deployment_guard import Deployment, DeploymentFailure, ObservationUnavailable, Phase, require, validate_commit

ORIGIN = "https://api.render.com/v1"
SERVICE_ID = "srv-dach3sifngtc73dfthc0"
OWNER_ID = "tea-dacgv2qfngtc73dfc160"
REPOSITORY = "https://github.com/MarkmanGilad/EditorLM"
SERVICE_PATH = "/services/" + SERVICE_ID
MAX_RESPONSE_BYTES = 2 * 1024 * 1024
MAX_HISTORY_PAGES = 20
PAGE_SIZE = 100
PHASES = {
    **dict.fromkeys(("created", "queued", "build_in_progress", "update_in_progress", "pre_deploy_in_progress"), Phase.PENDING),
    **dict.fromkeys(("build_failed", "update_failed", "pre_deploy_failed", "canceled"), Phase.FAILED),
    "live": Phase.LIVE,
    "deactivated": Phase.INACTIVE,
}


def validate_id(value):
    require(isinstance(value, str) and re.fullmatch(r"dep-[a-z0-9]{20}", value), "deployment_id_invalid")


def parse_deployment(value):
    require(isinstance(value, dict) and isinstance(value.get("commit"), dict), "deployment_response_invalid")
    phase = PHASES.get(value.get("status")) if isinstance(value.get("status"), str) else None
    require(phase is not None, "deployment_status_unknown")
    return Deployment(value.get("id"), value["commit"].get("id"), phase)


class RenderHosting:
    def __init__(self, client, api_key: str, expected_plan: str):
        require(isinstance(api_key, str) and re.fullmatch(r"[A-Za-z0-9_.-]{16,4096}", api_key), "deployment_api_key_invalid")
        require(isinstance(expected_plan, str) and re.fullmatch(r"[a-z0-9._-]{1,64}", expected_plan), "deployment_plan_required")
        self.client, self.api_key, self.expected_plan = client, api_key, expected_plan
        self._configuration = None

    def _request(self, method, suffix="", *, payload=None, params=None, observe=False):
        # Callers supply only fixed suffixes or strictly validated deployment IDs.
        # Never set shared auth headers or follow a provider-supplied Location.
        write = method == "POST"
        try:
            with self.client.stream(method, ORIGIN + SERVICE_PATH + suffix, json=payload, params=params,
                                    headers={"Authorization": "Bearer " + self.api_key,
                                             "Accept": "application/json", "Cache-Control": "no-store"},
                                    follow_redirects=False) as response:
                if observe and response.status_code in {408, 429, 500, 502, 503, 504}:
                    raise ObservationUnavailable()
                # 202 has no documented deployment handle. Even an error response
                # after a POST is not permission to repeat it automatically.
                require(response.status_code == (201 if write else 200),
                        "deployment_write_uncertain" if write else "deployment_api_http_failure")
                require(response.headers.get("content-type", "").split(";", 1)[0].strip().lower() == "application/json",
                        "deployment_response_invalid")
                body = bytearray()
                for chunk in response.iter_bytes():
                    require(len(body) + len(chunk) <= MAX_RESPONSE_BYTES, "deployment_response_too_large")
                    body.extend(chunk)
                return json.loads(body)
        except ObservationUnavailable:
            raise
        except DeploymentFailure:
            if write:
                raise DeploymentFailure("deployment_write_uncertain") from None
            raise
        except httpx.TransportError:
            if observe:
                raise ObservationUnavailable() from None
            raise DeploymentFailure("deployment_write_uncertain" if write else "deployment_api_unavailable") from None
        except Exception:
            raise DeploymentFailure("deployment_write_uncertain" if write else "deployment_response_invalid") from None

    def assert_ready(self):
        value = self._request("GET")
        require(isinstance(value, dict), "deployment_configuration_invalid")
        require(value.get("id") == SERVICE_ID and value.get("ownerId") == OWNER_ID
                and value.get("name") == "editorlm-managed-service" and value.get("type") == "web_service"
                and value.get("repo") in {REPOSITORY, REPOSITORY + ".git"}
                and value.get("branch") == "cloud-legacy" and value.get("rootDir") == "gateway/skill-service"
                and not value.get("imagePath"), "deployment_service_mismatch")
        require(value.get("suspended") == "not_suspended" and value.get("autoDeploy") == "no",
                "deployment_single_controller_required")
        details = value.get("serviceDetails")
        require(isinstance(details, dict), "deployment_configuration_invalid")
        docker = details.get("envSpecificDetails")
        require(details.get("runtime") == "docker" and details.get("env") == "docker"
                and details.get("region") == "frankfurt" and details.get("plan") == self.expected_plan
                and type(details.get("numInstances")) is int and details["numInstances"] == 1
                and details.get("healthCheckPath") == "/healthz"
                and not details.get("autoscaling") and not details.get("disk")
                and isinstance(docker, dict), "deployment_configuration_mismatch")
        maintenance = details.get("maintenanceMode")
        require(maintenance is None or (isinstance(maintenance, dict) and maintenance.get("enabled") is False),
                "deployment_configuration_mismatch")
        require(docker.get("dockerContext") in {".", "./"}
                and docker.get("dockerfilePath") in {"Dockerfile", "./Dockerfile"}
                and docker.get("dockerCommand") == "" and not docker.get("preDeployCommand")
                and not docker.get("registryCredential"), "deployment_build_configuration_mismatch")
        # Retain only operational configuration, never provider messages or env
        # values. Reject changes during smoke/observation as well as initial drift.
        configuration = {key: details.get(key) for key in (
            "runtime", "env", "region", "plan", "numInstances", "healthCheckPath",
            "envSpecificDetails", "buildPlan", "autoscaling", "disk", "maintenanceMode",
            "maxShutdownDelaySeconds", "previews", "pullRequestPreviewsEnabled", "ipAllowList",
        )}
        if self._configuration is not None:
            require(configuration == self._configuration, "deployment_configuration_changed")
        self._configuration = configuration

    def current(self):
        # Inspect all returned history, not just the latest deployment (which can
        # be a failed build while an older image remains live). Unknown statuses,
        # duplicate/cyclic pages and excessive history fail closed, never guess.
        live, seen_ids, seen_cursors, cursor = [], set(), set(), None
        for _ in range(MAX_HISTORY_PAGES):
            params = {"limit": PAGE_SIZE}
            if cursor is not None:
                params["cursor"] = cursor
            rows = self._request("GET", "/deploys", params=params)
            require(isinstance(rows, list) and len(rows) <= PAGE_SIZE, "deployment_history_invalid")
            if not rows:
                require(len(live) == 1, "deployment_live_ambiguous")
                return live[0]
            for row in rows:
                require(isinstance(row, dict), "deployment_history_invalid")
                deploy = parse_deployment(row.get("deploy"))
                require(deploy.id not in seen_ids, "deployment_history_unstable")
                seen_ids.add(deploy.id)
                require(deploy.phase is not Phase.PENDING, "deployment_already_in_progress", deploy.id)
                if deploy.phase is Phase.LIVE:
                    live.append(deploy)
                    require(len(live) <= 1, "deployment_live_ambiguous")
            cursor = rows[-1].get("cursor")
            require(isinstance(cursor, str) and re.fullmatch(r"[!-~]{1,2048}", cursor)
                    and cursor not in seen_cursors, "deployment_history_cursor_invalid")
            seen_cursors.add(cursor)
        raise DeploymentFailure("deployment_history_limit")

    def _write(self, suffix, payload):
        value = self._request("POST", suffix, payload=payload)
        try:
            return parse_deployment(value)
        except Exception:
            # A 201 with a malformed or incomplete body might still have created
            # a deployment. Preserve a valid handle if one was returned.
            identifier = value.get("id") if isinstance(value, dict) else None
            raise DeploymentFailure("deployment_write_uncertain", identifier) from None

    def trigger(self, commit):
        validate_commit(commit)
        return self._write("/deploys", {"commitId": commit, "clearCache": "do_not_clear"})

    def observe(self, deployment_id):
        validate_id(deployment_id)
        try:
            value = self._request("GET", "/deploys/" + deployment_id, observe=True)
            return parse_deployment(value)
        except DeploymentFailure as error:
            raise DeploymentFailure(error.code, deployment_id) from None

    def rollback(self, deployment_id):
        validate_id(deployment_id)
        return self._write("/rollback", {"deployId": deployment_id})
