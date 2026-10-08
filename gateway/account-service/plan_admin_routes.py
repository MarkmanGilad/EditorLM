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
from site_layout import admin_shell, card, empty_state, entity_header, pill, stat_tiles


DATE_FIELDS = {"expires_at", "ends_at", "new_end"}
STATUS_LABELS = {"active": ("Active", "פעיל", "ok"), "invited": ("Awaiting activation", "ממתין להפעלה", "info"),
                 "suspended": ("Paused", "מושהה", "warn"), "closing": ("Closing", "בתהליך סגירה", "warn"), "deleted": ("Closed", "סגור", "off")}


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
        content = '<dl class="kv">'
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
                elif key in {"tokens", "max_redemptions"} and type(value) is int:
                    value = f"{value:,}"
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

    def field(context, key, en, he, value="", choices=None, kind="text", *, classes=""):
        label = text(context, en, he)
        if choices is not None:
            control = '<select name="' + key + '">'
            for option, title in choices:
                selected = ' selected' if str(value) == str(option) else ''
                control += '<option value="' + escaped(option) + '"' + selected + '>' + escaped(title) + '</option>'
            control += '</select>'
        else:
            control = '<input name="' + key + '" type="' + kind + '" value="' + escaped(value) + '" maxlength="300" required>'
        return '<label' + (' class="' + classes + '"' if classes else '') + '>' + escaped(label) + control + '</label>'

    def form(context, action, title, content, *, open=False, label=None):
        return ('<details class="action"' + (' open' if open else '') + '><summary>' + escaped(title) + '</summary><form method="post" action="/admin/plans/preview">'
                + hidden("csrf", context.csrf) + hidden("action", action) + hidden("action_id", str(uuid4())) + '<div class="fields">' + content
                + field(context, "reason", "Reason", "סיבה", classes="span") + '</div><button>'
                + (escaped(label) if label else text(context, "Review change", "הצגת השינוי")) + '</button></form></details>')

    def flags(context, row):
        choices = [("true", text(context, "Yes", "כן")), ("false", text(context, "No", "לא"))]
        return (field(context, "public", "Public", "פומבי", str(row.get("is_public", True)).lower(), choices)
                + field(context, "active", "Active", "פעיל", str(row.get("active", True)).lower(), choices))

    def yes_no(context, flag, *, on=("Yes", "כן"), off=("No", "לא")):
        return pill(text(context, *on), "ok") if flag else pill(text(context, *off), "off")

    def number(value):
        return f"{value:,}"

    def when(value):
        """Full UTC timestamp in the machine-readable attribute; a shorter display for people."""
        try:
            shown = utc_display(value)
        except AccountFault:
            return '<bdi>' + escaped(value) + '</bdi>'
        return '<time datetime="' + escaped(shown) + '" dir="ltr">' + escaped(shown[:16].replace("T", " ")) + ' UTC</time>'

    def duration(context, row):
        unit = text(context, "calendar months" if row["duration_unit"] == "month" else "days", "חודשים קלנדריים" if row["duration_unit"] == "month" else "ימים")
        return escaped(f'{row["duration_count"]} {unit}')

    def history_card(context, entries):
        if not entries:
            body = empty_state(text(context, "No recorded changes yet.", "עדיין אין שינויים מתועדים."))
        else:
            body = '<ol class="timeline">'
            for entry in entries:
                body += ('<li>' + when(entry["created_at"]) + '<div class="timeline-title">' + escaped(entry["reason"]) + '</div>'
                         + '<p class="small">' + text(context, "Administrator: ", "מנהל: ") + '<span class="mono" dir="ltr">' + escaped(entry["actor_id"]) + '</span></p>'
                         + '<details><summary>' + text(context, "Details", "פרטים") + '</summary>' + details(context, entry["result"]) + '</details></li>')
            body += '</ol>'
        return card(body, title=text(context, "Recent changes", "שינויים אחרונים"))

    def account_view(context, data, target, profile):
        credit, assigned = target["credit"], target.get("assignment")
        status = (profile or {}).get("status") or target.get("status")
        pills = ''
        if status in STATUS_LABELS:
            en, he, tone = STATUS_LABELS[status]
            pills += pill(text(context, en, he), tone)
        if assigned:
            revoked = assigned.get("revoked")
            pills += pill('<bdi>' + escaped(assigned["name"]) + '</bdi>' + (' · ' + text(context, "revoked", "בוטלה") if revoked else ''), "off" if revoked else "gold")
        else:
            pills += pill(text(context, "No plan", "ללא תוכנית"), "off")
        actions = ('<a class="button secondary small" href="/admin?' + escaped(urlencode({"account": target["id"]})) + '">' + text(context, "Account actions", "פעולות חשבון") + '</a>'
                   '<a class="button secondary small" href="/admin/users">' + text(context, "All users", "כל המשתמשים") + '</a>')
        header = entity_header(profile.get("email") if profile else None, target["id"], pills=pills, actions=actions)
        live_grants = sum(1 for lot in credit["allocations"] if lot["available_tokens"] > 0)
        header += stat_tiles([(text(context, "Available tokens", "טוקנים זמינים"), number(credit["available_tokens"]), "primary"),
                              (text(context, "Reserved for requests in progress", "שמורים לבקשות בתהליך"), number(credit["reserved_tokens"])),
                              (text(context, "Used", "נוצלו"), number(credit["used_tokens"])),
                              (text(context, "Grants with balance", "מענקים עם יתרה"), number(live_grants))])
        body = card(header, classes="entity-card")
        editable = target["status"] not in {"closing", "deleted"}

        if credit["allocations"]:
            heads = [("Grant", "מענק"), ("Tokens", "טוקנים"), ("Available", "זמין"), ("Used", "נוצלו"), ("Reserved", "שמורים"), ("Expires (UTC)", "תוקף עד (UTC)")]
            grants = '<div class="table-wrap"><table><thead><tr>' + ''.join(f'<th scope="col">{text(context, en, he)}</th>' for en, he in heads) + '</tr></thead><tbody>'
            for lot in credit["allocations"]:
                grants += ('<tr><td>' + text(context, "Trial" if lot["kind"] == "trial" else "Manual gift", "ניסיון" if lot["kind"] == "trial" else "מתנה ידנית") + '</td>'
                           + f'<td class="num" dir="ltr">{number(lot["tokens"])}</td><td class="num" dir="ltr">{number(lot["available_tokens"])}</td>'
                           + f'<td class="num" dir="ltr">{number(lot["used_tokens"])}</td><td class="num" dir="ltr">{number(lot["reserved_tokens"])}</td>'
                           + '<td>' + when(lot["expires_at"]) + '</td></tr>')
            grants += '</tbody></table></div>'
        else:
            grants = empty_state(text(context, "No token grants on this account.", "אין מענקי טוקנים בחשבון זה."))
        if editable:
            grants += form(context, "tokens", text(context, "Token gift with expiry", "מתנת טוקנים עם תוקף"),
                           hidden("account_id", target["id"]) + field(context, "tokens", "Tokens", "טוקנים", kind="number")
                           + field(context, "expires_at", "Expires at (UTC)", "תוקף עד (שעון UTC)", kind="datetime-local"))
        grants_card = card(grants, title=text(context, "Token grants", "מענקי טוקנים"),
                           intro=text(context, "Trial tokens and manual gifts, each with its own expiry.", "טוקני ניסיון ומתנות ידניות, לכל מענק תוקף משלו."))

        if assigned:
            plan_body = ('<dl class="kv"><dt>' + text(context, "Plan", "תוכנית") + '</dt><dd><bdi>' + escaped(assigned["name"]) + '</bdi></dd>'
                         + '<dt>' + text(context, "Type", "סוג") + '</dt><dd>' + escaped(text(context, assigned.get("kind", ""), {"trial": "ניסיון", "personal": "אישי", "company": "חברה"}.get(assigned.get("kind"), assigned.get("kind", "")))) + '</dd>'
                         + '<dt>' + text(context, "Ends (UTC)", "מסתיימת (UTC)") + '</dt><dd>' + when(assigned["ends_at"]) + '</dd>'
                         + '<dt>' + text(context, "Status", "מצב") + '</dt><dd>' + (pill(text(context, "Revoked", "בוטלה"), "off") if assigned.get("revoked") else pill(text(context, "Assigned", "מוקצית"), "ok")) + '</dd></dl>')
            if editable and assigned["kind"] == "trial" and not assigned["revoked"]:
                plan_body += form(context, "extend", text(context, "Extend trial without additional tokens", "הארכת ניסיון ללא תוספת טוקנים"),
                                  hidden("assignment_id", assigned["id"]) + hidden("expected_end", assigned["ends_at"])
                                  + field(context, "new_end", "New end (UTC)", "סיום חדש (שעון UTC)", picker_value(assigned["ends_at"]), kind="datetime-local"))
        else:
            plan_body = empty_state(text(context, "No plan is assigned to this account.", "לחשבון זה לא מוקצית תוכנית."))
        if editable:
            trial_plans = [row for row in data["plans"] if row["active"] and row["kind"] == "trial"]
            if trial_plans:
                plan_body += '<h3 class="subhead">' + text(context, "Assign a trial plan", "הקצאת תוכנית ניסיון") + '</h3><ul class="rows">'
                for row in trial_plans:
                    default = pill(text(context, "default", "ברירת מחדל"), "gold") if row["id"] == data.get("default_trial_plan_id") else ''
                    packages = ('<span>' + escaped(', '.join(row["capability_ids"])) + '</span>') if row["capability_ids"] else ''
                    plan_body += ('<li class="row plain"><div class="row-body"><div class="row-title"><bdi>' + escaped(row["name"]) + '</bdi>' + default + '</div>'
                                  + '<div class="row-meta"><span dir="ltr">' + number(row["tokens"]) + ' ' + text(context, "tokens", "טוקנים") + '</span><span>' + duration(context, row) + '</span>' + packages + '</div></div>'
                                  + form(context, "assign", text(context, "Assign this plan", "הקצאת תוכנית זו"),
                                         hidden("account_id", target["id"]) + hidden("plan_id", row["id"]) + hidden("expected_revision", row["revision"])) + '</li>')
                plan_body += '</ul>'
        plan_card = card(plan_body, title=text(context, "Current plan", "התוכנית הנוכחית"),
                         intro=text(context, "A plan grants access for its duration. Tokens are granted separately.", "תוכנית מעניקה גישה למשך תקופתה. טוקנים מוענקים בנפרד."))

        gifts = [gift for gift in target.get("gifts", []) if not gift["revoked"]]
        if gifts:
            packages_body = '<ul class="rows">'
            for gift in gifts:
                packages_body += ('<li class="row plain"><div class="row-body"><div class="row-title">' + escaped(gift["capability_id"]) + pill(text(context, "gift", "מתנה"), "gold") + '</div></div>'
                                  + (form(context, "revoke_gift", text(context, "Revoke gift", "ביטול מתנה"), hidden("grant_id", gift["id"])) if editable else '') + '</li>')
            packages_body += '</ul>'
        else:
            packages_body = empty_state(text(context, "No professional package gifts.", "אין מתנות של חבילות מקצועיות."))
        if editable and data["capability_ids"]:
            packages_body += form(context, "gift", text(context, "Professional package gift", "מתנת חבילה מקצועית"),
                                  hidden("account_id", target["id"]) + field(context, "capability_id", "Package", "חבילה", "", [(c, c) for c in data["capability_ids"]])
                                  + field(context, "ends_at", "Expires at (UTC)", "תוקף עד (שעון UTC)", kind="datetime-local"))
        packages_card = card(packages_body, title=text(context, "Professional packages", "חבילות מקצועיות"),
                             intro=text(context, "Gifted packages add capabilities until their expiry, independent of the plan.", "חבילות במתנה מוסיפות יכולות עד לתוקפן, ללא תלות בתוכנית."))

        body += '<div class="grid-2">' + grants_card + plan_card + '</div>' + packages_card
        if not editable:
            body += '<div class="banner notice" role="status"><p>' + text(context, "This account is closing or closed. Plan and token changes are not available.",
                                                                        "חשבון זה בתהליך סגירה או סגור. שינויי תוכנית וטוקנים אינם זמינים.") + '</p></div>'
        body += history_card(context, data["history"])
        return page(text(context, "Account plan and tokens", "תוכנית וטוקנים של החשבון"),
                    text(context, "Plan assignment, token grants and professional package gifts for one account.", "הקצאת תוכנית, מענקי טוקנים ומתנות של חבילות מקצועיות לחשבון אחד."),
                    locale=context.locale, form=body, wide=True, nav=admin_shell(context, "/admin/plans"), eyebrow=text(context, "Plans and trials", "תוכניות וניסיון"))

    def catalog_view(context, data, edit_track=None, edit_plan=None, profile=None):
        target = data.get("account")
        if target:
            return account_view(context, data, target, profile)
        track_names = {row["id"]: row["name"] for row in data["tracks"]}

        track = next((row for row in data["tracks"] if row["id"] == edit_track), {})
        if edit_track and not track:
            raise AccountFault("plan_unavailable")
        if data["tracks"]:
            heads = [("Track", "מסלול"), ("Public", "פומבי"), ("Active", "פעיל"), ("", "")]
            tracks = '<div class="table-wrap"><table><thead><tr>' + ''.join(f'<th scope="col">{text(context, en, he)}</th>' for en, he in heads) + '</tr></thead><tbody>'
            for row in data["tracks"]:
                tracks += ('<tr><td><bdi>' + escaped(row["name"]) + '</bdi></td><td>' + yes_no(context, row["is_public"]) + '</td><td>' + yes_no(context, row["active"]) + '</td>'
                           + '<td class="num"><a class="button secondary small" href="/admin/plans?' + escaped(urlencode({"track": row["id"]})) + '">' + text(context, "Edit", "עריכה") + '</a></td></tr>')
            tracks += '</tbody></table></div>'
        else:
            tracks = empty_state(text(context, "No tracks yet. Create the first track below.", "אין מסלולים עדיין. צור את המסלול הראשון למטה."))
        tracks += form(context, "track", (text(context, "Edit track", "עריכת מסלול") + ": " + track["name"]) if track else text(context, "Create track", "יצירת מסלול"),
                       hidden("id", track.get("id", str(uuid4()))) + hidden("expected_revision", track.get("revision", 0))
                       + field(context, "name", "Name", "שם", track.get("name", "")) + flags(context, track), open=bool(track))
        body = card(tracks, title=text(context, "Tracks", "מסלולים"),
                    intro=text(context, "Tracks group trial plans by audience. Public tracks appear in website registration.", "מסלולים מקבצים תוכניות ניסיון לפי קהל. מסלולים פומביים מוצגים בהרשמה באתר."))

        plan = next((row for row in data["plans"] if row["id"] == edit_plan), {})
        if edit_plan and not plan:
            raise AccountFault("plan_unavailable")
        if data["plans"]:
            heads = [("Plan", "תוכנית"), ("Track", "מסלול"), ("Tokens", "טוקנים"), ("Duration", "משך"), ("Professional packages", "חבילות מקצועיות"), ("Public", "פומבי"), ("Active", "פעיל"), ("", "")]
            plans = '<div class="table-wrap"><table><thead><tr>' + ''.join(f'<th scope="col">{text(context, en, he)}</th>' for en, he in heads) + '</tr></thead><tbody>'
            for row in data["plans"]:
                default = ' ' + pill(text(context, "default", "ברירת מחדל"), "gold") if row["id"] == data.get("default_trial_plan_id") else ''
                plans += ('<tr><td><bdi>' + escaped(row["name"]) + '</bdi>' + default + '</td><td><bdi>' + escaped(track_names.get(row["track_id"], row["track_id"])) + '</bdi></td>'
                          + f'<td class="num" dir="ltr">{number(row["tokens"])}</td><td>' + duration(context, row) + '</td>'
                          + '<td class="wrap">' + (escaped(', '.join(row["capability_ids"])) or '—') + '</td><td>' + yes_no(context, row["is_public"]) + '</td><td>' + yes_no(context, row["active"]) + '</td>'
                          + '<td class="num"><a class="button secondary small" href="/admin/plans?' + escaped(urlencode({"plan": row["id"]})) + '">' + text(context, "Edit", "עריכה") + '</a></td></tr>')
            plans += '</tbody></table></div>'
        else:
            plans = empty_state(text(context, "No trial plans yet.", "אין תוכניות ניסיון עדיין."))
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
            plans += form(context, "plan", (text(context, "Edit plan", "עריכת תוכנית") + ": " + plan["name"]) if plan else text(context, "Create trial plan", "יצירת תוכנית ניסיון"), contents, open=bool(plan))
        body += card(plans, title=text(context, "Trial plans", "תוכניות ניסיון"),
                     intro=text(context, "Changes to plan terms apply to new assignments. Existing assignments retain their terms.", "שינוי תנאי תוכנית חל על הקצאות חדשות. הקצאות קיימות שומרות על תנאיהן."))

        settings = ''
        if data["plans"]:
            choices = [(r["id"], r["name"]) for r in data["plans"] if r["active"] and r["is_public"] and r["kind"] == "trial"]
            if choices:
                current = next((r["name"] for r in data["plans"] if r["id"] == data.get("default_trial_plan_id")), None)
                shown = ('<p>' + text(context, "Current default: ", "ברירת המחדל הנוכחית: ") + '<strong><bdi>' + escaped(current) + '</bdi></strong></p>') if current else \
                        '<p>' + pill(text(context, "No default selected", "לא נבחרה ברירת מחדל"), "warn") + '</p>'
                settings += card(shown + form(context, "default", text(context, "Change default trial", "שינוי ניסיון ברירת המחדל"),
                                              field(context, "plan_id", "Plan", "תוכנית", data.get("default_trial_plan_id") or "", choices)),
                                 title=text(context, "Default trial", "ניסיון ברירת מחדל"),
                                 intro=text(context, "New website registrations without an invitation receive this plan.", "נרשמים חדשים באתר ללא הזמנה מקבלים תוכנית זו."))
        state = pill(text(context, "Enabled", "פעיל"), "warn") if data["legacy_fallback_enabled"] else pill(text(context, "Disabled", "כבוי"), "off")
        settings += card('<p>' + state + '</p>' + form(context, "fallback", text(context, "Change the exception", "שינוי החריג"),
                                                        field(context, "enabled", "Enabled", "פעיל", str(data["legacy_fallback_enabled"]).lower(),
                                                              [("false", text(context, "Disabled", "כבוי")), ("true", text(context, "Enabled", "פעיל"))])),
                         title=text(context, "Temporary access exception", "חריג גישה זמני"),
                         intro=text(context, "Keeps existing accounts without a plan working while plans are introduced.", "שומר על פעילות חשבונות קיימים ללא תוכנית בזמן הטמעת התוכניות."))
        if launch_legal:
            versions = launch_versions()
            content = '<p class="span">' + text(context,
                "Enable website sign-in and trial activation only after launch checks. Existing accounts must have a valid plan before disabling the temporary access exception. This replaces the old signup grant and cannot restore the old sign-in mode. No payment is enabled.",
                "יש להפעיל כניסה וניסיון באתר רק לאחר בדיקות המוכנות. לפני כיבוי חריג הגישה הזמני יש להקצות תוכנית תקפה לחשבונות הקיימים. הפעולה מחליפה את מענק ההרשמה הישן ואינה מאפשרת חזרה למסלול הכניסה הישן. גבייה אינה מופעלת.") + '</p>'
            content += details(context, versions)
            for key, value in versions.items():
                content += hidden(key, value)
            settings += card(form(context, "enable_trials", text(context, "Enable website trials", "הפעלת ניסיון באתר"), content),
                             title=text(context, "Website trials", "ניסיון באתר"),
                             intro=text(context, "Launch control for public sign-in and self-service trials.", "בקרת השקה לכניסה ציבורית ולניסיון בשירות עצמי."))
        body += '<div class="grid">' + settings + '</div>'
        body += history_card(context, data["history"])
        return page(text(context, "Plans and trials", "תוכניות וניסיון"),
                    text(context, "Tracks, trial plans, defaults and launch settings for EditorLM accounts.", "מסלולים, תוכניות ניסיון, ברירות מחדל והגדרות השקה של חשבונות EditorLM."),
                    locale=context.locale, form=body, wide=True, nav=admin_shell(context, "/admin/plans"), eyebrow=text(context, "Administration", "ניהול"))

    def account_profile(token, account_id):
        """Email and status for the identity header; the plan snapshot itself carries only the account ID.
        The lookup is a read-only SQL function behind the same administrator MFA gate."""
        try:
            found = gateway.admin_lookup(token, account_id)
        except AccountFault as error:
            if error.code in {"admin_required", "admin_mfa_required", "browser_sign_in_required"}:
                raise
            return None
        return found if found and found["id"] == account_id else None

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
        profile = None
        if data.get("account"):
            profile = await run_in_threadpool(account_profile, context.access_token, data["account"]["id"])
        return catalog_view(context, data, params.get("track"), params.get("plan"), profile)

    def confirm_view(context, action, payload, action_id, reason, message="", status=200, review=""):
        content = ('<div class="banner' + (' alert' if status >= 400 else ' notice') + '" role="status"><p>' + escaped(message) + '</p></div>') if message else ''
        labels = {"track": ("Track", "מסלול"), "plan": ("Plan", "תוכנית"), "assign": ("Plan assignment", "הקצאת תוכנית"),
                  "extend": ("Trial extension", "הארכת ניסיון"), "default": ("Default trial", "ניסיון ברירת מחדל"),
                  "fallback": ("Temporary access exception", "חריג גישה זמני"), "gift": ("Professional gift", "מתנה מקצועית"),
                  "revoke_gift": ("Revoke gift", "ביטול מתנה"), "tokens": ("Token gift with expiry", "מתנת טוקנים עם תוקף")}
        labels.update(enable_trials=("Enable website trials", "הפעלת ניסיון באתר"))
        labels.update(invitation=("Personal invitation", "הזמנה אישית"), group=("Group code", "קוד קבוצה"),
                      revoke_offer=("Revoke future redemptions", "ביטול מימושים עתידיים"), close_request=("Close request without granting access", "סגירת בקשה ללא מתן גישה"))
        content += '<h2>' + text(context, *labels[action]) + '</h2>' + review + '<div class="review-box">' + details(context, payload) + '</div>'
        content += '<p>' + text(context, "Reason: ", "סיבה: ") + '<strong>' + escaped(reason) + '</strong></p>'
        content += '<div class="confirm-actions"><form method="post" action="/admin/plans/apply">' + hidden("csrf", context.csrf) + hidden("action", action)
        content += hidden("payload", json.dumps(payload, ensure_ascii=False)) + hidden("action_id", action_id) + hidden("reason", reason) + hidden("confirmed", "yes")
        content += '<button>' + text(context, "Confirm this change", "אישור השינוי") + '</button></form><a class="button secondary" href="/admin/plans">' + text(context, "Cancel", "ביטול") + '</a></div>'
        return page(text(context, "Review change", "בדיקת השינוי"),
                    text(context, "Check the account, terms and expiry before confirming.", "בדוק את החשבון, התנאים והתוקף לפני האישור."), locale=context.locale, form=content, status=status,
                    nav=admin_shell(context, None), eyebrow=text(context, "Plans and trials", "תוכניות וניסיון"))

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
                    locale=context.locale, form='<a class="button" href="/admin/plans">' + text(context, "Return to plans", "חזרה לתוכניות") + '</a>', status=409, nav=admin_shell(context, None))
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
                    locale=context.locale, form='<a class="button" href="/admin/requests">' + text(context, "Requests", "בקשות") + '</a>', status=409, nav=admin_shell(context, None))
            if error.code in {"plan_revision_conflict", "action_conflict"}:
                return page(text(context, "Refresh the plan", "יש לרענן את התוכנית"),
                            text(context, "The plan or operation changed. Reload and review a new change.", "התוכנית או הפעולה השתנו. טען מחדש ובדוק את השינוי לפני אישור."),
                            locale=context.locale, form='<a class="button" href="/admin/plans">' + text(context, "Reload", "טעינה מחדש") + '</a>', status=409, nav=admin_shell(context, None))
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
                            form='<a class="button" href="/admin/plans">' + text(context, "Return to plans", "חזרה לתוכניות") + '</a>', status=400, nav=admin_shell(context, None))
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
                content += '<p>' + text(context, "Copy this code now; it cannot be retrieved from the database. If it is lost, revoke this group and create a new one.", "העתק את הקוד כעת; אי אפשר לשחזר אותו מהמסד. אם אבד, בטל את הקבוצה וצור חדשה.") + '</p><p><code class="offer-code" dir="ltr">' + escaped(payload["code"]) + '</code></p>'
            else:
                content += '<p>' + text(context, "Only the invited verified email can receive this offer. No email was sent.", "רק הכתובת שהוזמנה ואומתה יכולה לקבל את ההצעה. לא נשלח דואר.") + '</p>'
            content += '<p><a rel="noreferrer" href="' + escaped(link) + '"><bdi>' + escaped(link) + '</bdi></a></p><p><a class="button" href="/admin/offers">' + text(context, "Manage offers", "ניהול הזמנות וקבוצות") + '</a></p>'
            return page(text(context, "Offer created", "ההזמנה נוצרה"), text(context, "Copy and share the registration link.", "העתק והפץ את קישור ההרשמה."), locale=context.locale, form=content,
                        nav=admin_shell(context, "/admin/offers"), eyebrow=text(context, "Invitations and groups", "הזמנות וקבוצות"))
        if fields["action"] == "revoke_offer":
            return RedirectResponse("/admin/offers", 303)
        if fields["action"] == "close_request":
            return RedirectResponse("/admin/requests", 303)
        return RedirectResponse("/admin/plans" + query, 303)
