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
from credit_values import format_credit_units
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from site_layout import admin_shell, card, empty_state, entity_header, identity_chip, pill, stat_tiles
from totp_qr import unpack_qr

STATUS_LABELS = {"active": ("Active", "פעיל", "ok"), "invited": ("Awaiting activation", "ממתין להפעלה", "info"),
                 "suspended": ("Paused", "מושהה", "warn"), "closing": ("Closing", "בתהליך סגירה", "warn"), "deleted": ("Closed", "סגור", "off")}
ICONS = {
    "users": '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 19v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 17.5V19M10 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm9 8v-1.4a3.5 3.5 0 0 0-2.6-3.4M15.5 4.2a3.5 3.5 0 0 1 0 6.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    "plans": '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm3 5h8M8 12h8M8 15h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    "offers": '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12v8H4v-8M2 7h20v5H2zM12 7v13M12 7c-2-3-6-3-6-1s3 1 6 1Zm0 0c2-3 6-3 6-1s-3 1-6 1Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    "requests": '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H8l-4 4V5Zm4 4h8M8 12h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
}


def escaped(value):
    return html.escape(str(value), quote=True)


def hidden(name, value):
    return f'<input type="hidden" name="{name}" value="{escaped(value)}">'


def register_admin_routes(app, sessions, gateway, origin, page, *, group_code_alert=None):
    credits = getattr(gateway, "ledger_unit", None) == "microcredits"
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
        if credits:
            actions[1] = ("remove_credit", "Remove credits", "הפחתת קרדיטים")
        cleanup = target.get("status") == "deleted" or values.get("action") == "record_auth_cleanup"
        if cleanup:
            actions = [("record_auth_cleanup", "Record completed Auth deletion", "אישור מחיקת זהות שהושלמה")]
        content = '<form method="post" action="/admin/action">' + hidden("csrf", context.csrf) + hidden("account_id", target["id"])
        content += hidden("action_id", values["action_id"]) + '<div class="fields"><div><label for="action">' + text(context, "Action", "פעולה") + '</label><select id="action" name="action">'
        for key, en, he in actions:
            selected = ' selected' if values.get("action") == key else ''
            content += f'<option value="{key}"{selected}>{text(context, en, he)}</option>'
        content += '</select></div>'
        if cleanup:
            content += hidden("amount", "") + '</div>'
        elif credits:
            content += '<div><label for="amount">' + text(context, "Credits to remove (up to 6 decimal places)", "קרדיטים להפחתה (עד 6 ספרות אחרי הנקודה)") + '</label>'
            content += f'<input id="amount" name="amount" inputmode="decimal" maxlength="30" value="{escaped(values.get("amount", ""))}"></div></div>'
        else:
            content += '<div><label for="amount">' + text(context, "Token amount (for credit changes)", "כמות טוקנים (לשינוי יתרה)") + '</label>'
            content += f'<input id="amount" name="amount" inputmode="numeric" pattern="[0-9]*" maxlength="19" value="{escaped(values.get("amount", ""))}"></div></div>'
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

    def nav_cards(context):
        items = [("/admin/users", "users", "Users", "משתמשים", "Balances, usage, trials and filters for every account.", "יתרות, שימוש, ניסיונות וסינון לכל החשבונות."),
                 ("/admin/plans", "plans", "Plans and trials", "תוכניות וניסיון", "Tracks, trial plans, defaults and launch settings.", "מסלולים, תוכניות ניסיון, ברירות מחדל והגדרות השקה."),
                 ("/admin/offers", "offers", "Invitations and groups", "הזמנות וקבוצות", "Personal invitations and group codes with limits.", "הזמנות אישיות וקודי קבוצה עם מכסות."),
                 ("/admin/requests", "requests", "Access requests", "בקשות גישה", "Pending trial access and extension requests.", "בקשות ממתינות לגישה לניסיון או להארכה.")]
        if credits:
            items.append(("/admin/cost-prices", "plans", "Provider cost prices", "מחירי עלות ספקים",
                          "Versioned cost evidence with its source and date.", "מחירי עלות עם גרסה, מקור ותאריך."))
        content = '<div class="nav-cards">'
        for href, icon, en, he, en_text, he_text in items:
            content += (f'<a class="nav-card" href="{href}"><span class="icon">{ICONS[icon]}</span><h3>{text(context, en, he)}</h3>'
                        f'<p>{text(context, en_text, he_text)}</p></a>')
        return content + '</div>'

    def target_card(context, target, retry):
        pills = ""
        if target.get("status") in STATUS_LABELS:
            en, he, tone = STATUS_LABELS[target["status"]]
            pills += pill(text(context, en, he), tone)
        if "skills_enabled" in target:
            pills += pill(text(context, "Managed skills enabled" if target["skills_enabled"] else "Managed skills disabled",
                               "סקילים מנוהלים פעילים" if target["skills_enabled"] else "סקילים מנוהלים מושבתים"), "ok" if target["skills_enabled"] else "off")
        if target.get("closure_requested"):
            pills += pill(text(context, "Closure requested", "התבקשה סגירה"), "warn")
        if target.get("auth_cleanup_pending"):
            pills += pill(text(context, "Auth cleanup pending", "ממתין לניקוי זהות"), "warn")
        actions = ('<a class="button secondary small" href="/admin/plans?account=' + escaped(target["id"]) + '">'
                   + (text(context, "Plan, credit gifts and expiry", "תוכנית, מתנות קרדיטים ותוקף") if credits else
                      text(context, "Plan, token gifts and expiry", "תוכנית, מתנות טוקנים ותוקף")) + '</a>')
        if credits:
            actions += '<a class="button secondary small" href="/admin/service-usage?account=' + escaped(target["id"]) + '">' + text(context, 'Service calls', 'קריאות שירות') + '</a>'
        body = entity_header(target.get("email"), target["id"], pills=pills, actions=actions)
        if credits and "available_credit_units" in target:
            body += stat_tiles([(text(context, "Available credits", "קרדיטים זמינים"), format_credit_units(target["available_credit_units"]), "primary"),
                                (text(context, "Credits used", "קרדיטים שנוצלו"), format_credit_units(target["used_credit_units"])),
                                (text(context, "Credits reserved for ongoing work", "קרדיטים שמורים לעבודה בתהליך"), format_credit_units(target["reserved_credit_units"]))])
        elif "allowance_tokens" in target:
            available = target["allowance_tokens"] - target["used_tokens"] - target["reserved_tokens"]
            body += stat_tiles([(text(context, "Available tokens", "טוקנים זמינים"), f"{available:,}", "primary"),
                                (text(context, "Allowance", "הקצאה כוללת"), f'{target["allowance_tokens"]:,}'),
                                (text(context, "Used", "נוצלו"), f'{target["used_tokens"]:,}'),
                                (text(context, "Reserved", "שמורים לבקשות בתהליך"), f'{target["reserved_tokens"]:,}')])
        content = card(body, classes="entity-card")
        if target.get("status") != "closing" and (target.get("status") != "deleted" or target.get("auth_cleanup_pending")):
            content += card(action_form(context, target, retry), title=text(context, "Apply one change", "ביצוע שינוי אחד"),
                            intro=(text(context, "Every change is recorded with your reason. Credit gifts, plan assignments and trial extensions are managed on the plan page. Removing credits does not refund a payment.",
                                        "כל שינוי נרשם עם הסיבה שלך. מתנות קרדיטים, הקצאת תוכניות והארכת ניסיון מנוהלות בעמוד התוכנית. הפחתת קרדיטים אינה החזר תשלום.") if credits else
                                   text(context, "Every change is recorded with your reason. Token gifts, plan assignments and trial extensions are managed on the plan page.",
                                        "כל שינוי נרשם עם הסיבה שלך. מתנות טוקנים, הקצאת תוכניות והארכת ניסיון מנוהלות בעמוד התוכנית.")))
        else:
            content += card(empty_state(text(context, "No further changes are available for this account in its current state.",
                                             "אין שינויים נוספים זמינים לחשבון זה במצבו הנוכחי.")))
        return content

    def view(context, target=None, message="", retry=None, status=200):
        alert = group_code_alert() if group_code_alert else None
        body = ''
        if alert:
            body += ('<div class="banner alert" role="alert"><svg class="banner-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 2.5 20h19L12 3Zm0 6v5m0 3v.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg><p>'
                     + text(context, "Group-code security alert: at least 300 failed guesses in the current hour.",
                            "התראת אבטחה לקודי קבוצה: לפחות 300 ניסיונות שגויים בשעה הנוכחית.") + ' ' + text(context,
                            "Emergency blocking is active." if alert["emergency"] else "Customers remain subject to account and network limits.",
                            "חסימת החירום פעילה." if alert["emergency"] else "מגבלות החשבון והרשת ממשיכות לפעול.") + '</p></div>')
        body += nav_cards(context)
        if credits:
            body += '<p><a href="/admin/ocr">' + text(context, 'OCR investigation', 'בירור OCR') + '</a></p>'
            body += '<p><a href="/admin/payment-upgrades">' + text(context, 'Pending subscription upgrades', 'שדרוגי מנוי לבירור') + '</a></p>'
            body += '<p><a href="/admin/payment-addons">' + text(context, 'Pending add-on purchases', 'רכישות תוספות לבירור') + '</a></p>'
            body += '<p><a href="/admin/payment-renewal-changes">' + text(context, 'Pending renewal changes', 'שינויים בחידוש לבירור') + '</a></p>'
            body += '<p><a href="/admin/payment-renewal-reviews">' + text(context, 'Payments awaiting financial review', 'תשלומים הממתינים לבירור כספי') + '</a></p>'
            body += '<p><a href="/admin/payment-refunds">' + text(context, 'Refund credit decisions', 'קרדיטים בעקבות החזר') + '</a></p>'
        if message:
            body += f'<div class="banner notice" role="status"><p>{escaped(message)}</p></div>'
        body += card(lookup_form(context), title=text(context, "Find an account", "חיפוש חשבון"),
                     intro=text(context, "Search by email address or account ID to review the account and apply one change.",
                                "חפש לפי כתובת דואר או מזהה חשבון כדי לבדוק את החשבון ולבצע שינוי אחד."))
        if target:
            body += target_card(context, target, retry)
        return page(text(context, "Account administration", "ניהול חשבונות"),
                    text(context, "Users, plans, invitations and access requests for EditorLM accounts.", "משתמשים, תוכניות, הזמנות ובקשות גישה של חשבונות EditorLM."),
                    locale=context.locale, form=body, status=status, wide=True, nav=admin_shell(context, "/admin"),
                    eyebrow=text(context, "Administration", "ניהול"))

    def mfa_page(context, cookie, message=""):
        pending = sessions.pending_totp(cookie)
        verified = [factor for factor in context.factors if factor["factor_type"] == "totp" and factor["status"] == "verified"]
        body = ''
        if message:
            body += f'<div class="banner notice" role="status"><p>{escaped(message)}</p></div>'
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
        body += '<nav><a href="/account">' + text(context, "My Account", "החשבון שלי") + '</a></nav>'
        return page(text(context, "Administrator verification", "אימות מנהל"),
                    text(context, "Use your authenticator to continue.", "השתמש באפליקציית האימות כדי להמשיך."), locale=context.locale, form=body,
                    nav=identity_chip(context), eyebrow=text(context, "Administration", "ניהול"))

    @app.get("/admin")
    def admin(request: Request):
        context, needs_mfa = identity(request)
        if needs_mfa:
            return RedirectResponse("/admin/mfa", 303)
        params = request.query_params
        if set(params) - {"account"} or any(len(params.getlist(key)) != 1 for key in params):
            raise BrowserFault("request_not_allowed")
        target, message = None, ""
        if params.get("account"):
            try:
                target_id = identifier(params["account"])
            except AccountFault:
                raise BrowserFault("request_not_allowed") from None
            # The lookup is a read-only SQL function behind the same MFA gate as the form search.
            target = gateway.admin_lookup(context.access_token, target_id)
            if not target:
                message = text(context, "No matching account.", "לא נמצא חשבון מתאים.")
        return view(context, target, message)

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
            if credits:
                if fields["action"] not in {"remove_credit", "add_credit"} and fields["amount"]:
                    raise AccountFault("invalid_admin_action")
                amount = fields["amount"]
            elif fields["amount"] and not re.fullmatch(r"[1-9][0-9]{0,18}", fields["amount"]):
                raise AccountFault("invalid_credit_operation")
            else:
                amount = int(fields["amount"] or "0")
            await run_in_threadpool(gateway.admin_action, context.access_token, target_id, fields["action_id"], fields["action"],
                                    fields["reason"], amount, fields["confirmation"])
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
                "payment_dispute_review_required": text(context, "A payment dispute must be resolved before reactivating this account.", "יש להשלים את בירור מחלוקת התשלום לפני הפעלת החשבון מחדש."),
                "invalid_admin_action": text(context, "Choose an available action and add a reason.", "בחר פעולה זמינה והוסף סיבה."),
                "insufficient_available_credit": text(context, "The amount exceeds available tokens. Reduce it and try again.", "הכמות גדולה מהיתרה הזמינה. הקטן אותה ונסה שוב."),
                "auth_cleanup_pending": text(context, "The Auth identity still exists. Complete the provider-dashboard deletion first.", "זהות ההתחברות עדיין קיימת. השלם תחילה את המחיקה בלוח הספק."),
                "deletion_confirmation_required": text(context, "Type the exact account ID and add a reason.", "הקלד את מזהה החשבון המדויק והוסף סיבה."),
                "invalid_credit_operation": text(context, "Enter a positive whole token amount and a reason.", "הזן כמות טוקנים שלמה וחיובית וסיבה."),
                "expiring_grant_required": text(context, "New token gifts require an expiry. Open Manage this account plan and token gifts with expiry above.", "מתנות טוקנים חדשות דורשות תוקף. פתח את ניהול תוכנית החשבון ומתנות הטוקנים בקישור למעלה."),
            }
            if credits:
                messages.update({
                    "insufficient_available_credit": text(context, "The amount exceeds available credits. Reserved work and future allocations cannot be removed.", "הכמות גדולה מהקרדיטים הזמינים. אי אפשר להפחית קרדיטים השמורים לעבודה או הקצאות עתידיות."),
                    "invalid_credit_amount": text(context, "Enter a positive credit amount with up to 6 decimal places and a reason.", "הזן כמות קרדיטים חיובית עם עד 6 ספרות אחרי הנקודה וסיבה."),
                    "invalid_credit_operation": text(context, "Enter a positive credit amount and a reason.", "הזן כמות קרדיטים חיובית וסיבה."),
                    "expiring_grant_required": text(context, "New credit gifts require an expiry. Use the plan page above.", "מתנות קרדיטים חדשות דורשות תוקף. השתמש בעמוד התוכנית שבקישור למעלה."),
                })
            message = messages.get(error.code, text(context, "The change could not be confirmed. Check the account before retrying this same action.",
                                  "לא ניתן לאשר את השינוי. בדוק את החשבון לפני ניסיון חוזר של אותה פעולה."))
            return view(context, target, message, fields, 400 if error.code in messages else 503)
        # A self-suspension/role change may remove the actor's own access. Never
        # render privileged data from an earlier snapshot after the SQL gate fails.
        try:
            target = await run_in_threadpool(gateway.admin_lookup, context.access_token, target_id)
        except AccountFault:
            return page(text(context, "Change applied", "השינוי בוצע"), text(context, "Return to My Account to continue.", "חזור לחשבון שלי כדי להמשיך."),
                        locale=context.locale, form='<a class="button" href="/account">' + text(context, "My Account", "החשבון שלי") + '</a>',
                        nav=identity_chip(context))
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
