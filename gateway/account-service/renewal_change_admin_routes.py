"""Operator reads reconcile deferred changes without sending another change."""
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
from renewal_change_admin import RenewalChangeAdmin, ERRORS, arguments

PATH = '/admin/payment-renewal-changes'


def register_renewal_change_admin_routes(app, sessions, gateway, origin, page):
    if getattr(gateway, 'ledger_unit', None) != 'microcredits':
        return
    changes = RenewalChangeAdmin(gateway)

    def identity(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ''))
        return context, gateway.admin_context(context.access_token)

    def display(context, body, status=200):
        return page(text(context, 'Pending renewal changes', 'שינויים בחידוש לבירור'), '', locale=context.locale,
                    form=body, status=status, wide=True, nav=admin_shell(context, None))

    def form(context, preparation, expected_event, action, reason='', uncertain=False):
        body = '<form method="post" action="' + PATH + '/recheck">'
        for key, value in dict(csrf=context.csrf, preparation_id=preparation, expected_event=expected_event or '', action_id=action).items():
            body += hidden(key, value)
        if uncertain:
            body += hidden('reason', reason) + hidden('confirmed', 'yes') + '<p>' + escaped(reason) + '</p>'
        else:
            body += '<label>' + text(context, 'Reason for checking again', 'סיבת הבדיקה מחדש')
            body += '<input name="reason" maxlength="300" required></label><label><input type="checkbox" name="confirmed" value="yes" required>'
            body += text(context, 'Check the provider again. This does not send another plan change or grant credits.',
                         'לבדוק שוב אצל הספק. פעולה זו אינה שולחת שינוי תוכנית נוסף או מעניקה קרדיטים.') + '</label>'
        body += '<button>' + text(context, 'Retry the same request' if uncertain else 'Request a recheck',
                                 'חזרה על אותה בקשה' if uncertain else 'בקשת בדיקה מחדש') + '</button></form>'
        return body

    @app.get(PATH)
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
        result = await run_in_threadpool(changes.list, context.access_token, environment, int(offset))
        body = '<h2>' + environment.title() + '</h2><p>' + text(context,
            'The change is unresolved. A recheck reads provider records; it does not send another change or confirm payment.',
            'תוצאת השינוי טרם הוכרעה. בדיקה מחדש קוראת את רישומי הספק; היא אינה שולחת שינוי נוסף או מאשרת תשלום.') + '</p>'
        for env in ('sandbox', 'live'):
            body += '<a href="' + PATH + '?' + urlencode(dict(environment=env)) + '">' + env.title() + '</a> '
        for row in result['rows']:
            content = '<p dir="ltr">' + escaped(row['id']) + '<br>' + escaped(row['account_id']) + '</p>'
            content += '<p dir="auto">' + escaped(row['state']) + ' · ' + escaped(row['event_state'] or '—')
            content += ' · ' + escaped(row['error_code'] or '—') + '</p>'
            content += '<p dir="ltr">' + escaped(row['authorized_at']) + '<br>' + escaped(row['effective_at'] or '—') + '</p>'
            if row['review']:
                saved = row['review']
                content += '<p>' + escaped(saved['reason']) + '</p><p dir="ltr">' + escaped(saved['actor_id']) + ' · ' + escaped(saved['recorded_at']) + '</p>'
            content += form(context, row['id'], row['event_id'], str(uuid4()))
            body += card(content)
        if not result['rows']:
            body += '<p>' + text(context, 'No changes in this queue.', 'אין שינויים בתור זה.') + '</p>'
        for position, label in ((int(offset)-50, text(context, 'Previous', 'הקודם')), (int(offset)+50, text(context, 'Next', 'הבא'))):
            if 0 <= position < result['total']:
                body += '<a href="' + escaped(PATH + '?' + urlencode(dict(environment=environment, offset=position))) + '">' + label + '</a> '
        return display(context, body)

    @app.post(PATH + '/recheck')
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
            result = await run_in_threadpool(changes.apply, *values)
        except AccountFault as error:
            if error.code in ERRORS:
                return display(context, '<p>' + text(context, 'The record changed or the request is invalid. Reload the queue.',
                    'הרשומה השתנתה או שהבקשה אינה תקינה. יש לטעון מחדש את הרשימה.') + '</p><a href="' + PATH + '">' + text(context, 'Return', 'חזרה') + '</a>', 409)
            if error.code not in {'account_service_unavailable', 'account_response_invalid'}:
                raise
            try:
                saved = await run_in_threadpool(changes.operation, *values)
            except AccountFault as receipt_error:
                if receipt_error.code not in {'account_service_unavailable', 'account_response_invalid'}:
                    raise
                saved = {'state': 'not_confirmed'}
            if saved['state'] != 'committed':
                body = '<p>' + text(context, 'The result is uncertain. Retry this same request.', 'התוצאה אינה ודאית. יש לחזור על אותה בקשה.') + '</p>'
                return display(context, body + form(context, args['p_id'], args['p_expected_event'], args['p_action_id'], args['p_reason'], True), 503)
            result = saved['result']
        messages = {
            'queued': ('Recheck queued. The change remains unresolved.', 'הבדיקה נוספה לתור. תוצאת השינוי טרם הוכרעה.'),
            'already_scheduled': ('A recheck is already scheduled. No duplicate was added.', 'כבר מתוזמנת בדיקה. לא נוספה בדיקה כפולה.'),
            'no_longer_pending': ('This change is no longer pending review.', 'שינוי זה כבר אינו ממתין לבירור.'),
        }
        return display(context, '<p>' + text(context, *messages[result['outcome']]) + '</p><a href="' + PATH + '">'
                       + text(context, 'Return to changes', 'חזרה לשינויים') + '</a>')

