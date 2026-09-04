from __future__ import annotations

import os
import re
from datetime import datetime, timedelta, timezone
from typing import Literal
from uuid import UUID

import httpx
import uvicorn
from fastapi import FastAPI, Header, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from schedule_store import ScheduleStore
from skill_store import SkillStore
from capability_routes import router as capability_router


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
app.include_router(capability_router)
store = SkillStore()
try:
    schedule_store = ScheduleStore(store.root / "law")
except (OSError, ValueError, RuntimeError):
    schedule_store = None  # Optional medical data must not take core workflows down.
VERSION_PATTERN = re.compile(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$")


class SkillRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str


class ProjectToolGuideRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    platform: Literal["windows", "macos", "linux"]


class ScheduleRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: str | None = Field(default=None, min_length=1, max_length=500)
    chapter: str | None = Field(default=None, min_length=1, max_length=200)
    provision_id: str | None = Field(default=None, min_length=1, max_length=500)
    limit: int = Field(default=8, ge=1, le=20)
    view: Literal["structured", "source", "both"] = "structured"


@app.get("/healthz")
async def health(response: Response) -> dict[str, str]:
    try:
        loaded = store.load("editorlm-project-subject")
        workflow = store.load_project_workflow()
        tool_guide = store.load_project_tool_guide("windows")
        dataset_version = schedule_store.manifest.get("datasetVersion") if schedule_store else "unavailable"
        catalog_version = store.manifest.get("catalogVersion")
        if not loaded.body or not workflow.body or not tool_guide.body or not isinstance(dataset_version, str) or not isinstance(catalog_version, str):
            raise RuntimeError("invalid_store")
    except (KeyError, OSError, RuntimeError):
        raise HTTPException(503, "service_unavailable") from None
    response.headers["Cache-Control"] = "no-store"
    return {"status": "ok", "catalogVersion": catalog_version, "datasetVersion": dataset_version}


@app.exception_handler(HTTPException)
async def safe_http_error(_request: Request, error: HTTPException) -> JSONResponse:
    code = error.detail if isinstance(error.detail, str) else "skill_service_error"
    return JSONResponse({"error": code}, status_code=error.status_code, headers={"Cache-Control": "no-store"})


@app.exception_handler(RequestValidationError)
async def safe_validation_error(_request: Request, _error: RequestValidationError) -> JSONResponse:
    return JSONResponse({"error": "invalid_request"}, status_code=400, headers={"Cache-Control": "no-store"})


@app.post("/v1/skills/get")
async def get_skill(
    payload: SkillRequest,
    response: Response,
    authorization: str | None = Header(default=None),
    client_version: str | None = Header(default=None, alias="X-EditorLM-Client-Version"),
    request_id: str | None = Header(default=None, alias="X-Client-Request-Id"),
    capability_version: str | None = Header(default=None, alias="X-EditorLM-Capability-Version"),
) -> dict[str, str]:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "unauthenticated")
    if not client_version or not VERSION_PATTERN.fullmatch(client_version):
        raise HTTPException(400, "invalid_client_version")
    try:
        UUID(request_id or "")
    except ValueError:
        raise HTTPException(400, "invalid_request_id") from None
    await authorize_skill_request(authorization)
    if payload.name in {"editorlm-medical-committee-argument", "editorlm-medical-evidence-classification"}:
        await authorize_medical_capability(authorization, capability_version)
    try:
        skill = store.load(payload.name)
    except KeyError:
        raise HTTPException(404, "skill_not_found") from None
    except RuntimeError:
        raise HTTPException(503, "skill_unavailable") from None
    if version_tuple(client_version) < version_tuple(skill.minimum_client_version):
        raise HTTPException(409, "client_update_required")
    response.headers["Cache-Control"] = "no-store, private"
    response.headers["Pragma"] = "no-cache"
    expires_at = datetime.now(timezone.utc) + timedelta(minutes=15)
    return {
        "name": skill.name,
        "version": skill.version,
        "minimumClientVersion": skill.minimum_client_version,
        "sha256": skill.sha256,
        "body": skill.body,
        "expiresAt": expires_at.isoformat().replace("+00:00", "Z"),
        "requestId": request_id or "",
    }

@app.post("/v1/project-workflow/get")
async def get_project_workflow(
    response: Response,
    authorization: str | None = Header(default=None),
    client_version: str | None = Header(default=None, alias="X-EditorLM-Client-Version"),
    request_id: str | None = Header(default=None, alias="X-Client-Request-Id"),
) -> dict[str, str]:
    validate_managed_request(authorization, client_version, request_id)
    await authorize_skill_request(authorization or "")
    try:
        workflow = store.load_project_workflow()
        tool_guide = store.load_project_tool_guide("windows")
    except RuntimeError:
        raise HTTPException(503, "project_workflow_unavailable") from None
    if version_tuple(client_version or "0.0.0") < version_tuple(workflow.minimum_client_version):
        raise HTTPException(409, "client_update_required")
    response.headers["Cache-Control"] = "no-store, private"
    response.headers["Pragma"] = "no-cache"
    expires_at = datetime.now(timezone.utc) + timedelta(minutes=15)
    return {
        "version": workflow.version,
        "minimumClientVersion": workflow.minimum_client_version,
        "sha256": workflow.sha256,
        "body": workflow.body,
        "expiresAt": expires_at.isoformat().replace("+00:00", "Z"),
        "requestId": request_id or "",
    }
