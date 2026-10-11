"""Read-only administrator user dashboard inside the existing MFA boundary."""
from __future__ import annotations

from urllib.parse import urlencode
from datetime import datetime, timezone
from decimal import Decimal, localcontext

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault, USER_FILTERS, CREDIT_USER_FILTERS, USER_SORTS, identifier, credit_amount
from credit_values import format_credit_units, format_aggregate_credits
from admin_routes import escaped
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserFault
from site_layout import admin_shell, card, pill

PAGE_SIZE = 50
DEFAULT_THRESHOLD = 200000
DEFAULT_DAYS = {"trial_ending": 7, "inactive": 14}
FILTER_LABELS = {
    "all": ("All users", "כל המשתמשים"), "low_balance": ("Low balance", "יתרה נמוכה"),
    "trial_ending": ("Trial ending soon", "ניסיון שמסתיים בקרוב"), "never_used": ("Never used", "לא השתמשו מעולם"),
    "inactive": ("Inactive", "לא פעילים"), "expired": ("Plan expired", "תוכנית שפגה"), "suspended": ("Suspended", "מושעים"),
    "pending": ("Pending request", "בקשה ממתינה"), "administrators": ("Administrators", "מנהלים"),
    "retrying": ("Payment retry in progress", "ניסיון גבייה חוזר"),
}
SORT_LABELS = {
    "created": ("Newest registration", "הרשמה אחרונה"), "last_used": ("Last used", "שימוש אחרון"),
    "used": ("Most tokens used", "ניצול גבוה"), "available": ("Lowest balance", "יתרה נמוכה"), "trial_end": ("Trial end", "סיום ניסיון"),
}
STATUS_LABELS = {"active": ("Active", "פעיל"), "invited": ("Awaiting activation", "ממתין להפעלה"), "suspended": ("Suspended", "מושעה"),
                 "closing": ("Closing", "בסגירה"), "deleted": ("Closed", "סגור")}
STATUS_TONES = {"active": "ok", "invited": "info", "suspended": "warn", "closing": "warn", "deleted": "off"}
PLAN_STATUS = {"active": ("", ""), "expired": ("expired", "פגה"), "revoked": ("revoked", "בוטלה"), "scheduled": ("scheduled", "מתוזמנת"),
               "retrying": ("payment retry in progress", "ניסיון גבייה חוזר")}
PARAMS = {"filter", "threshold", "days", "track", "q", "deleted", "sort", "page"}


