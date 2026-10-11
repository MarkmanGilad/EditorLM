"""Server-rendered account access; browser credentials never enter page content."""
from __future__ import annotations

import html
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import parse_qs, quote, urlsplit

from fastapi import FastAPI, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response
from pydantic import BaseModel, ConfigDict, Field

from auth_provider import AuthFault
from legal_routes import register_legal_routes
from landing_routes import register_landing_routes
from account_routes import register_account_routes
from admin_routes import register_admin_routes
from plan_admin_routes import register_plan_admin_routes
from user_admin_routes import register_user_admin_routes
from offer_admin_routes import register_offer_admin_routes
from access_request_routes import register_access_request_routes
from closure_routes import register_closure_routes
from browser_handoff import BrowserHandoff
from browser_routes import register_browser_routes
from browser_sessions import BrowserSessions
from email_signin import EmailSignIn, SignInFault
from website_routes import register_website_routes, source_address
from website_signin import WebsiteSignIn
from desktop_signin import DesktopSignIn
from desktop_routes import register_desktop_routes
from brand import logo
from cloud_access import register_cloud_routes
from transfer_routes import register_transfer_routes

from office_routes import register_office_routes

COOKIE = "__Secure-editorlm-completion"
SECURITY_HEADERS = {
    # no-referrer makes Chromium navigation-form POSTs send Origin: null,
    # conflicting with our exact-origin + CSRF checks. strict-origin keeps
    # the origin available without disclosing any callback path/query/code.
    "Cache-Control": "no-store", "Pragma": "no-cache", "Referrer-Policy": "strict-origin",
    "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY",
    "Content-Security-Policy": "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; form-action 'self' vscode:; base-uri 'none'; frame-ancestors 'none'",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
}


class SafeRequests:
    def __init__(self, app, origin: str):
        self.app, self.origin = app, origin

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        started = False

        async def safe_send(message):
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
                headers = dict(SECURITY_HEADERS)
                if scope["method"] == "GET" and scope["path"] == "/auth/website":
                    headers["Content-Security-Policy"] = headers["Content-Security-Policy"].replace(
                        "script-src 'self'", "script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com")
                message["headers"] = list(message.get("headers", [])) + [(k.lower().encode(), v.encode()) for k, v in headers.items()]
            await send(message)

        # Keep authentication cookies and form origins on the account domain,
        # including visitors who type an account path on the public landing domain.
        host = dict(scope["headers"]).get(b"host", b"").split(b":", 1)[0].lower()
        public_path = scope["path"] in {"/", "/download", "/assets/landing.css", "/assets/app-screenshot.webp", "/assets/app-screenshot-small.webp", "/healthz"} or scope["path"].startswith("/legal/")
        if host == b"editorlm.com" and urlsplit(self.origin).hostname != "editorlm.com" and not public_path:
            if scope["method"] not in {"GET", "HEAD"}:
                return await JSONResponse({"error": "request_not_allowed"}, 403)(scope, receive, safe_send)
            query = scope.get("query_string", b"").decode("latin-1")
            target = self.origin + quote(scope["path"], safe="/") + ("?" + query if query else "")
            return await RedirectResponse(target, 307)(scope, receive, safe_send)

        if scope["method"] in {"POST", "PUT", "PATCH", "DELETE"}:
            headers = dict(scope["headers"])
            origin = headers.get(b"origin")
            if origin is not None and origin != self.origin.encode():
                return await JSONResponse({"error": "request_not_allowed"}, 403)(scope, receive, safe_send)
            body = bytearray()
            while True:
                message = await receive()
                if message["type"] == "http.disconnect":
                    return
                body.extend(message.get("body", b""))
                if len(body) > 8192:
                    return await JSONResponse({"error": "request_too_large"}, 413)(scope, receive, safe_send)
                if not message.get("more_body", False):
                    break
            first = True

            async def replay_receive():
                nonlocal first
                if first:
                    first = False
                    return {"type": "http.request", "body": bytes(body), "more_body": False}
                return await receive()
            actual_receive = replay_receive
        else:
            actual_receive = receive
        try:
            await self.app(scope, actual_receive, safe_send)
        except Exception:
            # Database/transport failures must not produce traceback logs with
            # request values. No generic exception text is sent or retained.
            if started:
                raise RuntimeError("account_service_request_failed") from None
            await JSONResponse({"error": "account_service_unavailable"}, 503)(scope, actual_receive, safe_send)


