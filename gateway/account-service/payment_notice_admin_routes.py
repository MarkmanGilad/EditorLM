"""Operator queue for failed mail; acknowledgment does not assert delivery."""
from urllib.parse import urlencode
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault
from admin_routes import escaped, hidden
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from payment_notice_admin import PaymentNoticeAdmin, ERRORS, arguments
from site_layout import admin_shell, card, text

PATH = '/admin/payment-notifications'


def register_payment_notice_admin_routes(app, sessions, gateway, origin, page):
    if getattr(gateway, 'ledger_unit', None) != 'microcredits':
        return
    notices = PaymentNoticeAdmin(gateway)

    def identity(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ''))
        return context, gateway.admin_context(context.access_token)

    def display(context, body, status=200):
        return page(text(context, 'Payment notifications', 'התראות גבייה'), '', locale=context.locale,
                    form=body, status=status, wide=True, nav=admin_shell(context, None))

    def form(context, notice_id, action_id, reason='', uncertain=False):
        body = '<form method="post" action="' + PATH + '/review">'
        for key, value in dict(csrf=context.csrf, notice_id=notice_id, action_id=action_id).items():
            body += hidden(key, value)
        if uncertain:
            body += hidden('reason', reason) + hidden('confirmed', 'yes') + '<p>' + escaped(reason) + '</p>'
        else:
            body += '<label>' + text(context, 'Treatment or follow-up recorded', 'הטיפול או המעקב שתועדו')
            body += '<input name="reason" maxlength="300" required></label><label><input type="checkbox" name="confirmed" value="yes" required>'
            body += text(context, 'I have reviewed this failure and recorded its treatment.', 'בדקתי את הכשל ותיעדתי את הטיפול בו.') + '</label>'
        body += '<button>' + text(context, 'Retry the same acknowledgment' if uncertain else 'Record treatment',
                                 'ניסיון חוזר לאותו אישור' if uncertain else 'רישום הטיפול') + '</button></form>'
        return body

    @app.get(PATH)
    async def queue(request: Request):
        context, mfa = await run_in_threadpool(identity, request)
        if mfa:
            return RedirectResponse('/admin/mfa', 303)
        query = request.query_params
        if set(query) - {'environment', 'reviewed', 'offset'} or any(len(query.getlist(key)) != 1 for key in query):
            raise BrowserFault('request_not_allowed')
        environment, reviewed, offset = query.get('environment', 'sandbox'), query.get('reviewed', 'false'), query.get('offset', '0')
        if reviewed not in ('true', 'false') or not offset.isascii() or not offset.isdecimal() or len(offset) > 7:
            raise BrowserFault('request_not_allowed')
        result = await run_in_threadpool(notices.list, context.access_token, environment, reviewed == 'true', int(offset))
        body = '<h2>' + environment.title() + ' · ' + text(context, 'Reviewed' if reviewed == 'true' else 'Needs review',
            'טופלו' if reviewed == 'true' else 'לטיפול') + '</h2><p>' + text(context, 'These sends stopped. Recording treatment preserves the failure; it neither resends the message nor confirms delivery.',
            'שליחת התראות אלה נעצרה. רישום הטיפול שומר את הכשל; הוא אינו שולח הודעה מחדש ואינו מאשר מסירה.') + '</p>'
        for env in ('sandbox', 'live'):
            for done in ('false', 'true'):
                label = text(context, 'Reviewed' if done == 'true' else 'Needs review', 'טופלו' if done == 'true' else 'לטיפול')
                body += '<a href="' + escaped(PATH + '?' + urlencode(dict(environment=env, reviewed=done))) + '">' + env.title() + ' · ' + label + '</a> '
        for row in result['rows']:
            content = '<p dir="auto">' + escaped(row['code']) + ' · ' + escaped(row['error_code']) + '</p>'
            content += '<p dir="ltr">' + escaped(row['id']) + '<br>' + escaped(row['account_id'] or '—') + '<br>' + escaped(row['occurred_at']) + '</p>'
            if row['review']:
                saved = row['review']
                content += '<p>' + escaped(saved['reason']) + '</p><p dir="ltr">' + escaped(saved['actor_id']) + ' · ' + escaped(saved['reviewed_at']) + '</p>'
            else:
                content += form(context, row['id'], str(uuid4()))
            body += card(content)
        if not result['rows']:
            body += '<p>' + text(context, 'No notifications in this list.', 'אין התראות ברשימה זו.') + '</p>'
        for position, label in ((int(offset)-50, text(context, 'Previous', 'הקודם')), (int(offset)+50, text(context, 'Next', 'הבא'))):
            if 0 <= position < result['total']:
                body += '<a href="' + escaped(PATH + '?' + urlencode(dict(environment=environment, reviewed=reviewed, offset=position))) + '">' + label + '</a> '
        return display(context, body)

    @app.post(PATH + '/review')
    async def acknowledge(request: Request):
        fields = await form_fields(request, origin, {'csrf', 'notice_id', 'action_id', 'reason', 'confirmed'})
        context, mfa = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields['csrf']) or fields['confirmed'] != 'yes':
            raise BrowserFault('request_not_allowed')
        if mfa:
            return RedirectResponse('/admin/mfa', 303)
        args = arguments(fields['notice_id'], fields['action_id'], fields['reason'])
        values = (context.access_token, args['p_notice'], args['p_action_id'], args['p_reason'])
        try:
            await run_in_threadpool(notices.apply, *values)
        except AccountFault as error:
            if error.code in ERRORS:
                return display(context, '<p>' + text(context, 'The record changed or the request is invalid. Reload the queue.',
                    'הרשומה השתנתה או שהבקשה אינה תקינה. יש לטעון מחדש את הרשימה.') + '</p><a href="' + PATH + '">' + text(context, 'Return', 'חזרה') + '</a>', 409)
            if error.code not in {'account_service_unavailable', 'account_response_invalid'}:
                raise
            try:
                saved = await run_in_threadpool(notices.operation, *values)
            except AccountFault as receipt_error:
                if receipt_error.code not in {'account_service_unavailable', 'account_response_invalid'}:
                    raise
                saved = {'state': 'not_confirmed'}
            if saved['state'] != 'committed':
                body = '<p>' + text(context, 'The result is uncertain. Retry this same acknowledgment.', 'התוצאה אינה ודאית. יש לחזור על אותו אישור.') + '</p>'
                return display(context, body + form(context, args['p_notice'], args['p_action_id'], args['p_reason'], True), 503)
        return display(context, '<p>' + text(context, 'Treatment recorded. Delivery status is unchanged.', 'הטיפול נרשם. מצב המסירה לא השתנה.')
                       + '</p><a href="' + PATH + '">' + text(context, 'Return to notifications', 'חזרה להתראות') + '</a>')
