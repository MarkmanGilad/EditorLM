"""Server-rendered account access; browser credentials never enter page content."""
from __future__ import annotations

import html
import asyncio
import re
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import parse_qs, quote, urlsplit

from fastapi import FastAPI, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response
from pydantic import BaseModel, ConfigDict, Field
from starlette.datastructures import MutableHeaders

from auth_provider import AuthFault
from legal_routes import register_legal_routes
from landing_routes import register_landing_routes
from account_routes import register_account_routes
from admin_routes import register_admin_routes
from plan_admin_routes import register_plan_admin_routes
from sales_admin_routes import register_sales_admin_routes
from payment_notice_admin_routes import register_payment_notice_admin_routes
from trial_notice_admin_routes import register_trial_notice_admin_routes
from subscription_upgrade_admin_routes import register_subscription_upgrade_admin_routes
from refund_admin_routes import register_refund_admin_routes
from purchase_routes import register_purchase_routes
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
from desktop_lease import register_desktop_lease
from desktop_diagnostics import register_diagnostics
from site_layout import page
from cloud_access import register_cloud_routes
from transfer_routes import register_transfer_routes

from office_routes import register_office_routes
from paddle_webhook import WEBHOOK_PATH, MAX_BODY, register_paddle_webhook
from paddle_portal_routes import register_paddle_portal

