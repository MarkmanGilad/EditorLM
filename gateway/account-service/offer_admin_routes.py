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
from site_layout import admin_shell, card, empty_state, pill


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
            return ('<details class="action"><summary>' + title + '</summary><form method="post" action="/admin/plans/preview">' + hidden("csrf", context.csrf)
                    + hidden("action", action) + hidden("action_id", str(uuid4())) + '<div class="fields">' + contents
                    + '<label class="span">' + t("Reason", "סיבה") + '<input required name="reason" type="text" maxlength="254" value=""></label></div>'
                    + '<button>' + t("Review change", "הצגת השינוי") + '</button></form></details>')
        def when(value):
            stamp = datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(timezone.utc)
            return '<time datetime="' + escaped(value) + '" dir="ltr">' + f"{stamp:%Y-%m-%d %H:%M} UTC" + '</time>'
        active_tracks = {row["id"] for row in catalog["tracks"] if row["active"]}
        plans = [row for row in catalog["plans"] if row["active"] and row["kind"] == "trial" and row["track_id"] in active_tracks]
        if plans:
            choices = '<label>' + t("Trial plan", "תוכנית ניסיון") + '<select name="plan_id">' + ''.join(
                '<option value="' + row["id"] + '">' + escaped(row["name"]) + '</option>' for row in plans) + '</select></label>'
            expiry = field("expires_at", t("Expires at (UTC)", "תוקף עד (שעון UTC)"), "datetime-local")
            create = '<div class="grid-2">'
            create += form("invitation", t("Create personal invitation", "יצירת הזמנה אישית"), field("email", t("Verified email address", "כתובת הדואר שתאומת"), "email") + choices + expiry)
            create += form("group", t("Create group code", "יצירת קוד קבוצה"), field("name", t("Group name", "שם הקבוצה")) + choices + expiry + field("max_redemptions", t("Maximum redemptions (1–100,000)", "מכסת מימושים (1–100,000)"), "number"))
            create += '</div><p class="small">' + t("Recipients see and accept the current plan terms when registering. Existing accounts are not reassigned by opening a link. Creation does not send email; copy and share the resulting link yourself.", "הנרשמים רואים ומאשרים את תנאי התוכנית העדכניים. פתיחת קישור אינה מעבירה חשבון קיים לתוכנית אחרת. יצירה אינה שולחת דואר; יש להעתיק ולהפיץ את הקישור בעצמך.") + '</p>'
        else:
            create = empty_state(t("Create an active trial plan first.", "יש ליצור תחילה תוכנית ניסיון פעילה.")) + '<p class="button-row"><a class="button secondary small" href="/admin/plans">' + t("Plans and trials", "תוכניות וניסיון") + '</a></p>'
        body = card(create, title=t("Create an offer", "יצירת הצעה"),
                    intro=t("A personal invitation is tied to one verified email. A group code can be redeemed by many people up to its limit.",
                            "הזמנה אישית קשורה לכתובת דואר מאומתת אחת. קוד קבוצה ניתן למימוש על ידי רבים עד למכסה."))
        if rows:
            items = '<ul class="rows">'
            for row in rows:
                group = row["kind"] == "group"
                expired = datetime.fromisoformat(row["expires_at"].replace("Z", "+00:00")) <= datetime.now(timezone.utc)
                if row["revoked"]:
                    status, tone = t("Revoked", "בוטל"), "off"
                elif expired:
                    status, tone = t("Expired", "פג"), "off"
                elif row["redemptions"] == row["max_redemptions"]:
                    status, tone = t("Fully used", "מומש במלואו"), "warn"
                else:
                    status, tone = t("Active", "פעיל"), "ok"
                items += ('<li class="row"><span class="account-avatar" aria-hidden="true">' + ("#" if group else "@") + '</span><div class="row-body">'
                          '<div class="row-title"><bdi>' + escaped(row["name"]) + '</bdi>' + pill(t("Group code", "קוד קבוצה") if group else t("Personal invitation", "הזמנה אישית"), "info") + pill(status, tone) + '</div>'
                          '<div class="row-meta"><span><bdi>' + escaped(row["plan_name"]) + '</bdi></span><span>' + t("Redemptions: ", "מימושים: ") + f'<bdi dir="ltr">{row["redemptions"]:,} / {row["max_redemptions"]:,}</bdi>' + '</span>'
                          '<span>' + t("Expires: ", "תוקף עד: ") + when(row["expires_at"]) + '</span></div>'
                          + (f'<progress class="meter" value="{row["redemptions"]}" max="{row["max_redemptions"]}"></progress>' if group else '') + '</div>')
                if not row["revoked"] and not expired and row["redemptions"] < row["max_redemptions"]:
                    items += form("revoke_offer", t("Revoke future use", "ביטול מימושים עתידיים"), hidden("kind", row["kind"]) + hidden("id", row["id"]) + hidden("expected_revision", row["revision"]))
                items += '</li>'
            items += '</ul>'
        else:
            items = empty_state(t("No offers on this page.", "אין הזמנות או קבוצות בעמוד זה."))
        if len(rows) == 25:
            items += '<nav class="pager"><a class="button secondary small" href="/admin/offers?' + escaped(urlencode({"before_at": rows[-1]["created_at"], "before_id": rows[-1]["id"]})) + '">' + t("Older offers", "הזמנות וקבוצות קודמות") + '</a></nav>'
        body += card(items, title=t("Invitations and groups", "הזמנות וקבוצות"), actions=pill(t(f"{len(rows)} on this page", f"{len(rows)} בעמוד זה"), "off"))
        return page(t("Invitations and group codes", "הזמנות וקודי קבוצה"), t("Control eligibility, expiry and redemption limits.", "ניהול זכאות, תוקף ומכסת מימושים."),
                    locale=context.locale, form=body, wide=True, nav=admin_shell(context, "/admin/offers"), eyebrow=t("Administration", "ניהול"))
