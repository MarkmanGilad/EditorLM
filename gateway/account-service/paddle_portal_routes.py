"""Existing account navigation into Paddle's hosted billing management."""
from urllib.parse import urlencode

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault
from admin_routes import hidden
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from site_layout import account_shell, card, escaped, text

PATH = '/account/payments'
LABELS = {'overview': ('Invoices and payment details in Paddle', 'חשבוניות ופרטי תשלום ב־Paddle'),
          'cancel_subscription': ('Cancel renewal in Paddle', 'ביטול החידוש ב־Paddle'),
          'update_subscription_payment_method': ('Update payment method in Paddle', 'עדכון אמצעי תשלום ב־Paddle')}


def register_paddle_portal(app, sessions, portal, origin, page):
    if portal is None:
        return

    def identity(request):
        return sessions.read(request.cookies.get(SESSION_COOKIE, ''))

    def display(context, body, status=200):
        return page(text(context, 'Payments and subscriptions', 'תשלומים ומנויים'), '', locale=context.locale,
                    form=body, status=status, nav=account_shell(context, None))

    def form(context, action, subscription=''):
        return ('<form method="post" action="' + PATH + '/open">' + hidden('csrf', context.csrf)
            + hidden('action', action) + hidden('subscription', subscription)
            + '<button>' + text(context, *LABELS[action]) + '</button></form>')

    def problem(context, error):
        if error.code in ('browser_sign_in_required', 'request_not_allowed'):
            raise error
        return display(context, '<p>' + text(context, 'Payment management is temporarily unavailable. No cancellation or change has been confirmed.',
            'ניהול התשלומים אינו זמין כרגע. לא אושר ביטול או שינוי.') + '</p><a href="' + PATH + '">' + text(context, 'Try again', 'ניסיון נוסף') + '</a>', 503)

    @app.get(PATH)
    async def management(request: Request):
        context = await run_in_threadpool(identity, request)
        query = request.query_params
        offset = query.get('offset', '0')
        if (set(query) - {'offset'} or len(query.getlist('offset')) > 1
                or not offset.isascii() or not offset.isdecimal() or len(offset) > 7):
            raise BrowserFault('request_not_allowed')
        try:
            value = await run_in_threadpool(portal.context, context, None, int(offset))
        except AccountFault as error:
            return problem(context, error)
        body = '<p>' + text(context, 'Manage invoices, payment methods and renewal cancellation securely in Paddle.',
            'ניהול חשבוניות, אמצעי תשלום וביטול חידוש מתבצע בצורה מאובטחת ב־Paddle.') + '</p>'
        body += '<p>' + text(context, 'Opening Paddle does not cancel a subscription. Complete the action there; this account updates after provider verification.',
            'פתיחת Paddle אינה מבטלת מנוי. יש להשלים שם את הפעולה; החשבון מתעדכן לאחר אימות מול הספק.') + '</p>'
        if value['customer_id'] is None:
            body += '<p>' + text(context, 'This account has no Paddle billing record yet.', 'לחשבון זה עדיין אין רישום גבייה ב־Paddle.') + '</p>'
        else:
            body += form(context, 'overview')
        states = {'active': ('Active', 'פעיל'), 'retrying': ('Payment retrying', 'ניסיונות גבייה'), 'ended': ('Ended', 'הסתיים')}
        for item in value['subscriptions']:
            content = '<p>' + text(context, *states[item['state']]) + '</p>'
            content += '<p>' + text(context, 'Paid coverage through ', 'התקופה ששולמה מסתיימת ב־') + escaped(item['paid_until']) + '</p>'
            if item['cancel_at']:
                content += '<p>' + text(context, 'Renewal cancellation confirmed for ', 'ביטול החידוש אושר למועד ') + escaped(item['cancel_at']) + '</p>'
            if item['state'] != 'ended':
                content += form(context, 'update_subscription_payment_method', item['id'])
                if item['cancel_at'] is None:
                    content += form(context, 'cancel_subscription', item['id'])
            body += card(content, title=escaped(item['name']))
        for position, label in ((int(offset)-25, text(context, 'Previous', 'הקודם')), (int(offset)+25, text(context, 'Next', 'הבא'))):
            if 0 <= position < value['total']:
                body += '<a href="' + escaped(PATH + '?' + urlencode({'offset': position})) + '">' + label + '</a> '
        return display(context, body)

    @app.post(PATH + '/open')
    async def open_portal(request: Request):
        fields = await form_fields(request, origin, {'csrf', 'action', 'subscription'})
        context = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields['csrf']):
            raise BrowserFault('request_not_allowed')
        try:
            link = await run_in_threadpool(portal.open, context, fields['action'], fields['subscription'] or None)
        except AccountFault as error:
            return problem(context, error)
        return RedirectResponse(link, 303)
