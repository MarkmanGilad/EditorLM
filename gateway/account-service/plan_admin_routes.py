"""Plan management inside the existing administrator website and MFA boundary."""
from __future__ import annotations

import json
import re
from trial_identity import new_group_code
from datetime import datetime, timezone
from urllib.parse import parse_qs, urlencode
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault, PLAN_ACTIONS, identifier, timestamp
from admin_routes import escaped, hidden
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault


DATE_FIELDS = {"expires_at", "ends_at", "new_end"}


def picker_timestamp(value):
    """Read a browser date-time picker value as UTC; full ISO timestamps remain valid."""
    if re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2})?", value):
        return value + (":00Z" if len(value) == 16 else "Z")
    return value


def register_plan_admin_routes(app, sessions, gateway, origin, page, *, launch_legal=None):
    def text(context, en, he):
        return he if context.locale == "he" else en

    def launch_versions():
        if not isinstance(launch_legal, dict):
            raise AccountFault("trial_launch_not_ready")
        versions = {}
        for kind in ("terms", "privacy"):
            document = launch_legal.get(kind)
            if (not isinstance(document, dict) or not isinstance(document.get("version"), str)
                    or not 1 <= len(document["version"].strip()) <= 120 or not document.get("url")):
                raise AccountFault("trial_launch_not_ready")
            versions[kind + "_version"] = document["version"]
        return versions

    def check_launch(action, payload):
        if action == "enable_trials" and payload != launch_versions():
            raise AccountFault("trial_terms_required")

    def utc_display(value):
        return datetime.fromisoformat(timestamp(value).replace("Z", "+00:00")).astimezone(timezone.utc).isoformat().replace("+00:00", "Z")

    def picker_value(value):
        return utc_display(value)[:16]

    def details(context, values):
        labels = {"name": ("Name", "שם"), "tokens": ("Tokens", "טוקנים"), "duration_count": ("Duration", "משך"),
                  "duration_unit": ("Period", "יחידת זמן"), "public": ("Public", "פומבי"), "is_public": ("Public", "פומבי"),
                  "active": ("Active", "פעיל"), "enabled": ("Enabled", "פעיל"), "revoked": ("Revoked", "בוטל"),
                  "plan_id": ("Plan ID", "מזהה תוכנית"), "track_id": ("Track ID", "מזהה מסלול"),
                  "account_id": ("Account ID", "מזהה חשבון"), "id": ("Identifier", "מזהה"),
                  "capability_ids": ("Professional packages", "חבילות מקצועיות"), "capability_id": ("Professional package", "חבילה מקצועית"),
                  "ends_at": ("Ends at", "מסתיים ב־"), "new_end": ("New end", "סיום חדש"), "expected_end": ("Current end", "סיום נוכחי"),
                  "expires_at": ("Expires at", "תוקף עד"), "allocation_id": ("Allocation ID", "מזהה מענק"),
                  "kind": ("Type", "סוג"), "revision": ("Version", "גרסה"), "expected_revision": ("Current version", "גרסה נוכחית"),
                  "before": ("Before", "לפני"), "after": ("After", "אחרי"),
                  "assignment_id": ("Assignment ID", "מזהה הקצאה"), "grant_id": ("Gift ID", "מזהה מתנה")}
        labels.update(terms_version=("Terms version", "גרסת התנאים"), privacy_version=("Privacy version", "גרסת הפרטיות"),
                      web_trial_mode=("Website trials enabled", "ניסיון באתר פעיל"))
        labels.update(email=("Email", "דואר"), max_redemptions=("Maximum redemptions", "מכסת מימושים"),
                      invitation_id=("Invitation ID", "מזהה הזמנה"), group_id=("Group ID", "מזהה קבוצה"), offer_id=("Offer ID", "מזהה הזמנה או קבוצה"), request_id=("Request ID", "מזהה בקשה"))
        content = '<dl>'
        for key, value in values.items():
            if key not in labels:
                continue
            if isinstance(value, dict):
                shown = details(context, value)
            else:
                if type(value) is bool:
                    value = text(context, "Yes", "כן") if value else text(context, "No", "לא")
                elif isinstance(value, list):
                    value = ', '.join(str(item) for item in value) or text(context, "None", "ללא")
                elif value is None:
                    value = text(context, "None", "ללא")
                elif key in {"ends_at", "new_end", "expected_end", "expires_at"}:
                    value = utc_display(value)
                elif value in {"trial", "personal", "company", "month", "day", "invitation", "group"}:
                    value = text(context, str(value), {"trial": "ניסיון", "personal": "אישי", "company": "חברה", "month": "חודשים קלנדריים", "day": "ימים", "invitation": "הזמנה אישית", "group": "קוד קבוצה"}[value])
                shown = escaped(value)
            content += '<dt>' + text(context, *labels[key]) + '</dt><dd dir="auto">' + shown + '</dd>'
        return content + '</dl>'

    def identity(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ""))
        if gateway is None:
            raise AccountFault()
        return context, gateway.admin_context(context.access_token)

    def field(context, key, en, he, value="", choices=None, kind="text"):
        label = text(context, en, he)
        if choices is not None:
            control = '<select name="' + key + '">'
            for option, title in choices:
                selected = ' selected' if str(value) == str(option) else ''
                control += '<option value="' + escaped(option) + '"' + selected + '>' + escaped(title) + '</option>'
            control += '</select>'
        else:
            control = '<input name="' + key + '" type="' + kind + '" value="' + escaped(value) + '" maxlength="300" required>'
        return '<label>' + escaped(label) + control + '</label>'

    def form(context, action, title, content):
        return ('<details><summary>' + escaped(title) + '</summary><form method="post" action="/admin/plans/preview">'
                + hidden("csrf", context.csrf) + hidden("action", action) + hidden("action_id", str(uuid4())) + content
                + field(context, "reason", "Reason", "סיבה") + '<button>' + text(context, "Review change", "הצגת השינוי")
                + '</button></form></details>')

    def flags(context, row):
        choices = [("true", text(context, "Yes", "כן")), ("false", text(context, "No", "לא"))]
        return (field(context, "public", "Public", "פומבי", str(row.get("is_public", True)).lower(), choices)
                + field(context, "active", "Active", "פעיל", str(row.get("active", True)).lower(), choices))

    def catalog_view(context, data, edit_track=None, edit_plan=None):
        body = '<p><a href="/admin">' + text(context, "Account administration", "ניהול חשבונות") + '</a></p>'
        body += '<p><a href="/admin/users">' + text(context, "All users, balances and usage", "כל המשתמשים, יתרות ושימוש") + '</a></p>'
        body += '<p><a href="/admin/offers">' + text(context, "Invitations and group codes", "הזמנות וקודי קבוצה") + '</a></p>'
        body += '<p><a href="/admin/requests">' + text(context, "Trial access requests", "בקשות גישה לניסיון") + '</a></p>'
        body += '<h2>' + text(context, "Tracks", "מסלולים") + '</h2><ul>'
        for row in data["tracks"]:
            body += '<li><a href="/admin/plans?' + urlencode({"track": row["id"]}) + '">' + escaped(row["name"]) + '</a></li>'
        body += '</ul>'
        track = next((row for row in data["tracks"] if row["id"] == edit_track), {})
        if edit_track and not track:
            raise AccountFault("plan_unavailable")
        body += form(context, "track", text(context, "Edit track" if track else "Create track", "עריכת מסלול" if track else "יצירת מסלול"),
                     hidden("id", track.get("id", str(uuid4()))) + hidden("expected_revision", track.get("revision", 0))
                     + field(context, "name", "Name", "שם", track.get("name", "")) + flags(context, track))
        body += '<h2>' + text(context, "Trial plans", "תוכניות ניסיון") + '</h2><ul>'
        for row in data["plans"]:
            label = row["name"] + (' — ' + text(context, "default", "ברירת מחדל") if row["id"] == data.get("default_trial_plan_id") else '')
            body += '<li><a href="/admin/plans?' + urlencode({"plan": row["id"]}) + '">' + escaped(label) + '</a> — '
            body += escaped(f'{row["tokens"]:,}') + ' ' + text(context, "tokens", "טוקנים") + '</li>'
        body += '</ul>'
        plan = next((row for row in data["plans"] if row["id"] == edit_plan), {})
        if edit_plan and not plan:
            raise AccountFault("plan_unavailable")
        if data["tracks"]:
            contents = hidden("id", plan.get("id", str(uuid4()))) + hidden("expected_revision", plan.get("revision", 0)) + hidden("kind", plan.get("kind", "trial"))
            contents += field(context, "track_id", "Track", "מסלול", plan.get("track_id", ""), [(r["id"], r["name"]) for r in data["tracks"] if r["active"]])
            contents += field(context, "name", "Name", "שם", plan.get("name", ""))
            contents += field(context, "tokens", "Tokens", "טוקנים", plan.get("tokens", 2000000), kind="number")
            contents += field(context, "duration_count", "Duration", "משך", plan.get("duration_count", 1), kind="number")
            contents += field(context, "duration_unit", "Period", "יחידת זמן", plan.get("duration_unit", "month"),
                              [("month", text(context, "Calendar months", "חודשים קלנדריים")), ("day", text(context, "Days", "ימים"))])
            contents += '<fieldset><legend>' + text(context, "Professional packages", "חבילות מקצועיות") + '</legend>' + hidden("capability_ids", "")
            for capability in data["capability_ids"]:
                checked = ' checked' if capability in plan.get("capability_ids", []) else ''
                contents += '<label><input type="checkbox" name="capability_ids" value="' + escaped(capability) + '"' + checked + '>' + escaped(capability) + '</label>'
            contents += '</fieldset>'
            contents += flags(context, plan)
            body += form(context, "plan", text(context, "Edit plan" if plan else "Create trial plan", "עריכת תוכנית" if plan else "יצירת תוכנית ניסיון"), contents)
        if data["plans"]:
            choices = [(r["id"], r["name"]) for r in data["plans"] if r["active"] and r["is_public"] and r["kind"] == "trial"]
            if choices:
                body += form(context, "default", text(context, "Default trial", "ניסיון ברירת מחדל"),
                             field(context, "plan_id", "Plan", "תוכנית", data.get("default_trial_plan_id") or "", choices))
        body += form(context, "fallback", text(context, "Temporary access exception", "חריג גישה זמני"),
                     field(context, "enabled", "Enabled", "פעיל", str(data["legacy_fallback_enabled"]).lower(),
                           [("false", text(context, "Disabled", "כבוי")), ("true", text(context, "Enabled", "פעיל"))]))
        if launch_legal:
            versions = launch_versions()
            content = '<p>' + text(context,
                "Enable website sign-in and trial activation only after launch checks. Existing accounts must have a valid plan before disabling the temporary access exception. This replaces the old signup grant and cannot restore the old sign-in mode. No payment is enabled.",
                "יש להפעיל כניסה וניסיון באתר רק לאחר בדיקות המוכנות. לפני כיבוי חריג הגישה הזמני יש להקצות תוכנית תקפה לחשבונות הקיימים. הפעולה מחליפה את מענק ההרשמה הישן ואינה מאפשרת חזרה למסלול הכניסה הישן. גבייה אינה מופעלת.") + '</p>'
            content += details(context, versions)
            for key, value in versions.items():
                content += hidden(key, value)
            body += form(context, "enable_trials", text(context, "Enable website trials", "הפעלת ניסיון באתר"), content)
        target = data.get("account")
        if target:
            body += '<h2>' + text(context, "Account plan", "תוכנית החשבון") + '</h2><p dir="ltr">' + escaped(target["id"]) + '</p>'
            credit = target["credit"]
            body += '<p>' + text(context, "Available tokens: ", "טוקנים זמינים: ") + escaped(f'{credit["available_tokens"]:,}') + '</p>'
            body += '<p>' + text(context, "Reserved tokens: ", "טוקנים שמורים לבקשות בתהליך: ") + escaped(f'{credit["reserved_tokens"]:,}') + '</p>'
            if credit["allocations"]:
                body += '<table><thead><tr><th>' + text(context, "Grant", "מענק") + '</th><th>' + text(context, "Available", "זמין") + '</th><th>' + text(context, "Expires at (UTC)", "תוקף עד (UTC)") + '</th></tr></thead><tbody>'
                for lot in credit["allocations"]:
                    body += '<tr><td>' + text(context, "Trial" if lot["kind"] == "trial" else "Manual gift", "ניסיון" if lot["kind"] == "trial" else "מתנה ידנית") + '</td><td>'
                    body += escaped(f'{lot["available_tokens"]:,}') + '</td><td><bdi>' + escaped(utc_display(lot["expires_at"])) + '</bdi></td></tr>'
                body += '</tbody></table>'
            assigned = target.get("assignment")
            if assigned:
                body += '<p>' + escaped(assigned["name"]) + ' — <bdi>' + escaped(utc_display(assigned["ends_at"])) + '</bdi></p>'
            if target["status"] not in {"closing", "deleted"}:
                body += form(context, "tokens", text(context, "Token gift with expiry", "מתנת טוקנים עם תוקף"),
                             hidden("account_id", target["id"]) + field(context, "tokens", "Tokens", "טוקנים", kind="number")
                             + field(context, "expires_at", "Expires at (UTC)", "תוקף עד (שעון UTC)", kind="datetime-local"))
                for row in data["plans"]:
                    if row["active"] and row["kind"] == "trial":
                        body += form(context, "assign", text(context, "Assign: ", "הקצאת תוכנית: ") + row["name"],
                                     hidden("account_id", target["id"]) + hidden("plan_id", row["id"]) + hidden("expected_revision", row["revision"]))
                if assigned and assigned["kind"] == "trial" and not assigned["revoked"]:
                    body += form(context, "extend", text(context, "Extend trial without additional tokens", "הארכת ניסיון ללא תוספת טוקנים"),
                                 hidden("assignment_id", assigned["id"]) + hidden("expected_end", assigned["ends_at"])
                                 + field(context, "new_end", "New end (UTC)", "סיום חדש (שעון UTC)", picker_value(assigned["ends_at"]), kind="datetime-local"))
                if data["capability_ids"]:
                    body += form(context, "gift", text(context, "Professional package gift", "מתנת חבילה מקצועית"),
                                 hidden("account_id", target["id"]) + field(context, "capability_id", "Package", "חבילה", "", [(c, c) for c in data["capability_ids"]])
                                 + field(context, "ends_at", "Expires at (UTC)", "תוקף עד (שעון UTC)", kind="datetime-local"))
                for gift in target.get("gifts", []):
                    if not gift["revoked"]:
                        body += form(context, "revoke_gift", text(context, "Revoke gift: ", "ביטול מתנה: ") + gift["capability_id"], hidden("grant_id", gift["id"]))
        body += '<h2>' + text(context, "Recent changes", "שינויים אחרונים") + '</h2>'
        for entry in data["history"]:
            body += '<details><summary>' + escaped(entry["created_at"]) + ' — ' + escaped(entry["reason"]) + '</summary>'
            body += '<p>' + text(context, "Administrator: ", "מנהל: ") + escaped(entry["actor_id"]) + '</p>'
            body += details(context, entry["result"]) + '</details>'
        return page(text(context, "Plans and trials", "תוכניות וניסיון"),
                    text(context, "Changes to plan terms apply to new assignments. Existing assignments retain their terms.",
                         "שינוי תנאי תוכנית חל על הקצאות חדשות. הקצאות קיימות שומרות על תנאיהן."), locale=context.locale, form=body)

    @app.get("/admin/plans")
    async def plans(request: Request):
        context, needs_mfa = await run_in_threadpool(identity, request)
        if needs_mfa:
            return RedirectResponse("/admin/mfa", 303)
        params = request.query_params
        if set(params) - {"account", "track", "plan"} or any(len(params.getlist(key)) != 1 for key in params):
            raise BrowserFault("request_not_allowed")
        for key in params:
            identifier(params[key])
        data = await run_in_threadpool(gateway.admin_plans, context.access_token, params.get("account"))
        return catalog_view(context, data, params.get("track"), params.get("plan"))

    def confirm_view(context, action, payload, action_id, reason, message="", status=200, review=""):
        content = '<p role="status">' + escaped(message) + '</p>' if message else ''
        labels = {"track": ("Track", "מסלול"), "plan": ("Plan", "תוכנית"), "assign": ("Plan assignment", "הקצאת תוכנית"),
                  "extend": ("Trial extension", "הארכת ניסיון"), "default": ("Default trial", "ניסיון ברירת מחדל"),
                  "fallback": ("Temporary access exception", "חריג גישה זמני"), "gift": ("Professional gift", "מתנה מקצועית"),
                  "revoke_gift": ("Revoke gift", "ביטול מתנה"), "tokens": ("Token gift with expiry", "מתנת טוקנים עם תוקף")}
        labels.update(enable_trials=("Enable website trials", "הפעלת ניסיון באתר"))
        labels.update(invitation=("Personal invitation", "הזמנה אישית"), group=("Group code", "קוד קבוצה"),
                      revoke_offer=("Revoke future redemptions", "ביטול מימושים עתידיים"), close_request=("Close request without granting access", "סגירת בקשה ללא מתן גישה"))
        content += '<h2>' + text(context, *labels[action]) + '</h2>' + review + details(context, payload)
        content += '<p>' + text(context, "Reason: ", "סיבה: ") + escaped(reason) + '</p>'
        content += '<form method="post" action="/admin/plans/apply">' + hidden("csrf", context.csrf) + hidden("action", action)
        content += hidden("payload", json.dumps(payload, ensure_ascii=False)) + hidden("action_id", action_id) + hidden("reason", reason) + hidden("confirmed", "yes")
        content += '<button>' + text(context, "Confirm this change", "אישור השינוי") + '</button></form><a href="/admin/plans">' + text(context, "Cancel", "ביטול") + '</a>'
        return page(text(context, "Review change", "בדיקת השינוי"),
                    text(context, "Check the account, terms and expiry before confirming.", "בדוק את החשבון, התנאים והתוקף לפני האישור."), locale=context.locale, form=content, status=status)

    @app.post("/admin/plans/preview")
    async def preview(request: Request):
        try:
            peek = parse_qs((await request.body()).decode("ascii"), strict_parsing=True, keep_blank_values=True, max_num_fields=120)
            action = peek["action"][0]
            expected = (PLAN_ACTIONS[action][1] - ({"code"} if action == "group" else set())) | {"csrf", "action", "action_id", "reason"}
        except (ValueError, UnicodeError, KeyError, IndexError):
            raise BrowserFault("request_not_allowed") from None
        fields = await form_fields(request, origin, expected, repeated="capability_ids" if action == "plan" else None)
        context, needs_mfa = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields["csrf"]):
            raise BrowserFault("request_not_allowed")
        if needs_mfa:
            return RedirectResponse("/admin/mfa", 303)
        payload = {key: fields[key] for key in PLAN_ACTIONS[action][1] if key != "code"}
        if action == "group":
            payload["code"] = new_group_code()
        for key in payload:
            if key in {"public", "active", "enabled"}:
                if payload[key] not in {"true", "false"}:
                    raise BrowserFault("request_not_allowed")
                payload[key] = payload[key] == "true"
            elif key in {"tokens", "duration_count", "expected_revision", "max_redemptions"}:
                if not re.fullmatch(r"[0-9]{1,13}", payload[key]):
                    raise AccountFault("invalid_plan")
                payload[key] = int(payload[key])
            elif key in DATE_FIELDS:
                payload[key] = picker_timestamp(payload[key])
                try:
                    timestamp(payload[key])
                except AccountFault:
                    raise BrowserFault("request_not_allowed") from None
            elif key == "capability_ids":
                payload[key] = [value.strip() for value in payload[key].split(",") if value.strip()]
        identifier(fields["action_id"])
        if not 1 <= len(fields["reason"].strip()) <= 300:
            raise AccountFault("invalid_admin_action")
        check_launch(action, payload)
        review = ''
        if action == "enable_trials":
            review = '<p>' + text(context, "This permanently replaces the old signup mode. Confirm only after checking CAPTCHA, email and existing-account access.", "פעולה זו מחליפה לצמיתות את מסלול ההרשמה הישן. יש לאשר רק לאחר בדיקת הגנת האדם, הדואר וגישת החשבונות הקיימים.") + '</p>'
        if action == "assign":
            data = await run_in_threadpool(gateway.admin_plans, context.access_token, payload["account_id"])
            selected = next((row for row in data["plans"] if row["id"] == payload["plan_id"]), None)
            if not data.get("account") or not selected or selected["revision"] != payload["expected_revision"]:
                return page(text(context, "Plan changed", "התוכנית השתנתה"),
                    text(context, "Refresh the account and select the plan again.", "רענן את החשבון ובחר שוב את התוכנית."),
                    locale=context.locale, form='<a href="/admin/plans">' + text(context, "Return to plans", "חזרה לתוכניות") + '</a>', status=409)
            review = details(context, {"before": data["account"].get("assignment"), "after": selected})
            review += '<p>' + text(context, "This assignment grants access for the duration shown, starting when it is applied. It does not grant tokens; token gifts require a separate action.",
                "ההקצאה מעניקה גישה למשך המוצג, החל מביצועה. היא אינה מעניקה טוקנים; מתנת טוקנים דורשת פעולה נפרדת.") + '</p>'
        return confirm_view(context, action, payload, fields["action_id"], fields["reason"], review=review)

    @app.post("/admin/plans/apply")
    async def apply(request: Request):
        fields = await form_fields(request, origin, {"csrf", "action", "payload", "action_id", "reason", "confirmed"})
        context, needs_mfa = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields["csrf"]) or fields["confirmed"] != "yes":
            raise BrowserFault("request_not_allowed")
        if needs_mfa:
            return RedirectResponse("/admin/mfa", 303)
        try:
            payload = json.loads(fields["payload"])
            if fields["action"] not in PLAN_ACTIONS or not isinstance(payload, dict):
                raise ValueError()
        except ValueError:
            raise BrowserFault("request_not_allowed") from None
        try:
            check_launch(fields["action"], payload)
            await run_in_threadpool(gateway.admin_plan_action, context.access_token, fields["action"], payload, fields["action_id"], fields["reason"])
        except AccountFault as error:
            if fields["action"] == "group" and error.code == "trial_group_code_collision":
                payload["code"] = new_group_code()
                return confirm_view(context, "group", payload, str(uuid4()), fields["reason"],
                    text(context, "A new group code was generated. Review and confirm the group again.",
                         "נוצר קוד קבוצה חדש. בדוק ואשר שוב את הקבוצה."), 409)
            if error.code in {"admin_required", "admin_mfa_required", "browser_sign_in_required"}:
                raise
            if error.code in {"trial_request_already_handled", "trial_request_unavailable"}:
                return page(text(context, "Request changed", "הבקשה השתנתה"),
                    text(context, "The request is no longer pending. Refresh the request list.", "הבקשה כבר אינה ממתינה. רענן את רשימת הבקשות."),
                    locale=context.locale, form='<a href="/admin/requests">' + text(context, "Requests", "בקשות") + '</a>', status=409)
            if error.code in {"plan_revision_conflict", "action_conflict"}:
                return page(text(context, "Refresh the plan", "יש לרענן את התוכנית"),
                            text(context, "The plan or operation changed. Reload and review a new change.", "התוכנית או הפעולה השתנו. טען מחדש ובדוק את השינוי לפני אישור."),
                            locale=context.locale, form='<a href="/admin/plans">' + text(context, "Reload", "טעינה מחדש") + '</a>', status=409)
            if error.code in {"default_trial_plan_required", "invalid_plan", "invalid_plan_capabilities", "plan_unavailable", "track_unavailable",
                              "plan_assignment_exists", "paid_plan_not_enabled", "invalid_admin_action", "account_inactive", "invalid_free_allocation",
                              "invalid_trial_invitation", "trial_invitation_exists", "invalid_trial_group", "invalid_trial_offer",
                              "trial_launch_not_ready", "trial_terms_required", "trial_legacy_fallback_forbidden"}:
                messages = {
                    "trial_launch_not_ready": ("Website trials are not ready. Check server configuration, the public default plan, signup and grants, and the temporary access exception.", "הניסיון באתר עדיין אינו מוכן. בדוק הגדרות שרת, תוכנית ברירת מחדל פומבית, הרשמה ומענקים וחריג גישה זמני."),
                    "trial_terms_required": ("Published legal versions changed. Reload and review the operation again.", "גרסאות המסמכים שפורסמו השתנו. טען מחדש ובדוק את הפעולה שוב."),
                    "trial_legacy_fallback_forbidden": ("Website trials are already enabled; the temporary access exception cannot be restored.", "הניסיון באתר כבר הופעל; אי אפשר להחזיר את חריג הגישה הזמני."),
                    "default_trial_plan_required": ("Choose another active public default trial before disabling this plan or track.", "בחר ניסיון פומבי ופעיל אחר כברירת מחדל לפני השבתת התוכנית או המסלול."),
                    "plan_assignment_exists": ("This account already has a current plan. Extend it or wait until it ends.", "לחשבון כבר יש תוכנית בתוקף. אפשר להאריך אותה או להמתין לסיומה."),
                    "paid_plan_not_enabled": ("Only free trial plans can be assigned at present.", "בשלב זה אפשר להקצות רק תוכניות ניסיון חינמיות."),
                    "trial_invitation_exists": ("This address already has an active invitation. Review or revoke it before creating another.", "לכתובת כבר יש הזמנה פעילה. יש לבדוק או לבטל אותה לפני יצירת הזמנה אחרת."),
                }
                message = messages.get(error.code, ("Check the plan, account, dates and selected packages before trying again.", "בדוק את התוכנית, החשבון, התאריכים והחבילות שנבחרו לפני ניסיון נוסף."))
                return page(text(context, "Change not applied", "השינוי לא בוצע"), text(context, *message), locale=context.locale,
                            form='<a href="/admin/plans">' + text(context, "Return to plans", "חזרה לתוכניות") + '</a>', status=400)
            if error.code in {"account_service_unavailable", "account_response_invalid"} and fields["action"] not in {"group", "invitation"}:
                try:
                    receipt = await run_in_threadpool(gateway.admin_plan_operation, context.access_token, fields["action_id"])
                    if receipt["state"] == "committed":
                        return RedirectResponse("/admin/plans", 303)
                except AccountFault as receipt_error:
                    if receipt_error.code in {"admin_required", "admin_mfa_required", "browser_sign_in_required"}:
                        raise
            return confirm_view(context, fields["action"], payload, fields["action_id"], fields["reason"],
                                text(context, "The change was not confirmed. Check current account status; retry only this same operation.",
                                     "השינוי לא אושר. בדוק את מצב החשבון; ניסיון חוזר ייעשה רק באותה פעולה."), 503)
        query = '?' + urlencode({"account": payload["account_id"]}) if payload.get("account_id") else ''
        if fields["action"] in {"group", "invitation"}:
            # Keep the original random code on an uncertain-result retry. It is
            # never persisted in business tables or an operation receipt.
            group = fields["action"] == "group"
            link = origin + "/sign-in?" + urlencode({"locale": context.locale, **({"group": payload["code"]} if group else {})})
            content = details(context, {key: value for key, value in payload.items() if key != "code"})
            if group:
                content += '<p>' + text(context, "Copy this code now; it cannot be retrieved from the database. If it is lost, revoke this group and create a new one.", "העתק את הקוד כעת; אי אפשר לשחזר אותו מהמסד. אם אבד, בטל את הקבוצה וצור חדשה.") + '</p><p><code dir="ltr">' + escaped(payload["code"]) + '</code></p>'
            else:
                content += '<p>' + text(context, "Only the invited verified email can receive this offer. No email was sent.", "רק הכתובת שהוזמנה ואומתה יכולה לקבל את ההצעה. לא נשלח דואר.") + '</p>'
            content += '<p><a rel="noreferrer" href="' + escaped(link) + '"><bdi>' + escaped(link) + '</bdi></a></p><p><a href="/admin/offers">' + text(context, "Manage offers", "ניהול הזמנות וקבוצות") + '</a></p>'
            return page(text(context, "Offer created", "ההזמנה נוצרה"), text(context, "Copy and share the registration link.", "העתק והפץ את קישור ההרשמה."), locale=context.locale, form=content)
        if fields["action"] == "revoke_offer":
            return RedirectResponse("/admin/offers", 303)
        if fields["action"] == "close_request":
            return RedirectResponse("/admin/requests", 303)
        return RedirectResponse("/admin/plans" + query, 303)
