"""Server-rendered upgrade review with owner session, exact consent and CSRF."""
import re
from datetime import datetime, timezone
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault, identifier
from admin_routes import hidden
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from credit_values import format_credit_units
from sales_admin_routes import money
from site_layout import account_shell, escaped, text
from subscription_upgrade_gateway import CONSENT_FIELDS


PATH = '/account/upgrades'


def prepare_form(context, price, revision, *, operation=None):
    body = '<form method="post" action="' + PATH + '/prepare">' + hidden('csrf', context.csrf)
    for key, value in {'operation_id': operation or str(uuid4()), 'price_id': price, 'price_revision': revision}.items():
        body += hidden(key, value)
    return body + '<button>' + text(context, 'Calculate plan change quote', 'חישוב הצעת שינוי תוכנית') + '</button></form>'


def register_subscription_upgrades(app, sessions, service, origin, page, *, renewals=None):
    if service is None:
        return

    def identity(request):
        return sessions.read(request.cookies.get(SESSION_COOKIE, ''))

    def display(context, body='', *, message='', status=200):
        return page(text(context, 'Subscription upgrade', 'שדרוג מנוי'), message, locale=context.locale,
            form=body, status=status, nav=account_shell(context, None))

    def link(context, operation=None):
        return '<p><a href="' + (PATH + '/' + operation if operation else '/account/purchases') + '">' + text(
            context, 'Check this request' if operation else 'Plans and credits', 'בדיקת הבקשה' if operation else 'מנויים וקרדיטים') + '</a></p>'

    def failure(context, error, operation=None, retry=''):
        expected = error.code.startswith(('upgrade_', 'purchase_')) or error.code in ('account_inactive', 'checkout_closed')
        message = text(context, 'The reviewed upgrade cannot be confirmed yet. Check this request before starting another.',
                       'לא ניתן לאשר כעת את השדרוג. יש לבדוק את הבקשה הקיימת לפני פתיחת בקשה נוספת.')
        if error.code == 'upgrade_requires_non_decreasing_allocation':
            message = text(context, 'This change reduces the monthly allocation and cannot use immediate upgrade.',
                           'השינוי מפחית את ההקצאה החודשית ואינו מתאים למסלול שדרוג מיידי.')
        elif error.code == 'upgrade_requires_non_decreasing_price':
            message = text(context, 'A cheaper plan takes effect at the next renewal, after the paid period ends.',
                           'מעבר למסלול זול יותר נכנס לתוקף בחידוש הבא, בתום התקופה ששולמה.')
        return display(context, retry + link(context, operation), message=message, status=409 if expected else 503)

    async def submitted(request, expected):
        context = await run_in_threadpool(identity, request)
        if request.query_params:
            raise BrowserFault('request_not_allowed')
        fields = await form_fields(request, origin, expected | {'csrf'})
        if not sessions.csrf_matches(context, fields.pop('csrf')):
            raise BrowserFault('request_not_allowed')
        return context, fields

    async def deferred(context, operation, price, revision):
        from renewal_change_routes import PATH as renewal_path, prepare_form as renewal_form
        try:
            item = await run_in_threadpool(renewals.prepare, context, operation, price, revision)
        except AccountFault:
            return display(context, renewal_form(context, price, revision, operation=operation)
                + '<p><a href="' + renewal_path + '/' + operation + '">' + text(context,
                    'Check this request', 'בדיקת הבקשה') + '</a></p>', status=409,
                message=text(context, 'The next-renewal quote is not ready. Continue this same request.',
                    'ההצעה לחידוש הבא טרם הושלמה. יש להמשיך באותה בקשה.'))
        return RedirectResponse(renewal_path + '/' + item['id'], 303)

    @app.get(PATH)
    def current(request: Request):
        context = identity(request)
        if request.query_params:
            raise BrowserFault('request_not_allowed')
        try:
            item = service.owner.current(context.access_token)
        except AccountFault as error:
            return failure(context, error)
        if item:
            return RedirectResponse(PATH + '/' + item['id'], 303)
        return display(context, link(context), message=text(context, 'No upgrade request is recorded.', 'לא רשומה בקשת שדרוג.'))

    @app.post(PATH + '/prepare')
    async def prepare(request: Request):
        context, fields = await submitted(request, {'operation_id', 'price_id', 'price_revision'})
        # Canonicalize before constructing any recovery URL or retry form.
        operation, price = identifier(fields['operation_id']), identifier(fields['price_id'])
        if not re.fullmatch(r'[1-9][0-9]{0,9}', fields['price_revision']):
            raise BrowserFault('request_not_allowed')
        revision = int(fields['price_revision'])
        try:
            if renewals is not None:
                # Recover a lost automatic-routing reply before attempting a
                # competing upgrade preparation against the same subscription.
                try:
                    await run_in_threadpool(renewals.owner.get, context.access_token, operation)
                except AccountFault as lookup_error:
                    if lookup_error.code != 'renewal_change_not_found':
                        raise
                else:
                    return await deferred(context, operation, price, revision)
            item = await run_in_threadpool(service.prepare, context, operation, price, revision)
        except AccountFault as error:
            if renewals is not None and error.code in ('upgrade_requires_non_decreasing_allocation', 'upgrade_requires_non_decreasing_price'):
                return await deferred(context, operation, price, revision)
            return failure(context, error, operation, prepare_form(context, price, revision, operation=operation))
        return RedirectResponse(PATH + '/' + item['id'], 303)

    @app.get(PATH + '/{operation}')
    def status(request: Request, operation: str):
        context = identity(request)
        operation = identifier(operation)
        if request.query_params:
            raise BrowserFault('request_not_allowed')
        try:
            item = service.owner.get(context.access_token, operation)
        except AccountFault as error:
            return failure(context, error)
        offer, quote = item['offer'], item['money_quote']
        cycle = text(context, 'year', 'שנה') if offer['billing_cycle'] == 'year' else text(context, 'month', 'חודש')
        body = '<h2 dir="auto">' + escaped(offer['name']) + '</h2><p dir="ltr">USD ' + money(offer['amount_minor']) + '</p>'
        if item.get('retained_addons'):
            body += '<h3>' + text(context, 'Add-ons retained in the new billing cycle', 'תוספות שיישמרו במחזור החיוב החדש') + '</h3><ul>'
            for row in item['retained_addons']:
                addon = row['offer']
                body += '<li><span dir="auto">' + escaped(addon['name']) + '</span> — <span dir="ltr">USD ' + money(addon['amount_minor']) + '</span> / ' + cycle + '</li>'
            body += '</ul>'
        body += '<p>' + text(context, 'Including tax; renews every ', 'כולל מס; מתחדש בכל ') + cycle + '.</p>'
        body += '<p>' + escaped(format_credit_units(int(offer['credit_units']))) + text(context, ' credits each month.', ' קרדיטים בכל חודש.') + '</p>'
        if offer['billing_cycle'] == 'year':
            body += '<p>' + text(context, 'Yearly payment; credits are allocated monthly.', 'התשלום שנתי; הקרדיטים מוקצים מדי חודש.') + '</p>'
        messages = {
            'waiting': ('Waiting for funded work to finish before calculating the quote.', 'ממתינים להשלמת העבודה שכבר מומנה לפני חישוב ההצעה.'),
            'quoted': ('Review the quote before confirming. No payment has been sent.', 'יש לבדוק את ההצעה לפני אישור. טרם נשלחה בקשת תשלום.'),
            'accepted': ('Consent recorded; payment is not confirmed. Continue this same request.', 'ההסכמה נרשמה; התשלום טרם אושר. יש להמשיך באותה בקשה.'),
            'dispatching': ('Payment request is being checked. Do not start another upgrade.', 'בקשת התשלום בבדיקה. אין לפתוח שדרוג נוסף.'),
            'uncertain': ('Payment outcome is being checked. Do not start another upgrade.', 'תוצאת התשלום בבירור. אין לפתוח שדרוג נוסף.'),
            'observed': ('The provider received the change. Payment confirmation is pending.', 'הספק קיבל את השינוי. ממתינים לאישור התשלום.'),
            'settled': ('Payment confirmed and the upgraded plan recorded.', 'התשלום אושר והתוכנית המשודרגת נרשמה.'),
            'cancelled': ('This request was cancelled.', 'הבקשה בוטלה.'),
            'expired': ('This quote expired. Review a new quote before confirming.', 'תוקף ההצעה פג. יש לבדוק הצעה חדשה לפני אישור.'),
            'rejected': ('The upgrade request did not complete. Review a new quote to try again.', 'בקשת השדרוג לא הושלמה. לניסיון נוסף יש לבדוק הצעה חדשה.'),
        }
        body += '<p>' + text(context, *messages[item['state']]) + '</p>'
        if quote:
            body += '<table><tbody>'
            for key, en, he in [('new_cycle_amount_minor', 'New billing cycle', 'מחזור החיוב החדש'),
                    ('old_credit_minor', 'Money credited for unused time', 'זיכוי כספי עבור זמן שלא נוצל'),
                    ('existing_credit_applied_minor', 'Existing money credit applied', 'יתרת זכות כספית שנוצלה'),
                    ('due_minor', 'Amount to pay now', 'סכום לתשלום כעת'),
                    ('future_credit_minor', 'New money credit carried forward', 'זיכוי כספי חדש להמשך')]:
                body += '<tr><th>' + text(context, en, he) + '</th><td dir="ltr">USD ' + money(quote[key]) + '</td></tr>'
            next_payment = datetime.fromisoformat(quote['next_billed_at'].replace('Z', '+00:00')).astimezone(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')
            body += '</tbody></table><p>' + text(context, 'Next payment: ', 'התשלום הבא: ') + escaped(next_payment) + '</p>'
            body += '<p>' + text(context, 'First-month credits after the usage deduction: ', 'קרדיטים לחודש הראשון לאחר קיזוז השימוש: ')
            body += escaped(format_credit_units(int(item['credit_quote']['grant_credit_units']))) + '</p>'
            body += '<p>' + text(context, 'Money credits above are separate from EditorLM usage credits.', 'הזיכויים הכספיים לעיל נפרדים מקרדיטים לשימוש ב־EditorLM.') + '</p>'
        if item['state'] in ('waiting', 'quoted') and quote is None:
            body += '<form method="post" action="' + PATH + '/' + operation + '/preview">' + hidden('csrf', context.csrf)
            body += '<button>' + text(context, 'Check quote', 'בדיקת ההצעה') + '</button></form>'
        if item['state'] in ('quoted', 'accepted') and quote:
            documents = service.purchases.configuration.legal()
            documents_match = all(doc['version'] == offer[kind + '_version'] for kind, doc in documents.items())
            for kind, doc in documents.items():
                body += '<p><a href="' + escaped(doc['url']) + '">' + text(context, 'Terms of sale' if kind == 'terms' else 'Privacy policy',
                    'תנאי המכירה' if kind == 'terms' else 'מדיניות פרטיות') + '</a> · ' + escaped(doc['version']) + '</p>'
            if documents_match:
                body += '<form method="post" action="' + PATH + '/' + operation + '/confirm">' + hidden('csrf', context.csrf)
                values = {'action_id': item['consent_action_id'] or str(uuid4()), 'quote_sha256': item['quote_sha256'],
                          'terms_version': offer['terms_version'], 'privacy_version': offer['privacy_version']}
                for key, value in values.items():
                    body += hidden(key, value)
                body += '<label><input type="checkbox" name="consent" value="yes" required>' + text(context,
                    'I agree to this charge, renewal, credit allocation and terms.', 'אני מסכים לחיוב, לחידוש, להקצאת הקרדיטים ולתנאים המוצגים.') + '</label>'
                body += '<button>' + text(context, 'Confirm upgrade and payment', 'אישור השדרוג והתשלום') + '</button></form>'
            else:
                body += '<p>' + text(context, 'The terms changed. Cancel this request and review a new quote.',
                    'התנאים השתנו. יש לבטל בקשה זו ולבדוק הצעה חדשה.') + '</p>'
        if item['state'] in ('waiting', 'quoted', 'accepted'):
            body += '<form method="post" action="' + PATH + '/' + operation + '/cancel">' + hidden('csrf', context.csrf)
            body += '<button>' + text(context, 'Cancel request', 'ביטול הבקשה') + '</button></form>'
        return display(context, body + link(context, operation) + link(context))

    @app.post(PATH + '/{operation}/preview')
    async def preview(request: Request, operation: str):
        context, _ = await submitted(request, set())
        operation = identifier(operation)
        try:
            item = await run_in_threadpool(service.preview, context, operation)
        except AccountFault as error:
            return failure(context, error, operation)
        return RedirectResponse(PATH + '/' + item['id'], 303)

    @app.post(PATH + '/{operation}/confirm')
    async def confirm(request: Request, operation: str):
        context, fields = await submitted(request, CONSENT_FIELDS | {'consent'})
        operation = identifier(operation)
        if fields.pop('consent') != 'yes':
            raise BrowserFault('request_not_allowed')
        try:
            item = await run_in_threadpool(service.confirm, context, operation, fields)
        except AccountFault as error:
            return failure(context, error, operation)
        return RedirectResponse(PATH + '/' + item['id'], 303)

    @app.post(PATH + '/{operation}/cancel')
    async def cancel(request: Request, operation: str):
        context, _ = await submitted(request, set())
        operation = identifier(operation)
        try:
            item = await run_in_threadpool(service.owner.cancel, context.access_token, operation)
        except AccountFault as error:
            return failure(context, error, operation)
        return RedirectResponse(PATH + '/' + item['id'], 303)
