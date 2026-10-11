"""Reviewed catalog actions in the account site's existing administrator shell."""
from urllib.parse import urlencode
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse
import psycopg

from account_gateway import AccountFault, identifier
from admin_routes import escaped, hidden
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from paddle_api import PaddleFault, provider_id
from paddle_catalog import TAX_CATEGORIES
from sales_admin_routes import form_integer, money
from site_layout import admin_shell, text


PATH = '/admin/sales-prices/sync'
PREPARE_FIELDS = {'csrf', 'price', 'revision', 'sha256', 'mode', 'tax_category', 'product', 'provider_price', 'action_id', 'reason'}


def register_catalog_sync_routes(app, sessions, service, origin, page):
    if service is None:
        return

    def display(context, body, status=200):
        title = text(context, 'Paddle catalog', 'קטלוג Paddle')
        return page(title, '', form=body, status=status, locale=context.locale, wide=True, nav=admin_shell(context, None))

    def link(item):
        return PATH + '?' + urlencode({'price': item['price_id'], 'revision': item['revision']})

    def summary(context, row, tax=None):
        values = [(text(context, 'Environment', 'סביבה'), row['environment']),
            (text(context, 'Name', 'שם'), row['name']), (text(context, 'Version', 'גרסה'), str(row['revision'])),
            (text(context, 'Price in USD, including tax', 'מחיר בדולר, כולל מס'), money(row['amount_minor'])),
            (text(context, 'Billing cycle', 'מחזור חיוב'), row['billing_cycle']),
            (text(context, 'Credits', 'קרדיטים'), row['credits'])]
        if tax:
            values.append((text(context, 'Paddle tax category', 'קטגוריית מס ב־Paddle'), tax))
        return '<dl class="kv">' + ''.join('<dt>' + escaped(k) + '</dt><dd dir="auto">' + escaped(v) + '</dd>' for k, v in values) + '</dl>'

    def action_form(context, item, action, label, **values):
        fields = {'csrf': context.csrf, 'operation': item['id'], 'action': action, 'receipt_id': str(uuid4()), **values}
        return '<form method="post" action="' + PATH + '/action">' + ''.join(hidden(k, v) for k, v in fields.items()) + '<button>' + label + '</button></form>'

    def operation_page(context, item, *, inventory=None):
        body = summary(context, item['proposal'], item['tax_category'])
        body += '<p>' + text(context, 'These actions neither publish an offer nor enable checkout.', 'פעולות אלו אינן מפרסמות הצעה ואינן מפעילות גבייה.') + '</p>'
        state = item['state']
        if state == 'confirmed':
            body += '<p role="status">' + text(context, 'Paddle product and price verified. Review publication on the price page.', 'המוצר והמחיר אומתו מול Paddle. ניתן לבדוק את הפרסום בדף המחיר.') + '</p>'
        elif state in {'prepared', 'product_rejected', 'product_ready', 'price_rejected'}:
            if state.endswith('_rejected'):
                body += '<p>' + text(context, 'Paddle rejected the previous creation. Review the configuration before authorizing a new attempt.', 'Paddle דחה את היצירה הקודמת. יש לבדוק את ההגדרות לפני אישור ניסיון חדש.') + '</p>'
            stage = 'product' if state in {'prepared', 'product_rejected'} else 'price'
            body += action_form(context, item, stage, text(context, 'Create product in Paddle' if stage == 'product' else 'Create price in Paddle',
                'יצירת מוצר ב־Paddle' if stage == 'product' else 'יצירת מחיר ב־Paddle'))
        elif state == 'verify_ready':
            body += '<p>' + escaped(item['product_id']) + '<br>' + escaped(item['provider_price_id']) + '</p>'
            body += action_form(context, item, 'confirm', text(context, 'Read and verify product and price', 'קריאה ואימות של המוצר והמחיר'))
        else:
            body += '<p role="status">' + text(context,
                'Creation is unresolved. Find the existing item in Paddle. An empty search does not permit another creation.',
                'תוצאת היצירה אינה ידועה. יש לאתר את הפריט הקיים ב־Paddle. חיפוש ללא תוצאות אינו מתיר יצירה נוספת.') + '</p>'
            body += action_form(context, item, 'inventory', text(context, 'Search Paddle catalog', 'חיפוש בקטלוג Paddle'), after='')
            if inventory is not None:
                for candidate in inventory['candidates']:
                    body += '<p>' + escaped(candidate) + '</p>'
                    body += action_form(context, item, 'recover', text(context, 'Read and verify this item', 'קריאה ואימות של פריט זה'), candidate=candidate)
                if not inventory['candidates']:
                    body += '<p>' + text(context, 'No matching active item on this page.', 'אין פריט פעיל תואם בעמוד זה.') + '</p>'
                if inventory['next_after']:
                    body += action_form(context, item, 'inventory', text(context, 'Next page', 'העמוד הבא'), after=inventory['next_after'])
        body += '<p><a href="' + escaped(link(item)) + '">' + text(context, 'Reload current status', 'טעינת המצב הנוכחי') + '</a></p>'
        price_link = '/admin/sales-prices?' + urlencode({'environment': item['target']['environment'], 'price': item['price_id'], 'revision': item['revision']})
        body += '<p><a href="' + escaped(price_link) + '">' + text(context, 'Return to price', 'חזרה למחיר') + '</a></p>'
        return display(context, body)

    def problem(context, error, item=None):
        if isinstance(error, AccountFault) and error.code in {'admin_required', 'browser_sign_in_required'}:
            raise error
        if isinstance(error, AccountFault) and error.code == 'admin_mfa_required':
            return RedirectResponse('/admin/mfa', 303)
        body = '<p>' + text(context,
            'The action could not be confirmed. Reload the recorded status before continuing. Creation is not retried automatically.',
            'לא ניתן לאשר את תוצאת הפעולה. יש לטעון את המצב הרשום לפני המשך. היצירה אינה נשלחת שוב אוטומטית.') + '</p>'
        target = link(item) if item else '/admin/sales-prices'
        body += '<a href="' + escaped(target) + '">' + text(context, 'Review recorded status', 'בדיקת המצב הרשום') + '</a>'
        return display(context, body, 503 if isinstance(error, (RuntimeError, psycopg.Error)) else 409)

    def identity(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ''))
        return context, service.gateway.admin_context(context.access_token)

    async def authorized(request, expected):
        fields = await form_fields(request, origin, expected)
        context, mfa = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields['csrf']):
            raise BrowserFault('request_not_allowed')
        return fields, context, mfa

    @app.get(PATH)
    async def get(request: Request):
        context, mfa = await run_in_threadpool(identity, request)
        if mfa:
            return RedirectResponse('/admin/mfa', 303)
        query = request.query_params
        if set(query) != {'price', 'revision'} or any(len(query.getlist(k)) != 1 for k in query):
            raise BrowserFault('request_not_allowed')
        try:
            price_id, revision = identifier(query['price']), form_integer(query['revision'])
            item = await run_in_threadpool(service.get, context, price_id, revision)
            if item:
                return operation_page(context, item)
            row = await run_in_threadpool(service.catalog.get, context.access_token, price_id, revision)
            if row['environment'] != service.target['environment'] or row['provider_confirmed'] or row['revision'] != row['current_revision']:
                raise AccountFault('catalog_sync_offer_changed')
            body = summary(context, row)
            body += '<form method="post" action="' + PATH + '/preview">'
            for k, v in {'csrf': context.csrf, 'price': price_id, 'revision': revision, 'sha256': row['definition_sha256'], 'action_id': str(uuid4())}.items():
                body += hidden(k, v)
            body += '<label>' + text(context, 'Action', 'פעולה') + '<select name="mode" required><option value=""></option><option value="link">' + text(context,
                'Link existing product and price', 'שיוך מוצר ומחיר קיימים') + '</option><option value="create">' + text(context, 'Create new product and price', 'יצירת מוצר ומחיר חדשים') + '</option></select></label>'
            body += '<label>' + text(context, 'Paddle tax category', 'קטגוריית מס ב־Paddle') + '<select name="tax_category" required><option value=""></option>'
            body += ''.join('<option value="' + category + '">' + category + '</option>' for category in sorted(TAX_CATEGORIES)) + '</select></label>'
            for key, en, he in [('product', 'Existing product ID (link only)', 'מזהה מוצר קיים (לשיוך בלבד)'),
                ('provider_price', 'Existing price ID (link only)', 'מזהה מחיר קיים (לשיוך בלבד)'), ('reason', 'Reason', 'סיבה')]:
                body += '<label>' + text(context, en, he) + '<input name="' + key + '" maxlength="300"' + (' required' if key == 'reason' else '') + '></label>'
            body += '<button>' + text(context, 'Review action', 'בדיקת הפעולה') + '</button></form>'
            return display(context, body)
        except (AccountFault, PaddleFault) as error:
            return problem(context, error)

    async def reviewed(context, fields):
        identifier(fields['action_id'])
        if (fields['mode'] not in {'create', 'link'} or fields['tax_category'] not in TAX_CATEGORIES
                or not 1 <= len(fields['reason'].strip()) <= 300
                or fields['mode'] == 'create' and (fields['product'] or fields['provider_price'])):
            raise AccountFault('catalog_sync_invalid')
        if fields['mode'] == 'link':
            provider_id(fields['product'], 'pro')
            provider_id(fields['provider_price'], 'pri')
        row = await run_in_threadpool(service.catalog.get, context.access_token, fields['price'], form_integer(fields['revision']))
        if row['environment'] != service.target['environment'] or row['definition_sha256'] != fields['sha256']:
            raise AccountFault('catalog_sync_offer_changed')
        return row

    @app.post(PATH + '/preview')
    async def preview(request: Request):
        fields, context, mfa = await authorized(request, PREPARE_FIELDS)
        if mfa:
            return RedirectResponse('/admin/mfa', 303)
        try:
            row = await reviewed(context, fields)
        except (AccountFault, PaddleFault) as error:
            return problem(context, error)
        body = summary(context, row, fields['tax_category'])
        body += '<p>' + text(context, 'Create new items' if fields['mode'] == 'create' else 'Link existing items',
                             'יצירת פריטים חדשים' if fields['mode'] == 'create' else 'שיוך פריטים קיימים') + '</p>'
        body += '<p>' + escaped(fields['product']) + '<br>' + escaped(fields['provider_price']) + '</p><p>' + escaped(fields['reason']) + '</p>'
        body += '<p>' + text(context, 'Save this reviewed operation. Its next page lets you explicitly create or verify the Paddle items.',
                             'שמירת הפעולה שנבדקה. בעמוד הבא ניתן לאשר במפורש יצירה או אימות של פריטי Paddle.') + '</p>'
        body += '<form method="post" action="' + PATH + '/prepare">' + ''.join(hidden(k, v) for k, v in fields.items())
        body += hidden('confirmed', 'yes') + '<button>' + text(context, 'Save reviewed operation', 'שמירת הפעולה שנבדקה') + '</button></form>'
        return display(context, body)

    @app.post(PATH + '/prepare')
    async def prepare(request: Request):
        fields, context, mfa = await authorized(request, PREPARE_FIELDS | {'confirmed'})
        if mfa:
            return RedirectResponse('/admin/mfa', 303)
        if fields['confirmed'] != 'yes':
            raise BrowserFault('request_not_allowed')
        try:
            row = await reviewed(context, fields)
            item = await run_in_threadpool(service.prepare, context, row, fields['mode'], fields['tax_category'],
                fields['product'] or None, fields['provider_price'] or None, fields['action_id'], fields['reason'])
        except (AccountFault, PaddleFault, RuntimeError, psycopg.Error) as error:
            return problem(context, error)
        return RedirectResponse(link(item), 303)

    @app.post(PATH + '/action')
    async def action(request: Request):
        fields = await form_fields(request, origin, {'csrf', 'operation', 'action', 'receipt_id'}, optional={'candidate', 'after'})
        context, mfa = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields['csrf']):
            raise BrowserFault('request_not_allowed')
        if mfa:
            return RedirectResponse('/admin/mfa', 303)
        kind = fields['action']
        extras = set(fields) - {'csrf', 'operation', 'action', 'receipt_id'}
        if kind not in {'product', 'price', 'confirm', 'recover', 'inventory'} or extras != ({'candidate'} if kind == 'recover' else {'after'} if kind == 'inventory' else set()):
            raise BrowserFault('request_not_allowed')
        item = None
        try:
            item = await run_in_threadpool(service.inspect, context, fields['operation'])
            if kind in {'product', 'price'}:
                item = await run_in_threadpool(service.send, context, item['id'], kind, fields['receipt_id'])
            elif kind == 'confirm':
                item = await run_in_threadpool(service.confirm, context, item['id'], fields['receipt_id'])
            elif kind == 'recover':
                if item['state'].startswith('product_'):
                    item = await run_in_threadpool(service.recover_product, context, item['id'], fields['candidate'], fields['receipt_id'])
                else:
                    item = await run_in_threadpool(service.confirm, context, item['id'], fields['receipt_id'], recovered_price=fields['candidate'])
            else:
                result = await run_in_threadpool(service.inventory, context, item['id'], fields['after'] or None)
                return operation_page(context, result['operation'], inventory=result)
        except (AccountFault, PaddleFault, RuntimeError, psycopg.Error) as error:
            return problem(context, error, item)
        return RedirectResponse(link(item), 303)
