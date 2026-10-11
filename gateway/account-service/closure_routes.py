"""Account-holder consent and retryable closure; local project files are untouched."""
from __future__ import annotations

import re
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool

from account_gateway import AccountFault, identifier
from admin_routes import hidden
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from site_layout import account_shell


def register_closure_routes(app, sessions, gateway, origin, page, *, office=None):
    if gateway is not None and getattr(gateway, 'ledger_unit', 'tokens') == 'microcredits':
        from credit_closure_routes import register_credit_closure_routes
        register_credit_closure_routes(app, sessions, gateway, origin, page)
        return

    def text(context, en, he):
        return he if context.locale == "he" else en

    def return_link(context, *, pending=False):
        label = text(context, "View account status", "מצב החשבון") if pending else text(context, "Keep account / return", "שמירת החשבון / חזרה")
        return '<a href="/account">' + label + '</a>'

    def confirmation(context, action_id, balance, *, retry=False, message="", status=200):
        body = '<p>' + text(context, f"Remaining tokens: {balance:,}. Closure permanently cancels the unused balance. Registering again will not restore it.",
                           f"יתרה: {balance:,} טוקנים. הסגירה מבטלת לצמיתות את היתרה שלא נוצלה. הרשמה מחדש לא תשחזר אותה.") + '</p>'
        body += '<p>' + text(context, "Your local project files are not deleted. Minimal account records are normally retained for one year after closure; legal holds and provider backups may last longer.",
                    "קובצי הפרויקט המקומיים לא יימחקו. רשומות חשבון מינימליות נשמרות בדרך כלל שנה לאחר הסגירה; החזקות משפטיות וגיבויי הספק עשויים להישמר יותר.") + '</p>'
        if message:
            body += '<div class="banner notice" role="status"><p>' + message + '</p></div>'  # Only fixed translated text from this module.
        body += '<form method="post" action="/account/close">' + hidden("csrf", context.csrf) + hidden("action_id", action_id)
        body += hidden("balance", balance)
        if retry:
            body += hidden("confirm", "yes")
        else:
            body += '<label class="check"><input type="checkbox" name="confirm" value="yes" required>' + text(context,
                        "I agree to close my account and permanently cancel its unused tokens.", "אני מאשר לסגור את החשבון ולבטל לצמיתות את הטוקנים שלא נוצלו.") + '</label>'
        label = text(context, "Check and finish closure", "בדיקה והשלמת סגירה") if retry else text(context, "Close account and cancel tokens", "סגירת חשבון וביטול טוקנים")
        body += '<button class="danger">' + label + '</button></form><p>' + return_link(context, pending=retry) + '</p>'
        return page(text(context, "Close account", "סגירת חשבון"), text(context, "This is separate from signing out or pausing the account.",
                    "זו פעולה נפרדת מיציאה או מהשהיית החשבון."), locale=context.locale, form=body, status=status, nav=account_shell(context, None))

    def result_page(context, result, action_id, balance):
        if result["state"].startswith("closed"):
            amount = result["cancelled_tokens"]
            message = text(context, f"Account closed. {amount:,} unused tokens were cancelled. Your local files are unchanged.",
                           f"החשבון נסגר. בוטלו {amount:,} טוקנים שלא נוצלו. הקבצים המקומיים לא שונו.")
            if result["state"] == "closed_auth_cleanup_pending":
                message += text(context, " The operator still needs to remove the sign-in identity.", " המפעיל עדיין צריך להסיר את זהות ההתחברות.")
            return page(text(context, "Account closed", "החשבון נסגר"), message, locale=context.locale,
                        form='<a class="button" href="/account">' + text(context, "View account status", "מצב החשבון") + '</a>', nav=account_shell(context, None))
        message = text(context, "Closure is waiting for work already in progress. New service work is blocked. Check again shortly.",
                       "הסגירה ממתינה לפעולות שכבר החלו. פעולות שירות חדשות נחסמו. בדוק שוב בעוד זמן קצר.")
        if result["state"] == "account_closure_pending_payments":
            message = text(context, "Closure is waiting for payment reconciliation. Contact the account operator.", "הסגירה ממתינה לבדיקת התשלומים. פנה למפעיל החשבון.")
        return confirmation(context, action_id, balance, retry=True, message=message)

    @app.get("/account/close")
    def show(request: Request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ""))
        if gateway is None:
            raise AccountFault()
        snapshot = gateway.overview(context.access_token)
        closure = snapshot["closure"]
        if closure:
            if closure["closed"]:
                return result_page(context, {"state": "closed_auth_cleanup_pending" if closure["auth_cleanup_pending"] else "closed",
                                   "cancelled_tokens": closure["cancelled_tokens"]}, closure["action_id"], closure["confirmed_balance"])
            return confirmation(context, closure["action_id"], closure["confirmed_balance"], retry=True,
                                message=text(context, "Your closure request is recorded. Check again to finish pending work.", "בקשת הסגירה נשמרה. בדוק שוב כדי להשלים פעולות ממתינות."))
        if snapshot["status"] != "active":
            return page(text(context, "Contact the account operator", "פנה למפעיל החשבון"),
                        text(context, "This account cannot start closure in its current state.", "לא ניתן להתחיל סגירה במצב החשבון הנוכחי."),
                        locale=context.locale, form=return_link(context), status=403)
        return confirmation(context, str(uuid4()), snapshot["allowance_tokens"] - snapshot["used_tokens"])

    @app.post("/account/close")
    async def close(request: Request):
        fields = await form_fields(request, origin, {"csrf", "action_id", "balance", "confirm"})
        context = await run_in_threadpool(sessions.read, request.cookies.get(SESSION_COOKIE, ""))
        if not sessions.csrf_matches(context, fields["csrf"]) or fields["confirm"] != "yes":
            raise BrowserFault("request_not_allowed")
        action_id = identifier(fields["action_id"])
        if not re.fullmatch(r"0|[1-9][0-9]{0,18}", fields["balance"]) or int(fields["balance"]) > 9223372036854775807:
            raise BrowserFault("request_not_allowed")
        balance = int(fields["balance"])
        if office is not None:
            # Explicit closure consent also removes Microsoft credentials. Retryable
            # and idempotent; no OneDrive documents are deleted.
            await run_in_threadpool(office.purge, context.user_id)
        try:
            if gateway is None:
                raise AccountFault()
            result = await run_in_threadpool(gateway.close_account, context.access_token, action_id, balance)
        except AccountFault as error:
            if error.code == "closure_balance_changed":
                return page(text(context, "Your balance changed", "היתרה השתנתה"), text(context, "Review the current balance before confirming closure again.",
                            "בדוק את היתרה העדכנית לפני אישור הסגירה מחדש."), locale=context.locale,
                            form='<a class="button" href="/account/close">' + text(context, "Review closure", "בדיקת הסגירה") + '</a>', status=409)
            # A timeout does not prove failure or success. Retry the exact same
            # approved action; never invent another action ID after uncertainty.
            return confirmation(context, action_id, balance, retry=True, status=503,
                                message=text(context, "Closure could not be confirmed. Check its status before trying again.", "לא ניתן לאשר שהסגירה הושלמה. בדוק את המצב לפני ניסיון נוסף."))
        if office is not None:
            await run_in_threadpool(office.close_account, context.user_id)
        return result_page(context, result, action_id, balance)
