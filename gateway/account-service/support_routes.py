"""Issue-report form, desktop intake API and the administrator support list.

The public form and API need no account, trial or token balance. Report text is
untrusted data. The administrator list reuses the MFA-protected admin check.
"""
from __future__ import annotations

import html
import re
import secrets
import time

from fastapi import BackgroundTasks, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, RedirectResponse

from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from support_reports import OS_FAMILIES, REPORT_FIELDS, SupportFault, public_receipt

API_FIELDS = {"attemptId", "channel", "report"}
FORM_TEXT_FIELDS = {"title", "description", "failed_action", "error_code", "steps", "app_version", "agent_host",
                    "os_family", "os_version", "arch", "contact"}
FORM_FIELDS = {"attempt", "lang", "channel", "website"} | FORM_TEXT_FIELDS
FORM_TO_REPORT = {"title": "title", "description": "description", "failed_action": "failedAction", "error_code": "errorCode",
                  "steps": "steps", "app_version": "appVersion", "agent_host": "agentHost", "os_family": "osFamily",
                  "os_version": "osVersion", "arch": "arch"}
PREFILL = {"version": "app_version", "os": "os_family", "os_version": "os_version", "arch": "arch", "host": "agent_host",
           "code": "error_code", "action": "failed_action"}
FORM_CHANNELS = ("website", "vscode", "installer")


def escaped(value) -> str:
    return html.escape(str(value), quote=True)


