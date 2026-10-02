"""A fixed access/extension request, with a separate MFA-protected operator queue."""
from urllib.parse import urlencode
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault, identifier, timestamp
from admin_routes import escaped, hidden
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault


def register_access_request_routes(app, sessions, gateway, origin, page):
    def t(context, en, he):
        return he if context.locale == "he" else en

    def identity(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ""))
        if gateway is None:
            raise AccountFault()
        return context

    def user_page(context, row=None, retry=None, failed=False):
        body = '<p><a href="/account">' + t(context, "My Account", "החשבון שלי") + '</a></p>'
        body += '<p>' + t(context, "Request access to a trial or an extension of your current trial. The administrator reviews the request. Submission does not change access, grant tokens or send project files.",
            "אפשר לבקש גישה לניסיון או הארכה של הניסיון הקיים. המנהל בודק את הבקשה. השליחה אינה משנה זכאות, מעניקה טוקנים או שולחת קובצי פרויקט.") + '</p>'
        if failed:
            body += '<p role="status">' + t(context, "The result could not be confirmed. Check My Account or retry this same request.", "תוצאת הבקשה לא אושרה. בדוק בחשבון או נסה שוב את אותה בקשה.") + '</p>'
        elif row:
            labels = {"pending": ("Your request is awaiting review.", "הבקשה ממתינה לטיפול."),
                      "resolved": ("The request was handled. Check the current plan and token balance in My Account.", "הבקשה טופלה. בדוק את התוכנית והיתרה העדכניות בחשבון שלי."),
                      "declined": ("The request was closed without an extension.", "הבקשה נסגרה ללא הארכה."),
                      "closed": ("The request was closed with the account.", "הבקשה נסגרה עם החשבון.")}
            body += '<p role="status">' + t(context, *labels[row["status"]]) + '</p><p><bdi>' + escaped(row["created_at"]) + '</bdi></p>'
        if retry or not row or row["status"] != "pending":
            body += '<form method="post" action="/account/access-request">' + hidden("csrf", context.csrf) + hidden("action_id", retry or str(uuid4()))
            body += '<button>' + t(context, "Submit access or extension request", "שליחת בקשת גישה או הארכה") + '</button></form>'
        return page(t(context, "Trial access request", "בקשת גישה לניסיון"), context.email, locale=context.locale, form=body, status=503 if failed else 200)

    @app.get("/account/access-request")
    def request_status(request: Request):
        context = identity(request)
        row = gateway.trial_request(context.access_token)
        return user_page(context, row)

    @app.post("/account/access-request")
    async def submit(request: Request):
        fields = await form_fields(request, origin, {"csrf", "action_id"})
        context = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields["csrf"]):
            raise BrowserFault("request_not_allowed")
        try:
            action = identifier(fields["action_id"])
        except AccountFault:
            raise BrowserFault("request_not_allowed") from None
        try:
            await run_in_threadpool(gateway.request_trial_access, context.access_token, action)
        except AccountFault as error:
            if error.code in {"browser_sign_in_required", "account_closed", "account_inactive"}:
                raise
            if error.code == "trial_request_rate_limited":
                return page(t(context, "Request limit reached", "הגעת למגבלת הבקשות"),
                    t(context, "Check your existing request. You can submit a new request after the daily limit clears.", "בדוק את הבקשה הקיימת. אפשר לשלוח בקשה חדשה לאחר שתחלוף המגבלה היומית."),
                    locale=context.locale, form='<a href="/account/access-request">' + t(context, "Request status", "מצב הבקשה") + '</a>', status=429)
            return user_page(context, retry=action, failed=True)
        return RedirectResponse("/account/access-request", 303)

    @app.get("/admin/requests")
    async def queue(request: Request):
        context = await run_in_threadpool(identity, request)
        if await run_in_threadpool(gateway.admin_context, context.access_token):
            return RedirectResponse("/admin/mfa", 303)
        params = request.query_params
        if (set(params) - {"after_at", "after_id"} or any(len(params.getlist(key)) != 1 for key in params)
                or ("after_at" in params) != ("after_id" in params)):
            raise BrowserFault("request_not_allowed")
        if "after_at" in params:
            try:
                timestamp(params["after_at"]); identifier(params["after_id"])
            except AccountFault:
                raise BrowserFault("request_not_allowed") from None
        rows = await run_in_threadpool(gateway.admin_trial_requests, context.access_token, params.get("after_at"), params.get("after_id"))
        body = '<p><a href="/admin/plans">' + t(context, "Plans and trials", "תוכניות וניסיון") + '</a></p>'
        body += '<p>' + t(context, "Open an account to grant trial access or extend its period. These actions resolve its pending access request. Token gifts alone do not extend access or resolve this request.",
            "פתח חשבון להקצאת ניסיון או להארכת התקופה. פעולות אלה מסיימות את הטיפול בבקשת הגישה. מתנת טוקנים לבדה אינה מאריכה גישה ואינה מסיימת בקשה זו.") + '</p>'
        for row in rows:
            body += '<section><h2><bdi>' + escaped(row["email"]) + '</bdi></h2><p><bdi>' + escaped(row["created_at"]) + '</bdi></p>'
            body += '<p><a href="/admin/plans?account=' + row["account_id"] + '">' + t(context, "Manage this account", "ניהול החשבון") + '</a></p>'
            body += '<details><summary>' + t(context, "Close without granting access", "סגירה ללא מתן גישה") + '</summary><form method="post" action="/admin/plans/preview">'
            body += hidden("csrf", context.csrf) + hidden("action", "close_request") + hidden("action_id", str(uuid4())) + hidden("request_id", row["id"])
            body += '<label>' + t(context, "Internal reason", "סיבה פנימית") + '<textarea name="reason" required maxlength="300"></textarea></label><button>' + t(context, "Review closure", "בדיקת הסגירה") + '</button></form></details></section>'
        if not rows:
            body += '<p>' + t(context, "No pending requests on this page.", "אין בקשות ממתינות בעמוד זה.") + '</p>'
        if len(rows) == 25:
            body += '<a href="/admin/requests?' + escaped(urlencode({"after_at": rows[-1]["created_at"], "after_id": rows[-1]["id"]})) + '">' + t(context, "Next requests", "בקשות נוספות") + '</a>'
        return page(t(context, "Trial access requests", "בקשות גישה לניסיון"), t(context, "Oldest requests first.", "הבקשות הוותיקות מוצגות תחילה."), locale=context.locale, form=body)
