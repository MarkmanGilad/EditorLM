"""Owner-scoped purchase review and consent. No provider call or payment claim."""
import re
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault
from admin_routes import hidden
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from credit_values import format_credit_units
from purchase_gateway import ACCEPT_FIELDS
from sales_admin_routes import money
from site_layout import account_shell, escaped, text


PATH = '/account/purchases'


def register_purchase_routes(app, sessions, purchases, origin, page, *, checkout=None, upgrades=None, renewals=None, addons=None):
    if purchases is None:
        return

    def identity(request):
        return sessions.read(request.cookies.get(SESSION_COOKIE, ''))

    def display(context, title, body='', *, status=200, message=''):
        return page(title, message, locale=context.locale, form=body, status=status, nav=account_shell(context, None))

    def back(context):
        return '<a href="' + PATH + '">' + text(context, 'Return to prices', 'חזרה למחירים') + '</a>'

    def problem(context, error):
        messages = {
            'purchase_checkout_closed': ('Purchases are not available yet. Your existing account remains available.', 'הרכישות עדיין אינן זמינות. החשבון הקיים נשאר זמין.'),
            'purchase_subscription_required': ('A current base subscription is required for a credit pack.', 'רכישת חבילת קרדיטים דורשת מנוי בסיס מתאים.'),
            'purchase_subscription_exists': ('You already have a base subscription.', 'כבר קיים מנוי בסיס בחשבון.'),
            'purchase_in_progress': ('A base purchase is already pending. Complete or resolve it before starting another.', 'כבר קיימת בקשת רכישת בסיס. יש להשלים או לברר אותה לפני רכישה נוספת.'),
            'purchase_already_sent': ('This request has already been sent for payment processing and cannot be cancelled here.', 'הבקשה כבר נשלחה לטיפול בתשלום ואינה ניתנת לביטול כאן.'),
        }
        expected = error.code.startswith('purchase_') or error.code in ('account_inactive', 'sales_price_plan_unavailable')
        message = messages.get(error.code, ('This offer is no longer available as reviewed. Select and review it again.', 'ההצעה אינה זמינה עוד כפי שנבדקה. יש לבחור ולבדוק אותה מחדש.') if expected else
            ('Purchases are temporarily unavailable. Try again shortly.', 'הרכישות אינן זמינות כרגע. אפשר לנסות שוב בעוד זמן קצר.'))
        return display(context, text(context, 'Purchase unavailable', 'הרכישה אינה זמינה'), back(context), status=409 if expected else 503, message=text(context, *message))

    def summary(context, offer):
        cycle = {'once': ('One-time payment', 'תשלום חד־פעמי'), 'month': ('Renews monthly', 'מתחדש מדי חודש'), 'year': ('Renews yearly', 'מתחדש מדי שנה')}[offer['billing_cycle']]
        body = '<h2 dir="auto">' + escaped(offer['name']) + '</h2><p dir="ltr">USD ' + money(offer['amount_minor']) + '</p><p>'
        body += text(context, 'Including tax. ', 'כולל מס. ') + text(context, *cycle) + '</p>'
        if offer['kind'] != 'service':
            body += '<p>' + escaped(format_credit_units(int(offer['credit_units']))) + ' ' + text(context, 'credits', 'קרדיטים')
            body += text(context, ' each month', ' בכל חודש') if offer['kind'] == 'base' else ''
            body += '</p>'
        if offer['billing_cycle'] == 'year':
            body += '<p>' + text(context, 'Yearly payment; credits are allocated monthly, not all at once.', 'התשלום שנתי; הקרדיטים מוקצים מדי חודש ולא כולם מראש.') + '</p>'
        return body

    @app.get(PATH)
    def catalog(request: Request):
        context = identity(request)
        if set(request.query_params) - {'after'} or len(request.query_params.getlist('after')) > 1:
            raise BrowserFault('request_not_allowed')
        try:
            rows, after = purchases.offers(context.access_token, request.query_params.get('after'))
        except AccountFault as error:
            return problem(context, error)
        body = ''
        for row in rows:
            body += '<section class="card">' + summary(context, row)
            body += '<a class="button" href="' + PATH + '/review?price=' + row['price_id'] + '&amp;revision=' + str(row['price_revision']) + '">'
            body += text(context, 'Review offer', 'בדיקת ההצעה') + '</a></section>'
        if not rows:
            body = '<p>' + text(context, 'No offers are available for this account.', 'אין הצעות זמינות לחשבון זה.') + '</p>'
        if after:
            body += '<a href="' + PATH + '?after=' + after + '">' + text(context, 'More prices', 'מחירים נוספים') + '</a>'
        if upgrades is not None:
            body += '<p><a href="/account/upgrades">' + text(context, 'Current upgrade request', 'בקשת השדרוג הנוכחית') + '</a></p>'
        if renewals is not None:
            body += '<p><a href="/account/renewal-changes">' + text(context, 'Change at next renewal', 'שינוי בחידוש הבא') + '</a></p>'
            body += '<p><a href="/account/renewal-changes/items">' + text(context, 'Remove add-ons at renewal', 'הסרת תוספות בחידוש') + '</a></p>'
        if addons is not None:
            body += '<p><a href="/account/addon-changes">' + text(context, 'Add-ons', 'תוספות') + '</a></p>'
        return display(context, text(context, 'Plans and credits', 'מנויים וקרדיטים'), body)

    def accept_form(context, values, *, retry=False):
        body = '<form method="post" action="' + PATH + '/accept">' + hidden('csrf', context.csrf)
        for key in ACCEPT_FIELDS:
            body += hidden(key, values[key])
        body += '<label><input type="checkbox" name="consent" value="yes" required>'
        body += text(context, 'I agree to the reviewed price, renewal cycle and terms.', 'אני מסכים למחיר, למחזור החיוב ולתנאים שבדקתי.') + '</label>'
        body += '<button>' + text(context, 'Recover this same request' if retry else 'Confirm purchase request', 'בירור אותה בקשה' if retry else 'אישור בקשת הרכישה') + '</button></form>'
        return body

    @app.get(PATH + '/review')
    def review(request: Request):
        context = identity(request)
        if set(request.query_params) != {'price', 'revision'} or any(len(request.query_params.getlist(k)) != 1 for k in request.query_params):
            raise BrowserFault('request_not_allowed')
        try:
            revision = request.query_params['revision']
            if not re.fullmatch(r'[1-9][0-9]{0,9}', revision):
                raise AccountFault('purchase_invalid')
            offer = purchases.offer(context.access_token, request.query_params['price'], int(revision))
        except AccountFault as error:
            if error.code == 'purchase_subscription_exists' and upgrades is not None:
                from subscription_upgrade_routes import prepare_form
                return display(context, text(context, 'Review subscription change', 'בדיקת שינוי מנוי'),
                    prepare_form(context, request.query_params['price'], int(revision)) + back(context),
                    message=text(context, 'Review the price and effective date before confirming. For an immediate upgrade, new use of the current subscription credits pauses briefly during quote preparation.',
                        'יש לבדוק את המחיר ומועד התחולה לפני אישור. בהכנת שדרוג מיידי, שימוש חדש בקרדיטים של המנוי הנוכחי מושהה זמנית.'))
            return problem(context, error)
        values = {k: offer[k] for k in ('price_id', 'price_revision', 'offer_sha256', 'policy_revision')}
        values.update(action_id=str(uuid4()), terms_version=offer['offer']['terms_version'], privacy_version=offer['offer']['privacy_version'])
        body = summary(context, offer['offer'])
        for kind, doc in purchases.configuration.legal().items():
            label = text(context, 'Terms of sale', 'תנאי המכירה') if kind == 'terms' else text(context, 'Privacy policy', 'מדיניות פרטיות')
            body += '<p><a href="' + escaped(doc['url']) + '">' + label + '</a> · ' + escaped(doc['version']) + '</p>'
        return display(context, text(context, 'Review purchase', 'בדיקת רכישה'), body + accept_form(context, values))

    async def submitted(request, expected):
        context = await run_in_threadpool(identity, request)
        if request.query_params:
            raise BrowserFault('request_not_allowed')
        fields = await form_fields(request, origin, expected | {'csrf'})
        if not sessions.csrf_matches(context, fields.pop('csrf')):
            raise BrowserFault('request_not_allowed')
        return context, fields

    @app.post(PATH + '/accept')
    async def accept(request: Request):
        context, fields = await submitted(request, set(ACCEPT_FIELDS) | {'consent'})
        if fields.pop('consent') != 'yes':
            raise BrowserFault('request_not_allowed')
        try:
            for key in ('price_revision', 'policy_revision'):
                if not re.fullmatch(r'[1-9][0-9]{0,9}', fields[key]):
                    raise AccountFault('purchase_invalid')
                fields[key] = int(fields[key])
            result = await run_in_threadpool(purchases.accept, context.access_token, fields)
        except AccountFault as error:
            if error.code in ('account_service_unavailable', 'account_response_invalid', 'account_rate_limited'):
                return display(context, text(context, 'Check purchase request', 'בירור בקשת הרכישה'), accept_form(context, fields, retry=True), status=503,
                    message=text(context, 'The result is uncertain. Recover this same request before starting another; no payment is confirmed here.', 'תוצאת הבקשה אינה ודאית. יש לברר אותה לפני יצירת בקשה אחרת; אין כאן אישור תשלום.'))
            return problem(context, error)
        return RedirectResponse(PATH + '/' + result['id'], 303)

    @app.get(PATH + '/{purchase_id}')
    def status(request: Request, purchase_id: str):
        context = identity(request)
        if request.query_params:
            raise BrowserFault('request_not_allowed')
        try:
            item = purchases.intent(context.access_token, purchase_id)
        except AccountFault as error:
            return problem(context, error)
        states = {
            'prepared': ('Request recorded; payment is not confirmed.', 'הבקשה נרשמה; התשלום טרם אושר.'),
            'dispatching': ('Payment request is being processed.', 'בקשת התשלום בטיפול.'),
            'uncertain': ('Payment status is being checked. Do not start a duplicate purchase.', 'מצב התשלום בבירור. אין ליצור רכישה כפולה.'),
            'checkout_ready': ('Payment completion is pending.', 'ממתינים להשלמת התשלום.'),
            'failed': ('The payment request failed.', 'בקשת התשלום נכשלה.'),
            'cancelled': ('This request was cancelled.', 'הבקשה בוטלה.'),
            'expired': ('This request expired.', 'תוקף הבקשה פג.'),
            'paid': ('Payment confirmed.', 'התשלום אושר.'),
        }
        body = summary(context, item['offer']) + '<p>' + text(context, *states[item['state']]) + '</p>'
        if checkout is not None:
            if item['state'] in ('prepared','dispatching','uncertain'):
                body += '<form method="post" action="' + PATH + '/' + item['id'] + '/checkout">' + hidden('csrf', context.csrf)
                body += '<button>' + text(context, 'Continue to payment' if item['state']=='prepared' else 'Check this payment request',
                                         'המשך לתשלום' if item['state']=='prepared' else 'בירור בקשת התשלום הקיימת') + '</button></form>'
            elif item['state']=='checkout_ready':
                body += '<p><a href="' + PATH + '/' + item['id'] + '/pay">' + text(context, 'Complete payment', 'השלמת התשלום') + '</a></p>'
        if item['state'] == 'prepared':
            body += '<form method="post" action="' + PATH + '/' + item['id'] + '/cancel">' + hidden('csrf', context.csrf)
            body += '<button>' + text(context, 'Cancel request', 'ביטול הבקשה') + '</button></form>'
        return display(context, text(context, 'Purchase status', 'מצב הרכישה'), body + back(context))

    @app.post(PATH + '/{purchase_id}/cancel')
    async def cancel(request: Request, purchase_id: str):
        context, _ = await submitted(request, set())
        try:
            result = await run_in_threadpool(purchases.intent, context.access_token, purchase_id, cancel=True)
        except AccountFault as error:
            return problem(context, error)
        return RedirectResponse(PATH + '/' + result['id'], 303)
