from __future__ import annotations

import os
import re
from datetime import datetime, timedelta, timezone
from uuid import UUID

import httpx
from fastapi import FastAPI, Header, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict

from skill_store import SkillStore


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
store = SkillStore()
VERSION_PATTERN = re.compile(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$")


class SkillRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str


@app.exception_handler(HTTPException)
async def safe_http_error(_request: Request, error: HTTPException) -> JSONResponse:
    code = error.detail if isinstance(error.detail, str) else "skill_service_error"
    return JSONResponse({"error": code}, status_code=error.status_code, headers={"Cache-Control": "no-store"})


@app.post("/v1/skills/get")
async def get_skill(
    payload: SkillRequest,
    response: Response,
    authorization: str | None = Header(default=None),
    client_version: str | None = Header(default=None, alias="X-EditorLM-Client-Version"),
    request_id: str | None = Header(default=None, alias="X-Client-Request-Id"),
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


def version_tuple(value: str) -> tuple[int, int, int]:
    core = value.split("-", 1)[0]
    return tuple(int(part) for part in core.split("."))  # type: ignore[return-value]


def required_environment(name: str) -> str:
    value = os.environ.get(name)
    if not value:
        raise HTTPException(503, "service_not_configured")
    return value
