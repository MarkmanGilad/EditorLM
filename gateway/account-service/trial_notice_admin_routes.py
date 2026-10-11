"""Documented operator conclusions for uncertain trial-retention mail."""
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
from trial_notice_admin import TrialNoticeAdmin, ERRORS, FIELDS, arguments

PATH = '/admin/trial-notifications'


def register_trial_notice_admin_routes(app, sessions, gateway, origin, page):
    if getattr(gateway, 'ledger_unit', None) != 'microcredits':
        return
    notices = TrialNoticeAdmin(gateway)

    def identity(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ''))
        return context, gateway.admin_context(context.access_token)

    def display(context, body, status=200):
        return page(text(context, 'Trial retention notifications', 'התראות שימור ניסיון'), '', locale=context.locale,
                    form=body, status=status, wide=True, nav=admin_shell(context, None))

    def form(context, values, uncertain=False):
        body = '<form method="post" action="' + PATH + '/resolve">' + hidden('csrf', context.csrf)
        if uncertain:
            for key in sorted(FIELDS):
                body += hidden(key, values[key] or '')
            body += hidden('confirmed', 'yes')
            body += '<p>' + escaped(values['reason']) + ' · ' + escaped(values['reference']) + '</p>'
        else:
            for key in ('notice_id', 'action_id', 'route'):
                body += hidden(key, values[key])
            body += '<label>' + text(context, 'Provider conclusion', 'מסקנת הספק') + '<select name="outcome" required>'
            body += '<option value="">' + text(context, 'Select', 'בחירה') + '</option>'
            body += '<option value="accepted">' + text(context, 'Provider accepted this exact notice', 'הספק קיבל את ההתראה המסוימת') + '</option>'
            body += '<option value="not_accepted">' + text(context, 'Provider conclusively confirms no acceptance', 'הספק אישר באופן סופי שההתראה לא התקבלה') + '</option></select></label>'
            for key, en, he, maximum in (
                    ('provider', 'Provider message ID (accepted only)', 'מזהה ההודעה אצל הספק (רק אם התקבלה)', 36),
                    ('reference', 'Retained provider evidence reference', 'הפניה לראיית הספק שנשמרה', 200),
                    ('evidence', 'SHA-256 of the retained evidence', 'גיבוב SHA-256 של הראיה שנשמרה', 64),
                    ('reason', 'Reason and verification performed', 'נימוק והאימות שבוצע', 300)):
                body += '<label>' + text(context, en, he) + '<input name="' + key + '" maxlength="' + str(maximum) + '"'
                body += (' required' if key != 'provider' else '') + '></label>'
            body += '<label><input type="checkbox" name="confirmed" value="yes" required>'
            body += text(context, 'I checked authoritative provider evidence for this exact notice and retained it. A timeout or empty search is not evidence.',
                         'בדקתי ושמרתי ראיה מוסמכת מהספק לגבי ההתראה המסוימת. פסק זמן או חיפוש ללא תוצאה אינם ראיה.') + '</label>'
        return body + '<button>' + text(context, 'Retry the same decision' if uncertain else 'Record verified conclusion',
                                        'חזרה על אותה הכרעה' if uncertain else 'רישום המסקנה שנבדקה') + '</button></form>'

    @app.get(PATH)
    async def queue(request: Request):
        context, mfa = await run_in_threadpool(identity, request)
        if mfa:
            return RedirectResponse('/admin/mfa', 303)
        query = request.query_params
        if set(query) - {'reviewed', 'offset'} or any(len(query.getlist(key)) != 1 for key in query):
            raise BrowserFault('request_not_allowed')
        reviewed, offset = query.get('reviewed', 'false'), query.get('offset', '0')
        if reviewed not in ('true', 'false') or not offset.isascii() or not offset.isdecimal() or len(offset) > 7:
            raise BrowserFault('request_not_allowed')
        result = await run_in_threadpool(notices.list, context.access_token, reviewed == 'true', int(offset))
        body = '<p>' + text(context,
            'Review the provider record using the exact notice reference below. Acceptance starts the full notice interval at this review, not at a historical date. Confirmed non-acceptance cancels the old schedule; the scheduler must recheck eligibility and send all required notices under a new schedule. This form does not send mail or delete resources.',
            'יש לבדוק את רישום הספק לפי מזהה ההתראה להלן. אישור קבלה מתחיל את מלוא תקופת ההתראה בעת הבירור. אי־קבלה מוכחת מבטלת את התזמון הישן; המתזמן יבדוק זכאות מחדש ויחויב בכל ההתראות בתזמון חדש. הטופס אינו שולח דואר או מוחק משאבים.') + '</p>'
        for done, en, he in (('false', 'Needs review', 'לבירור'), ('true', 'Decisions', 'הכרעות')):
            body += '<a href="' + PATH + '?reviewed=' + done + '">' + text(context, en, he) + '</a> '
        for row in result['rows']:
            content = '<p dir="ltr">' + escaped(row['account_id']) + '<br>' + escaped(row['case_id']) + '</p>'
            content += '<p dir="ltr">editorlm-trial-retention/' + escaped(row['id']) + '</p>'
            content += '<p dir="ltr">' + escaped(row['dispatch_started_at']) + ' · ' + escaped(row['case_state']) + '</p>'
            if row['resolution']:
                saved = row['resolution']
                if saved['outcome'] == 'not_accepted' and row['notice_state'] == 'sent':
                    content += '<p role="alert">' + text(context,
                        'A later provider acceptance conflicts with this recorded conclusion. Investigate with the provider; the old schedule remains cancelled.',
                        'קבלת ספק מאוחרת סותרת את המסקנה שנרשמה. נדרש בירור עם הספק; התזמון הישן נשאר מבוטל.') + '</p>'
                for key in ('outcome', 'provider_id', 'reason', 'evidence_reference', 'evidence_sha256', 'actor_id', 'resolved_at'):
                    content += '<p dir="auto">' + escaped(saved[key] or '—') + '</p>'
            else:
                content += form(context, dict(notice_id=row['id'], action_id=str(uuid4()), route=row['route_sha256']))
            body += card(content)
        if not result['rows']:
            body += '<p>' + text(context, 'No notices in this list.', 'אין התראות ברשימה זו.') + '</p>'
        for position, label in ((int(offset)-50, text(context, 'Previous', 'הקודם')), (int(offset)+50, text(context, 'Next', 'הבא'))):
            if 0 <= position < result['total']:
                body += '<a href="' + escaped(PATH + '?' + urlencode(dict(reviewed=reviewed, offset=position))) + '">' + label + '</a> '
        return display(context, body)

    @app.post(PATH + '/resolve')
    async def resolve(request: Request):
        fields = await form_fields(request, origin, FIELDS | {'csrf', 'confirmed'})
        context, mfa = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields['csrf']) or fields['confirmed'] != 'yes':
            raise BrowserFault('request_not_allowed')
        if mfa:
            return RedirectResponse('/admin/mfa', 303)
        values = arguments({key: fields[key] for key in FIELDS})
        try:
            await run_in_threadpool(notices.apply, context.access_token, values)
        except AccountFault as error:
            if error.code in ERRORS:
                return display(context, '<p>' + text(context, 'The notice changed or this decision conflicts with a saved record. Reload the list.',
                    'ההתראה השתנתה או שההכרעה סותרת רישום שנשמר. יש לטעון מחדש את הרשימה.') + '</p><a href="' + PATH + '">' + text(context, 'Return', 'חזרה') + '</a>', 409)
            if error.code not in {'account_service_unavailable', 'account_response_invalid'}:
                raise
            try:
                saved = await run_in_threadpool(notices.operation, context.access_token, values)
            except AccountFault as receipt_error:
                if receipt_error.code not in {'account_service_unavailable', 'account_response_invalid'}:
                    raise
                saved = {'state': 'not_confirmed'}
            if saved['state'] != 'committed':
                return display(context, '<p>' + text(context, 'The result is uncertain. Retry this exact decision.',
                    'התוצאה אינה ידועה. יש לחזור על אותה הכרעה בדיוק.') + '</p>' + form(context, values, True), 503)
        return display(context, '<p>' + text(context, 'The operator conclusion and evidence reference were recorded.',
            'מסקנת המנהל וההפניה לראיה נשמרו.') + '</p><a href="' + PATH + '?reviewed=true">' + text(context, 'Decisions', 'הכרעות') + '</a>')
