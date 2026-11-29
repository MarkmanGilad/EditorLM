"""Small account page: balance, history, credit request and browser sign-out."""
from __future__ import annotations

import html
import re
from datetime import datetime, timezone
from decimal import Decimal, localcontext
from urllib.parse import urlencode
from uuid import UUID, uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault
from credit_values import format_credit_units
from browser_routes import SESSION_COOKIE, form_fields, set_session_cookie
from browser_sessions import BrowserFault
from site_layout import account_shell


def register_account_routes(app, sessions, gateway, origin, page, *, plan_changes=False, purchases=False, portal=False, storage_status=False, office_enabled=None, ocr_consent=False, transcription_consent=False, cloud_configuration=None):
    credits = getattr(gateway, "ledger_unit", "tokens") == "microcredits"
    def amount_key(name):
        return name + ("_credit_units" if credits else "_tokens")

    def amount(value, *, signed=False):
        return format_credit_units(value, signed=signed) if credits else format(value, "+," if signed else ",")

    def sign_in_page():
        if plan_changes:
            return RedirectResponse("/sign-in", 303)
        return page("Open your account from EditorLM", "Choose My Account in EditorLM to connect this browser.", status=401)

    def error_page(context, action_id=None):
        he = context.locale == "he"
        form = '<a class="button" href="/account">' + ("רענון החשבון" if he else "Refresh account") + '</a>'
        if action_id:
            form += credit_form(context, action_id)
        return page("החשבון אינו זמין כרגע" if he else "Account temporarily unavailable",
                    "רענן כדי לבדוק את המצב. היתרה אינה מוצגת כאפס." if he else "Refresh to check the latest balance and request status.",
                    locale=context.locale, form=form, status=503, nav=account_shell(context, None))

    def credit_form(context, action_id):
        label = "בקשת תוספת" if context.locale == "he" else "Request more credits" if credits else "Request more tokens"
        return (f'<form method="post" action="/account/request-credit"><input type="hidden" name="csrf" value="{context.csrf}">'
                f'<input type="hidden" name="action_id" value="{html.escape(action_id, quote=True)}"><button>{label}</button></form>')

    @app.get("/account")
    def account(request: Request):
        cookie = request.cookies.get(SESSION_COOKIE, "")
        try:
            context = sessions.read(cookie)
        except BrowserFault as error:
            if error.code == "browser_sign_in_required":
                return sign_in_page()
            return page("Account temporarily unavailable", "Try opening My Account again shortly.", status=503)
        before = request.query_params.get("before")
        if (set(request.query_params) - {"before"} or len(request.query_params.getlist("before")) > 1
                or before is not None and (not re.fullmatch(r"[1-9][0-9]{0,18}", before) or int(before) > 9223372036854775807)):
            return page("Open My Account again", "This history page is unavailable.", status=400)
        try:
            if gateway is None:
                raise AccountFault()
            billing = gateway.billing(context.access_token)
            overview = billing["overview"]
            history = gateway.history(context.access_token, int(before) if before else None)
        except AccountFault as error:
            if error.code == "browser_sign_in_required":
                return sign_in_page()
            return error_page(context)
        he = context.locale == "he"
        def text(en, hebrew):
            return hebrew if he else en
        notices = {
            "invited": text("Your account is awaiting activation.", "החשבון ממתין להפעלה."),
            "suspended": text("Your account is paused. Your remaining balance is kept.", "החשבון הושהה. היתרה נשמרה."),
            "closing": text("Account closure is in progress.", "סגירת החשבון בתהליך."),
            "deleted": text("This account is closed.", "החשבון נסגר."),
        }
        assignment = billing["plan"]["assignment"]
        desktop_trial = billing.get('desktop_trial') and (not assignment or assignment['kind'] == 'trial')
        unified = desktop_trial and billing.get('trial_includes_cloud') is True
        content = ''
        if desktop_trial:
            from urllib.parse import urlencode
            contact = 'gilad@markman.co.il'  # Same support contact as the published account terms.
            query = urlencode({'subject': 'EditorLM — בקשת הארכה או תוספת מכסה',
                               'body': 'חשבון: ' + context.email + '\nהבקשה שלי: הארכת התקופה / תוספת קרדיטים / שתיהן\n'})
            content += '<p><a class="button secondary" href="mailto:' + contact + '?' + html.escape(query, quote=True) + '">' + text('Request an extension or more credits', 'בקשת הארכה או תוספת מכסה') + '</a></p>'
            if unified:
                from cloud_availability import work_choices
                content += '<p>' + text('One trial and one credit balance for desktop and cloud. Cloud computing also uses credits.',
                    'ניסיון אחד ויתרת קרדיטים אחת למחשב ולענן. גם מחשוב ענן צורך קרדיטים.') + '</p>'
                content += work_choices(gateway, context, configuration=cloud_configuration)
        if ocr_consent:
            content += '<p><a href="/account/ocr-consent">' + text('OCR processing approval', 'אישור עיבוד OCR') + '</a></p>'
        if transcription_consent:
            content += '<p><a href="/account/transcription-consent">' + text('Recording transcription approval', 'אישור תמלול הקלטות') + '</a></p>'
        if office_enabled and office_enabled(context.user_id):
            content += '<p><a href="/account/office">' + text('Microsoft Office connection', 'חיבור Microsoft Office') + '</a></p>'
        if credits and overview['status']=='active':
            from credit_usage_warnings import CreditUsageWarnings, monthly_notices, machine_balance_notice
            try:
                warnings = CreditUsageWarnings(gateway).read(context.access_token)
                content += monthly_notices(warnings, context.locale)
                if not desktop_trial or unified:
                    content += machine_balance_notice(warnings, context.locale)
            except AccountFault:
                content += '<p role="status">' + text('Credit usage warnings are temporarily unavailable.',
                    'התראות ניצול הקרדיטים אינן זמינות כרגע.') + '</p>'
        if billing.get('unmetered_access'):
            content += '<section class="account-plan"><h2>' + text('Free unlimited access', 'גישה חינמית בלתי מוגבלת') + '</h2><p>' + text('No payment, expiry or usage allowance limit. Agent subscriptions remain separate.', 'ללא תשלום, פקיעה או מגבלת מכסת שימוש. מנויי הסוכנים נפרדים.') + '</p></section>'
        elif billing["plan"]["administrator_access"]:
            content += '<section class="account-plan"><h2>' + text("Administrator account", "חשבון מנהל") + '</h2></section>'
        elif assignment:
            statuses = {"active": text("Active", "בתוקף"), "expired": text("Expired", "הסתיימה"),
                        "scheduled": text("Scheduled", "טרם התחילה"), "revoked": text("Ended", "בוטלה"),
                        "retrying": text("Payment retry in progress", "ניסיון גבייה בתהליך")}
            end = datetime.fromisoformat(assignment["ends_at"].replace("Z", "+00:00")).astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
            end_label = text("Paid through", "שולם עד") if assignment["status"] == "retrying" else text("Ends", "תאריך סיום")
            content += '<section class="account-plan"><h2>' + html.escape(assignment["name"]) + '</h2><p>' + statuses[assignment["status"]] + '</p><p>' + end_label + f': <bdi>{end}</bdi></p></section>'
            if assignment["status"] == "retrying":
                content += '<p>' + text("Your plan access and purchased credit balance are retained during payment retries. No new monthly credits are added until payment succeeds.",
                    "הגישה לפי התוכנית ויתרת הטעינות נשמרות בזמן ניסיונות הגבייה. מכסה חודשית חדשה תינתן רק לאחר שהתשלום יצליח.") + '</p>'
        elif billing["plan"]["legacy_fallback"]:
            content += '<p>' + text("Existing account access", "גישת חשבון קיימת") + '</p>'
        if overview["status"] == "active" and not billing["plan_active"]:
            content += '<p role="status">' + (text('Desktop access has expired. Local files are preserved. You can request an extension below.',
                'תוקף הגישה לשולחן העבודה פג. הקבצים המקומיים נשמרים. אפשר לבקש הארכה בהמשך העמוד.') if desktop_trial else text(
                "No active plan. Cloud workspace and file access require an active entitlement and an available credit balance. Contact support to request access; adding credits alone does not renew it.",
                "אין תוכנית בתוקף. גישה לסביבת הענן ולקבצים דורשת זכאות בתוקף ויתרת קרדיטים זמינה. אפשר לפנות לתמיכה לבקשת גישה; תוספת קרדיטים לבדה אינה מחדשת אותה.") if credits else text(
                "No active plan. New embedding, semantic searches that need a new query vector, and managed skill delivery are unavailable. Local files, editing, text search and cached results remain. Contact support to request an extension; adding tokens alone does not renew access.",
                "אין תוכנית בתוקף. הטמעה חדשה, חיפוש סמנטי שדורש וקטור שאילתה חדש ומסירת כישורים מנוהלים אינם זמינים. הקבצים, העריכה, חיפוש טקסט ותוצאות שבמטמון נשמרים. אפשר לפנות לתמיכה לבקשת הארכה; תוספת טוקנים לבדה אינה מחדשת גישה.")) + '</p>'
        elif overview["status"] == "active" and overview[amount_key("available")] == 0 and not billing.get('unmetered_access'):
            content += '<p role="status">' + (text('No credits remain for new embedding or OCR. Your desktop editor remains open while the trial period is active. You can request more credits below.',
                'אין יתרת קרדיטים להטמעה או ל־OCR חדשים. העורך נשאר פתוח כל עוד תקופת הניסיון פעילה. אפשר לבקש תוספת בהמשך העמוד.') if desktop_trial else text(
                "No credits are currently available. New cloud work and ordinary file access require available credits and an active entitlement. You can request more credits below.",
                "אין כרגע קרדיטים זמינים. עבודה חדשה בענן וגישה רגילה לקבצים דורשות קרדיטים זמינים וזכאות בתוקף. אפשר לבקש תוספת בהמשך העמוד.") if credits else text(
                "No embedding tokens remain. Your plan is still active; running out of tokens does not disable its managed skills. You can request more tokens below.",
                "טוקני ההטמעה נגמרו. התוכנית עדיין בתוקף; אפס יתרה אינו מבטל את הכישורים הכלולים בה. אפשר לבקש תוספת בהמשך העמוד.")) + '</p>'
        if overview["status"] in notices:
            content += f'<p role="status">{notices[overview["status"]]}</p>'
        if overview["provider_paused"] and overview["status"] == "active":
            content += '<p role="status">' + text("New embedding requests are temporarily paused.", "בקשות הטמעה חדשות הושהו זמנית.") + '</p>'
        content += '<dl class="balances">'
        for key, label in [("available", text("Available credits", "קרדיטים זמינים") if credits else text("Available tokens", "טוקנים זמינים")),
                           ("reserved", text("Reserved", "בשימוש בתהליך")), ("used", text("Used", "נוצלו"))]:
            content += f'<div><dt>{label}</dt><dd dir="ltr">{amount(overview[amount_key(key)])}</dd></div>'
        updated = datetime.fromisoformat(overview["as_of"].replace("Z", "+00:00")).astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
        content += '</dl><p class="small">' + text("Updated", "עודכן") + f' <bdi>{updated}</bdi></p>'
        if overview["status"] == "active":
            if plan_changes and not billing["plan"]["administrator_access"] and not desktop_trial:
                content += '<p><a class="button secondary" href="/account/change-plan">' + text("Change plan", "שינוי תוכנית") + '</a></p>'
            if not billing["plan"]["administrator_access"]:
                content += '<p><a href="/account/access-request">' + text("Request trial access or an extension", "בקשת גישה לניסיון או הארכה") + '</a></p>'
            if overview["credit_request_pending"]:
                content += '<p role="status">' + text("Your request for more credits is pending." if credits else "Your request for more tokens is pending.", "בקשת התוספת ממתינה לטיפול.") + '</p>'
            else:
                content += credit_form(context, str(uuid4()))
        content += '<h2>' + (text("Credit history", "היסטוריית קרדיטים") if credits else text("Token history", "היסטוריית טוקנים")) + '</h2><ul class="history">'
        for row in history:
            content += (f'<li><span>{html.escape(row["reason"])}</span><strong dir="ltr">{amount(row[amount_key("delta")], signed=True)}</strong>'
                        f'<time datetime="{html.escape(row["created_at"], quote=True)}">{html.escape(row["created_at"][:10])}</time></li>')
        content += '</ul>'
        if not history:
            content += '<p>' + text("No activity on this page.", "אין פעילות בעמוד זה.") + '</p>'
        if len(history) == 25:
            content += f'<a href="/account?before={history[-1]["id"]}">' + text("Older activity", "פעילות קודמת") + '</a>'
        content += '<p><a href="/account/usage">' + text("Embedding usage details", "פירוט שימוש בהטמעה") + '</a></p>'
        content += '<nav><a href="/account">' + text("Refresh", "רענון") + '</a>'
        if purchases and credits and not desktop_trial:
            content += '<a href="/account/purchases">' + text("Plans and credits", "מנויים וקרדיטים") + '</a>'
        if storage_status and credits and overview["status"] == "active" and (not desktop_trial or unified):
            content += '<a href="/cloud/status">' + text("Environment status", "מצב הסביבה") + '</a>'
            content += '<a href="/cloud/storage">' + text("Storage expansion status", "מצב הרחבת האחסון") + '</a>'
        if portal and credits and not desktop_trial:
            content += '<a href="/account/payments">' + text("Payments and subscriptions", "תשלומים ומנויים") + '</a>'
        if overview["admin_available"]:
            content += '<a href="/admin">' + text("Administration", "ניהול חשבונות") + '</a>'
        if overview["status"] in {"active", "closing", "deleted"}:
            content += '<a href="/account/close">' + text("Close account" if overview["status"] == "active" else "Closure status",
                        "סגירת חשבון" if overview["status"] == "active" else "מצב הסגירה") + '</a>'
        content += '</nav>'
        response = page(text("My Account", "החשבון שלי"), text("Your EditorLM balance and activity.", "היתרה והפעילות שלך ב־EditorLM."),
                        locale=context.locale, form=content, nav=account_shell(context, "/account", administrator=overview["admin_available"]))
        set_session_cookie(response, cookie)
        return response

    @app.get("/account/usage")
    def usage(request: Request):
        cookie = request.cookies.get(SESSION_COOKIE, "")
        try:
            context = sessions.read(cookie)
        except BrowserFault as error:
            return sign_in_page() if error.code == "browser_sign_in_required" else page(
                "Account temporarily unavailable", "Try opening My Account again shortly.", status=503)
        he = context.locale == "he"
        def text(en, hebrew):
            return hebrew if he else en
        before_at, before_id = request.query_params.get("before_at"), request.query_params.get("before_id")
        invalid_cursor = (set(request.query_params) - {"before_at", "before_id"}
                          or any(len(request.query_params.getlist(key)) > 1 for key in request.query_params)
                          or (before_at is None) != (before_id is None))
        if not invalid_cursor and before_at is not None:
            try:
                from account_gateway import timestamp
                timestamp(before_at)
                before_id = str(UUID(before_id))
            except (AccountFault, ValueError):
                invalid_cursor = True
        if invalid_cursor:
            return page(text("History page unavailable", "עמוד הפעילות אינו זמין"),
                        text("Open usage details again from My Account.", "פתח שוב את פירוט השימוש מתוך החשבון שלי."),
                        locale=context.locale, form='<a class="button" href="/account">' + text("My Account", "החשבון שלי") + '</a>', status=400,
                        nav=account_shell(context, None))
        try:
            if gateway is None:
                raise AccountFault()
            rows = gateway.usage_history(context.access_token, before_at, before_id)
        except AccountFault as error:
            if error.code == "browser_sign_in_required":
                return sign_in_page()
            return error_page(context)
        content = '<ul class="history usage-history">'
        for row in rows:
            title = text("Recovery — no charge", "שחזור — ללא חיוב") if row["is_recovery"] else text("Embedding", "הטמעה")
            charge = text("No charge", "ללא חיוב") if row["charged_tokens"] == 0 else text(
                f'{row["charged_tokens"]:,} tokens charged', f'נוכו {row["charged_tokens"]:,} טוקנים')
            if credits:
                charged = row["charged_credit_units"]
                charge = text("No charge", "ללא חיוב") if charged == 0 else text(
                    f'{amount(charged)} credits charged', f'נוכו {amount(charged)} קרדיטים')
            basis = text("Provider usage not reported", "הספק לא דיווח על היקף השימוש") if row["usage_basis"] == "unknown" else text(
                f'Provider-reported usage: {row["actual_tokens"]:,} tokens', f'שימוש לפי דיווח הספק: {row["actual_tokens"]:,} טוקנים')
            with localcontext() as decimal_context:
                decimal_context.prec = 60
                cost = format(row["provider_cost_microusd"] / Decimal(1000000), "f")
                if "." in cost:
                    cost = cost.rstrip("0").rstrip(".")
            completed = datetime.fromisoformat(row["completed_at"].replace("Z", "+00:00")).astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
            cost_label = text("Estimated provider cost", "עלות ספק משוערת") if row["cost_basis"] == "estimated" else text(
                "Provider cost from reported usage", "עלות ספק לפי השימוש המדווח")
            content += (f'<li><span>{title}</span><strong>{charge}</strong><span class="usage-basis">{basis}</span>'
                        f'<time datetime="{html.escape(row["completed_at"], quote=True)}"><bdi dir="ltr">{completed}</bdi></time>'
                        '<details><summary>' + text("Provider cost details", "פרטי עלות הספק") + '</summary>'
                        f'<p class="small">{cost_label}: <bdi>USD {cost}</bdi>. '
                        + text("This is not an extra customer charge.", "זה אינו חיוב נוסף למשתמש.") + '</p>'
                        f'<p class="small">{html.escape(row["model"])}<br>'
                        + text("Pricing version", "גרסת תמחור") + f': <bdi>{html.escape(row["pricing_version"])}</bdi><br>'
                        + text("Rate (micro-USD per million tokens)", "תעריף (מיקרו־דולר למיליון טוקנים)")
                        + f': <bdi>{row["input_microusd_per_million_tokens"]:,}</bdi></p></details></li>')
        content += '</ul>'
        if not rows:
            content += '<p>' + text("No completed embedding requests on this page.", "אין בקשות הטמעה שהושלמו בעמוד זה.") + '</p>'
        if len(rows) == 25:
            cursor = urlencode({"before_at": rows[-1]["completed_at"], "before_id": rows[-1]["request_id"]})
            content += f'<a href="/account/usage?{html.escape(cursor, quote=True)}">' + text("Older activity", "פעילות קודמת") + '</a>'
        content += '<nav><a href="/account">' + text("My Account", "החשבון שלי") + '</a></nav>'
        response = page(text("Embedding usage", "שימוש בהטמעה"), text(
            "Usage includes work covered by EditorLM at no charge to you.", "הפירוט כולל גם שימוש ש־EditorLM מממנת ללא חיוב שלך."),
            locale=context.locale, form=content, nav=account_shell(context, "/account/usage"))
        set_session_cookie(response, cookie)
        return response

    @app.post("/account/request-credit")
    async def request_credit(request: Request):
        fields = await form_fields(request, origin, {"csrf", "action_id"})
        try:
            fields["action_id"] = str(UUID(fields["action_id"]))
        except ValueError:
            raise BrowserFault("request_not_allowed") from None
        context = await run_in_threadpool(sessions.read, request.cookies.get(SESSION_COOKIE, ""))
        if not sessions.csrf_matches(context, fields["csrf"]):
            raise BrowserFault("request_not_allowed")
        try:
            if gateway is None:
                raise AccountFault()
            await run_in_threadpool(gateway.request_credit, context.access_token, fields["action_id"])
        except AccountFault:
            # The outcome may be uncertain: keep the same operation ID on retry.
            return error_page(context, fields["action_id"])
        return RedirectResponse("/account", 303)

    @app.post("/account/sign-out")
    async def sign_out(request: Request):
        fields = await form_fields(request, origin, {"csrf"})
        await run_in_threadpool(sessions.sign_out, request.cookies.get(SESSION_COOKIE, ""), fields["csrf"])
        response = sign_in_page()
        response.delete_cookie(SESSION_COOKIE, path="/", secure=True, httponly=True, samesite="lax")
        return response
