"""Browser-bound handoff HTTP surface. Never return browser credentials."""
from __future__ import annotations

import html
import re
from pathlib import Path
from urllib.parse import parse_qs, urlencode

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, RedirectResponse, Response
from pydantic import BaseModel, ConfigDict, Field

from browser_sessions import BrowserFault

CANDIDATE_COOKIE = "__Secure-editorlm-browser"
SESSION_COOKIE = "__Host-editorlm-session"
WEBSITE_COOKIE = "__Host-editorlm-signin"


class BrowserStart(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    state: str = Field(pattern=r"^[a-f0-9]{64}$")
    challenge: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")
    target: str = Field(default="account", pattern=r"^(account|admin|office)$")
    locale: str = Field(default="en", pattern=r"^(en|he)$")


class BrowserProof(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    state: str = Field(pattern=r"^[a-f0-9]{64}$")
    code: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")
    verifier: str = Field(pattern=r"^[A-Za-z0-9_-]{43,128}$")


class BrowserConfirmation(BrowserProof):
    approved: bool


def bearer(request: Request) -> str:
    values = request.headers.getlist("authorization")
    if len(values) != 1 or not re.fullmatch(r"Bearer [^\s\x00-\x1f]{1,16384}", values[0]):
        raise BrowserFault("browser_auth_required")
    return values[0][7:]


async def form_fields(request: Request, origin: str, expected: set[str], *, repeated: str | None = None, optional: set[str] | None = None) -> dict[str, str]:
    if (request.headers.get("origin") != origin
            or request.headers.get("content-type", "").split(";", 1)[0] != "application/x-www-form-urlencoded"):
        raise BrowserFault("request_not_allowed")
    try:
        fields = parse_qs((await request.body()).decode("ascii"), strict_parsing=True,
                          keep_blank_values=True, max_num_fields=len(expected) + len(optional or ()) + (100 if repeated else 0))
        if not expected <= set(fields) <= expected | (optional or set()) or any(len(value) != 1 for key, value in fields.items() if key != repeated):
            raise ValueError()
        return {key: ','.join(value for value in values if value) if key == repeated else values[0] for key, values in fields.items()}
    except (ValueError, UnicodeError):
        raise BrowserFault("request_not_allowed") from None


def set_session_cookie(response: Response, cookie: str) -> None:
    # Browser storage may expire or be cleared; the server does not impose an
    # inactivity timeout. Account visits renew cookie retention, not Auth rights.
    response.set_cookie(SESSION_COOKIE, cookie, max_age=34560000, secure=True,
                        httponly=True, samesite="lax", path="/")


def register_browser_routes(app, handoff, sessions, origin: str, page, *, office_connect=None):
    def unavailable(locale="en", *, status=410, code="browser_link_expired"):
        # Troubleshooting stays in English and exposes only fixed public codes.
        reasons = {
            "browser_link_expired": ("Account link expired or already used", "This account link is no longer valid."),
            "browser_link_cancelled": ("Browser connection cancelled", "The browser connection was not approved."),
            "account_service_unavailable": ("Account service temporarily unavailable", "EditorLM could not complete the account request. Wait a minute before trying again."),
            "browser_sign_in_required": ("Reconnect this browser", "The browser's previous account session is no longer valid. Your EditorLM desktop sign-in is separate."),
            "browser_auth_required": ("Account authorization required", "EditorLM could not authorize this account request."),
            "browser_rate_limited": ("Too many account requests", "Wait a minute before trying again."),
            "request_not_allowed": ("Account request rejected", "The request failed a browser security check."),
        }
        title, reason = reasons.get(code, ("Account request could not finish", "The account request could not be completed."))
        public_code = code if code in reasons else "browser_request_failed"
        response = page(title, reason + " No confirmation is pending in VS Code for this page. "
                        "Choose My Account from the Account page in EditorLM to create a new request; do not refresh this old link.",
                        locale="en", status=status, form=f'<p role="status">Error: {public_code}</p>')
        if status in {429, 503}:
            response.headers["Retry-After"] = "60"
        return response

    @app.exception_handler(BrowserFault)
    async def browser_fault(request, error):
        status = {"request_not_allowed": 403, "browser_auth_required": 401, "browser_sign_in_required": 401,
                  "account_service_unavailable": 503, "browser_rate_limited": 429}.get(error.code, 410)
        if request.url.path.startswith(("/auth/website", "/auth/connect", "/register/")):
            if error.code == "browser_sign_in_required":
                return RedirectResponse("/sign-in", 303)
            return page("Account request could not finish", "Sign in again or retry the request later.", status=status,
                        form='<p><a href="/sign-in">Sign in</a></p>')
        if request.url.path.startswith(("/auth/", "/account", "/admin")) and request.url.path != "/auth/browser/status":
            return unavailable(status=status, code=error.code)
        headers = {"Retry-After": "60"} if status == 429 else None
        return JSONResponse({"error": error.code}, status, headers=headers)

    @app.post("/api/browser/start")
    def start(body: BrowserStart, request: Request):
        url = handoff.start(bearer(request), body.state, body.challenge, body.target, body.locale)
        return {"url": url}

    @app.post("/api/browser/inspect")
    def inspect(body: BrowserProof, request: Request):
        return handoff.inspect(bearer(request), body.state, body.code, body.verifier)

    @app.post("/api/browser/confirm")
    def confirm(body: BrowserConfirmation, request: Request):
        handoff.confirm(bearer(request), body.state, body.code, body.verifier, approved=body.approved)
        return {"status": "approved" if body.approved else "cancelled"}

    @app.get("/auth/browser")
    def bind(request: Request):
        values = request.query_params
        if set(values) != {"state", "code"} or any(len(values.getlist(key)) != 1 for key in values):
            raise BrowserFault()
        result = handoff.bind(values["state"], values["code"], request.cookies.get(SESSION_COOKIE, ""))
        target = result["target"] if result["existing"] else "/auth/browser/view"
        if result["existing"] and target == "/account/office/connect" and office_connect is not None:
            # GET navigation can go straight to Microsoft without rendered auto-submit
            # pages. Handoff.bind already consumed the ticket and matched identities.
            target = office_connect(request.cookies[SESSION_COOKIE])
        response = RedirectResponse(target, 303)
        if not result["existing"]:
            response.set_cookie(CANDIDATE_COOKIE, result["cookie"], max_age=180, secure=True,
                                httponly=True, samesite="lax", path="/auth")
        else:
            set_session_cookie(response, request.cookies[SESSION_COOKIE])
        return response

    @app.get("/assets/browser-handoff.js")
    def javascript():
        return Response(Path(__file__).with_name("browser-handoff.js").read_text(encoding="utf8"), media_type="text/javascript")

    @app.get("/auth/browser/view")
    def view(request: Request):
        current = handoff.view(request.cookies.get(CANDIDATE_COOKIE, ""))
        he = current["locale"] == "he"
        if current["phase"] in {"cancelled", "failed"}:
            return unavailable(current["locale"], status=503 if current["phase"] == "failed" else 410,
                               code="account_service_unavailable" if current["phase"] == "failed" else "browser_link_cancelled")
        url = "vscode://editorlm.editorlm/account-browser-callback?" + urlencode({"state": current["state"], "code": current["code"]})
        button = "אישור ב־EditorLM" if he else "Confirm in EditorLM"
        title = "חיבור הדפדפן" if he else "Connect this browser"
        message = "אשר ב־EditorLM רק אם מופיע שם אותו מספר." if he else "Confirm in EditorLM only if it shows this same number."
        waiting = "ממתין לאישור…" if he else "Waiting for confirmation…"
        expired = "הקישור פג. בחר שוב ׳החשבון שלי׳ ב־EditorLM." if he else "This link expired. Choose My Account in EditorLM again."
        form = (f'<div class="match-number" dir="ltr">{current["number"]}</div>'
                f'<a class="button" id="confirm-desktop" href="{html.escape(url, quote=True)}">{button}</a>'
                f'<p id="handoff-status" role="status" data-expired="{html.escape(expired, quote=True)}">{waiting}</p>'
                f'<form id="browser-finish" method="post" action="/auth/browser/finish">'
                f'<input type="hidden" name="csrf" value="{current["csrf"]}"></form>'
                '<script src="/assets/browser-handoff.js" defer></script>')
        return page(title, message, locale=current["locale"], form=form)

    @app.get("/auth/browser/status")
    def status(request: Request):
        current = handoff.view(request.cookies.get(CANDIDATE_COOKIE, ""))
        return {"phase": current["phase"]}

    @app.post("/auth/browser/finish")
    async def finish(request: Request):
        fields = await form_fields(request, origin, {"csrf"})
        result = await run_in_threadpool(handoff.finish, request.cookies.get(CANDIDATE_COOKIE, ""), fields["csrf"])
        response = RedirectResponse(result["target"], 303)
        set_session_cookie(response, result["cookie"])
        response.delete_cookie(CANDIDATE_COOKIE, path="/auth", secure=True, httponly=True, samesite="lax")
        return response
