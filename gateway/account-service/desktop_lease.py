"""A bounded, read-only desktop entitlement derived from the cloud billing snapshot."""
import base64
import json
import os
from datetime import datetime, timedelta, timezone

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi import Request
from fastapi.responses import JSONResponse

from account_gateway import AccountFault
from auth_provider import AuthFault
from browser_routes import bearer
from desktop_policy import desktop_member, public_desktop


def encode(value):
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def instant(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def pilot_user(identity):
    return desktop_member(identity)


def desktop_access_until(billing, now):
    plan = billing["plan"]
    if billing.get("balance_unit") != "microcredits" or billing["overview"]["status"] != "active" or not billing["plan_active"]:
        return None
    if public_desktop() and billing.get("desktop_access") is not True:
        return None
    observed = instant(plan["as_of"])
    assignment = plan["assignment"]
    if billing.get("unmetered_access") is True:
        expiry = observed + timedelta(hours=72)
    elif assignment and assignment["status"] == "active":
        expiry = min(observed + timedelta(hours=72), instant(assignment["ends_at"]))
    elif plan["administrator_access"] or assignment and assignment["status"] == "retrying":
        # Re-read short-lived exceptions from the same ledger as the cloud.
        expiry = observed + timedelta(hours=1)
    else:
        return None
    if billing["next_change_at"] and billing.get("unmetered_access") is not True:
        expiry = min(expiry, instant(billing["next_change_at"]))
    if observed > now + timedelta(seconds=30) or expiry <= now:
        return None
    return observed, expiry


def issue_desktop_lease(billing, user, signer, now):
    bounds = desktop_access_until(billing, now)
    if not bounds:
        return None
    observed, expiry = bounds
    payload = encode(json.dumps({"aud": "editorlm-desktop", "sub": user, "iat": int(observed.timestamp()),
                                 "exp": int(expiry.timestamp())}, separators=(",", ":")).encode("utf-8"))
    return {"payload": payload, "signature": encode(signer.sign(payload.encode("ascii")))}


def register_desktop_lease(app, provider, gateway):
    @app.post("/api/desktop/entitlement")
    def entitlement(request: Request):
        headers = {"Cache-Control": "no-store"}
        token = bearer(request)
        try:
            key = base64.b64decode(os.environ.get("EDITORLM_DESKTOP_LEASE_PRIVATE_KEY", ""), validate=True)
            signer = Ed25519PrivateKey.from_private_bytes(key)
            if gateway is None:
                raise ValueError()
            identity = provider.verified_user(token)
            if not pilot_user(identity):
                return JSONResponse({"error": "pilot_access_required"}, 403, headers=headers)
            lease = issue_desktop_lease(gateway.billing(token), identity["id"], signer, datetime.now(timezone.utc))
        except (AccountFault, AuthFault) as exc:
            status = 401 if exc.code in {"authentication_rejected", "authentication_session_rejected", "browser_sign_in_required"} else 503
            return JSONResponse({"error": "sign_in_required" if status == 401 else "account_unavailable"}, status, headers=headers)
        except (TypeError, ValueError, KeyError):
            return JSONResponse({"error": "account_unavailable"}, 503, headers=headers)
        if lease is None:
            return JSONResponse({"error": "entitlement_required"}, 403, headers=headers)
        from desktop_downloads import CATALOG_ERRORS, available_installers, component_catalog, native_installers
        # A failure in one optional catalog must not hide the other or invalidate access.
        try:
            lease["releases"] = native_installers(available_installers(), identity["id"])
        except CATALOG_ERRORS:
            lease["releases"] = {}
        try:
            lease["components"] = {k: v["envelope"] for k, v in component_catalog(identity).items()}
        except CATALOG_ERRORS:
            lease["components"] = {}
        return JSONResponse(lease, headers=headers)
