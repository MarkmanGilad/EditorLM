"""Invitation/group administration under the existing account and MFA boundary."""
from datetime import datetime, timezone
from urllib.parse import urlencode
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault, identifier, timestamp
from admin_routes import escaped, hidden
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserFault


def register_offer_admin_routes(app, sessions, gateway, page):
    @app.get("/admin/offers")
    async def offers(request: Request):
        context = await run_in_threadpool(sessions.read, request.cookies.get(SESSION_COOKIE, ""))
        if gateway is None:
            raise AccountFault()
        if await run_in_threadpool(gateway.admin_context, context.access_token):
            return RedirectResponse("/admin/mfa", 303)
        params = request.query_params
        if (set(params) - {"before_at", "before_id"} or any(len(params.getlist(k)) != 1 for k in params)
                or ("before_at" in params) != ("before_id" in params)):
            raise BrowserFault("request_not_allowed")
        if "before_at" in params:
            try:
                timestamp(params["before_at"])
                identifier(params["before_id"])
            except AccountFault:
                raise BrowserFault("request_not_allowed") from None
        rows = await run_in_threadpool(gateway.admin_trial_offers, context.access_token, params.get("before_at"), params.get("before_id"))
        catalog = await run_in_threadpool(gateway.admin_plans, context.access_token)
        he = context.locale == "he"
        def t(en, hebrew):
            return hebrew if he else en
        def field(name, label, kind="text", value=""):
            return '<label>' + label + '<input required name="' + name + '" type="' + kind + '" maxlength="254" value="' + escaped(value) + '"></label>'
        def form(action, title, contents):
            return '<details><summary>' + title + '</summary><form method="post" action="/admin/plans/preview">' + hidden("csrf", context.csrf) + hidden("action", action) + hidden("action_id", str(uuid4())) + contents + field("reason", t("Reason", "סיבה")) + '<button>' + t("Review change", "הצגת השינוי") + '</button></form></details>'
        body = '<p><a href="/admin/plans">' + t("Plans and trials", "תוכניות וניסיון") + '</a></p>'
        active_tracks = {row["id"] for row in catalog["tracks"] if row["active"]}
        plans = [row for row in catalog["plans"] if row["active"] and row["kind"] == "trial" and row["track_id"] in active_tracks]
        if plans:
            choices = '<label>' + t("Trial plan", "תוכנית ניסיון") + '<select name="plan_id">' + ''.join(
                '<option value="' + row["id"] + '">' + escaped(row["name"]) + '</option>' for row in plans) + '</select></label>'
            expiry = field("expires_at", t("Expires at (UTC, ISO date and time)", "תוקף עד (תאריך ושעה ב־UTC)"))
            body += form("invitation", t("Create personal invitation", "יצירת הזמנה אישית"), field("email", t("Verified email address", "כתובת הדואר שתאומת"), "email") + choices + expiry)
            body += form("group", t("Create group code", "יצירת קוד קבוצה"), field("name", t("Group name", "שם הקבוצה")) + choices + expiry + field("max_redemptions", t("Maximum redemptions (1–100,000)", "מכסת מימושים (1–100,000)"), "number"))
            body += '<p>' + t("Recipients see and accept the current plan terms when registering. Existing accounts are not reassigned by opening a link. Creation does not send email; copy and share the resulting link yourself.", "הנרשמים רואים ומאשרים את תנאי התוכנית העדכניים. פתיחת קישור אינה מעבירה חשבון קיים לתוכנית אחרת. יצירה אינה שולחת דואר; יש להעתיק ולהפיץ את הקישור בעצמך.") + '</p>'
        else:
            body += '<p>' + t("Create an active trial plan first.", "יש ליצור תחילה תוכנית ניסיון פעילה.") + '</p>'
        body += '<h2>' + t("Invitations and groups", "הזמנות וקבוצות") + '</h2>'
        for row in rows:
            expired = datetime.fromisoformat(row["expires_at"].replace("Z", "+00:00")) <= datetime.now(timezone.utc)
            status = t("Revoked", "בוטל") if row["revoked"] else t("Expired", "פג") if expired else t("Fully used", "מומש במלואו") if row["redemptions"] == row["max_redemptions"] else t("Active", "פעיל")
            body += '<section><h3>' + escaped(row["name"]) + '</h3><p>' + t("Personal invitation" if row["kind"] == "invitation" else "Group code", "הזמנה אישית" if row["kind"] == "invitation" else "קוד קבוצה") + ' · ' + status + '</p>'
            body += '<p>' + escaped(row["plan_name"]) + ' · ' + t("Redemptions: ", "מימושים: ") + f'{row["redemptions"]:,} / {row["max_redemptions"]:,}' + '</p><p>' + t("Expires at (UTC): ", "תוקף עד (UTC): ") + '<bdi>' + escaped(row["expires_at"]) + '</bdi></p>'
            if not row["revoked"] and not expired and row["redemptions"] < row["max_redemptions"]:
                body += form("revoke_offer", t("Revoke future use", "ביטול מימושים עתידיים"), hidden("kind", row["kind"]) + hidden("id", row["id"]) + hidden("expected_revision", row["revision"]))
            body += '</section>'
        if not rows:
            body += '<p>' + t("No offers on this page.", "אין הזמנות או קבוצות בעמוד זה.") + '</p>'
        if len(rows) == 25:
            body += '<a href="/admin/offers?' + escaped(urlencode({"before_at": rows[-1]["created_at"], "before_id": rows[-1]["id"]})) + '">' + t("Older offers", "הזמנות וקבוצות קודמות") + '</a>'
        return page(t("Invitations and group codes", "הזמנות וקודי קבוצה"), t("Control eligibility, expiry and redemption limits.", "ניהול זכאות, תוקף ומכסת מימושים."), locale=context.locale, form=body)
