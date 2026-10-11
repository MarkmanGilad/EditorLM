"""Sales-price administration in the existing account website. No Paddle calls."""
from __future__ import annotations

import json
import re
from urllib.parse import urlencode
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault
from admin_routes import escaped, hidden
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from sales_catalog import CATALOG_ERRORS, DEFINITION_FIELDS, ENVIRONMENTS, KINDS, SalesCatalog, action_arguments, definition
from site_layout import admin_shell, card, text


PATH = "/admin/sales-prices"
LABELS = {"base": ("Personal subscription", "מנוי אישי"), "topup": ("Credit pack", "חבילת קרדיטים"),
    "capability": ("Professional package", "חבילה מקצועית"), "storage": ("Storage", "אחסון"),
    "compute": ("Machine tier", "דרגת מכונה"), "service": ("Setup and support", "הקמה ותמיכה")}
FIELDS = {"name": ("Name", "שם"), "credits": ("Credits per month for recurring prices", "קרדיטים לחודש במחירים מתחדשים"),
    "amount": ("Price in USD, including tax", "מחיר בדולר, כולל מס"), "billing_cycle": ("Billing cycle", "מחזור חיוב"),
    "is_public": ("Public offer", "הצעה פומבית"), "terms_version": ("Terms version", "גרסת תנאים"),
    "privacy_version": ("Privacy version", "גרסת פרטיות"), "plan_id": ("Personal plan ID", "מזהה תוכנית אישית"),
    "plan_revision": ("Plan version", "גרסת תוכנית"), "capability_id": ("Professional package ID", "מזהה חבילה מקצועית"),
    "machine_resource": ("Machine tier", "דרגת מכונה"), "storage_gib": ("Storage (GiB)", "אחסון (GiB)"),
    "reason": ("Reason", "סיבה")}


def money(amount_minor):
    whole, fraction = divmod(int(amount_minor), 100)
    return f"{whole}.{fraction:02d}"


def amount_minor(value):
    if not isinstance(value, str) or not re.fullmatch(r"(0|[1-9][0-9]{0,9})(\.[0-9]{1,2})?", value):
        raise AccountFault("sales_price_invalid")
    whole, _, fraction = value.partition(".")
    return str(int(whole) * 100 + int(fraction.ljust(2, "0")))


def form_integer(value, *, nullable=False):
    if nullable and value == "":
        return None
    if not re.fullmatch(r"[0-9]{1,10}", value):
        raise AccountFault("sales_price_invalid")
    return int(value)


