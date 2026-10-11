"""Authenticated payment page; frontend events never prove payment or grant credits."""
from pathlib import Path

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse, Response

from account_gateway import AccountFault
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from paddle_api import PaddleFault
from site_layout import account_shell, escaped, text

ROOT = "/account/purchases"


def register_paddle_checkout(app, sessions, service, origin, page):
    if service is None:
        return

    def identity(request):
        return sessions.read(request.cookies.get(SESSION_COOKIE, ""))

    def failure(context):
        return page(text(context, "Payment request pending", "בקשת התשלום בבירור"),
                    text(context, "We could not confirm the payment request. Check this purchase again; do not start another purchase.",
                         "לא ניתן לאשר כעת את בקשת התשלום. יש לחזור לבקשה הקיימת, בלי ליצור רכישה נוספת."),
                    locale=context.locale, status=503, nav=account_shell(context, None))

    @app.get("/assets/paddle-checkout.js")
    def script():
        return Response(Path(__file__).with_name("paddle-checkout.js").read_text(encoding="utf-8"), media_type="text/javascript")

    # Register before the generic /{purchase_id} route.
    @app.get(ROOT + "/pay")
    def provider_link(request: Request):
        context = identity(request)
        if set(request.query_params) != {"_ptxn"} or len(request.query_params.getlist("_ptxn")) != 1:
            raise BrowserFault("request_not_allowed")
        try:
            intent = service.resolve(context, request.query_params["_ptxn"])
        except (AccountFault, PaddleFault):
            return failure(context)
        return RedirectResponse(ROOT + "/" + intent + "/pay", 303)

    @app.post(ROOT + "/{purchase_id}/checkout")
    async def checkout(request: Request, purchase_id: str):
        context = await run_in_threadpool(identity, request)
        if request.query_params:
            raise BrowserFault("request_not_allowed")
        values = await form_fields(request, origin, {"csrf"})
        if not sessions.csrf_matches(context, values["csrf"]):
            raise BrowserFault("request_not_allowed")
        try:
            result = await run_in_threadpool(service.start, context, purchase_id)
        except (AccountFault, PaddleFault):
            return failure(context)
        suffix = "/pay" if result["state"] == "checkout_ready" else ""
        return RedirectResponse(ROOT + "/" + result["id"] + suffix, 303)

    @app.get(ROOT + "/{purchase_id}/pay")
    def pay(request: Request, purchase_id: str):
        context = identity(request)
        if request.query_params:
            raise BrowserFault("request_not_allowed")
        try:
            current = service.view(context, purchase_id)
        except (AccountFault, PaddleFault):
            return failure(context)
        if current["state"] == "paid":
            return RedirectResponse(ROOT + "/" + current["id"], 303)
        if service.configuration.client_token is None:
            return failure(context)
        status_url = ROOT + "/" + current["id"]
        body = ('<button id="paddle-open" data-transaction="' + escaped(current["transaction_id"])
                + '" data-environment="' + service.configuration.environment + '" data-token="'
                + escaped(service.configuration.client_token) + '" data-status="' + escaped(status_url) + '">'
                + text(context, "Open secure payment", "פתיחת תשלום מאובטח") + '</button>'
                + '<p><a href="' + escaped(status_url) + '">' + text(context, "Check payment status", "בדיקת מצב התשלום") + '</a></p>'
                + '<script src="https://cdn.paddle.com/paddle/v2/paddle.js" defer></script>'
                + '<script src="/assets/paddle-checkout.js" defer></script>')
        return page(text(context, "Complete payment", "השלמת התשלום"),
                    text(context, "Payment is handled by Paddle. Your credits will appear after the server confirms payment.",
                         "התשלום מתבצע באמצעות Paddle. הקרדיטים יופיעו לאחר אישור התשלום בשרת."),
                    locale=context.locale, form=body, nav=account_shell(context, None))
