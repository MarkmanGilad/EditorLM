"""Read-only cost scenarios beside administrator sales prices."""
from datetime import date
import re
from urllib.parse import urlencode

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault
from admin_routes import escaped, hidden
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from cost_catalog_routes import decimal_text, decimal_units
from offer_costs import EstimateUnavailable, estimate, estimate_addon, read_inputs, read_addon_inputs
from sales_catalog import SalesCatalog
from site_layout import admin_shell, card, text

PATH = '/admin/sales-prices/cost'
FIELDS = {'csrf', 'price', 'revision', 'base_price', 'start', 'tax_percent', 'azure_region', 'ocr_region',
          'os_disk', 'data_disk', 'payment_fee', 'topup_deployment', 'topup_machine'}


def money(value, *, downward=False):
    units = value.numerator // value.denominator if downward else -(-value.numerator // value.denominator)
    return ('-' if units < 0 else '') + decimal_text(abs(units), 6) + ' USD'


def register_offer_cost_routes(app, sessions, gateway, origin, page):
    if getattr(gateway, 'ledger_unit', None) != 'microcredits': return

    def identity(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ''))
        return context, gateway.admin_context(context.access_token)

    def revision(value):
        if not isinstance(value, str) or not re.fullmatch(r'[1-9][0-9]{0,9}', value) or int(value) > 2147483647:
            raise BrowserFault('request_not_allowed')
        return int(value)

    def display(context, inputs, fields, result=None, missing=(), base_options=(), base_page=None):
        sale = inputs['sale']
        addon = sale['kind'] in ('storage', 'compute', 'capability')
        body = '<p>' + escaped(sale['name']) + ' · ' + text(context, 'Version', 'גרסה') + ' ' + str(sale['revision']) + '</p>'
        body += '<p>' + text(context,
            'Planning estimate at current rates, before fixed overhead, support, refunds and storage after paid coverage. It is not an invoice or net profit. Tax is an explicit scenario input.',
            'אומדן לתכנון במחירים הנוכחיים, לפני הוצאות קבועות, תמיכה, החזרים ואחסון לאחר הזכאות ששולמה. אינו חשבונית או רווח נקי. המס הוא נתון מפורש של התרחיש.') + '</p>'
        if sale['kind'] == 'service':
            body += '<p>' + text(context, 'Setup and support need a separate labor-cost estimate.',
                                'הקמה ותמיכה דורשות אומדן נפרד של עלות העבודה.') + '</p>'
        else:
            form = '<form method="post" action="' + PATH + '">' + hidden('csrf', context.csrf) + hidden('price', sale['id']) + hidden('revision', sale['revision'])
            def field(name, en, he, required=True):
                return '<label>' + text(context, en, he) + '<input name="' + name + '"' + (' required' if required else '') + ' maxlength="120" value="' + escaped(fields.get(name, '')) + '"></label>'
            def choose(name, en, he, choices):
                return '<label>' + text(context, en, he) + '<select name="' + name + '"><option value="">—</option>' + ''.join(
                    '<option value="' + escaped(key) + '"' + (' selected' if fields.get(name) == key else '') + '>' + escaped(label) + '</option>' for key, label in choices) + '</select></label>'
            if addon:
                form += choose('base_price', 'Base subscription for this scenario', 'מנוי בסיס לתרחיש זה',
                    [(r['id'] + ':' + str(r['revision']), r['name'] + ' · ' + text(context, 'Version', 'גרסה') + ' ' + str(r['revision'])) for r in base_options])
                body += '<p>' + text(context, 'Estimate for base plus this add-on over a full aligned renewal, with one combined payment. It does not estimate the prorated initial purchase or isolate the add-on profit.',
                    'אומדן לבסיס ולתוספת יחד בחידוש מלא ומתואם, בתשלום משולב אחד. אינו מחשב רכישה ראשונית יחסית או רווח נפרד לתוספת.') + '</p>'
                if base_page is not None:
                    for offset, label in [(max(0, base_page['offset'] - 100), text(context, 'Previous base prices', 'מחירי בסיס קודמים')),
                                          (base_page['offset'] + 100, text(context, 'More base prices', 'מחירי בסיס נוספים'))]:
                        if offset != base_page['offset'] and (offset < base_page['offset'] or offset < base_page['total']):
                            body += '<a href="' + escaped(PATH + '?' + urlencode({'price': sale['id'], 'revision': sale['revision'], 'base_offset': offset})) + '">' + label + '</a> '
            else: form += hidden('base_price', '')
            if sale['kind'] != 'topup':
                form += field('start', 'Coverage start (YYYY-MM-DD)', 'תחילת התקופה (YYYY-MM-DD)')
                form += hidden('topup_deployment', '') + hidden('topup_machine', '')
                body += '<p>' + text(context, 'Cloud disks are estimated for the full paid period. Earlier archiving can lower the cost.',
                                    'דיסקים בענן נאמדים לכל התקופה ששולמה. ארכוב מוקדם יכול להקטין את העלות.') + '</p>'
            else:
                form += hidden('start', '')
                form += choose('topup_deployment', 'Deployment', 'יעד פריסה', [('cloud', text(context, 'EditorLM cloud', 'ענן EditorLM')), ('customer', text(context, 'Customer infrastructure', 'תשתית הלקוח'))])
                form += choose('topup_machine', 'Machine tier for cloud', 'דרגת מכונה בענן', [(r['resource'], r['resource']) for r in inputs['credit_rates'] if r['kind'] == 'machine' and r['enabled']])
                body += '<p>' + text(context, 'Top-up cost is incremental: it adds no disks or coverage. Credits do not expire; current prices are a scenario, not a future price guarantee.',
                                    'עלות הטעינה היא תוספתית: אינה מוסיפה דיסקים או זכאות. הקרדיטים אינם פוקעים; המחירים הנוכחיים הם תרחיש ולא הבטחה למחיר עתידי.') + '</p>'
            form += field('tax_percent', 'Tax percentage included in sale price', 'אחוז המס הכלול במחיר המכירה')
            form += field('azure_region', 'Azure region (cloud only)', 'אזור Azure (בענן בלבד)', False)
            form += field('ocr_region', 'OCR provider region (if enabled)', 'אזור ספק OCR (אם פעיל)', False)
            quotes = [q['definition'] for q in inputs['cost_quotes'] if q['definition']['enabled']]
            disks = sorted({(q['resource'], q['resource'] + ' · ' + q['region'] + ' · ' + str(q['capacity_gib']) + ' GiB') for q in quotes if q['kind'] == 'disk'})
            if addon or sale['kind'] == 'base' and inputs['plan']['deployment'] == 'cloud':
                form += choose('os_disk', 'System disk price', 'מחיר דיסק מערכת', disks)
                form += choose('data_disk', 'Document disk price', 'מחיר דיסק מסמכים', disks)
            else: form += hidden('os_disk', '') + hidden('data_disk', '')
            form += choose('payment_fee', 'Payment fee quote', 'תעריף עמלת תשלום', [(q['resource'], q['resource']) for q in quotes if q['kind'] == 'paddle'])
            form += '<button>' + text(context, 'Calculate estimate', 'חישוב אומדן') + '</button></form>'
            body += card(form)
        if missing:
            body += '<p>' + text(context, 'Estimate unavailable. Complete the following price or scenario data:', 'לא ניתן לחשב אומדן. יש להשלים את נתוני המחיר או התרחיש הבאים:') + '</p><ul>'
            labels = {
                'catalog_incomplete': ('The catalog exceeds the calculation limit.', 'המחירון חורג ממגבלת החישוב.'),
                'deployment_required': ('Select the deployment.', 'יש לבחור יעד פריסה.'),
                'embedding_rate': ('An active embedding credit rate is required.', 'נדרש תעריף קרדיטים פעיל להטמעה.'),
                'data_disk_capacity': ('The selected disk is smaller than the plan entitlement.', 'הדיסק שנבחר קטן מהמכסה בתוכנית.'),
                'addon_base_scenario_required': ('An associated base scenario is required.', 'נדרש תרחיש של תוכנית הבסיס המשויכת.'),
                'renewal_cycles_differ': ('Choose base and addon prices with the same billing cycle.', 'יש לבחור מחירי בסיס ותוספת באותו מחזור חיוב.'),
                'cloud_addon_requires_cloud_base': ('A compute or storage addon requires an EditorLM cloud base.', 'תוספת מכונה או אחסון דורשת בסיס בענן EditorLM.'),
                'machine_rate': ('Active machine credit rate', 'תעריף קרדיטים פעיל למכונה'),
                'machine': ('Machine cost price', 'מחיר עלות מכונה'), 'disk': ('Disk cost price', 'מחיר עלות דיסק'),
                'embedding': ('Embedding cost price', 'מחיר עלות הטמעה'), 'ocr': ('OCR cost price', 'מחיר עלות OCR'),
                'paddle': ('Payment fee price', 'מחיר עמלת תשלום')}
            for item in missing:
                key, separator, detail = item.partition(':')
                label = text(context, *labels[key]) if key in labels else key
                body += '<li>' + escaped(label + (' · ' + detail.replace(':', ' · ') if separator else '')) + '</li>'
            body += '</ul>'
        if result is not None:
            if result.get('combined_renewal'):
                body += '<h2>' + text(context, 'Base and addon together', 'הבסיס והתוספת יחד') + '</h2><ul>'
                for offer in result['source_offers']:
                    body += '<li>' + escaped(offer['name']) + ' · ' + text(context, 'Version', 'גרסה') + ' ' + str(offer['revision']) + '</li>'
                body += '</ul>'
                if result['deployment'] == 'cloud':
                    body += '<p>' + escaped(result['machine_resource']) + ' · ' + str(result['disk_gib']) + ' GiB</p>'
            values = [('Gross sale', 'מחיר כולל מס', result['gross_microusd'], False),
                      ('Net sale excluding tax', 'הכנסה ללא מס', result['net_microusd'], True),
                      ('Full shared credit allocation, upper estimate', 'אומדן עליון לניצול ההקצאה המשותפת', result['usage_microusd'], False)]
            for role, cost in result['disks']:
                values.append(('System disk' if role == 'os' else 'Document disk', 'דיסק מערכת' if role == 'os' else 'דיסק מסמכים', cost, False))
            values += [('Payment fee', 'עמלת תשלום', result['fee_microusd'], False),
                       ('Total estimated direct cost', 'סך אומדן העלות הישירה', result['total_microusd'], False),
                       ('Estimated contribution before other expenses', 'רווח משוער לפני הוצאות נוספות', result['contribution_microusd'], True)]
            body += card('<dl class="kv">' + ''.join('<dt>' + text(context, en, he) + '</dt><dd>' + money(value, downward=down) + '</dd>' for en, he, value, down in values) + '</dl>')
            body += '<p>' + text(context, 'Calculated from snapshot', 'חושב לפי נתוני') + ' ' + escaped(result['as_of']) + '</p>'
            body += '<p>' + text(context, 'The allocation is shared by machine time, embedding and OCR. Annual subscriptions repeat it each month and include one payment fee. Components are rounded only for display.',
                                'ההקצאה משותפת לזמן מכונה, הטמעה ו־OCR. במנוי שנתי היא חוזרת מדי חודש ונכללת עמלת תשלום אחת. הרכיבים מעוגלים רק לתצוגה.') + '</p>'
            body += '<ul>'
            for quote in result['evidence']:
                value = quote['definition']
                body += '<li>' + escaped(value['kind'] + ' / ' + value['resource'] + ' / ' + value['region'] + ' · ' + value['provider_sku'])
                body += ' · ' + text(context, 'Version', 'גרסה') + ' ' + str(quote['revision']) + ' · ' + escaped(value['source_date'] + ' · ' + value['source_reference']) + '</li>'
            body += '</ul>'
            rates = {(q.kind, q.resource, q.credit_revision) for allocation in result['allocations'] for q, _, _ in allocation.components}
            body += '<p>' + text(context, 'Customer rate versions used in the maximum-cost mix:', 'גרסאות תעריפי הלקוח ששימשו בתמהיל העלות המרבית:') + ' '
            body += escaped('; '.join(kind + ' / ' + resource + ' · ' + str(rev) for kind, resource, rev in sorted(rates))) + '</p>'
        back = '/admin/sales-prices?' + urlencode({'environment': sale['environment'], 'price': sale['id'], 'revision': sale['revision']})
        body += '<p><a href="' + escaped(back) + '">' + text(context, 'Return to price', 'חזרה למחיר') + '</a> · <a href="/admin/cost-prices">' + text(context, 'Provider cost prices', 'מחירי עלות ספקים') + '</a></p>'
        return page(text(context, 'Cost and contribution estimate', 'אומדן עלות ורווח'), '', locale=context.locale,
                    form=body, wide=True, nav=admin_shell(context, None))

    @app.get(PATH)
    async def get(request: Request):
        query = request.query_params
        if not {'price', 'revision'} <= set(query) or set(query) - {'price', 'revision', 'base_offset'} or any(len(query.getlist(k)) != 1 for k in query): raise BrowserFault('request_not_allowed')
        context, mfa = await run_in_threadpool(identity, request)
        if mfa: return RedirectResponse('/admin/mfa', 303)
        inputs = await run_in_threadpool(read_inputs, gateway, context.access_token, query['price'], revision(query['revision']))
        base_options, base_page = [], None
        if inputs['sale']['kind'] in ('compute', 'storage', 'capability'):
            offset = query.get('base_offset', '0')
            if not re.fullmatch(r'0|[1-9][0-9]{0,6}', offset) or int(offset) > 1000000: raise BrowserFault('request_not_allowed')
            base_page = await run_in_threadpool(SalesCatalog(gateway).list, context.access_token, inputs['sale']['environment'], int(offset), 100)
            base_options = [r for r in base_page['rows'] if r['kind'] == 'base']
        elif 'base_offset' in query: raise BrowserFault('request_not_allowed')
        return display(context, inputs, {}, base_options=base_options, base_page=base_page)

    @app.post(PATH)
    async def calculate(request: Request):
        fields = await form_fields(request, origin, FIELDS)
        context, mfa = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields['csrf']): raise BrowserFault('request_not_allowed')
        if mfa: return RedirectResponse('/admin/mfa', 303)
        combined, base_options = None, []
        if fields['base_price']:
            base_id, separator, base_revision = fields['base_price'].partition(':')
            if not separator: raise BrowserFault('request_not_allowed')
            combined = await run_in_threadpool(read_addon_inputs, gateway, context.access_token, fields['price'], revision(fields['revision']), base_id, revision(base_revision))
            inputs = combined['addon']; base_options = [combined['base']['sale']]
        else: inputs = await run_in_threadpool(read_inputs, gateway, context.access_token, fields['price'], revision(fields['revision']))
        try:
            result = (estimate_addon if combined else estimate)(combined or inputs, start=date.fromisoformat(fields['start']) if fields['start'] else None,
                tax_basis_points=decimal_units(fields['tax_percent'], 2),
                **{k: fields[k] for k in ('azure_region', 'ocr_region', 'os_disk', 'data_disk', 'payment_fee', 'topup_deployment', 'topup_machine')})
        except EstimateUnavailable as error: return display(context, inputs, fields, missing=error.missing, base_options=base_options)
        except ValueError: return display(context, inputs, fields, missing=(text(context, 'Check dates, tax and deployment inputs.', 'יש לבדוק את התאריך, המס ונתוני התשתית.'),), base_options=base_options)
        return display(context, inputs, fields, result, base_options=base_options)
