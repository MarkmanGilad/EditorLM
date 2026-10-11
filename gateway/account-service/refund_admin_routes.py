"""MFA review of provider refunds with exact preview and decision recovery."""
from urllib.parse import urlencode
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault
from admin_routes import escaped, hidden
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from credit_values import credit_units, format_credit_units
from refund_admin import RefundAdmin, ERRORS, arguments, reversal_arguments
from refund_invoice_lines import invoice_lines_html
from site_layout import admin_shell, card, text

PATH = '/admin/payment-refunds'
BASE_FIELDS = {'csrf', 'environment', 'adjustment_id', 'choice', 'reason'}
DECISION_FIELDS = BASE_FIELDS | {'preview_sha256', 'action_id', 'confirmed'}
REVERSAL_FIELDS = {'csrf','environment','original_adjustment','reversal_adjustment','reason'}
REVERSAL_DECISION_FIELDS = REVERSAL_FIELDS | {'preview_sha256','action_id','confirmed'}


def money(value):
    whole, cents = divmod(int(value), 100)
    return f'USD {whole:,}.{cents:02d}'


def credits(value):
    return format_credit_units(credit_units(value))


def register_refund_admin_routes(app, sessions, gateway, origin, page):
    if getattr(gateway, 'ledger_unit', None) != 'microcredits':
        return
    refunds = RefundAdmin(gateway)
    from dispute_admin_routes import register_dispute_admin_routes
    register_dispute_admin_routes(app, sessions, gateway, origin, page)
    from adjustment_evidence_routes import register_adjustment_evidence_routes
    register_adjustment_evidence_routes(app,sessions,gateway,origin,page)
    from refund_correction_routes import register_refund_correction_routes
    register_refund_correction_routes(app,sessions,gateway,origin,page)
    from refund_history_routes import register_refund_history_routes
    register_refund_history_routes(app,sessions,gateway,origin,page)

    def identity(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ''))
        return context, gateway.admin_context(context.access_token)

    def display(context, body, status=200):
        return page(text(context, 'Refund credit decisions', 'קרדיטים בעקבות החזר'), '', locale=context.locale,
                    form=body, status=status, wide=True, nav=admin_shell(context, None))

    def back(context, environment):
        return '<p><a href="' + PATH + '?environment=' + environment + '">' + text(context, 'Return to refunds', 'חזרה להחזרים') + '</a></p>'

    def stale(context, environment):
        return display(context, '<p>' + text(context,
            'This evidence or balance changed, or cannot support this decision. Reload the refund and review a new preview.',
            'הראיות או היתרה השתנו, או שאינן מאפשרות החלטה זו. יש לטעון מחדש ולבדוק תצוגה מקדימה חדשה.')
            + '</p>' + back(context, environment), 409)

    def choice_label(context, choice):
        return text(context, *({'keep': ('Keep credits for this refund', 'השארת הקרדיטים בגין החזר זה'),
            'cancel_unused': ('Remove proportional unused credits', 'גריעת הקרדיטים היחסיים שלא נוצלו')}[choice]))

    def confirmation(context, fields, uncertain=False):
        body = '<form method="post" action="' + PATH + '/decide">'
        for key in sorted(DECISION_FIELDS - {'confirmed'}):
            body += hidden(key, context.csrf if key == 'csrf' else fields[key])
        if uncertain:
            body += hidden('confirmed', 'yes')
        else:
            body += '<label><input type="checkbox" name="confirmed" value="yes" required>' + text(context,
                'Confirm this credit decision. The money refund is handled in Paddle.',
                'אישור החלטת הקרדיטים. ההחזר הכספי מטופל ב־Paddle.') + '</label>'
        body += '<button>' + text(context, 'Retry the same decision' if uncertain else 'Confirm credit decision',
            'חזרה על אותה החלטה' if uncertain else 'אישור החלטת הקרדיטים') + '</button></form>'
        return body

    def reversal_confirmation(context,fields,uncertain=False):
        body='<form method="post" action="'+PATH+'/reverse">'
        for key in sorted(REVERSAL_DECISION_FIELDS-{'confirmed'}):
            body+=hidden(key,context.csrf if key=='csrf' else fields[key])
        if uncertain:
            body+=hidden('confirmed','yes')
        else:
            body+='<label><input type="checkbox" name="confirmed" value="yes" required>'+text(context,
                'Confirm the counter-adjustment. Account access is reviewed separately.',
                'אישור ההתאמה הנגדית. גישה לחשבון נבחנת בנפרד.')+'</label>'
        body+='<button>'+text(context,'Retry the same counter-adjustment' if uncertain else 'Confirm counter-adjustment',
            'חזרה על אותה התאמה נגדית' if uncertain else 'אישור התאמה נגדית')+'</button></form>'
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
        result = await run_in_threadpool(refunds.list, context.access_token, environment, int(offset))
        body = '<h2>' + environment.title() + '</h2><p>' + text(context,
            'These are provider records. Credit decisions do not send a refund or cancel a subscription.',
            'אלה רישומי הספק. החלטת קרדיטים אינה מבצעת החזר כספי או מבטלת מנוי.') + '</p>'
        body += '<p>'+text(context,'Keeping existing credits does not preserve service rights or future allocations from a fully refunded payment.',
            'השארת קרדיטים קיימים אינה משמרת זכאות לשירות או הקצאות עתידיות מכוח תשלום שהוחזר במלואו.')+'</p>'
        for env in ('sandbox', 'live'):
            body += '<a href="' + PATH + '?environment=' + env + '">' + env.title() + '</a> '
        for row in result['rows']:
            content = '<p dir="ltr">' + escaped(row['adjustment_id']) + '<br>' + escaped(row['account_id'])
            content += '<br>' + escaped(row['transaction_id']) + '</p><p dir="auto">'
            content += escaped(row['action']) + ' · ' + escaped(row['status']) + ' · ' + money(row['total_minor']) + '</p>'
            content += '<p>' + text(context, 'Credits removed from this purchase so far: ', 'קרדיטים שנגרעו מרכישה זו עד כה: ')
            content += credits(row['cancelled_units']) + '</p>'
            content += '<p>'+text(context,'Credits restored from this purchase so far: ','קרדיטים שהוחזרו מרכישה זו עד כה: ')+credits(row['restored_units'])+'</p>'
            if row['decision']:
                saved = row['decision']
                content += '<p>' + choice_label(context, saved['choice']) + ' · ' + escaped(saved['reason']) + '</p>'
                actor = saved['actor_id'] if saved['source'] == 'administrator' else text(context, 'Confirmed provider chargeback', 'הכחשת עסקה מאושרת אצל הספק')
                content += '<p dir="auto">' + escaped(actor) + ' · ' + escaped(saved['recorded_at']) + '</p>'
                content += '<p>' + escaped(row['work_state'] or '—') + '</p>'
            if row['evidence_conflict'] or row['decision'] and not row['decision_current']:
                content += '<p>' + text(context, 'Provider evidence changed or conflicts with previous records. Review the evidence before any counter-adjustment.',
                    'ראיות הספק השתנו או סותרות רישום קודם. יש לבדוק את הראיות לפני התאמה נגדית.') + '</p>'
                original = row['adjustment_id'] if row['decision'] else row['reversal']['original_adjustment'] if row['reversal'] else None
                if original:
                    content += '<p><a href="' + escaped(PATH+'/correction?'+urlencode(dict(environment=environment,original_adjustment=original))) + '">' + text(context,
                        'Review a financial correction', 'בדיקת תיקון כספי') + '</a></p>'
            elif not row['decision'] and row['action'] == 'refund' and row['status'] == 'approved':
                content += '<form method="post" action="' + PATH + '/preview">'
                for key, value in dict(csrf=context.csrf, environment=environment, adjustment_id=row['adjustment_id']).items():
                    content += hidden(key, value)
                content += '<label>' + text(context, 'Credit decision', 'החלטת קרדיטים') + '<select name="choice" required><option value="">—</option>'
                for choice in ('keep', 'cancel_unused'):
                    content += '<option value="' + choice + '">' + choice_label(context, choice) + '</option>'
                content += '</select></label><label>' + text(context, 'Reason', 'נימוק') + '<input name="reason" maxlength="300" required></label>'
                content += '<button>' + text(context, 'Review before confirming', 'בדיקה לפני אישור') + '</button></form>'
            if row['reversal']:
                reverse=row['reversal']
                content+='<p>'+text(context,'Counter-adjustment recorded: ','נרשמה התאמה נגדית: ')+escaped(reverse['reason'])+'</p>'
                content+='<p dir="ltr">'+escaped(reverse['original_adjustment'])+' · '+escaped(reverse['recorded_at'])+'</p>'
            elif not row['evidence_conflict'] and ((row['decision'] and row['status']=='reversed')
                    or row['action']=='chargeback_reverse' and row['status']=='approved'):
                content+='<form method="post" action="'+PATH+'/reversal-preview">'
                for key,value in dict(csrf=context.csrf,environment=environment,reversal_adjustment=row['adjustment_id']).items():
                    content+=hidden(key,value)
                if row['decision']:
                    content+=hidden('original_adjustment',row['adjustment_id'])
                else:
                    content+='<label>'+text(context,'Original chargeback adjustment ID','מזהה התאמת החיוב החוזר המקורית')
                    content+='<input name="original_adjustment" pattern="adj_[a-z0-9]{26}" required></label>'
                content+='<label>'+text(context,'Reason','נימוק')+'<input name="reason" maxlength="300" required></label>'
                content+='<button>'+text(context,'Review counter-adjustment','בדיקת התאמה נגדית')+'</button></form>'
            content+='<p><a href="'+escaped(PATH+'/evidence?'+urlencode(dict(environment=environment,adjustment_id=row['adjustment_id'])))+'">'+text(context,'Read evidence history','היסטוריית ראיות הקריאה')+'</a></p>'
            original = row['adjustment_id'] if row['decision'] else row['reversal']['original_adjustment'] if row['reversal'] else None
            if original:
                content+='<p><a href="'+escaped(PATH+'/correction/history?'+urlencode(dict(environment=environment,original_adjustment=original)))+'">'+text(context,'Financial correction history','היסטוריית תיקונים כספיים')+'</a></p>'
            if row['dispute_resolution']:
                resolution=row['dispute_resolution']
                content+='<p>'+text(context,'Previous dispute review: ','בירור מחלוקת קודם: ')+escaped(resolution['reason'])+'</p>'
                content+='<p dir="ltr">'+escaped(resolution['actor_id'])+' · '+escaped(resolution['recorded_at'])+'</p>'
            if (row['dispute_hold_open'] and row['decision'] and row['decision']['source']=='provider_chargeback'
                    and row['decision_current'] and not row['evidence_conflict'] and row['work_state']=='done'):
                content+='<form method="post" action="'+PATH+'/dispute-preview">'
                for key,value in dict(csrf=context.csrf,environment=environment,original_adjustment=row['adjustment_id'],reversal_adjustment='').items():
                    content+=hidden(key,value)
                content+='<p>'+text(context,'Review the settled money, credits and paid rights before releasing this dispute hold.',
                    'יש לבדוק את הסדרת הכסף, הקרדיטים והזכאות לפני הסרת חסימת מחלוקת זו.')+'</p>'
                content+='<label>'+text(context,'Reason','נימוק')+'<input name="reason" maxlength="300" required></label>'
                content+='<button>'+text(context,'Review dispute completion','בדיקת סיום הבירור')+'</button></form>'
            if row['dispute_hold_open'] and not row['evidence_conflict'] and (
                    row['action']=='chargeback_warning' and row['status']=='reversed'
                    or row['action']=='chargeback_warning_reverse' and row['status']=='approved'):
                content+='<form method="post" action="'+PATH+'/dispute-preview">'
                for key,value in dict(csrf=context.csrf,environment=environment,reversal_adjustment=row['adjustment_id']).items():
                    content+=hidden(key,value)
                if row['action']=='chargeback_warning':
                    content+=hidden('original_adjustment',row['adjustment_id'])
                else:
                    content+='<label>'+text(context,'Original warning adjustment ID','מזהה התאמת האזהרה המקורית')
                    content+='<input name="original_adjustment" pattern="adj_[a-z0-9]{26}" required></label>'
                content+='<label>'+text(context,'Reason','נימוק')+'<input name="reason" maxlength="300" required></label>'
                content+='<button>'+text(context,'Review warning completion','בדיקת סיום האזהרה')+'</button></form>'
            body += card(content)
        if not result['rows']:
            body += '<p>' + text(context, 'No adjustment records.', 'אין רישומי התאמות.') + '</p>'
        for position, label in ((int(offset)-50, text(context, 'Previous', 'הקודם')), (int(offset)+50, text(context, 'Next', 'הבא'))):
            if 0 <= position < result['total']:
                body += '<a href="' + escaped(PATH + '?' + urlencode(dict(environment=environment, offset=position))) + '">' + label + '</a> '
        return display(context, body)

    async def submitted(request, required):
        if request.query_params:
            raise BrowserFault('request_not_allowed')
        fields = await form_fields(request, origin, required)
        context, mfa = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields['csrf']):
            raise BrowserFault('request_not_allowed')
        return fields, context, mfa

    @app.post(PATH + '/preview')
    async def preview(request: Request):
        fields, context, mfa = await submitted(request, BASE_FIELDS)
        if mfa:
            return RedirectResponse('/admin/mfa', 303)
        # Validate reason and scope before requesting the read-only preview.
        args = arguments(fields['environment'], fields['adjustment_id'], fields['choice'], '0'*64, str(uuid4()), fields['reason'])
        try:
            value = await run_in_threadpool(refunds.preview, context.access_token, args['p_environment'], args['p_adjustment'], args['p_choice'])
        except AccountFault as error:
            if error.code in ERRORS:
                return stale(context, args['p_environment'])
            raise
        body = '<h2>' + choice_label(context, value['choice']) + '</h2><p dir="ltr">' + escaped(value['account_id'])
        body += '<br>' + escaped(value['adjustment_id']) + '</p><p>' + escaped(args['p_reason']) + '</p>'
        label=('Refund attributed to the base item: ','החזר המיוחס לפריט הבסיס: ') if any(row['kind']=='base' for row in value.get('invoice_lines',[])) else ('Refund attributed to this purchase: ','החזר המיוחס לרכישה זו: ')
        body += '<p>' + text(context,*label) + money(value['refund_minor'])
        body += ' / ' + money(value['denominator_minor']) + '</p>'
        body += '<p>' + text(context, 'Cumulative refund amount selected for credit removal: ', 'סכום ההחזרים המצטבר שנבחר לגריעת קרדיטים: ')
        body += money(value['cumulative_cancel_minor']) + '</p>'
        body += '<table><thead><tr>'
        for en, he in [('Original credits', 'קרדיטים מקוריים'), ('Used', 'נוצלו'), ('Reserved for work', 'שמורים לעבודה'),
                       ('Previously removed', 'נגרעו בעבר'), ('Already removed for refunds', 'נגרעו בגין החזרים'), ('Cumulative target', 'יעד גריעה מצטבר')]:
            body += '<th>' + text(context, en, he) + '</th>'
        body += '</tr></thead><tbody>'
        for lot in value['allocations']:
            body += '<tr>' + ''.join('<td>' + credits(lot[k]) + '</td>' for k in
                ('credit_units', 'used_units', 'reserved_units', 'cancelled_units', 'refunded_units', 'target_units')) + '</tr>'
        body += '</tbody></table><p>' + text(context,
            'Removal is capped at unused credits from this purchase. Gifts remain intact and no debt is created. Active work or an unresolved upgrade delays removal. The same proportion also applies to later monthly allocations from this payment.',
            'הגריעה מוגבלת לקרדיטים שלא נוצלו מרכישה זו. מתנות נשמרות ולא נוצר חוב. עבודה פעילה או שדרוג שלא הוכרע מעכבים גריעה. אותו יחס חל גם על הקצאות חודשיות עתידיות מתשלום זה.') + '</p>'
        body+=invoice_lines_html(context,value)
        fields.update(preview_sha256=value['preview_sha256'], action_id=args['p_action_id'], reason=args['p_reason'])
        return display(context, body + confirmation(context, fields) + back(context, args['p_environment']))

    @app.post(PATH + '/decide')
    async def decide(request: Request):
        fields, context, mfa = await submitted(request, DECISION_FIELDS)
        if fields['confirmed'] != 'yes':
            raise BrowserFault('request_not_allowed')
        if mfa:
            return RedirectResponse('/admin/mfa', 303)
        args = arguments(fields['environment'], fields['adjustment_id'], fields['choice'], fields['preview_sha256'], fields['action_id'], fields['reason'])
        fields['reason'] = args['p_reason']
        values = (context.access_token, args['p_environment'], args['p_adjustment'], args['p_choice'],
                  args['p_preview_sha256'], args['p_action_id'], args['p_reason'])
        try:
            result = await run_in_threadpool(refunds.apply, *values)
        except AccountFault as error:
            if error.code in ERRORS:
                return stale(context, args['p_environment'])
            if error.code not in {'account_service_unavailable', 'account_response_invalid'}:
                raise
            try:
                saved = await run_in_threadpool(refunds.operation, *values)
            except AccountFault as receipt_error:
                if receipt_error.code not in {'account_service_unavailable', 'account_response_invalid'}:
                    raise
                saved = {'state': 'not_confirmed'}
            if saved['state'] != 'committed':
                return display(context, '<p>' + text(context,
                    'The result is uncertain. Retry this same decision; do not create a replacement.',
                    'התוצאה אינה ודאית. יש לחזור על אותה החלטה, ללא יצירת החלטה חלופית.') + '</p>'
                    + '<p>' + escaped(fields['reason']) + '</p>' + confirmation(context, fields, True), 503)
            result = saved['result']
        messages = {
            'done': ('Credit decision recorded and applied.', 'החלטת הקרדיטים נרשמה והוחלה.'),
            'waiting_for_holds': ('Decision recorded. Removal waits for existing work to finish.', 'ההחלטה נרשמה. הגריעה ממתינה לסיום עבודה קיימת.'),
            'waiting_for_upgrade': ('Decision recorded. Removal waits for the upgrade to be resolved.', 'ההחלטה נרשמה. הגריעה ממתינה להכרעת השדרוג.'),
            'queued': ('Decision recorded and queued.', 'ההחלטה נרשמה וממתינה לביצוע.'),
            'attention': ('Decision recorded; changed evidence requires investigation.', 'ההחלטה נרשמה; שינוי בראיות דורש בירור.'),
        }
        body = '<p>' + text(context, *messages[result['result']['state']]) + '</p><p>'
        body += text(context, 'Credits removed in this operation: ', 'קרדיטים שנגרעו בפעולה זו: ') + credits(result['result']['cancelled_units']) + '</p>'
        return display(context, body + back(context, args['p_environment']))

    @app.post(PATH+'/reversal-preview')
    async def reversal_preview(request:Request):
        fields,context,mfa=await submitted(request,REVERSAL_FIELDS)
        if mfa:
            return RedirectResponse('/admin/mfa',303)
        args=reversal_arguments(fields['environment'],fields['original_adjustment'],fields['reversal_adjustment'],'0'*64,str(uuid4()),fields['reason'])
        try:
            value=await run_in_threadpool(refunds.reversal_preview,context.access_token,args['p_environment'],args['p_original'],args['p_reversal'])
        except AccountFault as error:
            if error.code in ERRORS:
                return stale(context,args['p_environment'])
            raise
        body='<h2>'+text(context,'Review counter-adjustment','בדיקת התאמה נגדית')+'</h2><p dir="ltr">'
        body+=escaped(value['account_id'])+'<br>'+escaped(value['original_adjustment'])+'<br>'+escaped(value['reversal_adjustment'])+'</p>'
        label=('Verified reversal for the base item: ','סכום הביטול המאומת לפריט הבסיס: ') if any(row['kind']=='base' for row in value.get('invoice_lines',[])) else ('Verified reversed money: ','סכום הביטול המאומת: ')
        body+='<p>'+escaped(args['p_reason'])+'</p><p>'+text(context,*label)+money(value['reversal_minor'])+'</p>'
        body+='<p>'+text(context,'Remaining cumulative refund for credit removal: ','יתרת ההחזרים המצטברת לצורך גריעת קרדיטים: ')+money(value['cumulative_cancel_minor'])+'</p>'
        body+=invoice_lines_html(context,value)
        body+='<table><thead><tr>'
        for en,he in [('Original credits','קרדיטים מקוריים'),('Removed for refunds','נגרעו בגין החזרים'),('Remaining target','יעד הגריעה שנותר'),('Reserved for work','שמורים לעבודה'),('Expiry','תוקף')]:
            body+='<th>'+text(context,en,he)+'</th>'
        body+='</tr></thead><tbody>'
        for lot in value['allocations']:
            body+='<tr>'+''.join('<td>'+credits(lot[k])+'</td>' for k in ('credit_units','refunded_units','target_units','reserved_units'))
            body+='<td>'+escaped(lot['expires_at'] or '—')+'</td></tr>'
        body+='</tbody></table><p>'+text(context,
            'Only credits removed from this purchase and still valid can be restored. Expired allocations and closing or deleted accounts receive no new credits. Existing work may delay the adjustment. Account suspension remains for separate review.',
            'ניתן להחזיר רק קרדיטים שנגרעו מרכישה זו ועדיין בתוקף. הקצאות שפגו וחשבונות בסגירה או מחוקים אינם מקבלים קרדיטים חדשים. עבודה קיימת עשויה לעכב את ההתאמה. השעיית החשבון נשארת לבירור נפרד.')+'</p>'
        fields.update(preview_sha256=value['preview_sha256'],action_id=args['p_action_id'],reason=args['p_reason'])
        return display(context,body+reversal_confirmation(context,fields)+back(context,args['p_environment']))

    @app.post(PATH+'/reverse')
    async def reverse(request:Request):
        fields,context,mfa=await submitted(request,REVERSAL_DECISION_FIELDS)
        if fields['confirmed']!='yes':
            raise BrowserFault('request_not_allowed')
        if mfa:
            return RedirectResponse('/admin/mfa',303)
        args=reversal_arguments(fields['environment'],fields['original_adjustment'],fields['reversal_adjustment'],fields['preview_sha256'],fields['action_id'],fields['reason'])
        fields['reason']=args['p_reason']
        values=(context.access_token,args['p_environment'],args['p_original'],args['p_reversal'],args['p_preview_sha256'],args['p_action_id'],args['p_reason'])
        try:
            result=await run_in_threadpool(refunds.reverse,*values)
        except AccountFault as error:
            if error.code in ERRORS:
                return stale(context,args['p_environment'])
            if error.code not in {'account_service_unavailable','account_response_invalid'}:
                raise
            try:
                saved=await run_in_threadpool(refunds.reversal_operation,*values)
            except AccountFault as receipt_error:
                if receipt_error.code not in {'account_service_unavailable','account_response_invalid'}:
                    raise
                saved={'state':'not_confirmed'}
            if saved['state']!='committed':
                return display(context,'<p>'+text(context,'Result uncertain. Retry this same counter-adjustment.',
                    'התוצאה אינה ודאית. יש לחזור על אותה התאמה נגדית.')+'</p>'+reversal_confirmation(context,fields,True),503)
            result=saved['result']
        applied=result['result']
        message=text(context,'Counter-adjustment applied.','ההתאמה הנגדית הוחלה.') if applied['state']=='done' else text(context,
            'Decision recorded. The counter-adjustment is still pending work or review.','ההחלטה נרשמה. ההתאמה הנגדית עדיין ממתינה לעבודה או לבירור.')
        body='<p>'+message+'</p><p>'+text(context,'Credits restored: ','קרדיטים שהוחזרו: ')+credits(applied['restored_units'])+'</p>'
        body+='<p>'+text(context,'Expired or closed-account credits not restored: ','קרדיטים שלא הוחזרו עקב פקיעה או סגירת חשבון: ')+credits(applied['forfeited_units'])+'</p>'
        body+='<p>'+text(context,'Account access has not been changed.','הגישה לחשבון לא שונתה.')+'</p>'
        return display(context,body+back(context,args['p_environment']))