def register_user_admin_routes(app, sessions, gateway, page):
    credits = getattr(gateway, "ledger_unit", None) == "microcredits"
    available_filters = CREDIT_USER_FILTERS if credits else USER_FILTERS

    def text(context, en, he):
        return he if context.locale == "he" else en

    def identity(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ""))
        if gateway is None:
            raise AccountFault()
        return context, gateway.admin_context(context.access_token)

    def whole(value, minimum, maximum):
        if not value.isdigit() or len(value) > 13 or not minimum <= int(value) <= maximum:
            raise BrowserFault("request_not_allowed")
        return int(value)

    def parse(params):
        if set(params) - PARAMS or any(len(params.getlist(key)) != 1 for key in params):
            raise BrowserFault("request_not_allowed")
        chosen = params.get("filter", "all")
        sort = params.get("sort", "created")
        if chosen not in available_filters or sort not in USER_SORTS:
            raise BrowserFault("request_not_allowed")
        query = {"filter": chosen, "sort": sort, "threshold": None, "days": None, "track": None, "q": None, "deleted": False,
                 "page": whole(params.get("page", "1"), 1, 20000)}
        if chosen == "low_balance":
            if credits:
                # The administrator supplies a reporting threshold, not a plan default.
                try:
                    query["threshold"] = credit_amount(params.get("threshold", ""), allow_zero=True)
                    if query["threshold"] > 1000000000000:
                        raise AccountFault("invalid_account_list")
                except AccountFault:
                    raise BrowserFault("request_not_allowed") from None
            else:
                query["threshold"] = whole(params.get("threshold") or str(DEFAULT_THRESHOLD), 0, 1000000000000)
        if chosen in DEFAULT_DAYS:
            query["days"] = whole(params.get("days") or str(DEFAULT_DAYS[chosen]), 1, 3650)
        if params.get("track"):
            try:
                query["track"] = identifier(params["track"])
            except AccountFault:
                raise BrowserFault("request_not_allowed") from None
        search = (params.get("q") or "").strip()
        if search:
            if len(search) > 320:
                raise BrowserFault("request_not_allowed")
            query["q"] = search
        if params.get("deleted") not in {None, "", "1"}:
            raise BrowserFault("request_not_allowed")
        query["deleted"] = params.get("deleted") == "1"
        return query

    def link(query, **changes):
        values = {**query, **changes}
        pairs = {"filter": values["filter"], "sort": values["sort"]}
        for key in ("threshold", "days", "track", "q"):
            if values[key] is not None:
                pairs[key] = values[key]
        if credits and values["threshold"] is not None:
            pairs["threshold"] = format_credit_units(values["threshold"]).replace(",", "")
        if values["deleted"]:
            pairs["deleted"] = "1"
        if values["page"] != 1:
            pairs["page"] = values["page"]
        return "/admin/users?" + urlencode(pairs)

    def number(value):
        return f"{value:,}"

    def money(microusd):
        if microusd == 0:
            return "$0"
        with localcontext() as decimal_context:
            decimal_context.prec = 50
            return "<$0.01" if microusd < 10000 else f"${Decimal(microusd) / 1000000:,.2f}"

    def day(value):
        return f'<time datetime="{escaped(value)}" dir="ltr">{escaped(value[:10])}</time>' if value else "—"

    def counters(context, summary):
        items = [("Registered", "נרשמו", summary["registered"]), ("New this week", "חדשים השבוע", summary["registered_7d"]),
                 ("Started a trial", "התחילו ניסיון", summary["trial_started"]), ("Used at least once", "השתמשו לפחות פעם אחת", summary["used_once"]),
                 ("Active this week", "פעילים השבוע", summary["active_7d"]), ("Trials ending this week", "ניסיונות שמסתיימים השבוע", summary["trials_ending_7d"]),
                 ("Pending requests", "בקשות ממתינות", summary["pending_requests"])]
        if credits:
            items.append(("Payment retry in progress", "ניסיון גבייה חוזר", summary["retrying"]))
        else:
            items.append(("Tokens this month", "טוקנים החודש", summary["month_tokens"]))
        content = '<dl class="balances dashboard-counters">'
        for en, he, value in items:
            content += f'<div><dt>{text(context, en, he)}</dt><dd dir="ltr">{number(value)}</dd></div>'
        if credits:
            content += f'<div><dt>{text(context, "Credits this month", "קרדיטים החודש")}</dt><dd dir="ltr">{format_aggregate_credits(summary["month_credit_units"])}</dd></div>'
            cost_label = text(context, "Estimated embedding cost this month", "עלות הטמעה משוערת החודש")
            cost = summary["month_embedding_cost_microusd"]
        else:
            cost_label = text(context, "Estimated cost this month", "עלות משוערת החודש")
            cost = summary["month_cost_microusd"]
        content += f'<div><dt>{cost_label}</dt><dd dir="ltr">{money(cost)}</dd></div>'
        return content + '</dl><p class="small">' + text(context, "Counts exclude administrators and closed accounts.",
                                                            "המונים אינם כוללים מנהלים וחשבונות סגורים.") + '</p>'

    def filters(context, query, tracks):
        def option(value, label, current):
            selected = " selected" if value == current else ""
            return f'<option value="{escaped(value)}"{selected}>{escaped(label)}</option>'
        content = '<form method="get" action="/admin/users" class="dashboard-filters"><div>'
        content += '<label for="filter">' + text(context, "Show", "הצגה") + '</label><select id="filter" name="filter">'
        content += "".join(option(key, text(context, *FILTER_LABELS[key]), query["filter"]) for key in available_filters) + '</select></div>'
        threshold = query["threshold"] if query["threshold"] is not None else DEFAULT_THRESHOLD
        days = query["days"] if query["days"] is not None else ""
        if credits:
            threshold = format_credit_units(query["threshold"]).replace(",", "") if query["threshold"] is not None else ""
            content += ('<div><label for="threshold">' + text(context, "Low-balance limit (credits)", "סף יתרה נמוכה (קרדיטים)") + '</label>'
                        + f'<input id="threshold" name="threshold" inputmode="decimal" maxlength="14" value="{threshold}"></div>')
        else:
            content += ('<div><label for="threshold">' + text(context, "Low-balance limit (tokens)", "סף יתרה נמוכה (טוקנים)") + '</label>'
                        + f'<input id="threshold" name="threshold" inputmode="numeric" pattern="[0-9]*" maxlength="13" value="{threshold}"></div>')
        content += ('<div><label for="days">' + text(context, "Days (trial ending / inactive)", "ימים (סיום ניסיון / חוסר פעילות)") + '</label>'
                    + f'<input id="days" name="days" inputmode="numeric" pattern="[0-9]*" maxlength="4" value="{days}" placeholder="7 / 14"></div>')
        content += '<div><label for="track">' + text(context, "Track", "מסלול") + '</label><select id="track" name="track">'
        content += option("", text(context, "All tracks", "כל המסלולים"), query["track"] or "")
        content += "".join(option(row["id"], row["name"], query["track"]) for row in tracks) + '</select></div>'
        content += ('<div><label for="q">' + text(context, "Email or account ID contains", "דואר או מזהה חשבון") + '</label>'
                    + f'<input id="q" name="q" maxlength="320" autocomplete="off" value="{escaped(query["q"] or "")}"></div>')
        content += '<div><label for="sort">' + text(context, "Sort by", "מיון לפי") + '</label><select id="sort" name="sort">'
        content += "".join(option(key, text(context, "Most credits used", "ניצול קרדיטים גבוה") if credits and key == "used" else text(context, *SORT_LABELS[key]), query["sort"]) for key in USER_SORTS) + '</select></div>'
        checked = " checked" if query["deleted"] else ""
        content += ('<div class="check"><input id="deleted" name="deleted" type="checkbox" value="1"' + checked + '><label for="deleted">'
                    + text(context, "Include closed accounts", "כולל חשבונות סגורים") + '</label></div>')
        return content + '<div><button>' + text(context, "Apply", "הצגה") + '</button></div></form>'

    def last_used(value):
        if not value:
            return "—"
        stamp = datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(timezone.utc)
        return f'<time datetime="{escaped(value)}" dir="ltr">{stamp:%Y-%m-%d %H:%M:%S} UTC</time>'

    def table(context, rows):
        if not rows:
            return '<p role="status">' + text(context, "No users match this view.", "אין משתמשים שמתאימים לתצוגה זו.") + '</p>'
        heads = [("User", "משתמש"), ("Status", "סטטוס"), ("Track and plan", "מסלול ותוכנית"), ("Plan ends", "סיום תוכנית"),
                 ("Available tokens", "יתרה פנויה"), ("Used (7 days)", "ניצול (7 ימים)"), ("Used (total)", "ניצול (כולל)"),
                 ("Est. cost", "עלות משוערת"), ("Registered", "נרשם"), ("Last used", "שימוש אחרון")]
        if credits:
            heads[4:8] = [("Available credits", "קרדיטים פנויים"), ("Credits used (7 days)", "קרדיטים שנוצלו (7 ימים)"),
                          ("Credits used (total)", "קרדיטים שנוצלו (כולל)"), ("Est. embedding cost", "עלות הטמעה משוערת")]
        content = '<div class="table-wrap"><table class="users"><thead><tr>'
        content += "".join(f'<th scope="col">{text(context, en, he)}</th>' for en, he in heads) + '</tr></thead><tbody>'
        for row in rows:
            name = escaped(row["email"] or row["id"])
            flags = ""
            if row["administrator"]:
                flags += ' <span class="tag">' + text(context, "admin", "מנהל") + '</span>'
            if row["pending_request"]:
                flags += ' <span class="tag warn">' + text(context, "request", "בקשה") + '</span>'
            plan = row["plan"]
            if plan:
                suffix = text(context, *PLAN_STATUS[plan["status"]])
                plan_cell = escaped(plan["track_name"]) + ' / ' + escaped(plan["name"]) + (f' <span class="tag">{suffix}</span>' if suffix else "")
            else:
                plan_cell = "—"
            end_cell = day(plan["ends_at"] if plan else None)
            if plan and plan["status"] == "retrying":
                end_cell = text(context, "Paid through: ", "שולם עד: ") + end_cell
            available = format_credit_units(row["available_credit_units"]) if credits else number(row["available_tokens"])
            used_7d = format_aggregate_credits(row["used_7d_credit_units"]) if credits else number(row["used_7d"])
            used_total = format_credit_units(row["used_credit_units"]) if credits else number(row["used_tokens"])
            cost = row["embedding_cost_microusd" if credits else "cost_microusd"]
            if credits:
                flags += ' <a href="/admin/resource-costs?account='+escaped(row['id'])+'">'+text(context,'Cloud costs','עלויות ענן')+'</a>'
            content += ('<tr><td><a href="/admin/plans?account=' + escaped(row["id"]) + '"><bdi>' + name + '</bdi></a>' + flags + '</td>'
                        + '<td>' + pill(text(context, *STATUS_LABELS[row["status"]]), STATUS_TONES[row["status"]]) + '</td><td>' + plan_cell + '</td>'
                        + '<td>' + end_cell + '</td>'
                        + f'<td class="num" dir="ltr">{available}</td>'
                        + f'<td class="num" dir="ltr">{used_7d}</td><td class="num" dir="ltr">{used_total}</td>'
                        + f'<td class="num" dir="ltr">{money(cost)}</td>'
                        + '<td>' + day(row["created_at"]) + '</td><td>' + last_used(row["last_used_at"]) + '</td></tr>')
        return content + '</tbody></table></div>'

    def pager(context, query, result):
        total, start = result["total"], result["offset"]
        end = start + len(result["rows"])
        content = '<p class="small" role="status">' + (text(context, f"Showing {start + 1}–{end} of {total}", f"מוצגים {start + 1}–{end} מתוך {total}")
                                                       if result["rows"] else text(context, f"Total: {total}", f"סך הכל: {total}")) + '</p>'
        links = []
        if query["page"] > 1:
            links.append((escaped(link(query, page=query["page"] - 1)), text(context, "Previous page", "עמוד קודם")))
        if end < total:
            links.append((escaped(link(query, page=query["page"] + 1)), text(context, "Next page", "עמוד הבא")))
        return content + ('<nav class="pager">' + "".join(f'<a href="{href}" class="button secondary small">{label}</a>' for href, label in links) + '</nav>' if links else "")

    @app.get("/admin/users")
    async def users(request: Request):
        context, needs_mfa = await run_in_threadpool(identity, request)
        if needs_mfa:
            return RedirectResponse("/admin/mfa", 303)
        query = parse(request.query_params)
        offset = (query["page"] - 1) * PAGE_SIZE
        if offset > 1000000:
            raise BrowserFault("request_not_allowed")
        summary = await run_in_threadpool(gateway.admin_user_summary, context.access_token)
        tracks = (await run_in_threadpool(gateway.admin_plans, context.access_token))["tracks"]
        result = await run_in_threadpool(lambda: gateway.admin_users(
            context.access_token, filter=query["filter"], threshold=query["threshold"], days=query["days"], track_id=query["track"],
            search=query["q"], include_deleted=query["deleted"], sort=query["sort"], offset=offset, limit=PAGE_SIZE))
        body = card(counters(context, summary), title=text(context, "This month at a glance", "החודש במבט אחד"))
        body += card(filters(context, query, tracks), title=text(context, "Filter and sort", "סינון ומיון"))
        if credits:
            body += '<p><a href="/admin/service-usage">' + text(context, 'Service calls (included)', 'קריאות שירות (כלולות)') + '</a></p>'

        note = '<p class="small">' + text(context, "Open a user to add tokens, extend a trial or change the plan. Usage counts embedding tokens. Last used includes authenticated account, skill and capability requests. Dates are UTC.",
                                           "פתח משתמש כדי להוסיף טוקנים, להאריך ניסיון או לשנות תוכנית. הניצול מתייחס לטוקני הטמעה. שימוש אחרון כולל פניות מאומתות לחשבון, לכישורים וליכולות. התאריכים לפי UTC.") + '</p>'
        if credits:
            note = '<p class="small">' + text(context,
                "Open a user to manage credits and plans. Usage includes charged credits for embedding, machine time and OCR. Estimated costs cover embedding only. Last used includes authenticated account, skill and capability requests and completed work. Dates are UTC.",
                "פתח משתמש לניהול קרדיטים ותוכניות. הניצול כולל קרדיטים שחויבו עבור הטמעה, זמן מכונה ו־OCR. העלות המשוערת מתייחסת להטמעה בלבד. שימוש אחרון כולל פניות מאומתות לחשבון, לכישורים וליכולות ועבודה שהושלמה. התאריכים לפי UTC.") + '</p>'
        body += card(table(context, result["rows"]) + pager(context, query, result) + note,
                     title=text(context, *FILTER_LABELS[query["filter"]]), actions=pill(text(context, f"{result['total']:,} accounts", f"{result['total']:,} חשבונות"), "off"))
        return page(text(context, "Users", "משתמשים"), text(context, "All EditorLM accounts, balances and usage.", "כל חשבונות EditorLM, יתרות ושימוש."),
                    locale=context.locale, form=body, wide=True, nav=admin_shell(context, "/admin/users"), eyebrow=text(context, "Administration", "ניהול"))
