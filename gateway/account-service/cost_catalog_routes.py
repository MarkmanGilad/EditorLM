"""Reviewable provider-cost inputs through existing administrator MFA and CSRF."""
from datetime import date, datetime, timezone
import re
from urllib.parse import urlencode
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault, identifier
from admin_routes import escaped, hidden
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from cost_catalog import CostCatalog, KINDS, definition
from site_layout import admin_shell, card, text

PATH = '/admin/cost-prices'
LABELS = {'machine': ('Azure machine', 'מכונת Azure'), 'disk': ('Azure disk', 'דיסק Azure'),
          'embedding': ('Embedding', 'הטמעה'), 'ocr': ('OCR', 'OCR'), 'paddle': ('Payment fee', 'עמלת תשלום')}
FIELDS = {'csrf', 'quote_id', 'expected_revision', 'action_id', 'reason', 'kind', 'resource', 'region', 'provider_sku',
          'price_usd', 'quantity', 'capacity_gib', 'fee_percent', 'fee_base', 'source_reference', 'source_date', 'enabled'}


def decimal_units(value, scale):
    if not isinstance(value, str) or not re.fullmatch(r'(0|[1-9][0-9]{0,11})(?:\.[0-9]{1,' + str(scale) + r'})?', value):
        raise BrowserFault('request_not_allowed')
    whole, _, tail = value.partition('.')
    return int(whole) * 10 ** scale + int(tail.ljust(scale, '0'))


def decimal_text(value, scale):
    whole, tail = divmod(value, 10 ** scale)
    fraction = str(tail).zfill(scale).rstrip('0')
    return str(whole) + ('.' + fraction if fraction else '')


def proposal(fields):
    kind = fields['kind']
    if kind not in KINDS or fields['enabled'] not in {'true', 'false'}: raise BrowserFault('request_not_allowed')
    price = decimal_units(fields['price_usd'], 6)
    measure = {'embedding': 'tokens', 'ocr': 'pages', 'paddle': 'transaction'}.get(kind, 'microseconds')
    if kind in {'machine', 'disk'}:
        basis = decimal_units(fields['quantity'], 6) * 3600  # input hours -> microseconds
    else:
        if not re.fullmatch(r'[1-9][0-9]{0,17}', fields['quantity']): raise BrowserFault('request_not_allowed')
        basis = int(fields['quantity'])
    capacity = None
    if kind == 'disk':
        if not re.fullmatch(r'[1-9][0-9]{0,9}', fields['capacity_gib']): raise BrowserFault('request_not_allowed')
        capacity = int(fields['capacity_gib'])
    elif fields['capacity_gib']: raise BrowserFault('request_not_allowed')
    percent, base = None, None
    if kind == 'paddle': percent, base = decimal_units(fields['fee_percent'], 2), fields['fee_base']
    elif fields['fee_percent'] or fields['fee_base']: raise BrowserFault('request_not_allowed')
    value = definition(dict(kind=kind, resource=fields['resource'], region=fields['region'], provider_sku=fields['provider_sku'],
        measure=measure, cost_microusd=str(price), basis_quantity=str(basis), capacity_gib=capacity,
        fee_basis_points=percent, fee_base=base, source_reference=fields['source_reference'], source_date=fields['source_date'],
        enabled=fields['enabled'] == 'true'))
    if date.fromisoformat(value['source_date']) > datetime.now(timezone.utc).date(): raise BrowserFault('request_not_allowed')
    return value


