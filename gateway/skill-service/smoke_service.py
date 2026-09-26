"""Operator smoke test against the local release: no migrations or provider calls."""
from __future__ import annotations

from agent_hosts import AGENT_HOSTS

import argparse
import getpass
import hashlib
import json
import re
import sys
import warnings
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import httpx

from schedule_store import ScheduleStore
from skill_store import SkillStore

ORIGIN = "https://skills.editorlm.com"
MAX_RESPONSE_BYTES = 2_000_000


class SmokeFailure(RuntimeError):
    """Only fixed, operator-safe failure codes may leave this module."""


def require(value, code):
    if not value:
        raise SmokeFailure(code)


def validate_target(origin: str) -> str:
    require(origin in {ORIGIN, ORIGIN + "/"}, "smoke_origin_invalid")
    return ORIGIN


def digest(value) -> str:
    data = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(data.encode("utf-8")).hexdigest()


def fetch_json(client, origin, path, headers, payload=None):
    # Never follow even a same-origin redirect with the bearer credential.
    try:
        with client.stream("GET" if payload is None else "POST", origin + path,
                           headers=headers, json=payload, follow_redirects=False) as response:
            require(response.status_code == 200, "smoke_http_failure")
            require(response.headers.get("content-type", "").split(";", 1)[0].strip().lower() == "application/json", "smoke_response_type")
            require("no-store" in {part.strip().lower() for part in response.headers.get("cache-control", "").split(",")}, "smoke_cache_policy")
            body = bytearray()
            for chunk in response.iter_bytes():
                require(len(body) + len(chunk) <= MAX_RESPONSE_BYTES, "smoke_response_too_large")
                body.extend(chunk)
            result = json.loads(body)
            require(isinstance(result, dict), "smoke_response_shape")
            return result
    except SmokeFailure:
        raise
    except Exception:
        raise SmokeFailure("smoke_transport_or_json_failure") from None


def verify_body(value, expected, request_id, now):
    require(value.get("requestId") == request_id, "smoke_request_mismatch")
    require(value.get("version") == expected.version and value.get("minimumClientVersion") == expected.minimum_client_version,
            "smoke_version_mismatch")
    body = value.get("body")
    # Windows checkouts can retain CRLF; the Linux service serves LF. Allow only
    # that exact transport representation, never other whitespace/content drift.
    require(isinstance(body, str) and body in (expected.body, expected.body.replace("\r\n", "\n")), "smoke_body_mismatch")
    require(value.get("sha256") == hashlib.sha256(body.encode("utf-8")).hexdigest(), "smoke_body_digest")
    try:
        expiry = datetime.fromisoformat(value["expiresAt"].replace("Z", "+00:00"))
        fresh = now - timedelta(minutes=5) < expiry <= now + timedelta(hours=24)
    except (KeyError, TypeError, ValueError, AttributeError):
        fresh = False
    require(fresh, "smoke_body_expiry")


