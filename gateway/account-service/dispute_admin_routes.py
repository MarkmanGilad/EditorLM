"""Separate preview, consent and exact recovery for dispute hold release."""
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault
from admin_routes import escaped, hidden
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from dispute_admin import DisputeAdmin, ERRORS, resolution_arguments
from site_layout import admin_shell, text

PATH = '/admin/payment-refunds'
FIELDS = {'csrf', 'environment', 'original_adjustment', 'reason','reversal_adjustment'}
CONSENT = FIELDS | {'preview_sha256', 'action_id', 'confirmed'}


def register_dispute_admin_routes(app, sessions, gateway, origin, page):
    disputes = DisputeAdmin(gateway)

    def identity(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ''))
        return context, gateway.admin_context(context.access_token)

    def display(context, body, status=200):
        return page(text(context, 'Dispute review', 'בירור מחלוקת'), '', locale=context.locale,
                    form=body, status=status, wide=True, nav=admin_shell(context, None))

    def back(context):
        return '<p><a href="'+PATH+'">'+text(context, 'Return to refund review', 'חזרה לבירור החזרים')+'</a></p>'

    def unavailable(context):
        return display(context, '<p>'+text(context,
            'This dispute cannot be released from this preview. Verify the current evidence and completion of its financial adjustments, then review again.',
            'לא ניתן להסיר את החסימה מתצוגה זו. יש לבדוק את הראיות העדכניות ואת השלמת ההתאמות הכספיות, ולבדוק שוב.')+'</p>'+back(context), 409)

    def confirmation(context, fields, uncertain=False):
        body = '<form method="post" action="'+PATH+'/resolve-dispute">'
        for key in sorted(CONSENT-{'confirmed'}):
            body += hidden(key, context.csrf if key == 'csrf' else fields[key])
        if uncertain:
            body += hidden('confirmed','yes')
        else:
            body += '<label><input type="checkbox" name="confirmed" value="yes" required>'+text(context,
                'Confirm completion of this dispute review. Reactivation remains a separate administrator action.',
                'אישור סיום בירור מחלוקת זו. הפעלה מחדש נשארת פעולת מנהל נפרדת.')+'</label>'
        return body+'<button>'+text(context, 'Retry same decision' if uncertain else 'Complete this review',
            'חזרה על אותה החלטה' if uncertain else 'סיום הבירור')+'</button></form>'

    async def submitted(request, required):
        if request.query_params:
            raise BrowserFault('request_not_allowed')
        fields = await form_fields(request, origin, required)
        context, mfa = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields['csrf']):
            raise BrowserFault('request_not_allowed')
        return fields, context, mfa

    @app.post(PATH+'/dispute-preview')
    async def preview(request: Request):
        fields, context, mfa = await submitted(request, FIELDS)
        if mfa:
            return RedirectResponse('/admin/mfa',303)
        args = resolution_arguments(fields['environment'], fields['original_adjustment'], '0'*64, str(uuid4()), fields['reason'], fields['reversal_adjustment'] or None)
        try:
            value = await run_in_threadpool(disputes.preview, context.access_token, args['p_environment'], args['p_original'],args['p_reversal'])
        except AccountFault as error:
            if error.code in ERRORS:
                return unavailable(context)
            raise
        body = '<p dir="ltr">'+escaped(value['account_id'])+'<br>'+escaped(value['original_adjustment'])+'</p>'
        messages={
            'existing_rights_unchanged':('No net refund remains on this purchase. Existing subscription rights remain unchanged.',
                'לא נותר החזר כספי נטו ברכישה זו. זכויות המנוי הקיימות נשמרות.'),
            'retained_partial_payment':('Part of the payment remains. Its original service period remains valid; unused credits and future allocations follow the recorded refund decisions.',
                'נותר תשלום חלקי. תקופת השירות המקורית נשמרת; הקרדיטים שלא נוצלו וההקצאות העתידיות מותאמים לפי החלטות ההחזר שנרשמו.'),
            'withdrawn_full_payment':('The payment has been fully refunded. It no longer provides service rights or future allocations. Other purchases and independent grants remain separate.',
                'התשלום הוחזר במלואו. הוא אינו מקנה עוד זכאות לשירות או הקצאות עתידיות. רכישות ומתנות נפרדות נשארות עצמאיות.'),
        }
        if value['reversal_adjustment']:
            body+='<p>'+text(context,'Warning reversal verified. This review releases only the selected warning and reversal holds; it creates no credit adjustment.',
                'ביטול האזהרה אומת. בירור זה מסיר רק את חסימות האזהרה והביטול שנבחרו; הוא אינו יוצר התאמת קרדיטים.')+'</p>'
            body+='<p dir="ltr">'+escaped(value['reversal_adjustment'])+'</p>'
        body += '<p>'+escaped(args['p_reason'])+'</p><p>'+text(context,*messages[value['entitlement_disposition']])+'</p>'
        body += '<p>'+text(context,'Credit adjustments are complete. Other dispute holds remain in force. This action does not reactivate the account.',
            'התאמות הקרדיטים הושלמו. חסימות ממחלוקות אחרות נשארות בתוקף. פעולה זו אינה מפעילה מחדש את החשבון.')+'</p>'
        body += '<p>'+text(context,'Provider subscription billing is managed separately in Paddle.',
            'החיוב העתידי של המנוי מנוהל בנפרד ב־Paddle.')+'</p>'
        body += '<p>'+text(context, 'Holds to release: ', 'חסימות להסרה: ')+str(len(value['holds']))+'</p>'
        for hold in value['holds']:
            body += '<p dir="ltr">'+escaped(hold['adjustment_id'])+' · '+escaped(hold['observed_at'])+'</p>'
        fields.update(preview_sha256=value['preview_sha256'], action_id=str(uuid4()), reason=args['p_reason'])
        return display(context, body+confirmation(context,fields))

    @app.post(PATH+'/resolve-dispute')
    async def resolve(request: Request):
        fields, context, mfa = await submitted(request, CONSENT)
        if mfa:
            return RedirectResponse('/admin/mfa',303)
        if fields['confirmed'] != 'yes':
            raise BrowserFault('request_not_allowed')
        args = resolution_arguments(fields['environment'], fields['original_adjustment'], fields['preview_sha256'], fields['action_id'], fields['reason'],fields['reversal_adjustment'] or None)
        try:
            result = await run_in_threadpool(disputes.resolve, context.access_token, args)
        except AccountFault as error:
            if error.code in ERRORS:
                return unavailable(context)
            if error.code not in {'account_service_unavailable','account_response_invalid'}:
                raise
            try:
                saved = await run_in_threadpool(disputes.operation, context.access_token, args)
            except AccountFault as receipt_error:
                if receipt_error.code not in {'account_service_unavailable','account_response_invalid'}:
                    raise
                saved = {'state':'not_confirmed'}
            if saved['state'] != 'committed':
                return display(context, '<p>'+text(context, 'Result uncertain. Retry the same review decision.',
                    'התוצאה אינה ודאית. יש לחזור על אותה החלטת בירור.')+'</p>'+confirmation(context,fields,True),503)
            result = saved['result']
        body = '<p>'+text(context, 'Dispute review recorded. Released holds: ', 'בירור המחלוקת נרשם. חסימות שהוסרו: ')+str(result['released_holds'])+'</p>'
        body += '<p>'+text(context, 'Other unresolved holds: ', 'חסימות אחרות שטרם הוסרו: ')+str(result['remaining_holds'])+'</p>'
        body += '<p>'+text(context, 'Account access has not been changed. Reactivation requires a separate administrator action.',
            'הגישה לחשבון לא שונתה. הפעלה מחדש דורשת פעולת מנהל נפרדת.')+'</p>'
        return display(context,body+back(context))