def register_support_routes(app, support, origin: str, page, *, address=None, sessions=None, gateway=None):
    def locale_of(request, explicit=None):
        if explicit in {"he", "en"}:
            return explicit
        language = request.headers.get("accept-language", "").strip().lower()
        return "he" if language.startswith("he") or language.startswith("iw") else "en"

    def t(locale, en, he):
        return he if locale == "he" else en

    def source_of(request):
        try:
            return address(request) if address else (request.client.host if request.client else "")
        except Exception:
            return ""

    def form(locale, values, *, error=""):
        def field(name, en, he, *, limit, required=False, area=False, rows=4, kind="text", direction=None, hint=""):
            label = t(locale, en, he) + ("" if required else t(locale, " (optional)", " (רשות)"))
            attributes = f'id="{name}" name="{name}" maxlength="{limit}"' + (" required" if required else "")
            if direction:
                attributes += f' dir="{direction}"'
            value = values.get(name, "")
            content = f'<label for="{name}">{escaped(label)}</label>'
            if area:
                content += f'<textarea {attributes} rows="{rows}">{escaped(value)}</textarea>'
            else:
                content += f'<input {attributes} type="{kind}" autocomplete="off" value="{escaped(value)}">'
            if hint:
                content += f'<p class="small">{escaped(hint)}</p>'
            return content

        def select_os():
            labels = {"windows": "Windows", "macos": "macOS", "linux": "Linux", "unknown": t(locale, "Unknown", "לא ידוע")}
            current = values.get("os_family") or "unknown"
            options = "".join(f'<option value="{key}"{" selected" if key == current else ""}>{labels[key]}</option>' for key in OS_FAMILIES)
            return f'<label for="os_family">{t(locale, "Operating system", "מערכת הפעלה")}</label><select id="os_family" name="os_family" required>{options}</select>'

        unknown_hint = t(locale, "Write “unknown” if you do not know.", "אם אינך יודע, כתוב unknown.")
        content = ('<form method="post" action="/support/report">'
                   + f'<input type="hidden" name="attempt" value="{escaped(values["attempt"])}">'
                   + f'<input type="hidden" name="lang" value="{locale}">'
                   + f'<input type="hidden" name="channel" value="{escaped(values.get("channel", "website"))}">')
        if error:
            content += f'<p role="alert"><strong>{escaped(error)}</strong></p>'
        content += field("title", "Short title", "כותרת קצרה", limit=140, required=True)
        content += field("description", "What happened?", "מה קרה?", limit=4000, required=True, area=True, rows=6,
                         hint=t(locale, "Do not include document content, medical details, passwords or file paths.",
                                "אין לכלול תוכן מסמכים, פרטים רפואיים, סיסמאות או נתיבי קבצים."))
        content += field("failed_action", "What were you trying to do?", "מה ניסית לעשות?", limit=120)
        content += field("steps", "Steps to reproduce", "צעדים לשחזור", limit=2000, area=True, rows=3)
        content += '<fieldset><legend>' + t(locale, "Technical details", "פרטים טכניים") + '</legend>'
        content += field("app_version", "EditorLM version", "גרסת EditorLM", limit=40, required=True, direction="ltr", hint=unknown_hint)
        content += select_os()
        content += field("os_version", "Operating-system version", "גרסת מערכת ההפעלה", limit=80, required=True, direction="ltr", hint=unknown_hint)
        content += field("arch", "Processor architecture (x64 / arm64)", "ארכיטקטורת מעבד (x64 / arm64)", limit=20, required=True, direction="ltr", hint=unknown_hint)
        content += field("agent_host", "AI agent (codex / claude / copilot)", "סוכן (codex / claude / copilot)", limit=40, direction="ltr")
        content += field("error_code", "Error code", "קוד שגיאה", limit=80, direction="ltr")
        content += '</fieldset>'
        content += field("contact", "Email for follow-up", "דוא״ל לחזרה אליך", limit=254, kind="email", direction="ltr",
                         hint=t(locale, "Only if you want us to contact you. It is not added to the issue record.",
                                "רק אם תרצה שנחזור אליך. הכתובת אינה נכנסת לרשומת התקלה."))
        content += ('<div class="hp" aria-hidden="true"><label for="website">Website</label>'
                    '<input id="website" name="website" type="text" tabindex="-1" autocomplete="off" value=""></div>')
        content += ('<p class="small">' + t(locale,
                    "Privacy: we receive only the text and technical details in this form. The report is stored by EditorLM and forwarded to a private GitHub repository used by the EditorLM team. No files, logs or project content are sent.",
                    "פרטיות: נקבל רק את הטקסט והפרטים הטכניים שבטופס. הדיווח נשמר ב־EditorLM ומועבר למאגר GitHub פרטי של צוות EditorLM. לא נשלחים קבצים, יומנים או תוכן פרויקט.") + '</p>')
        content += '<button>' + t(locale, "Send report", "שליחת דיווח") + '</button></form>'
        return content

    def form_page(locale, values, *, error="", status=200):
        return page(t(locale, "Report a problem", "דיווח על תקלה"),
                    t(locale, "Tell us what went wrong. A report is not a fix, and we cannot promise a response time.",
                      "ספר לנו מה השתבש. דיווח אינו תיקון, ואין התחייבות לזמן טיפול."),
                    locale=locale, form=form(locale, values, error=error), status=status)

    @app.get("/support/report", include_in_schema=False)
    def report_form(request: Request):
        params = request.query_params
        locale = locale_of(request, params.get("lang"))
        channel = params.get("channel", "website")
        values = {"attempt": secrets.token_hex(32), "channel": channel if channel in FORM_CHANNELS else "website"}
        for key, name in PREFILL.items():
            value = params.get(key, "")
            limit = REPORT_FIELDS[FORM_TO_REPORT[name]][0]
            if value and len(value) <= limit and re.fullmatch(r"[0-9A-Za-z .()_+:/-]+", value):
                values[name] = value.lower() if name == "os_family" else value
        if values.get("os_family") not in OS_FAMILIES:
            values["os_family"] = "unknown"
        for name in ("app_version", "os_version", "arch"):
            values.setdefault(name, "")
        return form_page(locale, values)

    @app.post("/support/report", include_in_schema=False)
    async def submit_form(request: Request, background: BackgroundTasks):
        try:
            fields = await form_fields(request, origin, {"attempt", "lang", "channel", "title", "description"},
                                       optional=FORM_FIELDS - {"attempt", "lang", "channel", "title", "description"})
        except BrowserFault:
            return page("Request not allowed", "Open the report form again and resubmit.", status=403)
        locale = fields["lang"] if fields["lang"] in {"he", "en"} else "en"
        values = {**fields, "channel": fields["channel"] if fields["channel"] in FORM_CHANNELS else "website"}
        if fields.get("website"):
            return form_page(locale, values, error=t(locale, "The report could not be sent.", "הדיווח לא נשלח."), status=400)
        if support is None:
            return form_page(locale, values, status=503, error=t(locale,
                             "Reporting is unavailable right now. Your report was not sent; copy your text and try again later.",
                             "שירות הדיווח אינו זמין כרגע. הדיווח לא נשלח; העתק את הטקסט ונסה שוב מאוחר יותר."))
        raw = {FORM_TO_REPORT[name]: fields[name] for name in FORM_TO_REPORT if fields.get(name)}
        try:
            result = await run_in_threadpool(support.submit, fields["attempt"], raw, channel=values["channel"],
                                             source=source_of(request), contact=fields.get("contact"))
        except SupportFault as fault:
            messages = {
                "support_rate_limited": ("Too many reports were sent. Your report was not sent; try again later.", "נשלחו יותר מדי דיווחים. הדיווח לא נשלח; נסה שוב מאוחר יותר."),
                "support_contact_invalid": ("Check the email address or leave it empty.", "בדוק את כתובת הדוא״ל או השאר אותה ריקה."),
                "support_report_conflict": ("This form was already used for a different report. Open the form again.", "טופס זה כבר שימש לדיווח אחר. פתח את הטופס מחדש."),
            }
            en, he = messages.get(fault.code, ("Check the required fields. Technical fields accept letters, digits, dots and hyphens, or “unknown”.",
                                               "בדוק את שדות החובה. שדות טכניים מקבלים אותיות, ספרות, נקודות ומקפים, או unknown."))
            return form_page(locale, values, error=t(locale, en, he), status=429 if fault.code == "support_rate_limited" else 400)
        except Exception:
            return form_page(locale, values, status=503, error=t(locale,
                             "Reporting is unavailable right now. Your report was not sent; copy your text and try again later.",
                             "שירות הדיווח אינו זמין כרגע. הדיווח לא נשלח; העתק את הטקסט ונסה שוב מאוחר יותר."))
        if result.created and support.delivery_configured:
            background.add_task(safe_dispatch, result.record["id"])
        number = result.record["number"]
        return page(t(locale, "Report received", "הדיווח התקבל"),
                    t(locale, f"Your support number is {number}. Keep it if you contact us about this problem.",
                      f"מספר הדיווח שלך הוא {number}. שמור אותו אם תפנה אלינו בנושא זה."),
                    locale=locale, form='<p><a href="https://editorlm.com/">' + t(locale, "Back to EditorLM", "חזרה ל־EditorLM") + '</a></p>')

    def safe_dispatch(record_id):
        try:
            support.dispatch(record_id)
            support.dispatch_pending(2)
        except Exception:
            pass  # Never log report content; the administrator list shows undelivered reports.

    @app.post("/api/support/reports")
    async def submit_api(request: Request, background: BackgroundTasks):
        if request.headers.get("content-type", "").split(";", 1)[0] != "application/json":
            return JSONResponse({"error": "support_report_invalid"}, 400)
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"error": "support_report_invalid"}, 400)
        if not isinstance(body, dict) or set(body) != API_FIELDS or body.get("channel") not in {"agent", "vscode", "installer"}:
            return JSONResponse({"error": "support_report_invalid"}, 400)
        if support is None:
            return JSONResponse({"error": "support_unavailable"}, 503)
        try:
            result = await run_in_threadpool(support.submit, body["attemptId"], body["report"], channel=body["channel"],
                                             source=source_of(request))
        except SupportFault as fault:
            status = {"support_rate_limited": 429, "support_report_conflict": 409}.get(fault.code, 400)
            return JSONResponse({"error": fault.code}, status, headers={"Retry-After": "3600"} if status == 429 else None)
        if result.created and support.delivery_configured:
            background.add_task(safe_dispatch, result.record["id"])
        return JSONResponse(public_receipt(result.record), 201 if result.created else 200)

    if sessions is None or gateway is None:
        return

    def identity(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ""))
        return context, gateway.admin_context(context.access_token)

    state_labels = {"received": ("Received, not yet sent to GitHub", "התקבל, טרם הועבר ל־GitHub"),
                    "dispatching": ("Sending to GitHub", "בהעברה ל־GitHub"),
                    "delivered": ("Issue created", "נוצר Issue"),
                    "delivery_uncertain": ("Uncertain — check GitHub", "לא ודאי — יש לבדוק ב־GitHub"),
                    "failed": ("Not delivered", "לא הועבר")}

    @app.get("/admin/support")
    async def admin_support(request: Request):
        context, needs_mfa = await run_in_threadpool(identity, request)
        if needs_mfa:
            return RedirectResponse("/admin/mfa", 303)
        locale = context.locale

        def tt(en, he):
            return t(locale, en, he)

        body = '<nav class="admin-nav"><a href="/admin">' + tt("Account administration", "ניהול חשבונות") + '</a>'
        body += '<a href="/admin/users">' + tt("Users", "משתמשים") + '</a></nav>'
        if support is None:
            return page(tt("Problem reports", "דיווחי תקלות"), tt("Reporting is not configured.", "שירות הדיווח אינו מוגדר."),
                        locale=locale, form=body, wide=True)
        try:
            reports = await run_in_threadpool(support.list, 100)
        except Exception:
            return page(tt("Problem reports", "דיווחי תקלות"), tt("Reports are unavailable right now.", "הדיווחים אינם זמינים כרגע."),
                        locale=locale, form=body, wide=True, status=503)
        if not support.delivery_configured:
            body += '<p role="status">' + tt("GitHub delivery is not configured. Reports are kept here for 90 days.",
                                             "העברה ל־GitHub אינה מוגדרת. הדיווחים נשמרים כאן 90 יום.") + '</p>'
        if not reports:
            body += '<p role="status">' + tt("No reports.", "אין דיווחים.") + '</p>'
        else:
            body += '<div class="table-wrap"><table class="users"><thead><tr>'
            heads = [("Number", "מספר"), ("Received", "התקבל"), ("Title", "כותרת"), ("Channel", "ערוץ"), ("Version", "גרסה"),
                     ("System", "מערכת"), ("Contact", "קשר"), ("Status", "מצב"), ("Action", "פעולה")]
            body += "".join(f'<th scope="col">{tt(en, he)}</th>' for en, he in heads) + '</tr></thead><tbody>'
            for record in reports:
                report = record["report"]
                issue = record.get("issue") or {}
                status = tt(*state_labels.get(record["state"], (record["state"], record["state"])))
                if issue.get("number"):
                    status += f' <span dir="ltr">#{escaped(issue["number"])}</span>'
                if record.get("deliveryError"):
                    status += f' <span class="small" dir="ltr">{escaped(record["deliveryError"])}</span>'
                actions = ""
                if support.delivery_configured:
                    options = []
                    if record["state"] in {"received", "failed"}:
                        options.append(("retry", tt("Send to GitHub", "העברה ל־GitHub")))
                    if record["state"] in {"delivery_uncertain", "dispatching"}:
                        options.append(("retry", tt("Search GitHub again", "חיפוש חוזר ב־GitHub")))
                    if record["state"] == "delivery_uncertain":
                        options.append(("confirm_absent", tt("I checked: no issue exists", "בדקתי: אין Issue")))
                    for action, label in options:
                        actions += ('<form method="post" action="/admin/support/action">'
                                    + f'<input type="hidden" name="csrf" value="{escaped(context.csrf)}">'
                                    + f'<input type="hidden" name="report" value="{escaped(record["id"])}">'
                                    + f'<input type="hidden" name="action" value="{action}">'
                                    + f'<button class="secondary">{escaped(label)}</button></form>')
                received = time.strftime("%Y-%m-%d %H:%M", time.gmtime(record["created"]))
                body += ('<tr><td dir="ltr">' + escaped(record["number"]) + '</td><td dir="ltr">' + received + '</td>'
                         + '<td><details><summary><bdi>' + escaped(report["title"]) + '</bdi></summary>'
                         + '<p><bdi>' + escaped(report["description"]) + '</bdi></p>'
                         + ('<p class="small">' + tt("Steps", "צעדים") + ': <bdi>' + escaped(report["steps"]) + '</bdi></p>' if report["steps"] else "")
                         + ('<p class="small" dir="ltr">' + escaped(report["failedAction"] + " " + report["errorCode"]) + '</p>' if report["failedAction"] or report["errorCode"] else "")
                         + ('<p class="small" dir="ltr">' + escaped(report["errorMessage"]) + '</p>' if report["errorMessage"] else "")
                         + '</details></td><td>' + escaped(report["channel"]) + '</td><td dir="ltr">' + escaped(report["appVersion"]) + '</td>'
                         + '<td dir="ltr">' + escaped(f'{report["osFamily"]} {report["osVersion"]} {report["arch"]} · {report["agentHost"]}') + '</td>'
                         + '<td dir="ltr">' + escaped(record.get("contact") or "—") + '</td><td>' + status + '</td><td>' + actions + '</td></tr>')
            body += '</tbody></table></div>'
        body += '<p class="small">' + tt("Report text is untrusted user data. Times are UTC. Reports are deleted 90 days after receipt.",
                                         "תוכן הדיווח הוא מידע לא מהימן מהמשתמש. הזמנים לפי UTC. דיווחים נמחקים 90 יום לאחר קבלתם.") + '</p>'
        return page(tt("Problem reports", "דיווחי תקלות"), tt("Reports sent from EditorLM and the website form.", "דיווחים שנשלחו מ־EditorLM ומהטופס באתר."),
                    locale=locale, form=body, wide=True)

    @app.post("/admin/support/action")
    async def admin_support_action(request: Request):
        fields = await form_fields(request, origin, {"csrf", "report", "action"})
        context, needs_mfa = await run_in_threadpool(identity, request)
        if needs_mfa:
            return RedirectResponse("/admin/mfa", 303)
        if not sessions.csrf_matches(context, fields["csrf"]) or not re.fullmatch(r"[a-f0-9]{64}", fields["report"]) \
                or fields["action"] not in {"retry", "confirm_absent"} or support is None:
            raise BrowserFault("request_not_allowed")
        try:
            if fields["action"] == "retry":
                await run_in_threadpool(support.dispatch, fields["report"])
            else:
                await run_in_threadpool(support.confirm_absent, fields["report"])
        except SupportFault:
            raise BrowserFault("request_not_allowed") from None
        return RedirectResponse("/admin/support", 303)
