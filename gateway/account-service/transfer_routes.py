"""Project transfers: extension proxy, account inbox/outbox page and administrator settings.

The account service keeps no transfer record and never sees project content.
Every call is forwarded to the cloud controller with the caller's own token;
the controller verifies identity, ownership, quotas and storage access, and the
archive moves only between personal machines and the private container.
"""
from __future__ import annotations

import json
import re
from urllib.parse import urlsplit

import httpx
from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, RedirectResponse

from account_gateway import AccountFault
from admin_routes import escaped, hidden
from browser_routes import SESSION_COOKIE, bearer, form_fields, set_session_cookie
from browser_sessions import BrowserFault
from site_layout import account_shell, admin_shell, card, empty_state, pill, stat_tiles, text

EXTENSION_ACTIONS = frozenset({"create", "upload-link", "complete", "inbox", "outbox", "download", "accept", "cancel", "limits"})
MIB, GIB = 1024 ** 2, 1024 ** 3
OPEN = {"awaiting_upload", "ready"}
STATUS_LABELS = {"awaiting_upload": ("Uploading", "בהעלאה", "info"), "ready": ("Ready to receive", "מוכן לקבלה", "ok"),
                 "accepted": ("Received", "התקבל", "off"), "expired": ("Expired", "פג תוקף", "warn"), "cancelled": ("Cancelled", "בוטל", "off")}
# form field -> (controller key, multiplier, English label, Hebrew label)
SETTING_FIELDS = (("expiry_days", "expiryDays", 1, "Transfer expiry (days)", "תפוגת משלוח (ימים)"),
                  ("max_mib", "maxBytes", MIB, "Maximum package size (MiB)", "גודל חבילה מרבי (MiB)"),
                  ("max_open", "maxOpenPerSender", 1, "Open transfers per sender", "משלוחים פתוחים לשולח"),
                  ("max_total_gib", "maxTotalBytesPerAccount", GIB, "Total volume per account (GiB)", "נפח כולל לחשבון (GiB)"))
FORM_FIELDS = frozenset(item[0] for item in SETTING_FIELDS) | {"reason"}


def controller_call(controller_origin, action, token, body, *, transport=None):
    """One bounded POST to the controller with the caller's bearer. Returns (status, dict)."""
    try:
        with httpx.Client(transport=transport, trust_env=False, follow_redirects=False,
                          timeout=httpx.Timeout(35, connect=5)) as client:
            with client.stream("POST", controller_origin + "/api/editorlm/transfers/" + action, content=json.dumps(body).encode(),
                               headers={"Authorization": "Bearer " + token, "Content-Type": "application/json", "Cache-Control": "no-store"}) as response:
                data = bytearray()
                for chunk in response.iter_bytes():
                    data.extend(chunk)
                    if len(data) > 512 * 1024:
                        raise AccountFault("account_response_invalid")
                try:
                    value = json.loads(data) if response.headers.get("content-type", "").startswith("application/json") else None
                except ValueError:
                    value = None
                # A controller that reports the feature as not activated has answered definitively.
                definitive = isinstance(value, dict) and value.get("error") == "transfers_unavailable"
                if response.status_code in (408, 429) or response.status_code >= 500 and not definitive:
                    raise AccountFault("account_service_unavailable")
                if not isinstance(value, dict) or response.status_code != 200 and not isinstance(value.get("error"), str):
                    raise AccountFault("account_response_invalid")
                return response.status_code, value
    except httpx.HTTPError:
        raise AccountFault("account_service_unavailable") from None


def size_text(value):
    if type(value) is not int or value < 0:
        return "—"
    if value >= GIB:
        return f"{value / GIB:.1f} GiB".replace(".0 ", " ")
    if value >= MIB:
        return f"{value / MIB:.0f} MiB"
    return f"{value:,} B"


