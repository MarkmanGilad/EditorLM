"""Operator rechecks use the existing worker and cannot resend an upgrade."""
from urllib.parse import urlencode
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault
from admin_routes import escaped, hidden
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from site_layout import admin_shell, card, text
from subscription_upgrade_admin import SubscriptionUpgradeAdmin, ERRORS, arguments

PATH = '/admin/payment-upgrades'


def register_subscription_upgrade_admin_routes(app, sessions, gateway, origin, page, *, kind='upgrade'):
    if getattr(gateway, 'ledger_unit', None) != 'microcredits':
        return
    upgrades = SubscriptionUpgradeAdmin(gateway,kind=kind)
    path=PATH if kind=='upgrade' else '/admin/payment-addons'
    from upgrade_nonpayment_routes import register_upgrade_nonpayment_routes
    register_upgrade_nonpayment_routes(app,sessions,gateway,origin,page,kind=kind)

    def identity(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ''))
        return context, gateway.admin_context(context.access_token)

    def display(context, body, status=200):
        return page(text(context, 'Pending subscription upgrades' if kind=='upgrade' else 'Pending add-on purchases', 'שדרוגי מנוי לבירור' if kind=='upgrade' else 'רכישות תוספות לבירור'), '', locale=context.locale,
                    form=body, status=status, wide=True, nav=admin_shell(context, None))

    def form(context, preparation, expected_event, action, reason='', uncertain=False):
        body = '<form method="post" action="' + path + '/recheck">'
        for key, value in dict(csrf=context.csrf, preparation_id=preparation, expected_event=expected_event or '', action_id=action).items():
            body += hidden(key, value)
        if uncertain:
            body += hidden('reason', reason) + hidden('confirmed', 'yes') + '<p>' + escaped(reason) + '</p>'
        else:
            body += '<label>' + text(context, 'Reason for checking again', 'סיבת הבדיקה מחדש')
            body += '<input name="reason" maxlength="300" required></label><label><input type="checkbox" name="confirmed" value="yes" required>'
            body += text(context, 'Check the provider again. This does not retry the charge or release credits.',
                         'לבדוק שוב אצל ספק התשלום. פעולה זו אינה מחייבת מחדש או משחררת קרדיטים.') + '</label>'
        body += '<button>' + text(context, 'Retry the same request' if uncertain else 'Request a recheck',
                                 'חזרה על אותה בקשה' if uncertain else 'בקשת בדיקה מחדש') + '</button></form>'
        return body

    @app.get(path)
    async def queue(request: Request):
        context, mfa = await run_in_threadpool(identity, request)
        if mfa:
            return RedirectResponse('/admin/mfa', 303)
        query = request.query_params
        if set(query) - {'environment', 'offset'} or any(len(query.getlist(key)) != 1 for key in query):
            raise BrowserFault('request_not_allowed')
        environment, offset = query.get('environment', 'sandbox'), query.get('offset', '0')
        if not offset.isascii() or not offset.isdecimal() or len(offset) > 7:
            raise BrowserFault('request_not_allowed')
        result = await run_in_threadpool(upgrades.list, context.access_token, environment, int(offset))
        body = '<h2>' + environment.title() + '</h2><p>' + text(context,
            'Payment is unresolved. A recheck reads provider records; it does not establish payment or failure by itself.',
            'התשלום טרם הוכרע. בדיקה מחדש קוראת את רישומי הספק; היא אינה מאשרת כשלעצמה תשלום או כישלון.') + '</p>'
        for env in ('sandbox', 'live'):
            body += '<a href="' + path + '?' + urlencode(dict(environment=env)) + '">' + env.title() + '</a> '
        for row in result['rows']:
            content = '<p dir="ltr">' + escaped(row['id']) + '<br>' + escaped(row['account_id']) + '</p>'
            content += '<p dir="auto">' + escaped(row['state']) + ' · ' + escaped(row['event_state'] or '—')
            content += ' · ' + escaped(row['error_code'] or '—') + '</p>'
            content += '<p dir="ltr">' + escaped(row['authorized_at']) + '<br>' + escaped(row['candidate_id'] or '—') + '</p>'
            if row['review']:
                saved = row['review']
                content += '<p>' + escaped(saved['reason']) + '</p><p dir="ltr">' + escaped(saved['actor_id']) + ' · ' + escaped(saved['recorded_at']) + '</p>'
            content += form(context, row['id'], row['event_id'], str(uuid4()))
            content += '<p><a href="'+escaped(path+'/nonpayment?'+urlencode(dict(preparation_id=row['id'])))+'">'+text(context,
                'Review evidence of nonpayment','בדיקת ראיות לאי־תשלום')+'</a></p>'
            body += card(content)
        if not result['rows']:
            body += '<p>' + text(context, 'No pending changes in this queue.', 'אין שינויים לבירור בתור זה.') + '</p>'
        for position, label in ((int(offset)-50, text(context, 'Previous', 'הקודם')), (int(offset)+50, text(context, 'Next', 'הבא'))):
            if 0 <= position < result['total']:
                body += '<a href="' + escaped(path + '?' + urlencode(dict(environment=environment, offset=position))) + '">' + label + '</a> '
        return display(context, body)

    @app.post(path + '/recheck')
    async def recheck(request: Request):
        if request.query_params:
            raise BrowserFault('request_not_allowed')
        fields = await form_fields(request, origin, {'csrf', 'preparation_id', 'expected_event', 'action_id', 'reason', 'confirmed'})
        context, mfa = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields['csrf']) or fields['confirmed'] != 'yes':
            raise BrowserFault('request_not_allowed')
        if mfa:
            return RedirectResponse('/admin/mfa', 303)
        args = arguments(fields['preparation_id'], fields['expected_event'] or None, fields['action_id'], fields['reason'])
        values = (context.access_token, args['p_id'], args['p_expected_event'], args['p_action_id'], args['p_reason'])
        try:
            result = await run_in_threadpool(upgrades.apply, *values)
        except AccountFault as error:
            if error.code in ERRORS:
                return display(context, '<p>' + text(context, 'The record changed or the request is invalid. Reload the queue.',
                    'הרשומה השתנתה או שהבקשה אינה תקינה. יש לטעון מחדש את הרשימה.') + '</p><a href="' + path + '">' + text(context, 'Return', 'חזרה') + '</a>', 409)
            if error.code not in {'account_service_unavailable', 'account_response_invalid'}:
                raise
            try:
                saved = await run_in_threadpool(upgrades.operation, *values)
            except AccountFault as receipt_error:
                if receipt_error.code not in {'account_service_unavailable', 'account_response_invalid'}:
                    raise
                saved = {'state': 'not_confirmed'}
            if saved['state'] != 'committed':
                body = '<p>' + text(context, 'The result is uncertain. Retry this same request.', 'התוצאה אינה ודאית. יש לחזור על אותה בקשה.') + '</p>'
                return display(context, body + form(context, args['p_id'], args['p_expected_event'], args['p_action_id'], args['p_reason'], True), 503)
            result = saved['result']
        messages = {
            'queued': ('Recheck queued. The payment remains unresolved.', 'הבדיקה נוספה לתור. התשלום טרם הוכרע.'),
            'already_scheduled': ('A recheck is already scheduled. No duplicate was added.', 'כבר מתוזמנת בדיקה. לא נוספה בדיקה כפולה.'),
            'no_longer_pending': ('This change is no longer pending review.', 'שינוי זה כבר אינו ממתין לבירור.'),
        }
        return display(context, '<p>' + text(context, *messages[result['outcome']]) + '</p><a href="' + path + '">'
                       + text(context, 'Return to the review queue', 'חזרה לתור הבירור') + '</a>')
