"""Explicit consent to queue an authoritative provider read for review."""
from urllib.parse import urlencode
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault
from adjustment_recheck import AdjustmentRecheck, ERRORS, recheck_arguments
from admin_routes import escaped, hidden
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from refund_admin import scope
from site_layout import admin_shell, text

PATH = '/admin/payment-refunds/evidence/recheck'
FIELDS = {'csrf', 'environment', 'adjustment_id', 'reason'}
CONSENT = FIELDS | {'preview_sha256', 'action_id', 'confirmed'}


def register_adjustment_recheck_routes(app, sessions, gateway, origin, page):
    service = AdjustmentRecheck(gateway)

    def identity(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ''))
        return context, gateway.admin_context(context.access_token)

    def display(context, body, status=200):
        return page(text(context, 'Recheck adjustment', 'בדיקה חוזרת של ההתאמה'), '', locale=context.locale,
                    form=body, status=status, wide=True, nav=admin_shell(context, None))

    def back(context, fields):
        url = '/admin/payment-refunds/evidence?' + urlencode({k: fields[k] for k in ('environment', 'adjustment_id')})
        return '<p><a href="' + escaped(url) + '">' + text(context, 'Return to read history', 'חזרה להיסטוריית הקריאות') + '</a></p>'

    def unavailable(context, fields):
        return display(context, '<p>' + text(context,
            'A read is already pending, or the evidence changed. Return to the history and review again.',
            'קריאה כבר ממתינה, או שהראיות השתנו. יש לחזור להיסטוריה ולבדוק שוב.') + '</p>' + back(context, fields), 409)

    def confirmation(context, fields, uncertain=False):
        body = '<form method="post" action="' + PATH + '">'
        for key in sorted(CONSENT - {'confirmed'}):
            body += hidden(key, context.csrf if key == 'csrf' else fields[key])
        if uncertain:
            body += hidden('confirmed', 'yes')
        else:
            body += '<label><input type="checkbox" name="confirmed" value="yes" required>' + text(context,
                'Request a new provider read for this adjustment.', 'בקשת קריאה חדשה מהספק להתאמה זו.') + '</label>'
        return body + '<button>' + text(context, 'Retry the same request' if uncertain else 'Request read',
            'חזרה על אותה בקשה' if uncertain else 'בקשת קריאה') + '</button></form>'

    async def submitted(request, required):
        if request.query_params:
            raise BrowserFault('request_not_allowed')
        fields = await form_fields(request, origin, required)
        context, mfa = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields['csrf']):
            raise BrowserFault('request_not_allowed')
        return fields, context, mfa

    @app.get(PATH)
    async def form(request: Request):
        fields = dict(request.query_params)
        if set(fields) != {'environment', 'adjustment_id'} or len(request.query_params.multi_items()) != 2:
            raise BrowserFault('request_not_allowed')
        scope(fields['environment'], fields['adjustment_id'], 'keep')
        context, mfa = await run_in_threadpool(identity, request)
        if mfa:
            return RedirectResponse('/admin/mfa', 303)
        body = '<p dir="ltr">' + escaped(fields['adjustment_id']) + '</p><form method="post" action="' + PATH + '/preview">'
        for key, value in fields.items():
            body += hidden(key, value)
        body += hidden('csrf', context.csrf) + '<label>' + text(context, 'Review reason', 'סיבת הבירור')
        body += '<input name="reason" required maxlength="300"></label><button>' + text(context, 'Preview', 'תצוגה מקדימה') + '</button></form>'
        return display(context, body + back(context, fields))

    @app.post(PATH + '/preview')
    async def preview(request: Request):
        fields, context, mfa = await submitted(request, FIELDS)
        if mfa:
            return RedirectResponse('/admin/mfa', 303)
        args = recheck_arguments(fields['environment'], fields['adjustment_id'], '0'*64, str(uuid4()), fields['reason'])
        try:
            value = await run_in_threadpool(service.preview, context.access_token, args['p_environment'], args['p_adjustment'])
        except AccountFault as error:
            if error.code in ERRORS:
                return unavailable(context, fields)
            raise
        fields.update(preview_sha256=value['preview_sha256'], action_id=str(uuid4()), reason=args['p_reason'])
        body = '<p dir="ltr">' + escaped(value['account_id']) + '<br>' + escaped(value['adjustment_id']) + '</p>'
        body += '<p>' + text(context, 'Latest recorded read: ', 'הקריאה האחרונה שנרשמה: ') + escaped(value['recorded_at']) + '</p>'
        body += '<p>' + escaped(args['p_reason']) + '</p><p>' + text(context,
            'The worker will fetch current provider evidence and apply its normal validated processing. A conflicting version still requires a separate review decision.',
            'העובד יקרא ראיות עדכניות מהספק ויעבד אותן לפי הכללים המאומתים הרגילים. גרסה סותרת עדיין דורשת הכרעת בירור נפרדת.') + '</p>'
        return display(context, body + confirmation(context, fields))

    @app.post(PATH)
    async def request_read(request: Request):
        fields, context, mfa = await submitted(request, CONSENT)
        if mfa:
            return RedirectResponse('/admin/mfa', 303)
        if fields['confirmed'] != 'yes':
            raise BrowserFault('request_not_allowed')
        args = recheck_arguments(fields['environment'], fields['adjustment_id'], fields['preview_sha256'], fields['action_id'], fields['reason'])
        try:
            await run_in_threadpool(service.request, context.access_token, args)
        except AccountFault as error:
            if error.code in ERRORS:
                return unavailable(context, fields)
            if error.code not in {'account_service_unavailable', 'account_response_invalid'}:
                raise
            try:
                saved = await run_in_threadpool(service.operation, context.access_token, args)
            except AccountFault as receipt_error:
                if receipt_error.code not in {'account_service_unavailable', 'account_response_invalid'}:
                    raise
                saved = {'state': 'not_confirmed'}
            if saved['state'] != 'committed':
                return display(context, '<p>' + text(context, 'Result uncertain. Retry the same request.',
                    'התוצאה אינה ודאית. יש לחזור על אותה בקשה.') + '</p>' + confirmation(context, fields, True), 503)
        return display(context, '<p>' + text(context,
            'The read request was recorded. Check the history for its result; recording the request does not confirm that the read has completed.',
            'בקשת הקריאה נרשמה. יש לבדוק את התוצאה בהיסטוריה; רישום הבקשה אינו אישור שהקריאה הושלמה.') + '</p>' + back(context, fields))