def register_sales_admin_routes(app, sessions, gateway, origin, page, *, catalog_target=None, checkout_controls=False):
    if getattr(gateway, "ledger_unit", None) != "microcredits":
        return
    catalog = SalesCatalog(gateway)

    def identity(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ""))
        return context, gateway.admin_context(context.access_token)

    def link(environment, **kwargs):
        return PATH + "?" + urlencode({"environment": environment, **kwargs})

    def display(context, title, body, *, status=200, message=""):
        return page(title, message, locale=context.locale, form=body, status=status, wide=True,
                    nav=admin_shell(context, None), eyebrow=text(context, "Sales prices", "מחירי מכירה"))

    def field(context, key, value="", choices=None):
        if choices is None:
            control = '<input name="' + key + '" type="text" maxlength="300" required value="' + escaped(value) + '">'
        else:
            control = '<select name="' + key + '">' + ''.join('<option value="' + escaped(option) + '"'
                + (' selected' if str(value) == option else '') + '>' + escaped(label) + '</option>' for option, label in choices) + '</select>'
        return '<label>' + escaped(text(context, *FIELDS[key])) + control + '</label>'

    def boolean_choices(context):
        return [("true", text(context, "Yes", "כן")), ("false", text(context, "No", "לא"))]

    def common(context, action):
        return hidden("csrf", context.csrf) + hidden("action", action) + hidden("action_id", str(uuid4()))

    def summary(context, row):
        values = [(text(context, "Environment", "סביבה"), row["environment"]), (text(context, "Type", "סוג"), text(context, *LABELS[row["kind"]])),
                  (text(context, "Name", "שם"), row["name"]), (text(context, *FIELDS["amount"]), money(row["amount_minor"])),
                  (text(context, "Credits", "קרדיטים"), row["credits"]),
                  (text(context, "Billing cycle", "מחזור חיוב"), text(context, *{"once": ("Once", "חד־פעמי"), "month": ("Monthly", "חודשי"), "year": ("Yearly", "שנתי")}[row["billing_cycle"]])),
                  (text(context, "Public offer", "הצעה פומבית"), text(context, "Yes", "כן") if row["is_public"] else text(context, "No", "לא"))]
        for key in ("terms_version", "privacy_version", "plan_id", "plan_revision", "capability_id", "machine_resource", "storage_gib"):
            if row[key] is not None:
                values.append((text(context, *FIELDS[key]), str(row[key])))
        if row["billing_cycle"] == "year" and row['kind'] == 'base':
            values.append((text(context, "Credit allocation", "הקצאת קרדיטים"), text(context, "The displayed credits are allocated monthly, not all at once.", "הקרדיטים המוצגים מוקצים בכל חודש, ולא כולם מראש.")))
        if row['kind'] in ('storage', 'compute', 'capability'):
            values.append((text(context, 'Renewal', 'חידוש'), text(context,
                'Matches the base subscription cycle and renewal date. Adding during the period is prorated; renewal uses this full price.',
                'מחזור החיוב ומועד החידוש תואמים לבסיס. הצטרפות במהלך התקופה מחויבת יחסית; בחידוש נגבה המחיר המלא הזה.')))
        body = '<dl class="kv">' + ''.join('<dt>' + escaped(label) + '</dt><dd dir="auto">' + escaped(value) + '</dd>' for label, value in values) + '</dl>'
        if 'id' in row and 'revision' in row:
            body += '<a href="' + escaped(PATH + '/cost?' + urlencode({'price': row['id'], 'revision': row['revision']})) + '">' + text(context, 'Cost and contribution estimate', 'אומדן עלות ורווח') + '</a>'
        return body

    def draft_form(context, environment, kind, row=None):
        values = row or {}
        content = common(context, "draft") + hidden("id", values.get("id", str(uuid4()))) + hidden("expected_revision", values.get("current_revision", 0))
        content += hidden("environment", environment) + hidden("kind", kind) + '<div class="fields">'
        content += field(context, "name", values.get("name", ""))
        content += field(context, "amount", money(values["amount_minor"]) if row else "")
        content += field(context, "credits", values.get("credits", ""))
        cycles = [("once", text(context, "Once", "חד־פעמי"))] if kind in ("topup", "service") else [("month", text(context, "Monthly", "חודשי")), ("year", text(context, "Yearly", "שנתי"))]
        content += field(context, "billing_cycle", values.get("billing_cycle", cycles[0][0]), cycles)
        content += field(context, "is_public", str(values.get("is_public", False)).lower(), boolean_choices(context))
        for key in ("terms_version", "privacy_version"):
            content += field(context, key, values.get(key, ""))
        used = {"base": {"plan_id", "plan_revision"}, "capability": {"capability_id"}, "compute": {"machine_resource"}, "storage": {"storage_gib"}}.get(kind, set())
        for key in ("plan_id", "plan_revision", "capability_id", "machine_resource", "storage_gib"):
            content += field(context, key, values.get(key, "")) if key in used else hidden(key, "")
        content += field(context, "reason") + '</div><button>' + text(context, "Review draft", "הצגת הטיוטה") + '</button>'
        return '<form method="post" action="' + PATH + '/preview">' + content + '</form>'

    def publication_form(context, row):
        content = common(context, "publish") + hidden("id", row["id"]) + hidden("revision", row["revision"])
        content += hidden("expected_published_revision", row["published_revision"] or "")
        content += '<div class="fields"><label>' + text(context, "Offer status", "מצב ההצעה") + '<select name="enabled">'
        content += '<option value="true">' + text(context, "Publish this version", "פרסום גרסה זו") + '</option><option value="false">' + text(context, "Disable this price", "השבתת המחיר") + '</option></select></label>'
        content += field(context, "reason") + '</div><button>' + text(context, "Review publication", "בדיקת הפרסום") + '</button>'
        return '<form method="post" action="' + PATH + '/preview">' + content + '</form>'

    def confirmation(context, action, payload, action_id, reason, *, row=None, status=200, uncertain=False):
        body = summary(context, payload["definition"] if action == "draft" else row) if action == "draft" or row else ''
        if action == "publish":
            body += '<p>' + text(context, "Publish version" if payload["enabled"] else "Disable price at version", "פרסום גרסה" if payload["enabled"] else "השבתת מחיר בגרסה") + ' ' + str(payload["revision"]) + '</p>'
        else:
            body += '<p>' + text(context, "Save a new draft version. Existing purchases and the published version stay as they are.", "שמירת גרסת טיוטה חדשה. רכישות קיימות והגרסה המפורסמת נשארות כפי שהן.") + '</p>'
        body += '<p>' + escaped(reason) + '</p><form method="post" action="' + PATH + '/apply">'
        for key, value in {"csrf": context.csrf, "action": action, "payload": json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
                           "action_id": action_id, "reason": reason, "confirmed": "yes"}.items():
            body += hidden(key, value)
        body += '<button>' + text(context, "Retry the same operation" if uncertain else "Confirm change", "ניסיון חוזר לאותה פעולה" if uncertain else "אישור השינוי") + '</button></form>'
        return display(context, text(context, "Review sales price", "בדיקת מחיר מכירה"), body, status=status,
            message=text(context, "The result is uncertain. Retry only this same operation.", "התוצאה אינה ודאית. יש לחזור רק על אותה פעולה.") if uncertain else "")

    def problem(context, error):
        messages = {
            "sales_price_not_confirmed": ("Paddle confirmation is required before this version can be published.", "נדרש אישור התאמה מ־Paddle לפני פרסום גרסה זו."),
            "sales_price_plan_unavailable": ("Select an available personal plan version with the same monthly credits.", "יש לבחור גרסת תוכנית אישית זמינה עם אותה כמות קרדיטים חודשית."),
            "sales_price_capability_unavailable": ("Select an active professional package.", "יש לבחור חבילה מקצועית פעילה."),
            "credit_rate_unavailable": ("Configure an active rate for this machine tier first.", "יש להגדיר תחילה תעריף פעיל לדרגת המכונה."),
        }
        conflict = error.code.endswith("conflict") or error.code == "sales_price_missing"
        message = messages.get(error.code, ("The price changed. Reload and review it again.", "המחיר השתנה. יש לטעון אותו ולבדוק שוב.") if conflict else
            ("Check the amount, cycle, credits, benefit and legal versions.", "יש לבדוק את הסכום, המחזור, הקרדיטים, הזכאות וגרסאות המסמכים."))
        return display(context, text(context, "Change not applied", "השינוי לא בוצע"), '<a href="' + PATH + '">' + text(context, "Return to prices", "חזרה למחירים") + '</a>',
                       status=409 if conflict else 400, message=text(context, *message))

    @app.get(PATH)
    async def prices(request: Request):
        context, needs_mfa = await run_in_threadpool(identity, request)
        if needs_mfa:
            return RedirectResponse("/admin/mfa", 303)
        query = request.query_params
        if set(query) - {"environment", "offset", "price", "revision", "kind"} or any(len(query.getlist(key)) != 1 for key in query):
            raise BrowserFault("request_not_allowed")
        environment = query.get("environment", "sandbox")
        if environment not in ENVIRONMENTS or ("revision" in query and "price" not in query):
            raise BrowserFault("request_not_allowed")
        body = '<p>' + ' · '.join('<a href="' + escaped(link(env)) + '">' + env.title() + '</a>' for env in ENVIRONMENTS) + '</p>'
        body += '<p>' + text(context, "Preparing or publishing a price does not enable checkout. Purchases require a separate payment connection.", "הכנת מחיר או פרסומו אינן מפעילות גבייה. רכישה דורשת חיבור תשלומים נפרד.") + '</p>'
        if checkout_controls:
            body += '<p><a href="/admin/checkout">' + text(context, 'Checkout readiness and purchase policy', 'מוכנות הקופה ומדיניות רכישה') + '</a></p>'
        try:
            if "price" in query:
                row = await run_in_threadpool(catalog.get, context.access_token, query["price"], form_integer(query["revision"]) if "revision" in query else None)
                if row["environment"] != environment:
                    raise BrowserFault("request_not_allowed")
                body += summary(context, row)
                body += '<p>' + text(context, "Version", "גרסה") + ' ' + str(row["revision"]) + ' · ' + text(context, "Published version", "גרסה מפורסמת") + ' ' + str(row["published_revision"] or '—') + '</p>'
                body += '<p>' + text(context, "Offer enabled" if row["enabled"] else "Offer disabled", "ההצעה פעילה" if row["enabled"] else "ההצעה אינה פעילה") + '</p>'
                if row["provider_confirmed"]:
                    body += card(publication_form(context, row), title=text(context, "Paddle price confirmed", "מחיר Paddle אושר"))
                else:
                    body += '<p role="status">' + text(context, "Awaiting Paddle confirmation. This version cannot be published.", "ממתין לאישור התאמה מ־Paddle. אי אפשר לפרסם גרסה זו.") + '</p>'
                    if catalog_target and row['environment'] == catalog_target['environment']:
                        sync_link = PATH + '/sync?' + urlencode({'price': row['id'], 'revision': row['revision']})
                        body += '<p><a href="' + escaped(sync_link) + '">' + text(context, 'Synchronize with Paddle', 'סנכרון עם Paddle') + '</a></p>'
                if row["revision"] == row["current_revision"]:
                    body += card(draft_form(context, environment, row["kind"], row), title=text(context, "Prepare the next version", "הכנת הגרסה הבאה"))
                body += '<p><a href="' + escaped(link(environment)) + '">' + text(context, "Return to prices", "חזרה למחירים") + '</a></p>'
            elif "kind" in query:
                if query["kind"] not in KINDS:
                    raise BrowserFault("request_not_allowed")
                body += card(draft_form(context, environment, query["kind"]), title=text(context, *LABELS[query["kind"]]))
            else:
                offset = form_integer(query.get("offset", "0"))
                result = await run_in_threadpool(catalog.list, context.access_token, environment, offset)
                for row in result["rows"]:
                    links = '<a href="' + escaped(link(environment, price=row["id"])) + '">' + text(context, "Review latest version", "בדיקת הגרסה האחרונה") + '</a>'
                    if row["published_revision"]:
                        links += ' · <a href="' + escaped(link(environment, price=row["id"], revision=row["published_revision"])) + '">' + text(context, "Published version", "הגרסה המפורסמת") + '</a>'
                    state = text(context, "Published offer enabled" if row["enabled"] else "Offer disabled", "ההצעה שפורסמה פעילה" if row["enabled"] else "ההצעה אינה פעילה")
                    versions = text(context, "Latest version", "גרסה אחרונה") + ' ' + str(row["revision"]) + ' · ' + text(context, "Published version", "גרסה מפורסמת") + ' ' + str(row["published_revision"] or '—')
                    if row["revision"] != row["published_revision"]:
                        versions += ' · ' + text(context, "Latest version is a draft", "הגרסה האחרונה היא טיוטה")
                    body += card(summary(context, row) + '<p>' + versions + '</p><p>' + state + '</p>' + links, title=escaped(row["name"]))
                if not result["rows"]:
                    body += '<p>' + text(context, "No prices in this environment.", "אין מחירים בסביבה זו.") + '</p>'
                if offset:
                    body += '<a href="' + escaped(link(environment, offset=max(0, offset - 50))) + '">' + text(context, "Previous", "הקודם") + '</a> '
                if offset + len(result["rows"]) < result["total"]:
                    body += '<a href="' + escaped(link(environment, offset=offset + 50)) + '">' + text(context, "Next", "הבא") + '</a>'
                body += '<h2>' + text(context, "Create a price", "יצירת מחיר") + '</h2><p>' + ' · '.join('<a href="' + escaped(link(environment, kind=kind)) + '">' + text(context, *LABELS[kind]) + '</a>' for kind in KINDS) + '</p>'
        except AccountFault as error:
            if error.code in CATALOG_ERRORS:
                return problem(context, error)
            raise
        return display(context, text(context, "Sales prices", "מחירי מכירה") + ' · ' + environment.title(), body)

    async def authorized_form(request, expected):
        fields = await form_fields(request, origin, expected)
        context, needs_mfa = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields["csrf"]):
            raise BrowserFault("request_not_allowed")
        return fields, context, needs_mfa

    @app.post(PATH + "/preview")
    async def preview(request: Request):
        # The action chooses only a closed set of form shapes; never an RPC name.
        from urllib.parse import parse_qs
        try:
            action = parse_qs((await request.body()).decode("ascii"), max_num_fields=24).get("action", [""])[0]
        except (ValueError, UnicodeError):
            raise BrowserFault("request_not_allowed") from None
        common_fields = {"csrf", "action", "action_id", "reason", "id"}
        if action == "draft":
            expected = common_fields | (DEFINITION_FIELDS - {"amount_minor"}) | {"amount", "expected_revision"}
        elif action == "publish":
            expected = common_fields | {"revision", "expected_published_revision", "enabled"}
        else:
            raise BrowserFault("request_not_allowed")
        fields, context, needs_mfa = await authorized_form(request, expected)
        if needs_mfa:
            return RedirectResponse("/admin/mfa", 303)
        try:
            row = None
            if action == "draft":
                value = {key: fields[key] for key in DEFINITION_FIELDS - {"amount_minor"}}
                if value["is_public"] not in ("true", "false"):
                    raise AccountFault("sales_price_invalid")
                value["is_public"] = value["is_public"] == "true"
                value["amount_minor"] = amount_minor(fields["amount"])
                for key in ("plan_id", "capability_id", "machine_resource"):
                    value[key] = value[key] or None
                for key in ("plan_revision", "storage_gib"):
                    value[key] = form_integer(value[key], nullable=True)
                payload = {"id": fields["id"], "expected_revision": form_integer(fields["expected_revision"]), "definition": definition(value)}
            else:
                if fields["enabled"] not in ("true", "false"):
                    raise AccountFault("sales_price_invalid")
                payload = {"id": fields["id"], "revision": form_integer(fields["revision"]),
                           "expected_published_revision": form_integer(fields["expected_published_revision"], nullable=True), "enabled": fields["enabled"] == "true"}
            action_arguments(action, payload, fields["action_id"], fields["reason"])
            if action == "publish" or payload["expected_revision"]:
                row = await run_in_threadpool(catalog.get, context.access_token, payload["id"], payload.get("revision"))
                if action == "publish":
                    if not row["provider_confirmed"]:
                        raise AccountFault("sales_price_not_confirmed")
                    if row["published_revision"] != payload["expected_published_revision"]:
                        raise AccountFault("sales_price_publication_conflict")
                elif row["revision"] != payload["expected_revision"] or any(row[key] != payload["definition"][key] for key in ("environment", "kind")):
                    raise AccountFault("sales_price_revision_conflict")
        except AccountFault as error:
            if error.code in CATALOG_ERRORS or error.code == "account_response_invalid":
                return problem(context, error)
            raise
        return confirmation(context, action, payload, fields["action_id"], fields["reason"], row=row)

    @app.post(PATH + "/apply")
    async def apply(request: Request):
        fields, context, needs_mfa = await authorized_form(request, {"csrf", "action", "payload", "action_id", "reason", "confirmed"})
        if needs_mfa:
            return RedirectResponse("/admin/mfa", 303)
        if fields["confirmed"] != "yes":
            raise BrowserFault("request_not_allowed")
        try:
            payload = json.loads(fields["payload"])
        except ValueError:
            raise BrowserFault("request_not_allowed") from None
        try:
            result = await run_in_threadpool(catalog.apply, context.access_token, fields["action"], payload, fields["action_id"], fields["reason"])
        except AccountFault as error:
            if error.code in CATALOG_ERRORS:
                return problem(context, error)
            if error.code not in {"account_service_unavailable", "account_response_invalid"}:
                raise
            try:
                receipt = await run_in_threadpool(catalog.operation, context.access_token, fields["action"], payload, fields["action_id"], fields["reason"])
                if receipt["state"] == "committed":
                    result = receipt["result"]
                else:
                    return confirmation(context, fields["action"], payload, fields["action_id"], fields["reason"], status=503, uncertain=True)
            except AccountFault as receipt_error:
                if receipt_error.code not in {"account_service_unavailable", "account_response_invalid"}:
                    raise
                return confirmation(context, fields["action"], payload, fields["action_id"], fields["reason"], status=503, uncertain=True)
        return RedirectResponse(link(result["environment"], price=result["id"]), 303)
