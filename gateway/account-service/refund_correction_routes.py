"""Preview, explicit consent and exact recovery for financial corrections."""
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
from refund_admin import scope
from refund_correction_admin import RefundCorrectionAdmin, ERRORS, correction_arguments
from refund_invoice_lines import invoice_lines_html
from site_layout import admin_shell, text

PATH='/admin/payment-refunds/correction'
FIELDS={'csrf','environment','original_adjustment','reason'}
CONSENT=FIELDS|{'preview_sha256','action_id','confirmed'}


def register_refund_correction_routes(app,sessions,gateway,origin,page):
    service=RefundCorrectionAdmin(gateway)

    def identity(request):
        context=sessions.read(request.cookies.get(SESSION_COOKIE,''))
        return context,gateway.admin_context(context.access_token)

    def display(context,body,status=200):
        return page(text(context,'Correct refund credits','תיקון קרדיטים בעקבות החזר'),'',locale=context.locale,
            form=body,status=status,wide=True,nav=admin_shell(context,None))

    def back(context,fields):
        url='/admin/payment-refunds/evidence?'+urlencode(dict(environment=fields['environment'],adjustment_id=fields['original_adjustment']))
        return '<p><a href="'+escaped(url)+'">'+text(context,'Review evidence','בירור הראיות')+'</a></p>'

    def unavailable(context,fields):
        return display(context,'<p>'+text(context,
            'This correction cannot use the current preview. Recheck the original adjustment and its recorded reversals, resolve conflicting evidence, and review again.',
            'לא ניתן לבצע את התיקון מתצוגה זו. יש לקרוא מחדש את ההתאמה המקורית ואת ביטוליה הרשומים, להכריע בראיות סותרות ולבדוק שוב.')+'</p>'+back(context,fields),409)

    def confirmation(context,fields,uncertain=False):
        body='<form method="post" action="'+PATH+'">'
        for key in sorted(CONSENT-{'confirmed'}):
            body+=hidden(key,context.csrf if key=='csrf' else fields[key])
        if uncertain:
            body+=hidden('confirmed','yes')
        else:
            body+='<label><input type="checkbox" name="confirmed" value="yes" required>'+text(context,
                'Confirm this financial correction with the original credit choice preserved.',
                'אישור התיקון הכספי תוך שימור הבחירה המקורית לגבי הקרדיטים.')+'</label>'
        return body+'<button>'+text(context,'Retry same correction' if uncertain else 'Confirm correction',
            'חזרה על אותו תיקון' if uncertain else 'אישור התיקון')+'</button></form>'

    async def submitted(request,required):
        if request.query_params:
            raise BrowserFault('request_not_allowed')
        fields=await form_fields(request,origin,required)
        context,mfa=await run_in_threadpool(identity,request)
        if not sessions.csrf_matches(context,fields['csrf']):
            raise BrowserFault('request_not_allowed')
        return fields,context,mfa

    @app.get(PATH)
    async def form(request:Request):
        fields=dict(request.query_params)
        if set(fields)!={'environment','original_adjustment'} or len(request.query_params.multi_items())!=2:
            raise BrowserFault('request_not_allowed')
        scope(fields['environment'],fields['original_adjustment'],'keep')
        context,mfa=await run_in_threadpool(identity,request)
        if mfa:
            return RedirectResponse('/admin/mfa',303)
        body='<p dir="ltr">'+escaped(fields['original_adjustment'])+'</p><form method="post" action="'+PATH+'/preview">'
        for key,value in fields.items():
            body+=hidden(key,value)
        body+=hidden('csrf',context.csrf)+'<label>'+text(context,'Reason for correction','נימוק לתיקון')
        body+='<input name="reason" required maxlength="300"></label><button>'+text(context,'Preview correction','תצוגת התיקון')+'</button></form>'
        return display(context,body+back(context,fields))

    @app.post(PATH+'/preview')
    async def preview(request:Request):
        fields,context,mfa=await submitted(request,FIELDS)
        if mfa:
            return RedirectResponse('/admin/mfa',303)
        args=correction_arguments(fields['environment'],fields['original_adjustment'],'0'*64,str(uuid4()),fields['reason'])
        try:
            value=await run_in_threadpool(service.preview,context.access_token,args['p_environment'],args['p_original'])
        except AccountFault as error:
            if error.code in ERRORS:
                return unavailable(context,fields)
            raise
        fields.update(reason=args['p_reason'],preview_sha256=value['preview_sha256'],action_id=str(uuid4()))
        def money(amount):
            whole,cents=divmod(int(amount),100)
            return f'USD {whole:,}.{cents:02d}'
        body='<p dir="ltr">'+escaped(value['account_id'])+'<br>'+escaped(value['original_adjustment'])+'</p>'
        label=('Net refund for the base item: ','החזר נטו לפריט הבסיס: ') if any(row['kind']=='base' for row in value.get('invoice_lines',[])) else ('Net refund: ','החזר נטו: ')
        body+='<p>'+text(context,*label)+money(value['previous_refund_minor'])+' → '+money(value['net_refund_minor'])+'</p>'
        body+=invoice_lines_html(context,value)
        body+='<p>'+text(context,'Original choice: ','הבחירה המקורית: ')+text(context,
            'Keep credits' if value['choice']=='keep' else 'Remove proportional unused credits',
            'השארת הקרדיטים' if value['choice']=='keep' else 'גריעת הקרדיטים היחסיים שלא נוצלו')+'</p>'
        for lot in value['allocations']:
            body+='<p dir="ltr">'+escaped(lot['id'])+'</p><p>'+text(context,'Source credits previously removed / corrected target: ',
                'קרדיטים שנגרעו מהמקור / יעד מתוקן: ')+format_credit_units(credit_units(lot['refunded_units']))+' / '+format_credit_units(credit_units(lot['target_units']))+'</p>'
        body+='<p>'+escaped(args['p_reason'])+'</p><p>'+text(context,
            'Reserved work may delay this correction. Expired credits and closing accounts are not reactivated. The original decision, other purchases and independent grants remain separate. No money refund is sent to Paddle.',
            'שמירות לעבודה קיימת עשויות לעכב את התיקון. קרדיטים שפגו וחשבונות בסגירה אינם מופעלים מחדש. ההחלטה המקורית, רכישות אחרות ומתנות עצמאיות נשמרות בנפרד. לא נשלח החזר כספי ל־Paddle.')+'</p>'
        for proof in value['evidence']:
            body+='<p dir="ltr">'+escaped(proof['adjustment_id'])+' · '+escaped(proof['recorded_at'])+'</p>'
        return display(context,body+confirmation(context,fields))

    @app.post(PATH)
    async def correct(request:Request):
        fields,context,mfa=await submitted(request,CONSENT)
        if mfa:
            return RedirectResponse('/admin/mfa',303)
        if fields['confirmed']!='yes':
            raise BrowserFault('request_not_allowed')
        args=correction_arguments(fields['environment'],fields['original_adjustment'],fields['preview_sha256'],fields['action_id'],fields['reason'])
        try:
            result=await run_in_threadpool(service.correct,context.access_token,args)
        except AccountFault as error:
            if error.code in ERRORS:
                return unavailable(context,fields)
            if error.code not in {'account_service_unavailable','account_response_invalid'}:
                raise
            try:
                saved=await run_in_threadpool(service.operation,context.access_token,args)
            except AccountFault as recovery_error:
                if recovery_error.code not in {'account_service_unavailable','account_response_invalid'}:
                    raise
                saved={'state':'not_confirmed'}
            if saved['state']!='committed':
                return display(context,'<p>'+text(context,'Result uncertain. Retry the same correction.',
                    'התוצאה אינה ודאית. יש לחזור על אותו תיקון.')+'</p>'+confirmation(context,fields,True),503)
            result=saved['result']
        done=result['result']['state']=='done'
        body='<p>'+text(context,'Correction recorded and applied.' if done else 'Correction recorded; financial processing is pending.',
            'התיקון נרשם ויושם.' if done else 'התיקון נרשם; העיבוד הכספי עדיין ממתין.')+'</p>'
        return display(context,body+back(context,fields))
