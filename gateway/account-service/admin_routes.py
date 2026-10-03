"""Single-administrator controls. Every target read/write is protected by SQL MFA."""
from __future__ import annotations

import base64
import html
import re
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault, identifier
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from totp_qr import unpack_qr


def escaped(value):
    return html.escape(str(value), quote=True)


def hidden(name, value):
    return f'<input type="hidden" name="{name}" value="{escaped(value)}">'


def register_admin_routes(app, sessions, gateway, origin, page, *, group_code_alert=None):
    def text(context, en, he):
        return he if context.locale == "he" else en

    def identity(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ""))
        if gateway is None:
            raise AccountFault()
        return context, gateway.admin_context(context.access_token)

    @app.exception_handler(AccountFault)
    async def account_fault(request, error):
        if error.code in {"admin_required", "admin_mfa_required"}:
            return page("Administrator access required", "Return to My Account. Administrator access requires authorization and an authenticator code.",
                        form='<a class="button" href="/account">My Account</a>', status=403)
        return page("Account action unavailable", "Return to My Account and check the latest status before trying again.",
                    form='<a class="button" href="/account">My Account</a>', status=503)

    def lookup_form(context):
        return ('<form method="post" action="/admin/lookup">' + hidden("csrf", context.csrf)
                + '<label for="query">' + text(context, "Account email or ID", "דוא״ל או מזהה חשבון") + '</label>'
                + '<input id="query" name="query" type="text" minlength="3" maxlength="320" required autocomplete="off">'
                + '<button>' + text(context, "Find account", "חיפוש חשבון") + '</button></form>')

    def action_form(context, target, retry=None):
        values = retry or {"action_id": str(uuid4()), "action": "", "amount": "", "reason": "", "confirmation": ""}
        actions = [("", "Choose an action", "בחר פעולה"), ("remove_credit", "Remove tokens", "הפחתת טוקנים"),
                   ("suspend", "Pause account", "השהיית חשבון"), ("reactivate", "Reactivate account", "הפעלת חשבון"),
                   ("disable_skills", "Disable managed skills", "השבתת סקילים מנוהלים"), ("enable_skills", "Enable managed skills", "הפעלת סקילים מנוהלים")]
        cleanup = target.get("status") == "deleted" or values.get("action") == "record_auth_cleanup"
        if cleanup:
            actions = [("record_auth_cleanup", "Record completed Auth deletion", "אישור מחיקת זהות שהושלמה")]
        content = '<form method="post" action="/admin/action">' + hidden("csrf", context.csrf) + hidden("account_id", target["id"])
        content += hidden("action_id", values["action_id"]) + '<label for="action">' + text(context, "Action", "פעולה") + '</label><select id="action" name="action">'
        for key, en, he in actions:
            selected = ' selected' if values.get("action") == key else ''
            content += f'<option value="{key}"{selected}>{text(context, en, he)}</option>'
        content += '</select>'
        if cleanup:
            content += hidden("amount", "")
        else:
            content += '<label for="amount">' + text(context, "Token amount (for credit changes)", "כמות טוקנים (לשינוי יתרה)") + '</label>'
            content += f'<input id="amount" name="amount" inputmode="numeric" pattern="[0-9]*" maxlength="19" value="{escaped(values.get("amount", ""))}">'
        content += '<label for="reason">' + text(context, "Reason", "סיבה") + '</label>'
        content += f'<textarea id="reason" name="reason" maxlength="300" rows="2" required>{escaped(values.get("reason", ""))}</textarea>'
        if cleanup:
            content += '<p class="small">' + text(context, "The account holder has confirmed closure. Delete their Auth identity in the provider dashboard first. This button only records verified cleanup; it does not delete Auth data.",
                        "בעל החשבון אישר סגירה. יש למחוק תחילה את זהות ההתחברות בלוח הספק. הכפתור רק מתעד את השלמת הניקוי; הוא אינו מוחק זהות.") + '</p>'
            content += '<label for="confirmation">' + text(context, "Type this account ID to confirm", "הקלד את מזהה החשבון לאישור") + '</label>'
            content += f'<input id="confirmation" name="confirmation" required autocomplete="off" value="{escaped(values.get("confirmation", ""))}">'
        else:
            content += hidden("confirmation", "")
        content += '<button>' + text(context, "Apply change", "ביצוע שינוי") + '</button></form>'
        return content

    def view(context, target=None, message="", retry=None, status=200):
        alert = group_code_alert() if group_code_alert else None
        body = '<p><a href="/account">' + text(context, "My Account", "החשבון שלי") + '</a></p>'
        if alert:
            body += '<p role="alert">' + text(context,
                "Group-code security alert: at least 300 failed guesses in the current hour.",
                "התראת אבטחה לקודי קבוצה: לפחות 300 ניסיונות שגויים בשעה הנוכחית.") + ' ' + text(context,
                "Emergency blocking is active." if alert["emergency"] else "Customers remain subject to account and network limits.",
                "חסימת החירום פעילה." if alert["emergency"] else "מגבלות החשבון והרשת ממשיכות לפעול.") + '</p>'
        body += '<p><a href="/admin/users">' + text(context, "All users, balances and usage", "כל המשתמשים, יתרות ושימוש") + '</a></p>'
        body += '<p><a href="/admin/plans">' + text(context, "Plans and trials", "תוכניות וניסיון") + '</a></p>'
        body += '<p><a href="/admin/requests">' + text(context, "Trial access requests", "בקשות גישה לניסיון") + '</a></p>'
        if message:
            body += f'<p role="status">{escaped(message)}</p>'
        body += lookup_form(context)
        if target:
            body += '<p><a href="/admin/plans?account=' + escaped(target["id"]) + '">' + text(context, "Current token balance, plan and gifts with expiry", "יתרת טוקנים עדכנית, תוכנית ומתנות עם תוקף") + '</a></p>'
            body += '<h2 dir="auto">' + escaped(target.get("email") or target["id"]) + '</h2><p class="small" dir="ltr">' + escaped(target["id"]) + '</p>'
            if "allowance_tokens" in target:
                status_labels = {"active": ("Active", "פעיל"), "invited": ("Awaiting activation", "ממתין להפעלה"),
                                 "suspended": ("Paused", "מושהה"), "closing": ("Closing", "בתהליך סגירה"), "deleted": ("Closed", "סגור")}
                body += '<div class="account-summary">'
                body += '<p>' + text(context, "Account status", "מצב חשבון") + ': ' + text(context, *status_labels[target["status"]]) + '</p>'
                body += '<p>' + text(context, "Managed skills", "סקילים מנוהלים") + ': ' + text(context,
                            "Enabled" if target["skills_enabled"] else "Disabled", "פעילים" if target["skills_enabled"] else "מושבתים") + '</p></div>'
            if target.get("status") != "closing" and (target.get("status") != "deleted" or target.get("auth_cleanup_pending")):
                body += action_form(context, target, retry)
        return page(text(context, "Account administration", "ניהול חשבונות"),
                    text(context, "Find an account, then choose one change.", "חפש חשבון ובחר שינוי אחד."), locale=context.locale, form=body, status=status)

    def mfa_page(context, cookie, message=""):
        pending = sessions.pending_totp(cookie)
        verified = [factor for factor in context.factors if factor["factor_type"] == "totp" and factor["status"] == "verified"]
        body = '<p><a href="/account">' + text(context, "My Account", "החשבון שלי") + '</a></p>'
        if message:
            body += f'<p role="status">{escaped(message)}</p>'
        if pending and not verified:
            qr = base64.b64encode(unpack_qr(pending["qr"])).decode()
            body += '<p>' + text(context, "Scan this code with your authenticator app.", "סרוק את הקוד באפליקציית האימות.") + '</p>'
            body += f'<img class="mfa-qr" src="data:image/svg+xml;base64,{qr}" alt="Authenticator setup code">'
            body += '<details><summary>' + text(context, "Enter a setup key instead", "הזנה ידנית של מפתח") + '</summary>'
            body += f'<code class="mfa-secret" dir="ltr">{escaped(pending["secret"])}</code></details>'
        if pending or verified:
            factor = verified[0]["id"] if verified else pending["id"]
            body += '<form method="post" action="/admin/mfa/verify">' + hidden("csrf", context.csrf)
            if len(verified) > 1:
                body += '<label for="factor_id">' + text(context, "Authenticator", "אפליקציית אימות") + '</label><select id="factor_id" name="factor_id">'
                for index, item in enumerate(verified, 1):
                    body += f'<option value="{escaped(item["id"])}">{text(context, "Authenticator", "אימות")} {index}</option>'
                body += '</select>'
            else:
                body += hidden("factor_id", factor)
            body += '<label for="code">' + text(context, "6-digit code", "קוד בן 6 ספרות") + '</label>'
            body += '<input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" minlength="6" maxlength="6" required>'
            body += '<button>' + text(context, "Verify and continue", "אימות והמשך") + '</button></form>'
        else:
            body += '<form method="post" action="/admin/mfa/enroll">' + hidden("csrf", context.csrf)
            body += '<button>' + text(context, "Set up authenticator", "הגדרת אימות") + '</button></form>'
        body += '<p class="small">' + text(context, "Lost your authenticator? Contact the account operator. Email sign-in cannot bypass this check.",
                    "אין גישה לאימות? פנה למפעיל החשבון. התחברות בדוא״ל אינה עוקפת את הבדיקה.") + '</p>'
        return page(text(context, "Administrator verification", "אימות מנהל"),
                    text(context, "Use your authenticator to continue.", "השתמש באפליקציית האימות כדי להמשיך."), locale=context.locale, form=body)

    @app.get("/admin")
    def admin(request: Request):
        context, needs_mfa = identity(request)
        return RedirectResponse("/admin/mfa", 303) if needs_mfa else view(context)

    @app.get("/admin/mfa")
    def mfa(request: Request):
        context, needs_mfa = identity(request)
        return mfa_page(context, request.cookies.get(SESSION_COOKIE, "")) if needs_mfa else RedirectResponse("/admin", 303)

    @app.post("/admin/lookup")
    async def lookup(request: Request):
        fields = await form_fields(request, origin, {"csrf", "query"})
        context, needs_mfa = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields["csrf"]):
            raise BrowserFault("request_not_allowed")
        if needs_mfa:
            return RedirectResponse("/admin/mfa", 303)
        target = await run_in_threadpool(gateway.admin_lookup, context.access_token, fields["query"])
        return view(context, target, "" if target else text(context, "No matching account.", "לא נמצא חשבון מתאים."))

    @app.post("/admin/action")
    async def action(request: Request):
        fields = await form_fields(request, origin, {"csrf", "account_id", "action_id", "action", "amount", "reason", "confirmation"})
        context, needs_mfa = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields["csrf"]):
            raise BrowserFault("request_not_allowed")
        if needs_mfa:
            return RedirectResponse("/admin/mfa", 303)
        target_id = identifier(fields["account_id"])
        try:
            if fields["amount"] and not re.fullmatch(r"[1-9][0-9]{0,18}", fields["amount"]):
                raise AccountFault("invalid_credit_operation")
            await run_in_threadpool(gateway.admin_action, context.access_token, target_id, fields["action_id"], fields["action"],
                                    fields["reason"], int(fields["amount"] or "0"), fields["confirmation"])
        except AccountFault as error:
            if error.code in {"admin_required", "admin_mfa_required", "browser_sign_in_required"}:
                raise
            try:
                target = await run_in_threadpool(gateway.admin_lookup, context.access_token, target_id)
            except AccountFault as lookup_error:
                if lookup_error.code in {"admin_required", "admin_mfa_required", "browser_sign_in_required"}:
                    raise
                target = {"id": target_id}  # Submitted identity only; no fabricated balance or status.
            messages = {
                "invalid_admin_action": text(context, "Choose an available action and add a reason.", "בחר פעולה זמינה והוסף סיבה."),
                "insufficient_available_credit": text(context, "The amount exceeds available tokens. Reduce it and try again.", "הכמות גדולה מהיתרה הזמינה. הקטן אותה ונסה שוב."),
                "auth_cleanup_pending": text(context, "The Auth identity still exists. Complete the provider-dashboard deletion first.", "זהות ההתחברות עדיין קיימת. השלם תחילה את המחיקה בלוח הספק."),
                "deletion_confirmation_required": text(context, "Type the exact account ID and add a reason.", "הקלד את מזהה החשבון המדויק והוסף סיבה."),
                "invalid_credit_operation": text(context, "Enter a positive whole token amount and a reason.", "הזן כמות טוקנים שלמה וחיובית וסיבה."),
                "expiring_grant_required": text(context, "New token gifts require an expiry. Open Manage this account plan and token gifts with expiry above.", "מתנות טוקנים חדשות דורשות תוקף. פתח את ניהול תוכנית החשבון ומתנות הטוקנים בקישור למעלה."),
            }
            message = messages.get(error.code, text(context, "The change could not be confirmed. Check the account before retrying this same action.",
                                  "לא ניתן לאשר את השינוי. בדוק את החשבון לפני ניסיון חוזר של אותה פעולה."))
            return view(context, target, message, fields, 400 if error.code in messages else 503)
        # A self-suspension/role change may remove the actor's own access. Never
        # render privileged data from an earlier snapshot after the SQL gate fails.
        try:
            target = await run_in_threadpool(gateway.admin_lookup, context.access_token, target_id)
        except AccountFault:
            return page(text(context, "Change applied", "השינוי בוצע"), text(context, "Return to My Account to continue.", "חזור לחשבון שלי כדי להמשיך."),
                        locale=context.locale, form='<a class="button" href="/account">' + text(context, "My Account", "החשבון שלי") + '</a>')
        return view(context, target, text(context, "Change applied.", "השינוי בוצע."))

    @app.post("/admin/mfa/enroll")
    async def enroll(request: Request):
        fields = await form_fields(request, origin, {"csrf"})
        context, needs_mfa = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields["csrf"]):
            raise BrowserFault("request_not_allowed")
        if not needs_mfa:
            return RedirectResponse("/admin", 303)
        cookie = request.cookies.get(SESSION_COOKIE, "")
        try:
            await run_in_threadpool(sessions.enroll_totp, cookie, fields["csrf"])
        except BrowserFault:
            return await run_in_threadpool(mfa_page, context, cookie, text(context, "Setup is unavailable. Try again shortly; contact the operator if it continues.", "ההגדרה אינה זמינה. נסה שוב בעוד זמן קצר; אם הבעיה נמשכת, פנה למפעיל."))
        return RedirectResponse("/admin/mfa", 303)

    @app.post("/admin/mfa/verify")
    async def verify(request: Request):
        fields = await form_fields(request, origin, {"csrf", "factor_id", "code"})
        context, needs_mfa = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields["csrf"]):
            raise BrowserFault("request_not_allowed")
        if not needs_mfa:
            return RedirectResponse("/admin", 303)
        cookie = request.cookies.get(SESSION_COOKIE, "")
        try:
            await run_in_threadpool(sessions.verify_totp, cookie, fields["csrf"], fields["factor_id"], fields["code"])
        except BrowserFault as error:
            message = text(context, "Wait five minutes before trying another code.", "המתן חמש דקות לפני ניסיון נוסף.") if error.code == "mfa_try_later" else text(context, "The code could not be verified. Check your authenticator and try again.", "הקוד לא אומת. בדוק באפליקציית האימות ונסה שוב.")
            return await run_in_threadpool(mfa_page, context, cookie, message)
        return RedirectResponse("/admin", 303)