@app.post("/v1/project-tools/get")
async def get_project_tool_guide(
    payload: ProjectToolGuideRequest,
    response: Response,
    authorization: str | None = Header(default=None),
    client_version: str | None = Header(default=None, alias="X-EditorLM-Client-Version"),
    request_id: str | None = Header(default=None, alias="X-Client-Request-Id"),
) -> dict[str, str]:
    validate_managed_request(authorization, client_version, request_id)
    await authorize_skill_request(authorization or "")
    try:
        guide = store.load_project_tool_guide(payload.platform)
    except RuntimeError:
        raise HTTPException(503, "project_tool_guide_unavailable") from None
    if version_tuple(client_version or "0.0.0") < version_tuple(guide.minimum_client_version):
        raise HTTPException(409, "client_update_required")
    response.headers["Cache-Control"] = "no-store, private"
    response.headers["Pragma"] = "no-cache"
    expires_at = datetime.now(timezone.utc) + timedelta(minutes=15)
    return {
        "version": guide.version,
        "minimumClientVersion": guide.minimum_client_version,
        "sha256": guide.sha256,
        "body": guide.body,
        "expiresAt": expires_at.isoformat().replace("+00:00", "Z"),
        "requestId": request_id or "",
    }

@app.post("/v1/impairment-schedule/lookup")
async def lookup_impairment_schedule(
    payload: ScheduleRequest,
    response: Response,
    authorization: str | None = Header(default=None),
    client_version: str | None = Header(default=None, alias="X-EditorLM-Client-Version"),
    request_id: str | None = Header(default=None, alias="X-Client-Request-Id"),
    capability_version: str | None = Header(default=None, alias="X-EditorLM-Capability-Version"),
) -> dict:
    validate_managed_request(authorization, client_version, request_id)
    await authorize_skill_request(authorization or "")
    await authorize_medical_capability(authorization or "", capability_version)
    if schedule_store is None:
        raise HTTPException(503, "schedule_unavailable")
    minimum = schedule_store.manifest.get("minimumClientVersion", "")
    if not isinstance(minimum, str) or not VERSION_PATTERN.fullmatch(minimum):
        raise HTTPException(503, "schedule_unavailable")
    if version_tuple(client_version or "0.0.0") < version_tuple(minimum):
        raise HTTPException(409, "client_update_required")
    try:
        result = schedule_store.lookup(
            query=payload.query,
            chapter=payload.chapter,
            provision_id=payload.provision_id,
            limit=payload.limit,
            view=payload.view,
        )
    except ValueError as error:
        raise HTTPException(400, str(error)) from None
    except KeyError as error:
        raise HTTPException(404, str(error).strip("'")) from None
    except (OSError, RuntimeError):
        raise HTTPException(503, "schedule_unavailable") from None
    response.headers["Cache-Control"] = "no-store, private"
    response.headers["Pragma"] = "no-cache"
    result["requestId"] = request_id or ""
    return result


async def authorize_medical_capability(authorization: str, capability_version: str | None) -> None:
    # The application has not shipped: every client uses explicit package access.
    if capability_version is None:
        raise HTTPException(409, "capability_selection_required")
    if len(capability_version) > 64 or not re.fullmatch(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)", capability_version):
        raise HTTPException(400, "invalid_capability_version")
    from capability_routes import rpc
    decision = await rpc(authorization, "authorize_capability_request", {
        "requested_capability_id": "medical.il-disability", "requested_version": capability_version,
    })
    if decision == "allowed":
        return
    status = {"unauthenticated": 401, "invalid_request": 400, "capability_entitlement_required": 403,
              "capability_release_not_found": 404, "capability_release_revoked": 403,
              "capability_release_unavailable": 403}.get(decision if isinstance(decision, str) else "")
    raise HTTPException(status or 503, decision if status else "capability_authorization_unavailable")


async def authorize_skill_request(authorization: str) -> None:
    base_url = required_environment("SUPABASE_URL").rstrip("/")
    publishable_key = required_environment("SUPABASE_PUBLISHABLE_KEY")
    async with httpx.AsyncClient(timeout=10.0) as client:
        result = await client.post(
            f"{base_url}/rest/v1/rpc/authorize_skill_request",
            headers={"Authorization": authorization, "apikey": publishable_key, "Content-Type": "application/json"},
            content="{}",
        )
    if result.status_code == 401:
        raise HTTPException(401, "unauthenticated")
    if not result.is_success:
        raise HTTPException(503, "account_service_unavailable")
    decision = result.json()
    if decision == "allowed":
        return
    if decision == "unauthenticated":
        raise HTTPException(401, "unauthenticated")
    if decision == "entitlement_required":
        raise HTTPException(403, "skill_entitlement_required")
    if decision == "rate_limited":
        raise HTTPException(429, "skill_rate_limited")
    raise HTTPException(503, "account_service_unavailable")


def validate_managed_request(authorization: str | None, client_version: str | None, request_id: str | None) -> None:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "unauthenticated")
    if not client_version or not VERSION_PATTERN.fullmatch(client_version):
        raise HTTPException(400, "invalid_client_version")
    try:
        UUID(request_id or "")
    except ValueError:
        raise HTTPException(400, "invalid_request_id") from None


def version_tuple(value: str) -> tuple[int, int, int]:
    core = value.split("-", 1)[0]
    return tuple(int(part) for part in core.split("."))  # type: ignore[return-value]


def required_environment(name: str) -> str:
    value = os.environ.get(name)
    if not value:
        raise HTTPException(503, "service_not_configured")
    return value


if __name__ == "__main__":
    uvicorn.run("app:app", host="0.0.0.0", port=int(os.environ.get("PORT", "8080")), access_log=False)