COOKIE = "__Secure-editorlm-completion"
PUBLIC_IMAGES = frozenset({"/assets/app-screenshot.webp", "/assets/app-screenshot-small.webp"})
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
    def __init__(self, app, origin: str, paddle_enabled=False, checkout_enabled=False, portal_enabled=False):
        self.app, self.origin, self.paddle_enabled = app, origin, paddle_enabled
        self.checkout_enabled = checkout_enabled
        self.portal_enabled = portal_enabled

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        started = False

        async def safe_send(message):
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
                headers = dict(SECURITY_HEADERS)
                if self.portal_enabled and scope['path'] in {'/account/payments', '/account/payments/open'}:
                    headers['Content-Security-Policy'] = headers['Content-Security-Policy'].replace(
                        "form-action 'self' vscode:", "form-action 'self' https://customer-portal.paddle.com https://sandbox-customer-portal.paddle.com")
                if (self.checkout_enabled and scope["method"] == "GET"
                        and re.fullmatch(r"/account/purchases/[a-f0-9-]{36}/pay", scope["path"])):
                    headers["Content-Security-Policy"] = (
                        "default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self' https://cdn.paddle.com; "
                        "connect-src 'self' https://*.paddle.com; frame-src https://*.paddle.com; "
                        "img-src 'self' data: https://*.paddle.com; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
                if scope["method"] == "GET" and scope["path"] == "/auth/website":
                    headers["Content-Security-Policy"] = headers["Content-Security-Policy"].replace(
                        "script-src 'self'", "script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com")
                # Merge the response policy once. Repeated Referrer-Policy
                # values would override the download's stricter no-referrer.
                outgoing = MutableHeaders(scope=message)
                if outgoing.get("referrer-policy") == "no-referrer":
                    headers["Referrer-Policy"] = "no-referrer"
                if outgoing.get("cache-control") == "no-store, private":
                    headers["Cache-Control"] = "no-store, private"
                if (scope["method"] == "GET" and scope["path"] in PUBLIC_IMAGES
                        and message["status"] == 200 and outgoing.get("content-type") == "image/webp"
                        and outgoing.get("cache-control") == "public, max-age=86400" and "set-cookie" not in outgoing):
                    headers["Cache-Control"] = "public, max-age=86400"
                    del headers["Pragma"]
                for name, value in headers.items():
                    if name in {"Cache-Control", "Pragma", "Referrer-Policy"}:
                        outgoing[name] = value
                    else:
                        outgoing.append(name, value)
            await send(message)

        # Keep authentication cookies and form origins on the account domain,
        # including visitors who type an account path on the public landing domain.
        host = dict(scope["headers"]).get(b"host", b"").split(b":", 1)[0].lower()
        public_path = (scope["path"] in {"/", "/download", "/assets/landing.css", "/healthz"}
                       or scope["path"] in PUBLIC_IMAGES or scope["path"].startswith("/legal/"))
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
            limit = MAX_BODY if self.paddle_enabled and scope["method"] == "POST" and scope["path"] == WEBHOOK_PATH else 8192
            while True:
                message = await receive()
                if message["type"] == "http.disconnect":
                    return
                body.extend(message.get("body", b""))
                if len(body) > limit:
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


def expired_page() -> HTMLResponse:
    return page("Open EditorLM to try again", "This sign-in link is no longer available. Request a new email from EditorLM.", status=410)


def create_app(flow: EmailSignIn, web_origin: str, gateway=None, *, trials=None, website_options=None, cloud_options=None, machine_billing=None, machine_provisioning=None, ocr_billing=None, ocr_operator=None, purchases=None, paddle_webhook=None, paddle_checkout=None, paddle_portal=None, payment_health=None, trial_health=None, catalog_sync=None, checkout_control=None, office=None) -> FastAPI:
    from desktop_policy import public_desktop, public_trial_origin
    if public_desktop() and (not public_trial_origin(web_origin, getattr(gateway, 'deployment', None)) or getattr(gateway, 'ledger_unit', None) != 'microcredits'):
        raise ValueError('public_desktop_origin_invalid')
    if ocr_operator is not None and (ocr_operator.deployment != getattr(gateway,'deployment',None)
            or ocr_operator.deployment.web_origin != web_origin):
        raise ValueError('ocr_operator_configuration_invalid')
    if checkout_control is not None and (checkout_control.store is not flow.store or checkout_control.gateway is not gateway
            or checkout_control.deployment.web_origin != web_origin or checkout_control.purchases is not purchases
            or checkout_control.checkout is not paddle_checkout or checkout_control.webhook is not paddle_webhook
            or checkout_control.catalog is not catalog_sync):
        raise ValueError('checkout_control_configuration_invalid')
    if catalog_sync is not None and (catalog_sync.store is not flow.store or catalog_sync.gateway is not gateway
            or catalog_sync.target['account_origin'] != web_origin):
        raise ValueError('catalog_sync_configuration_invalid')
    if payment_health is not None and (payment_health.store is not flow.store
            or payment_health.deployment.web_origin != web_origin):
        raise ValueError('payment_health_configuration_invalid')
    if trial_health is not None and (trial_health.store is not flow.store
            or trial_health.deployment.web_origin != web_origin):
        raise ValueError('trial_health_configuration_invalid')
    if paddle_portal is not None and (paddle_portal.gateway is not gateway or
            paddle_portal.configuration.deployment.web_origin != web_origin):
        raise ValueError('payment_portal_configuration_invalid')
    if paddle_checkout is not None and (paddle_checkout.store is not flow.store or paddle_checkout.purchases is not purchases
            or paddle_checkout.configuration.deployment.web_origin != web_origin or paddle_checkout.configuration.client_token is None):
        raise ValueError('paddle_checkout_configuration_invalid')
    if paddle_webhook is not None and (paddle_webhook.store is not flow.store
            or paddle_webhook.configuration.deployment.web_origin != web_origin):
        raise ValueError('paddle_webhook_configuration_invalid')
    if purchases is not None and (purchases.gateway is not gateway or purchases.configuration.deployment.web_origin != web_origin):
        raise ValueError('purchase_configuration_invalid')
    if ocr_billing is not None and (ocr_billing.store is not flow.store or ocr_billing.provider is not flow.provider
            or (ocr_billing.gateway is not None and ocr_billing.gateway is not gateway)
            or getattr(flow.store,'ledger_unit','tokens') != 'microcredits'):
        raise ValueError('ocr_configuration_invalid')
    if machine_billing is not None and (machine_billing.store is not flow.store
            or getattr(flow.store,'ledger_unit','tokens') != 'microcredits'):
        raise ValueError('accounting_contract_mismatch')
    if machine_provisioning is not None and (machine_provisioning.store is not flow.store
            or machine_provisioning.auth.provider is not flow.provider
            or machine_billing is None or machine_provisioning.auth.controllers is not machine_billing.controllers):
        raise ValueError('machine_provisioning_configuration_invalid')
    if (gateway is not None and trials is not None
            and getattr(gateway, "ledger_unit", "tokens") != getattr(trials, "ledger_unit", "tokens")):
        raise ValueError("accounting_contract_mismatch")
    @asynccontextmanager
    async def lifespan(app):
        normal_exit = False
        desktop_campaigns = None
        try:
            try:
                await run_in_threadpool(flow.store.verify_authority)
                if office is not None:
                    await run_in_threadpool(office.store.verify_authority)
            except Exception:
                # ASGI startup errors bypass request middleware and are logged
                # by the host. Never expose raw database/connection diagnostics.
                raise RuntimeError("account_service_startup_failed") from None
            from desktop_policy import public_desktop
            if public_desktop() and getattr(flow.store, 'ledger_unit', None) == 'microcredits':
                from desktop_trials import campaign_worker
                desktop_campaigns = asyncio.create_task(campaign_worker(flow.store))
            yield
            normal_exit = True
        finally:
            if desktop_campaigns is not None:
                desktop_campaigns.cancel()
                try:
                    await desktop_campaigns
                except asyncio.CancelledError:
                    pass
            cleanup_failed = False
            for client in (flow.provider, gateway, paddle_checkout.api if paddle_checkout else None, paddle_portal.api if paddle_portal else None,
                           catalog_sync.api if catalog_sync else None, ocr_operator, office.provider if office else None):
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
    app.state.purchases = purchases
    app.add_middleware(SafeRequests, origin=web_origin, paddle_enabled=paddle_webhook is not None, checkout_enabled=paddle_checkout is not None, portal_enabled=paddle_portal is not None)
    register_paddle_webhook(app, paddle_webhook)
    from machine_billing import register_machine_billing
    register_machine_billing(app,machine_billing)
    from ocr_billing import register_ocr_billing
    register_ocr_billing(app,ocr_billing)
    from machine_provisioning import register_machine_provisioning
    register_machine_provisioning(app,machine_provisioning)
    register_legal_routes(app)
    sessions = BrowserSessions(flow.store, flow.provider, clock=flow.clock)
    from desktop_downloads import DesktopDownloads, installer_store
    import os
    storage_account = os.environ.get("EDITORLM_DESKTOP_STORAGE_ACCOUNT")
    downloads = DesktopDownloads(sessions, flow.provider, gateway, flow.store, installer_store(storage_account)) if storage_account else None
    from desktop_policy import unified_trial
    register_landing_routes(app, web_origin, downloads=downloads,
        cloud_available=flow.store.public_trial_cloud_available if unified_trial() and getattr(flow.store, 'ledger_unit', None) == 'microcredits' else None,
        credit_legal=(website_options or {}).get("legal", {})
        if getattr(flow.store, "ledger_unit", "tokens") == "microcredits" else None)
    register_cloud_routes(app, sessions, flow.provider, gateway, web_origin, page, cloud_options)
    from cloud_workspace_client import workspace_target
    transfer_deployment = getattr(gateway, 'deployment', None) or getattr(cloud_options, 'deployment', None)
    if transfer_deployment is not None and transfer_deployment.web_origin != web_origin:
        raise ValueError('transfer_account_target_invalid')
    transfer_endpoint, _ = workspace_target(transfer_deployment)
    register_transfer_routes(app, sessions, gateway, web_origin, page, store=flow.store,
                             controller_origin=transfer_endpoint.removesuffix('/api/editorlm/workspace'))
    handoff = BrowserHandoff(flow.store, flow.provider, sessions, web_origin, clock=flow.clock)
    office_connect = register_office_routes(app, office, sessions, flow.provider, web_origin, page, gateway)
    register_browser_routes(app, handoff, sessions, web_origin, page, office_connect=office_connect)
    from ocr_consent_routes import register_ocr_consent_routes
    from transcription_consent_routes import register_transcription_consent
    transcription_consent = register_transcription_consent(app, sessions, gateway, web_origin, page)
    ocr_consent = register_ocr_consent_routes(app, sessions, gateway, web_origin, page, ocr_billing, (website_options or {}).get('legal', {}))
    register_account_routes(app, sessions, gateway, web_origin, page, plan_changes=trials is not None, purchases=purchases is not None, portal=paddle_portal is not None,
        ocr_consent=ocr_billing is not None, transcription_consent=transcription_consent, office_enabled=office.enabled if office else None, cloud_configuration=cloud_options,
        storage_status=cloud_options is not None and cloud_options.deployment is not None and cloud_options.deployment.name=='credits-new-azure')
    register_paddle_portal(app, sessions, paddle_portal, web_origin, page)
    register_admin_routes(app, sessions, gateway, web_origin, page,
                          group_code_alert=getattr(trials, "group_code_alert", None))
    launch_options = website_options or {}
    launch_legal = launch_options.get("legal") if (trials is not None and getattr(trials, "identity", None)
                                                    and launch_options.get("site_key")) else None
    register_plan_admin_routes(app, sessions, gateway, web_origin, page, launch_legal=launch_legal)
    from desktop_trials import register_desktop_trial_admin
    register_desktop_trial_admin(app, sessions, gateway, web_origin, page, legal=launch_legal)
    register_sales_admin_routes(app, sessions, gateway, web_origin, page, catalog_target=catalog_sync.target if catalog_sync else None,
                               checkout_controls=checkout_control is not None)
    from catalog_sync_routes import register_catalog_sync_routes
    register_catalog_sync_routes(app, sessions, catalog_sync, web_origin, page)
    from checkout_control_routes import register_checkout_control_routes
    register_checkout_control_routes(app, sessions, checkout_control, web_origin, page)
    from cloud_retention_admin_routes import register_cloud_retention_admin_routes
    register_cloud_retention_admin_routes(app, sessions, gateway, web_origin, page)
    from legal_hold_admin_routes import register_legal_hold_admin_routes
    register_legal_hold_admin_routes(app, sessions, gateway, web_origin, page)
    from storage_warning_admin_routes import register_storage_warning_admin_routes
    register_storage_warning_admin_routes(app, sessions, gateway, web_origin, page)
    from idle_admin_routes import register_idle_admin_routes
    register_idle_admin_routes(app, sessions, gateway, web_origin, page)
    from grace_admin_routes import register_grace_admin_routes
    register_grace_admin_routes(app, sessions, gateway, web_origin, page)
    from credit_warning_admin_routes import register_credit_warning_admin_routes
    register_credit_warning_admin_routes(app, sessions, gateway, web_origin, page)
    register_payment_notice_admin_routes(app, sessions, gateway, web_origin, page)
    register_trial_notice_admin_routes(app, sessions, gateway, web_origin, page)
    register_subscription_upgrade_admin_routes(app, sessions, gateway, web_origin, page)
    register_subscription_upgrade_admin_routes(app, sessions, gateway, web_origin, page,kind='addon')
    from renewal_change_admin_routes import register_renewal_change_admin_routes
    register_renewal_change_admin_routes(app, sessions, gateway, web_origin, page)
    from renewal_payment_resolution_routes import register_renewal_payment_resolution
    register_renewal_payment_resolution(app, sessions, gateway, web_origin, page)
    register_refund_admin_routes(app, sessions, gateway, web_origin, page)
    from paddle_checkout_routes import register_paddle_checkout
    register_paddle_checkout(app, sessions, paddle_checkout, web_origin, page)
    from subscription_upgrade_service import SubscriptionUpgradeService
    from subscription_upgrade_routes import register_subscription_upgrades
    from renewal_change_service import RenewalChangeService
    from renewal_change_routes import register_renewal_changes
    upgrades = SubscriptionUpgradeService(flow.store, purchases, paddle_checkout.api) if paddle_checkout is not None else None
    renewals = RenewalChangeService(flow.store, purchases, paddle_checkout.api) if paddle_checkout is not None else None
    register_renewal_changes(app, sessions, renewals, web_origin, page)
    from addon_change_service import AddonChangeService
    from addon_change_routes import register_addon_changes
    addons = AddonChangeService(flow.store, purchases, paddle_checkout.api) if paddle_checkout is not None else None
    register_addon_changes(app, sessions, addons, web_origin, page)
    register_subscription_upgrades(app, sessions, upgrades, web_origin, page, renewals=renewals)
    register_purchase_routes(app, sessions, purchases, web_origin, page, checkout=paddle_checkout, upgrades=upgrades, renewals=renewals, addons=addons)
    register_offer_admin_routes(app, sessions, gateway, page)
    register_user_admin_routes(app, sessions, gateway, page)
    from managed_usage_admin import register_managed_usage_admin_routes
    register_managed_usage_admin_routes(app, sessions, gateway, page)
    from resource_cost_routes import register_resource_cost_routes
    register_resource_cost_routes(app, sessions, gateway, page)
    from ocr_admin_routes import register_ocr_admin_routes
    register_ocr_admin_routes(app, sessions, gateway, web_origin, page, ocr_operator)
    from cost_catalog_routes import register_cost_catalog_routes
    register_cost_catalog_routes(app, sessions, gateway, web_origin, page)
    from offer_cost_routes import register_offer_cost_routes
    register_offer_cost_routes(app, sessions, gateway, web_origin, page)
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
                               cloud_enabled=cloud_options is not None, cloud_configuration=cloud_options, gateway=gateway, ocr_consent=ocr_consent)
        register_desktop_lease(app, flow.provider, gateway)
        register_diagnostics(app, flow.store, lambda request: source_address(request, trusted, mode=client_ip_mode))
        register_desktop_routes(app, desktop, web_origin, page,
                                lambda request: source_address(request, trusted, mode=client_ip_mode), ocr_consent=ocr_consent)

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

    @app.get("/healthz/payments")
    def payments_health():
        healthy = payment_health is not None and payment_health.check()
        return JSONResponse({"status": "ok" if healthy else "unavailable"}, 200 if healthy else 503)

    @app.get("/healthz/trial-notifications")
    def trial_notifications_health():
        healthy = trial_health is not None and trial_health.check()
        return JSONResponse({"status": "ok" if healthy else "unavailable"}, 200 if healthy else 503)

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