def run_smoke(client, access_token: str, client_version: str, medical_version: str,
              origin=ORIGIN, root: Path | None = None, now=None):
    origin = validate_target(origin)
    require(isinstance(access_token, str) and re.fullmatch(r"[A-Za-z0-9_.-]{1,16384}", access_token), "smoke_token_invalid")
    require(re.fullmatch(r"\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?", client_version), "smoke_client_version_invalid")
    require(re.fullmatch(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)", medical_version), "smoke_package_version_invalid")
    store = SkillStore(root) if root else SkillStore()
    schedule = ScheduleStore(store.root / "law")
    now = now or datetime.now(timezone.utc)
    health = fetch_json(client, origin, "/healthz", {"Cache-Control": "no-store"})
    require(health == {"status": "ok", "skillCatalogRevision": store.manifest["skillCatalogRevision"],
                       "datasetVersion": schedule.manifest["datasetVersion"]}, "smoke_health_revision")
    headers = {"Authorization": "Bearer " + access_token, "X-EditorLM-Client-Version": client_version,
               "Cache-Control": "no-store"}
    checks = 1
    for host in AGENT_HOSTS:
        for capabilities in ([], [{"id": "medical.il-disability", "version": medical_version}]):
            context = {"host": host, "capabilities": capabilities}
            ids = {item["id"] for item in capabilities}
            for endpoint, expected, extra in (
                ("/v1/project-workflow/get", store.load_project_workflow(ids, host), {}),
            ):
                request_id = str(uuid4())
                value = fetch_json(client, origin, endpoint, {**headers, "X-Client-Request-Id": request_id}, {**context, **extra})
                verify_body(value, expected, request_id, now)
                require(value.get("context") == context and value.get("droppedCapabilities") == [], "smoke_context_mismatch")
                checks += 1
    for name in store.manifest["skills"]:
        request_id = str(uuid4())
        skill_headers = {**headers, "X-Client-Request-Id": request_id}
        if store.capability_for(name) != "editorlm.core":
            skill_headers["X-EditorLM-Capability-Version"] = medical_version
        value = fetch_json(client, origin, "/v1/skills/get", skill_headers, {"name": name})
        verify_body(value, store.load(name), request_id, now)
        require(value.get("name") == name, "smoke_skill_name")
        checks += 1
        reference_ids = list(store.manifest["skills"][name]["references"])
        while reference_ids:
            request_id = str(uuid4())
            expected, remaining = store.load_references(name, store.load(name).version, reference_ids)
            value = fetch_json(client, origin, "/v1/skills/references/get",
                               {**skill_headers, "X-Client-Request-Id": request_id},
                               {"name": name, "version": store.load(name).version, "reference_ids": reference_ids,
                                "capabilities": [{"id": "medical.il-disability", "version": medical_version}]})
            require(value.get("name") == name and value.get("version") == store.load(name).version
                    and value.get("remaining_reference_ids") == remaining
                    and value.get("requestId") == request_id, "smoke_reference_binding")
            actual = value.get("references", [])
            require(len(actual) == len(expected), "smoke_reference_count")
            for result, reference in zip(actual, expected):
                require(result.get("id") == reference["id"], "smoke_reference_id")
                body = result.get("body")
                require(body in (reference["body"], reference["body"].replace("\r\n", "\n")), "smoke_body_mismatch")
                require(result.get("sha256") == hashlib.sha256(body.encode("utf-8")).hexdigest(), "smoke_body_digest")
            reference_ids = remaining
            checks += 1
    # Compare the full deterministic lookup to the local release, not merely a
    # server-supplied HTML-source hash or a non-empty list of arbitrary results.
    expected_schedule = schedule.lookup(query="סוכרת", limit=1, view="structured")
    require(expected_schedule["structuredInterpretation"]["results"], "smoke_local_schedule_empty")
    request_id = str(uuid4())
    value = fetch_json(client, origin, "/v1/impairment-schedule/lookup",
                       {**headers, "X-Client-Request-Id": request_id, "X-EditorLM-Capability-Version": medical_version},
                       {"query": "סוכרת", "limit": 1, "view": "structured"})
    require(value.pop("requestId", None) == request_id, "smoke_request_mismatch")
    expected_digest = digest(expected_schedule)
    require(digest(value) == expected_digest, "smoke_schedule_digest")
    checks += 1

    def navigation_check(arguments):
        request_id = str(uuid4())
        expected = schedule.lookup(**arguments)
        actual = fetch_json(client, origin, "/v1/impairment-schedule/lookup",
                            {**headers, "X-Client-Request-Id": request_id, "X-EditorLM-Capability-Version": medical_version},
                            arguments)
        require(actual.pop("requestId", None) == request_id, "smoke_request_mismatch")
        require(digest(actual) == digest(expected), "smoke_schedule_navigation")
        return actual

    chapters = navigation_check({"action": "list_chapters", "limit": 2})["navigation"]
    require(chapters["nextCursor"] is not None, "smoke_navigation_continuation")
    navigation_check({"action": "list_chapters", "limit": 2, "cursor": chapters["nextCursor"]})
    chapter = chapters["items"][0]["chapter"]
    sections = navigation_check({"action": "list_sections", "chapter": chapter, "limit": 2})["navigation"]
    require(sections["nextCursor"] is not None, "smoke_navigation_continuation")
    navigation_check({"action": "list_sections", "chapter": chapter, "limit": 2, "cursor": sections["nextCursor"]})
    navigation_check({"provision_id": sections["items"][0]["provisionIds"][0], "view": "both"})
    checks += 5
    return {"status": "passed", "checks": checks, "clientVersion": client_version,
            "skillCatalogRevision": store.manifest["skillCatalogRevision"],
            "datasetVersion": schedule.manifest["datasetVersion"], "scheduleDigest": expected_digest}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--service-url", default=ORIGIN)
    parser.add_argument("--medical-capability-version", required=True)
    parser.add_argument("--token-stdin", action="store_true", help="Read the test token from a private parent-process pipe")
    args = parser.parse_args(argv)
    token = None
    try:
        validate_target(args.service_url)  # Validate before asking for credentials.
        version = json.loads((Path(__file__).resolve().parents[2] / "package.json").read_text(encoding="utf-8"))["version"]
        if args.token_stdin:
            require(not sys.stdin.isatty(), "smoke_private_pipe_required")
            token = sys.stdin.readline(16386).rstrip("\r\n")
        else:
            require(sys.stdin.isatty(), "smoke_interactive_console_required")
            with warnings.catch_warnings():
                # A terminal backend failure must never fall back to echoed input.
                warnings.simplefilter("error", getpass.GetPassWarning)
                token = getpass.getpass("EditorLM test-account access token (hidden): ")
        with httpx.Client(timeout=httpx.Timeout(120, connect=15), follow_redirects=False, trust_env=False) as client:
            result = run_smoke(client, token, version, args.medical_capability_version, origin=args.service_url)
        print(json.dumps(result))
        return 0
    except SmokeFailure as error:
        print(str(error), file=sys.stderr)
    except Exception:
        print("smoke_check_failed", file=sys.stderr)
    finally:
        token = None
    return 1


if __name__ == "__main__":
    sys.exit(main())