def register_cost_catalog_routes(app, sessions, gateway, origin, page):
    if getattr(gateway, 'ledger_unit', None) != 'microcredits': return
    catalog = CostCatalog(gateway)

    def identity(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ''))
        return context, gateway.admin_context(context.access_token)

    def display(context, body, status=200):
        return page(text(context, 'Provider cost prices', 'מחירי עלות ספקים'), '', locale=context.locale,
                    form=body, status=status, wide=True, nav=admin_shell(context, None))

    def input_(context, name, en, he, value='', maximum=120):
        return '<label>' + text(context, en, he) + '<input required name="' + name + '" maxlength="' + str(maximum) + '" value="' + escaped(str(value)) + '"></label>'

    def description(context, value):
        kind = value['kind']; basis = int(value['basis_quantity'])
        quantity = decimal_text(basis // 3600, 6) if kind in {'machine', 'disk'} and basis % 3600 == 0 else str(basis)
        unit = text(context, 'hours', 'שעות') if kind in {'machine', 'disk'} and basis % 3600 == 0 else value['measure']
        pairs = [(text(context, 'Type', 'סוג'), text(context, *LABELS[kind])), ('USD', decimal_text(int(value['cost_microusd']), 6)),
                 (text(context, 'Per quantity', 'לכמות'), quantity + ' ' + unit),
                 (text(context, 'Resource', 'משאב'), value['resource']), (text(context, 'Region', 'אזור'), value['region']),
                 (text(context, 'Provider SKU / model', 'מק״ט / מודל ספק'), value['provider_sku']),
                 (text(context, 'Source', 'מקור'), value['source_reference']), (text(context, 'Source date', 'תאריך המקור'), value['source_date']),
                 (text(context, 'Enabled', 'פעיל'), text(context, 'Yes', 'כן') if value['enabled'] else text(context, 'No', 'לא'))]
        if kind == 'disk': pairs.append(('GiB', str(value['capacity_gib'])))
        if kind == 'paddle': pairs += [('%', decimal_text(value['fee_basis_points'], 2)),
            (text(context, 'Percentage base', 'בסיס האחוז'), text(context, 'Gross including tax', 'ברוטו כולל מס') if value['fee_base'] == 'gross' else text(context, 'Net excluding tax', 'נטו ללא מס'))]
        return '<dl class="kv">' + ''.join('<dt>' + escaped(k) + '</dt><dd>' + escaped(v) + '</dd>' for k, v in pairs) + '</dl>'

    def confirmation(context, fields, value, *, uncertain=False):
        body = description(context, value) + '<p>' + escaped(fields['reason']) + '</p>'
        body += '<p>' + text(context, 'Applies to future cost observations. Customer prices and balances do not change.',
                             'חל על תצפיות עלות עתידיות. מחירי הלקוח והיתרות אינם משתנים.') + '</p>'
        if uncertain: body += '<p>' + text(context, 'The outcome is uncertain. Retry this same operation to recover its receipt.',
                                           'התוצאה אינה ידועה. נסה שוב את אותה פעולה לשחזור הקבלה.') + '</p>'
        body += '<form method="post" action="' + PATH + '/commit">' + ''.join(hidden(k, v) for k, v in fields.items())
        body += '<button>' + text(context, 'Confirm cost price', 'אישור מחיר העלות') + '</button></form>'
        return display(context, card(body), 503 if uncertain else 200)

    @app.get(PATH)
    async def view(request: Request):
        context, mfa = await run_in_threadpool(identity, request)
        if mfa: return RedirectResponse('/admin/mfa', 303)
        params = request.query_params
        if set(params) - {'id', 'kind', 'offset'} or any(len(params.getlist(k)) != 1 for k in params): raise BrowserFault('request_not_allowed')
        try: chosen = identifier(params['id']) if params.get('id') else None
        except AccountFault: raise BrowserFault('request_not_allowed') from None
        raw_offset = params.get('offset', '0')
        if not re.fullmatch(r'0|[1-9][0-9]{0,6}', raw_offset) or int(raw_offset) > 1000000: raise BrowserFault('request_not_allowed')
        offset = int(raw_offset)
        records = await run_in_threadpool(catalog.get, context.access_token, chosen, offset)
        current = records['rows'][0] if chosen and offset == 0 and records['rows'] else None
        kind = current['definition']['kind'] if current else params.get('kind', 'machine')
        if kind not in KINDS: raise BrowserFault('request_not_allowed')
        body = '<p>' + text(context,
            'Enter prices from a reviewed supplier quote or bill in USD. No supplier is contacted. Record the source and date; an absent price is unknown, not zero. These are internal estimates and do not change customer credits.',
            'הזן מחירי USD מהצעת ספק או מחשבון שנבדקו. אין פנייה לספק. ציין מקור ותאריך; מחיר חסר הוא מידע לא ידוע, ולא אפס. אלה אומדנים פנימיים שאינם משנים קרדיטים של לקוח.') + '</p><p>'
        for candidate in KINDS:
            body += '<a href="' + PATH + '?kind=' + candidate + '">' + text(context, *LABELS[candidate]) + '</a> · '
        body += '</p>'
        if not chosen or offset == 0:
            value = current['definition'] if current else {}
            fields = {'csrf': context.csrf, 'quote_id': chosen or str(uuid4()), 'expected_revision': current['revision'] if current else 0,
                      'action_id': str(uuid4()), 'kind': kind}
            form = '<form method="post" action="' + PATH + '/preview">' + ''.join(hidden(k, v) for k, v in fields.items())
            for name, en, he in [('resource', 'Resource key / machine tier', 'מזהה משאב / דרגת מכונה'), ('region', 'Provider region (or global for OCR)', 'אזור ספק (או global ל־OCR)')]:
                if current: form += hidden(name, value[name]) + '<p>' + text(context, en, he) + ': ' + escaped(value[name]) + '</p>'
                elif name == 'region' and kind in {'embedding', 'paddle'}: form += hidden(name, 'global')
                else: form += input_(context, name, en, he, maximum=80 if name == 'resource' else 40)
            form += input_(context, 'provider_sku', 'Provider SKU / model', 'מק״ט / מודל ספק', value.get('provider_sku', ''))
            form += input_(context, 'price_usd', 'Fixed fee (USD)' if kind == 'paddle' else 'Cost (USD)',
                           'עמלה קבועה (USD)' if kind == 'paddle' else 'עלות (USD)', decimal_text(int(value['cost_microusd']), 6) if value else '', 19)
            if kind == 'paddle': form += hidden('quantity', '1')
            else:
                quantity = value.get('basis_quantity', '')
                if quantity and kind in {'machine', 'disk'}:
                    if int(quantity) % 3600: raise AccountFault('account_response_invalid')
                    quantity = decimal_text(int(quantity) // 3600, 6)
                label = ('Hours covered by this price', 'מספר השעות שמכוסות במחיר') if kind in {'machine', 'disk'} else (
                    ('Tokens covered by this price', 'מספר הטוקנים שמכוסים במחיר') if kind == 'embedding' else ('Pages covered by this price', 'מספר העמודים שמכוסים במחיר'))
                form += input_(context, 'quantity', *label, quantity, 19)
            if kind == 'disk': form += input_(context, 'capacity_gib', 'Billed disk size (GiB)', 'גודל הדיסק לחיוב (GiB)', value.get('capacity_gib', ''), 10)
            else: form += hidden('capacity_gib', '')
            if kind == 'paddle':
                form += input_(context, 'fee_percent', 'Percentage fee (%)', 'עמלה באחוזים (%)', decimal_text(value['fee_basis_points'], 2) if value else '', 6)
                form += '<label>' + text(context, 'Percentage base from the supplier terms', 'בסיס האחוז לפי תנאי הספק') + '<select name="fee_base" required><option value=""></option>'
                for key, en, he in [('gross', 'Gross including tax', 'ברוטו כולל מס'), ('net', 'Net excluding tax', 'נטו ללא מס')]:
                    form += '<option value="' + key + '"' + (' selected' if value.get('fee_base') == key else '') + '>' + text(context, en, he) + '</option>'
                form += '</select></label>'
            else: form += hidden('fee_percent', '') + hidden('fee_base', '')
            for name, en, he, length in [('source_reference', 'Source reference', 'הפניה למקור', 500), ('source_date', 'Source date (YYYY-MM-DD)', 'תאריך המקור (YYYY-MM-DD)', 10)]:
                form += input_(context, name, en, he, value.get(name, ''), length)
            form += '<label>' + text(context, 'Use for future estimates', 'לשימוש באומדנים עתידיים') + '<select name="enabled">'
            for key, en, he in [('true', 'Enabled', 'פעיל'), ('false', 'Disabled', 'מושבת')]:
                form += '<option value="' + key + '"' + (' selected' if str(value.get('enabled', True)).lower() == key else '') + '>' + text(context, en, he) + '</option>'
            form += '</select></label>' + input_(context, 'reason', 'Reason', 'סיבה', maximum=300)
            form += '<button>' + text(context, 'Review price', 'הצגת המחיר לאישור') + '</button></form>'
            body += card(form)
        for item in records['rows']:
            body += '<details><summary>' + text(context, *LABELS[item['definition']['kind']]) + ' — ' + escaped(item['definition']['resource']) + ' · ' + str(item['revision']) + '</summary>'
            body += description(context, item['definition']) + '<p>' + escaped(item['effective_at']) + ' · ' + escaped(item['reason']) + '</p>'
            body += '<a href="' + PATH + '?id=' + item['quote_id'] + '">' + text(context, 'Edit and history', 'עריכה והיסטוריה') + '</a></details>'
        for target, en, he in [(max(0, offset - 50), 'Previous', 'הקודם'), (offset + 50, 'Next', 'הבא')]:
            if (target < offset or target < records['total']) and target != offset:
                body += '<a href="' + PATH + '?' + urlencode({'offset': target, **({'id': chosen} if chosen else {'kind': kind})}) + '">' + text(context, en, he) + '</a> '
        return display(context, body)

    async def read_form(request):
        fields = await form_fields(request, origin, FIELDS)
        context, mfa = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields['csrf']): raise BrowserFault('request_not_allowed')
        if not re.fullmatch(r'0|[1-9][0-9]{0,9}', fields['expected_revision']) or int(fields['expected_revision']) >= 2147483647:
            raise BrowserFault('request_not_allowed')
        if not 1 <= len(fields['reason'].strip()) <= 300: raise BrowserFault('request_not_allowed')
        identifier(fields['quote_id']); identifier(fields['action_id'])
        return context, mfa, fields, proposal(fields)

    @app.post(PATH + '/preview')
    async def preview(request: Request):
        context, mfa, fields, value = await read_form(request)
        if mfa: return RedirectResponse('/admin/mfa', 303)
        if int(fields['expected_revision']):
            current = await run_in_threadpool(catalog.get, context.access_token, fields['quote_id'])
            if current['rows'][0]['revision'] != int(fields['expected_revision']): raise AccountFault('cost_quote_conflict')
        return confirmation(context, fields, value)

    @app.post(PATH + '/commit')
    async def commit(request: Request):
        context, mfa, fields, value = await read_form(request)
        if mfa: return RedirectResponse('/admin/mfa', 303)
        try:
            await run_in_threadpool(catalog.put, context.access_token, fields['quote_id'], int(fields['expected_revision']), value, fields['action_id'], fields['reason'])
        except AccountFault as error:
            if error.code not in {'account_service_unavailable', 'account_response_invalid'}: raise
            return confirmation(context, fields, value, uncertain=True)
        return RedirectResponse(PATH + '?id=' + fields['quote_id'], 303)