class StartSignIn(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    email: str = Field(min_length=3, max_length=254)
    state: str = Field(pattern=r"^[a-f0-9]{64}$")
    challenge: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")
    locale: str = Field(default="en", pattern=r"^(en|he)$")
    callback_uri: str | None = Field(default=None, max_length=180)


class RedeemSignIn(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    state: str = Field(pattern=r"^[a-f0-9]{64}$")
    code: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")
    verifier: str = Field(pattern=r"^[A-Za-z0-9_-]{43,128}$")


def page(title: str, message: str, *, locale="en", form: str = "", status=200, wide=False, nav: str = "", eyebrow: str = "") -> HTMLResponse:
    """Render one account page. `nav` is trusted header markup from site_layout; `wide` renders a
    dashboard canvas of cards instead of the single narrow card used by sign-in and status pages."""
    language, direction = ("he", "rtl") if locale == "he" else ("en", "ltr")
    head = (f'<p class="eyebrow">{html.escape(eyebrow)}</p>' if eyebrow else "") + f'<h1>{html.escape(title)}</h1>'
    if message:
        head += f'\n<p class="lead">{html.escape(message)}</p>'
    content = f"""<!doctype html><html lang="{language}" dir="{direction}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{html.escape(title)} · EditorLM</title><link rel="stylesheet" href="/assets/account.css"></head>
<body><header class="site-header">{logo("/")}{nav}</header>
<main{' class="wide"' if wide else ''}><div class="page-head">{head}</div>{form}</main></body></html>"""
    return HTMLResponse(content, status_code=status)


def expired_page() -> HTMLResponse:
    return page("Open EditorLM to try again", "This sign-in link is no longer available. Request a new email from EditorLM.", status=410)


def create_app(flow: EmailSignIn, web_origin: str, gateway=None, *, trials=None, website_options=None, cloud_options=None, office=None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app):
        normal_exit = False
        try:
            try:
                await run_in_threadpool(flow.store.verify_authority)
                if office is not None:
                    await run_in_threadpool(office.store.verify_authority)
            except Exception:
                # ASGI startup errors bypass request middleware and are logged
                # by the host. Never expose raw database/connection diagnostics.
                raise RuntimeError("account_service_startup_failed") from None
            yield
            normal_exit = True
        finally:
            cleanup_failed = False
            for client in (flow.provider, gateway, office.provider if office else None):
                if client is not None:
                    try:
                        client.close()
                    except Exception:
                        cleanup_failed = True
            # Attempt both closes, including after failed startup. Cleanup must
            # neither mask the primary failure nor expose client diagnostics.
            if cleanup_failed and normal_exit:
                raise RuntimeError("account_service_shutdown_failed") from None

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    app.add_middleware(SafeRequests, origin=web_origin)
    register_legal_routes(app)
    register_landing_routes(app, web_origin)
    sessions = BrowserSessions(flow.store, flow.provider, clock=flow.clock)
    register_cloud_routes(app, sessions, flow.provider, gateway, web_origin, page, cloud_options)
    register_transfer_routes(app, sessions, gateway, web_origin, page, store=flow.store)
    handoff = BrowserHandoff(flow.store, flow.provider, sessions, web_origin, clock=flow.clock)
    office_connect = register_office_routes(app, office, sessions, flow.provider, web_origin, page, gateway)
    register_browser_routes(app, handoff, sessions, web_origin, page, office_connect=office_connect)
    register_account_routes(app, sessions, gateway, web_origin, page, plan_changes=trials is not None,
                            office_enabled=office.enabled if office else None)
    register_admin_routes(app, sessions, gateway, web_origin, page,
                          group_code_alert=getattr(trials, "group_code_alert", None))
    launch_options = website_options or {}
    launch_legal = launch_options.get("legal") if (trials is not None and getattr(trials, "identity", None)
                                                    and launch_options.get("site_key")) else None
    register_plan_admin_routes(app, sessions, gateway, web_origin, page, launch_legal=launch_legal)
    register_offer_admin_routes(app, sessions, gateway, page)
    register_user_admin_routes(app, sessions, gateway, page)
    register_access_request_routes(app, sessions, gateway, web_origin, page)
    register_closure_routes(app, sessions, gateway, web_origin, page, office=office)
    website = None
    if trials is not None:
        options = dict(website_options or {})
        trusted = options.pop("trusted_proxies", ())
        client_ip_mode = options.pop("client_ip_mode", "proxy-chain")
        website = WebsiteSignIn(flow.store, flow.provider, sessions, trials, flow.rate_key, clock=flow.clock, **options)
        desktop = DesktopSignIn(flow.store, flow.provider, sessions, website, web_origin, flow.rate_key, clock=flow.clock)
        register_website_routes(app, website, web_origin, page, trusted_proxies=trusted, client_ip_mode=client_ip_mode, desktop=desktop,
                               cloud_enabled=cloud_options is not None, cloud_configuration=cloud_options)
        register_desktop_routes(app, desktop, web_origin, page,
                                lambda request: source_address(request, trusted, mode=client_ip_mode))

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request, error):
        # FastAPI's normal validation response includes submitted values.
        return JSONResponse({"error": "sign_in_request_invalid"}, 400)

    @app.exception_handler(SignInFault)
    async def sign_in_fault(request, error):
        if error.code == "sign_in_rate_limited":
            return JSONResponse({"error": error.code}, 429, headers={"Retry-After": "60"})
        status = 503 if error.code == "sign_in_unavailable" else 400 if error.code == "sign_in_request_invalid" else 410
        return JSONResponse({"error": error.code}, status)

    @app.exception_handler(AuthFault)
    async def auth_fault(request, error):
        # A failed/uncertain consumed exchange requires a new sign-in, not replay.
        return JSONResponse({"error": "sign_in_restart_required"}, 410)

    @app.get("/healthz")
    def health():
        return {"status": "ok", "service": "editorlm-account"}

    @app.get("/assets/account.css")
    def stylesheet():
        return Response(Path(__file__).with_name("account.css").read_text(encoding="utf8"), media_type="text/css")

    @app.get("/assets/desktop-handoff.js")
    def desktop_handoff_script():
        return Response(Path(__file__).with_name("desktop-handoff.js").read_text(encoding="utf8"), media_type="application/javascript")

    @app.post("/api/sign-in/start")
    def start(body: StartSignIn):
        if website is not None and website.policy()["web_trial_mode"]:
            return JSONResponse({"error": "website_sign_in_required", "url": web_origin + "/sign-in"}, 410)
        flow.start(body.email, body.state, body.challenge, body.locale, body.callback_uri)
        return {"status": "email_requested"}

    @app.get("/auth/complete")
    def complete(request: Request):
        values = request.query_params
        if set(values) != {"state", "code"} or len(values.getlist("state")) != 1 or len(values.getlist("code")) != 1:
            return expired_page()
        try:
            view = flow.complete(values["state"], values["code"])
        except SignInFault:
            return expired_page()
        response = RedirectResponse("/auth/complete/view", 303)
        response.set_cookie(COOKIE, view, max_age=300, secure=True, httponly=True, samesite="lax", path="/auth")
        return response

    @app.get("/auth/complete/view")
    def view(request: Request):
        try:
            current = flow.view(request.cookies.get(COOKIE, ""))
        except SignInFault:
            return expired_page()
        hebrew = current["locale"] == "he"
        if current["complete"]:
            return page("התחברת בהצלחה" if hebrew else "You’re signed in",
                        "המשך בהתקנה בתוך VS Code. אפשר לסגור את הלשונית הזו." if hebrew else "Continue setup in VS Code. You can close this tab.", locale=current["locale"])
        title = "המשך ב־EditorLM" if hebrew else "Continue in EditorLM"
        message = "לחץ להשלמת ההתחברות בחלון EditorLM שכבר פתוח. לאחר השלמת ההתחברות אפשר לסגור לשונית זו." if hebrew else "Click to complete sign-in in your already-open EditorLM window. After sign-in is complete, you can close this tab."
        button = "השלמת ההתחברות ב־EditorLM" if hebrew else "Click to complete sign-in"
        next_title = "המשך בהתקנה בתוך VS Code" if hebrew else "Continue setup in VS Code"
        next_message = ("אם הדפדפן מבקש אישור לפתיחת VS Code, אשר אותו. השלם את ההתחברות בחלון EditorLM שממנו ביקשת את המייל. לאחר מכן אפשר לסגור את הלשונית הזו. אם לא חזרת לחלון EditorLM, נסה שוב בכפתור למטה."
                        if hebrew else "If your browser asks to open VS Code, allow it. Finish signing in in the EditorLM window where you requested this email. You can close this tab afterward. If you did not return to EditorLM, try the button below again.")
        retry = "ניסיון נוסף להשלמת ההתחברות" if hebrew else "Try completing sign-in again"
        form = (f'<form id="desktop-handoff" method="post" action="/auth/complete/open" '
                f'data-next-title="{html.escape(next_title, quote=True)}" '
                f'data-next-message="{html.escape(next_message, quote=True)}" '
                f'data-retry-label="{html.escape(retry, quote=True)}">'
                f'<input type="hidden" name="csrf" value="{html.escape(current["csrf"], quote=True)}">'
                f'<button type="submit">{button}</button></form>'
                '<script src="/assets/desktop-handoff.js" defer></script>')
        return page(title, message, locale=current["locale"], form=form)

    @app.post("/auth/complete/open")
    async def open_desktop(request: Request):
        if request.headers.get("origin") != web_origin or request.headers.get("content-type", "").split(";", 1)[0] != "application/x-www-form-urlencoded":
            return JSONResponse({"error": "request_not_allowed"}, 403)
        try:
            fields = parse_qs((await request.body()).decode("ascii"), strict_parsing=True, max_num_fields=2)
            if set(fields) != {"csrf"} or len(fields["csrf"]) != 1:
                raise ValueError()
            url = await run_in_threadpool(flow.open_desktop, request.cookies.get(COOKIE, ""), fields["csrf"][0])
        except (ValueError, UnicodeError, SignInFault):
            return expired_page()
        return RedirectResponse(url, 303)

    @app.post("/api/sign-in/redeem")
    def redeem(body: RedeemSignIn):
        session = flow.redeem(body.state, body.code, body.verifier)
        return {"accessToken": session.access_token, "refreshToken": session.refresh_token,
                "expiresIn": session.expires_in, "userId": session.user_id}

    return app
