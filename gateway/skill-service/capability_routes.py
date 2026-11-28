from __future__ import annotations

from typing import Literal
import base64
import json
from pathlib import Path

import httpx
from fastapi import APIRouter, Header, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field
from fastapi.responses import StreamingResponse
from starlette.background import BackgroundTask

from capability_store import catalog_response
from capability_resolution import resolve_releases
from capability_assets import open_release_asset

router = APIRouter(prefix="/v1/capabilities")


class ReleaseReference(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1, max_length=128, pattern=r"^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$")
    version: str = Field(max_length=64, pattern=r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$")


class AuthorizeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    releases: list[ReleaseReference] = Field(min_length=1, max_length=100)


class RequestedRelease(ReleaseReference):
    version: str | None = Field(default=None, max_length=64, pattern=r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$")


class ResolveRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    releases: list[RequestedRelease] = Field(min_length=1, max_length=100)
    os: Literal["win32", "darwin", "linux"]
    arch: Literal["x64", "arm64"]


@router.post("/resolve")
async def resolve(payload: ResolveRequest, response: Response,
                  authorization: str | None = Header(default=None),
                  client_version: str | None = Header(default=None, alias="X-EditorLM-Client-Version"),
                  request_id: str | None = Header(default=None, alias="X-Client-Request-Id")) -> dict:
    token = await validate(authorization, client_version, request_id, "capability_resolve")
    rows = await rpc(token, "list_capability_releases", {})
    try:
        result = resolve_releases(rows, [item.model_dump() for item in payload.releases], client_version or "", payload.os, payload.arch)
    except ValueError as error:
        code = str(error)
        allowed = {"capability_release_unavailable", "capability_dependency_conflict", "capability_dependency_cycle",
                   "capability_dependency_missing", "capability_dependency_limit", "capability_target_incompatible"}
        raise HTTPException(409 if code in allowed else 503, code if code in allowed else "capability_catalog_unavailable") from None
    response.headers["Cache-Control"] = "no-store, private"
    return result


async def rpc(authorization: str, function: str, body: dict) -> object:
    from app import required_environment
    base = required_environment("SUPABASE_URL").rstrip("/")
    key = required_environment("SUPABASE_PUBLISHABLE_KEY")
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            result = await client.post(f"{base}/rest/v1/rpc/{function}",
                                       headers={"Authorization": authorization, "apikey": key}, json=body)
        if result.status_code == 401:
            raise HTTPException(401, "unauthenticated")
        if not result.is_success or len(result.content) > 16 * 1024 * 1024:
            raise HTTPException(503, "capability_authorization_unavailable")
        return result.json()
    except (httpx.HTTPError, ValueError):
        raise HTTPException(503, "capability_authorization_unavailable") from None


async def validate(authorization: str | None, client_version: str | None, request_id: str | None, operation: str) -> str:
    from app import authorize_managed_request, validate_managed_request
    validate_managed_request(authorization, client_version, request_id)
    await authorize_managed_request(authorization or "", operation, client_version or "")
    return authorization or ""


@router.get("/catalog")
async def catalog(response: Response,
                  category: Literal["core", "provider", "expertise", "ocr-language"] | None = None,
                  os: Literal["win32", "darwin", "linux"] | None = None,
                  arch: Literal["x64", "arm64"] | None = None,
                  locale: str | None = Query(default=None, max_length=64, pattern=r"^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$"),
                  authorization: str | None = Header(default=None),
                  client_version: str | None = Header(default=None, alias="X-EditorLM-Client-Version"),
                  request_id: str | None = Header(default=None, alias="X-Client-Request-Id")) -> dict:
    token = await validate(authorization, client_version, request_id, "capability_catalog")
    rows = await rpc(token, "list_capability_releases", {})
    try:
        result = catalog_response(rows, category=category, os=os, arch=arch, client_version=client_version)
    except ValueError:
        raise HTTPException(503, "capability_catalog_unavailable") from None
    # Never rewrite signed locale fields. The client selects the requested translation.
    response.headers["Cache-Control"] = "no-store, private"
    return result


@router.post("/authorize")
async def authorize(payload: AuthorizeRequest, response: Response,
                    authorization: str | None = Header(default=None),
                    client_version: str | None = Header(default=None, alias="X-EditorLM-Client-Version"),
                    request_id: str | None = Header(default=None, alias="X-Client-Request-Id")) -> dict:
    token = await validate(authorization, client_version, request_id, "capability_authorize")
    seen = set()
    for release in payload.releases:
        identity = release.id, release.version
        if identity in seen:
            raise HTTPException(400, "invalid_request")
        seen.add(identity)
    for release in payload.releases:
        decision = await rpc(token, "authorize_capability_request",
                             {"requested_capability_id": release.id, "requested_version": release.version})
        if decision == "allowed":
            continue
        status = {"unauthenticated": 401, "invalid_request": 400, "capability_entitlement_required": 403,
                  "capability_release_not_found": 404, "capability_release_revoked": 403,
                  "capability_release_unavailable": 403}.get(decision if isinstance(decision, str) else "")
        raise HTTPException(status or 503, decision if status else "capability_authorization_unavailable")
    response.headers["Cache-Control"] = "no-store, private"
    return {"schemaVersion": 1, "authorized": True, "releases": [release.model_dump() for release in payload.releases]}


@router.get("/assets/{identity}/{release_version}/{asset_name:path}")
async def download_asset(identity: str, release_version: str, asset_name: str,
                         authorization: str | None = Header(default=None),
                         client_version: str | None = Header(default=None, alias="X-EditorLM-Client-Version"),
                         request_id: str | None = Header(default=None, alias="X-Client-Request-Id")):
    from app import required_environment
    token = await validate(authorization, client_version, request_id, "capability_asset")
    decision = await rpc(token, "authorize_capability_request", {"requested_capability_id": identity, "requested_version": release_version})
    if decision != "allowed":
        raise HTTPException(403, "capability_asset_not_authorized")
    rows = await rpc(token, "list_capability_releases", {})
    try:
        entries = catalog_response(rows, include_linux=True)["entries"]
        entry = next(item for item in entries if item["id"] == identity and item["version"] == release_version)
        payload = json.loads(base64.b64decode(entry["envelope"]["payloadBase64"]))
        asset = next(item for item in payload["assets"] if item["path"] == asset_name)
        handle = open_release_asset(Path(required_environment("EDITORLM_CAPABILITY_ASSET_ROOT")), identity, release_version, asset)
    except (StopIteration, KeyError, TypeError, ValueError, OSError):
        raise HTTPException(503, "capability_asset_unavailable") from None

    def chunks():
        try:
            while data := handle.read(1024 * 1024):
                yield data
        finally:
            handle.close()

    return StreamingResponse(chunks(), media_type="application/octet-stream",
                             headers={"Cache-Control": "no-store, private", "Content-Length": str(asset["size"])},
                             background=BackgroundTask(handle.close))