def when(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z", value):
        return "—"
    return '<time datetime="' + escaped(value) + '" dir="ltr">' + escaped(value[:16].replace("T", " ")) + ' UTC</time>'


def register_transfer_routes(app, sessions, gateway, origin, page, *, store=None, controller_origin="https://cloud.editorlm.com", transport=None):
    parts = urlsplit(controller_origin)
    if parts.scheme != "https" or not parts.hostname or parts.username or parts.path or parts.query or parts.fragment:
        raise ValueError("transfer_controller_invalid")

    def call(action, token, body):
        return controller_call(controller_origin, action, token, body, transport=transport)

    # --- extension proxy ---------------------------------------------------

    @app.post("/api/transfers/{action}")
    async def proxy(action: str, request: Request):
        # Extension host only, never browser JavaScript: Bearer without an Origin.
        if request.headers.get("origin") is not None:
            return JSONResponse({"error": "request_not_allowed"}, 403)
        if action not in EXTENSION_ACTIONS:
            return JSONResponse({"error": "request_invalid"}, 400)
        try:
            token = bearer(request)
        except BrowserFault:
            return JSONResponse({"error": "browser_auth_required"}, 401)
        raw = await request.body()
        if not 1 <= len(raw) <= 4096 or request.headers.get("content-type", "").split(";", 1)[0] != "application/json":
            return JSONResponse({"error": "request_invalid"}, 400)
        try:
            body = json.loads(raw)
        except ValueError:
            body = None
        if not isinstance(body, dict):
            return JSONResponse({"error": "request_invalid"}, 400)
        try:
            status, value = await run_in_threadpool(call, action, token, body)
        except AccountFault as error:
            code = error.code if error.code == "transfer_recipient_check_unavailable" else "account_service_unavailable"
            return JSONResponse({"error": code}, 503)
        return JSONResponse(value, status, headers={"Cache-Control": "no-store, private"})

    # --- account inbox and outbox -------------------------------------------

    def sign_in_page():
        return page("Sign in to EditorLM", "Sign in, then open project transfers again.", status=401,
                    form='<a class="button" href="/sign-in">Sign in</a>')

    def problem_page(context, code, *, nav_target="/account/transfers", back="/account/transfers"):
        if code == "transfers_unavailable":
            title, message, status = text(context, "Project transfers are not enabled yet", "העברת פרויקטים עדיין אינה פעילה"), text(
                context, "This feature is being activated. Try again later.", "התכונה נמצאת בהפעלה. נסה שוב מאוחר יותר."), 503
        elif code in {"transfer_forbidden", "transfer_not_found"}:
            title, message, status = text(context, "Transfer not available", "המשלוח אינו זמין"), text(
                context, "This transfer does not belong to your account or no longer exists.", "המשלוח אינו שייך לחשבון שלך או שאינו קיים עוד."), 404
        elif code in {"authentication_required", "cloud_access_unavailable", "request_not_allowed"}:
            title, message, status = text(context, "Cloud access required", "נדרשת גישה לענן"), text(
                context, "Project transfers are available to active accounts with cloud access. Sign in again if your session expired.",
                "העברת פרויקטים זמינה לחשבונות פעילים עם גישה לענן. היכנס שוב אם הסשן פג."), 403
        else:
            title, message, status = text(context, "Transfers temporarily unavailable", "המשלוחים אינם זמינים כרגע"), text(
                context, "Refresh to check the latest status.", "רענן כדי לבדוק את המצב העדכני."), 503
        return page(title, message, locale=context.locale, status=status, nav=account_shell(context, None) if nav_target.startswith("/account") else admin_shell(context, None),
                    form='<a class="button" href="' + back + '">' + text(context, "Back", "חזרה") + '</a>')

    def status_pill(context, status):
        en, he, tone = STATUS_LABELS.get(status, (status, status, "off"))
        return pill(text(context, en, he), tone)

    def cancel_form(context, transfer_id):
        return ('<form method="post" action="/account/transfers/cancel">' + hidden("csrf", context.csrf) + hidden("id", transfer_id)
                + '<button class="secondary small">' + text(context, "Cancel", "ביטול") + '</button></form>')

    def rows_table(context, rows, *, counterpart, counterpart_label):
        heads = [("Project", "פרויקט"), counterpart_label, ("Size", "גודל"), ("Created (UTC)", "נוצר (UTC)"), ("Expires (UTC)", "תוקף עד (UTC)"), ("Status", "מצב"), ("", "")]
        content = '<div class="table-wrap"><table><thead><tr>' + ''.join(f'<th scope="col">{text(context, en, he)}</th>' for en, he in heads) + '</tr></thead><tbody>'
        for row in rows:
            action = cancel_form(context, row["id"]) if row.get("status") in OPEN and re.fullmatch(r"[a-f0-9]{32}", str(row.get("id", ""))) else ""
            content += ('<tr><td><bdi>' + escaped(row.get("projectName", "")) + '</bdi></td><td><bdi>' + escaped(row.get(counterpart, "")) + '</bdi></td>'
                        + '<td class="num" dir="ltr">' + escaped(size_text(row.get("bytes"))) + '</td><td>' + when(row.get("createdAt")) + '</td><td>' + when(row.get("expiresAt")) + '</td>'
                        + '<td>' + status_pill(context, row.get("status")) + '</td><td class="num">' + action + '</td></tr>')
        return content + '</tbody></table></div>'

    def transfers_view(context, inbox, outbox):
        intro = ('<div class="banner notice" role="status"><p>' + text(context,
                 "Receiving happens inside your cloud environment: open EditorLM there and choose \"Receive projects sent to me\". "
                 "This page only shows pending and past transfers and lets you cancel one before it is received.",
                 "הקבלה מתבצעת בתוך סביבת הענן שלך: פתח שם את EditorLM ובחר \"קבלת פרויקטים שנשלחו אליי\". "
                 "העמוד הזה מציג משלוחים ממתינים וקודמים ומאפשר לבטל משלוח לפני שהתקבל.") + '</p></div>')
        received = rows_table(context, inbox, counterpart="senderEmail", counterpart_label=("From", "מאת")) if inbox else empty_state(
            text(context, "No transfers are waiting for you.", "אין משלוחים שממתינים לך."))
        sent = rows_table(context, outbox, counterpart="recipientEmail", counterpart_label=("To", "אל")) if outbox else empty_state(
            text(context, "You have not sent any projects yet.", "עדיין לא שלחת פרויקטים."))
        body = intro + card(received, title=text(context, "Waiting for you", "ממתינים לך"),
                            intro=text(context, "Projects other users sent to this account, until they expire.", "פרויקטים שמשתמשים אחרים שלחו לחשבון זה, עד לתפוגתם."))
        body += card(sent, title=text(context, "Sent by you", "נשלחו על ידך"),
                     intro=text(context, "A sent project can be cancelled until the recipient receives it. After that the recipient owns an independent copy.",
                                "אפשר לבטל משלוח עד שהנמען מקבל אותו. אחרי הקבלה הנמען מחזיק עותק עצמאי."))
        return page(text(context, "Project transfers", "העברות פרויקטים"),
                    text(context, "Projects sent to you and projects you sent to other EditorLM users.", "פרויקטים שנשלחו אליך ופרויקטים ששלחת למשתמשי EditorLM אחרים."),
                    locale=context.locale, form=body, wide=True, nav=account_shell(context, "/account/transfers"))

    @app.get("/account/transfers")
    def transfers(request: Request):
        cookie = request.cookies.get(SESSION_COOKIE, "")
        try:
            context = sessions.read(cookie)
        except BrowserFault as error:
            if error.code == "browser_sign_in_required":
                return sign_in_page()
            return page("Account temporarily unavailable", "Try opening My Account again shortly.", status=503)
        try:
            status, inbox = call("inbox", context.access_token, {})
            if status == 200:
                status, outbox = call("outbox", context.access_token, {})
        except AccountFault:
            return problem_page(context, "account_service_unavailable")
        if status != 200:
            return problem_page(context, inbox.get("error") if "transfers" not in inbox else outbox.get("error"))
        if not isinstance(inbox.get("transfers"), list) or not isinstance(outbox.get("transfers"), list) \
                or any(not isinstance(row, dict) for row in inbox["transfers"] + outbox["transfers"]):
            return problem_page(context, "account_response_invalid")
        response = transfers_view(context, inbox["transfers"], outbox["transfers"])
        set_session_cookie(response, cookie)
        return response

    @app.post("/account/transfers/cancel")
    async def cancel(request: Request):
        fields = await form_fields(request, origin, {"csrf", "id"})
        if not re.fullmatch(r"[a-f0-9]{32}", fields["id"]):
            raise BrowserFault("request_not_allowed")
        context = await run_in_threadpool(sessions.read, request.cookies.get(SESSION_COOKIE, ""))
        if not sessions.csrf_matches(context, fields["csrf"]):
            raise BrowserFault("request_not_allowed")
        try:
            status, value = await run_in_threadpool(call, "cancel", context.access_token, {"id": fields["id"]})
        except AccountFault:
            return problem_page(context, "account_service_unavailable")
        if status in (200, 409):
            # Already received, expired or cancelled: the refreshed list shows the current state.
            return RedirectResponse("/account/transfers", 303)
        return problem_page(context, value.get("error"))

    # --- administrator settings ----------------------------------------------

    def identity(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ""))
        if gateway is None:
            raise AccountFault()
        return context, gateway.admin_context(context.access_token)

    def admin_settings(token, body):
        status, data = call("settings", token, body)
        if status == 403 and data.get("error") in {"admin_required", "admin_mfa_required"}:
            raise AccountFault(data["error"])
        return status, data

    def field(context, key, en, he, value, low, high):
        return ('<label>' + escaped(text(context, en, he)) + '<input name="' + key + '" type="number" inputmode="numeric" min="' + str(low) + '" max="' + str(high)
                + '" value="' + escaped(value) + '" required></label>')

    def shown_values(settings):
        return {key: settings.get(name, 0) // factor for key, name, factor, _, _ in SETTING_FIELDS}

    def describe(context, settings):
        content = '<dl class="kv">'
        values = shown_values(settings)
        for key, _, _, en, he in SETTING_FIELDS:
            content += '<dt>' + escaped(text(context, en, he)) + '</dt><dd dir="ltr">' + escaped(values[key]) + '</dd>'
        return content + '</dl>'

    def ranges_text(context, ranges):
        shown = []
        for key, name, factor, en, he in SETTING_FIELDS:
            low, high = ranges.get(name, [0, 0])
            shown.append(text(context, en, he) + ': ' + str(low // factor) + '–' + str(high // factor))
        return '; '.join(shown)

    def history_card(context, entries):
        if not entries:
            body = empty_state(text(context, "No recorded changes yet.", "עדיין אין שינויים מתועדים."))
        else:
            body = '<ol class="timeline">'
            for entry in reversed(entries):
                body += ('<li>' + when(entry.get("time")) + '<div class="timeline-title">' + escaped(entry.get("reason", "")) + '</div>'
                         + '<p class="small">' + text(context, "Administrator: ", "מנהל: ") + '<span class="mono" dir="ltr">' + escaped(entry.get("adminUserId", "")) + '</span></p>'
                         + '<details><summary>' + text(context, "Details", "פרטים") + '</summary><div class="grid-2">'
                         + card(describe(context, entry.get("previous", {})), title=text(context, "Before", "לפני"))
                         + card(describe(context, entry.get("next", {})), title=text(context, "After", "אחרי")) + '</div></details></li>')
            body += '</ol>'
        return card(body, title=text(context, "Recent changes", "שינויים אחרונים"))

    def settings_view(context, data):
        settings, counters, ranges = data["settings"], data["counters"], data["ranges"]
        tiles = stat_tiles([(text(context, "Open transfers", "משלוחים פתוחים"), escaped(counters.get("openTransfers", 0)), "primary"),
                            (text(context, "Stored in the container", "נפח תפוס במכולה"), escaped(size_text(counters.get("bytesInContainer")))),
                            (text(context, "Expired in the last 30 days", "פגו ב־30 הימים האחרונים"), escaped(counters.get("expiredLast30Days", 0)))])
        values = shown_values(settings)
        form = '<form method="post" action="/admin/transfers/preview">' + hidden("csrf", context.csrf) + '<div class="fields">'
        for key, name, factor, en, he in SETTING_FIELDS:
            low, high = ranges.get(name, [0, 0])
            form += field(context, key, en, he, values[key], low // factor, high // factor)
        form += ('<label class="span">' + text(context, "Reason", "סיבה") + '<input name="reason" type="text" maxlength="300" required></label></div>'
                 '<button>' + text(context, "Review change", "הצגת השינוי") + '</button></form>')
        body = card(tiles, title=text(context, "Current activity", "פעילות נוכחית"))
        body += card(form, title=text(context, "Limits for new transfers", "מגבלות למשלוחים חדשים"),
                     intro=text(context, "Changes apply to new transfers only. Existing transfers keep the expiry and size ceiling set when they were created. Allowed ranges: ",
                                "השינויים חלים על משלוחים חדשים בלבד. משלוחים קיימים שומרים על התפוגה ועל תקרת הגודל שנקבעו ביצירתם. טווחים מותרים: ") + escaped(ranges_text(context, ranges)))
        body += history_card(context, data.get("history", []))
        return page(text(context, "Project transfers", "העברות פרויקטים"),
                    text(context, "Expiry, size and quota settings for project transfers between users.", "הגדרות תפוגה, גודל ומכסות להעברת פרויקטים בין משתמשים."),
                    locale=context.locale, form=body, wide=True, nav=admin_shell(context, "/admin/transfers"), eyebrow=text(context, "Administration", "ניהול"))

    def rejected_view(context, message, status=400):
        return page(text(context, "Change not applied", "השינוי לא בוצע"), message, locale=context.locale, status=status,
                    form='<a class="button" href="/admin/transfers">' + text(context, "Return to transfers", "חזרה להעברות") + '</a>', nav=admin_shell(context, None))

    def parsed(fields):
        values = {}
        for key, name, factor, _, _ in SETTING_FIELDS:
            if not re.fullmatch(r"[0-9]{1,7}", fields[key]):
                raise AccountFault("transfer_settings_invalid")
            values[name] = int(fields[key]) * factor
        reason = fields["reason"].strip()
        if not 1 <= len(reason) <= 300 or re.search(r"[\x00-\x1f\x7f]", reason):
            raise AccountFault("invalid_admin_action")
        return values, reason

    def out_of_range(values, ranges):
        return any(not low <= values[name] <= high for name, (low, high) in ((name, ranges.get(name, [0, 0])) for name in values))

    @app.get("/admin/transfers")
    async def admin_transfers(request: Request):
        context, needs_mfa = await run_in_threadpool(identity, request)
        if needs_mfa:
            return RedirectResponse("/admin/mfa", 303)
        try:
            status, data = await run_in_threadpool(admin_settings, context.access_token, {})
        except AccountFault as error:
            if error.code in {"admin_required", "admin_mfa_required", "browser_sign_in_required"}:
                raise
            return problem_page(context, "account_service_unavailable", nav_target="/admin", back="/admin")
        if status != 200 or not all(isinstance(data.get(key), dict) for key in ("settings", "counters", "ranges")):
            return problem_page(context, data.get("error"), nav_target="/admin", back="/admin")
        return settings_view(context, data)

    @app.post("/admin/transfers/preview")
    async def preview(request: Request):
        fields = await form_fields(request, origin, FORM_FIELDS | {"csrf"})
        context, needs_mfa = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields["csrf"]):
            raise BrowserFault("request_not_allowed")
        if needs_mfa:
            return RedirectResponse("/admin/mfa", 303)
        try:
            values, reason = parsed(fields)
            status, data = await run_in_threadpool(admin_settings, context.access_token, {})
        except AccountFault as error:
            if error.code in {"admin_required", "admin_mfa_required", "browser_sign_in_required"}:
                raise
            if error.code in {"transfer_settings_invalid", "invalid_admin_action"}:
                return rejected_view(context, text(context, "Enter whole numbers for every limit and a reason of up to 300 characters.", "יש להזין מספרים שלמים לכל מגבלה וסיבה של עד 300 תווים."))
            return problem_page(context, "account_service_unavailable", nav_target="/admin", back="/admin/transfers")
        if status != 200 or not isinstance(data.get("settings"), dict) or not isinstance(data.get("ranges"), dict):
            return problem_page(context, data.get("error"), nav_target="/admin", back="/admin/transfers")
        if out_of_range(values, data["ranges"]):
            return rejected_view(context, text(context, "A value is outside the allowed range. ", "ערך מחוץ לטווח המותר. ") + ranges_text(context, data["ranges"]))
        content = ('<h2>' + text(context, "Transfer limits", "מגבלות משלוחים") + '</h2><div class="grid-2">'
                   + card(describe(context, data["settings"]), title=text(context, "Before", "לפני")) + card(describe(context, values), title=text(context, "After", "אחרי")) + '</div>'
                   + '<p>' + text(context, "Reason: ", "סיבה: ") + '<strong>' + escaped(reason) + '</strong></p>'
                   + '<p>' + text(context, "The change applies to new transfers only and is recorded with your identity and time.", "השינוי חל על משלוחים חדשים בלבד ונרשם עם זהותך ומועד השינוי.") + '</p>'
                   + '<div class="confirm-actions"><form method="post" action="/admin/transfers/apply">' + hidden("csrf", context.csrf))
        for key in sorted(FORM_FIELDS):
            content += hidden(key, fields[key] if key != "reason" else reason)
        content += (hidden("confirmed", "yes") + '<button>' + text(context, "Confirm this change", "אישור השינוי") + '</button></form>'
                    '<a class="button secondary" href="/admin/transfers">' + text(context, "Cancel", "ביטול") + '</a></div>')
        return page(text(context, "Review change", "בדיקת השינוי"), text(context, "Check the new limits before confirming.", "בדוק את המגבלות החדשות לפני האישור."),
                    locale=context.locale, form=content, nav=admin_shell(context, None), eyebrow=text(context, "Project transfers", "העברות פרויקטים"))

    @app.post("/admin/transfers/apply")
    async def apply(request: Request):
        fields = await form_fields(request, origin, FORM_FIELDS | {"csrf", "confirmed"})
        context, needs_mfa = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields["csrf"]) or fields["confirmed"] != "yes":
            raise BrowserFault("request_not_allowed")
        if needs_mfa:
            return RedirectResponse("/admin/mfa", 303)
        try:
            values, reason = parsed(fields)
            status, data = await run_in_threadpool(admin_settings, context.access_token, {**values, "reason": reason})
        except AccountFault as error:
            if error.code in {"admin_required", "admin_mfa_required", "browser_sign_in_required"}:
                raise
            if error.code in {"transfer_settings_invalid", "invalid_admin_action"}:
                return rejected_view(context, text(context, "Enter whole numbers for every limit and a reason of up to 300 characters.", "יש להזין מספרים שלמים לכל מגבלה וסיבה של עד 300 תווים."))
            return problem_page(context, "account_service_unavailable", nav_target="/admin", back="/admin/transfers")
        if status == 400 and data.get("error") == "transfer_settings_invalid":
            return rejected_view(context, text(context, "A value is outside the allowed range or the reason is missing. ", "ערך מחוץ לטווח המותר או שחסרה סיבה. ")
                                 + ranges_text(context, data.get("ranges", {})))
        if status != 200 or not isinstance(data.get("settings"), dict):
            return problem_page(context, data.get("error"), nav_target="/admin", back="/admin/transfers")
        content = ('<div class="banner notice" role="status"><p>' + text(context, "The new limits apply to transfers created from now on.", "המגבלות החדשות חלות על משלוחים שייווצרו מעתה.") + '</p></div>'
                   + card(describe(context, data["settings"]), title=text(context, "Current limits", "המגבלות הנוכחיות"))
                   + '<p><a class="button" href="/admin/transfers">' + text(context, "Return to transfers", "חזרה להעברות") + '</a></p>')
        return page(text(context, "Settings applied", "ההגדרות עודכנו"), text(context, "The change was recorded with your identity and time.", "השינוי נרשם עם זהותך ומועד השינוי."),
                    locale=context.locale, form=content, nav=admin_shell(context, "/admin/transfers"), eyebrow=text(context, "Project transfers", "העברות פרויקטים"))
