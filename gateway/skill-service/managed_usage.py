"""Content-free authorization records for the isolated credit deployment."""
import os
import re
from uuid import uuid4

import httpx
from fastapi import HTTPException

LEGACY_ORIGIN = "https://kggaqypblwbpttlovtns.supabase.co"
OPERATIONS = frozenset({"skill", "workflow", "reference", "schedule",
                        "capability_catalog", "capability_resolve", "capability_authorize", "capability_asset"})


def credit_usage_enabled():
    mode = os.environ.get("EDITORLM_SKILL_ACCOUNTING", "legacy")
    origin = os.environ.get("SUPABASE_URL", "").rstrip("/")
    if mode == "legacy" and origin in {"", LEGACY_ORIGIN}:
        return False
    project = os.environ.get("EDITORLM_SKILL_PROJECT_REF", "")
    if (mode != "credits-new-azure" or not re.fullmatch(r"[a-z]{20}", project)
            or origin != "https://" + project + ".supabase.co" or origin == LEGACY_ORIGIN):
        raise HTTPException(503, "managed_usage_not_configured")
    return True


async def authorize_recorded_request(authorization, operation, client_version):
    if operation not in OPERATIONS or not isinstance(client_version, str) or len(client_version) > 64:
        raise HTTPException(503, "managed_usage_not_configured")
    key = os.environ.get("SUPABASE_PUBLISHABLE_KEY")
    if not credit_usage_enabled() or not key:
        raise HTTPException(503, "managed_usage_not_configured")
    # One server identity per HTTP admission, not the client-supplied request UUID.
    # A new HTTP retry is a new call. We never retry a possibly committed RPC.
    call_id = str(uuid4())
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            reply = await client.post(os.environ["SUPABASE_URL"].rstrip("/") +
                "/rest/v1/rpc/authorize_editorlm_managed_call",
                headers={"Authorization": authorization, "apikey": key},
                json={"p_call_id": call_id, "p_operation": operation, "p_client_version": client_version})
        if reply.status_code == 401:
            raise HTTPException(401, "unauthenticated")
        if not reply.is_success or len(reply.content) > 2048:
            raise ValueError()
        result = reply.json()
        if (not isinstance(result, dict) or set(result) != {"contract", "call_id", "decision", "recorded"}
                or result["contract"] != "managed-calls-v1" or result["call_id"] != call_id
                or type(result["recorded"]) is not bool):
            raise ValueError()
        decision = result["decision"]
        if decision == "allowed" and result["recorded"]:
            return
        status = {"unauthenticated": 401, "entitlement_required": 403, "rate_limited": 429}.get(decision)
        if status:
            code = {"entitlement_required": "skill_entitlement_required", "rate_limited": "skill_rate_limited"}.get(decision, decision)
            raise HTTPException(status, code)
        raise ValueError()
    except (httpx.HTTPError, ValueError, TypeError):
        raise HTTPException(503, "managed_usage_unavailable") from None
