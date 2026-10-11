"""Review verified refund coverage and record completion; never send a refund."""
from urllib.parse import urlencode
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault,identifier
from admin_routes import escaped,hidden
from browser_routes import SESSION_COOKIE,form_fields
from browser_sessions import BrowserFault
from renewal_payment_resolution import RenewalPaymentResolution,arguments,ERRORS
from sales_admin_routes import money
from site_layout import admin_shell,text

PATH='/admin/payment-renewal-reviews'
FIELDS={'csrf','purchase_id','reason'}
CONSENT=FIELDS|{'preview_sha256','action_id','confirmed'}


def register_renewal_payment_resolution(app,sessions,gateway,origin,page):
    if getattr(gateway,'ledger_unit',None)!='microcredits':return
    service=RenewalPaymentResolution(gateway)
    def identity(request):
        context=sessions.read(request.cookies.get(SESSION_COOKIE,''))
        return context,gateway.admin_context(context.access_token)
    def display(context,body,status=200):
        body+='<p><a href="'+PATH+'">'+text(context,'Review queue','תור הבירור')+'</a></p>'
        return page(text(context,'Payments awaiting financial review','תשלומים הממתינים לבירור כספי'),'',locale=context.locale,
            form=body,status=status,wide=True,nav=admin_shell(context,None))
    def unavailable(context):
        return display(context,'<p>'+text(context,
            'Completion requires a fully verified refund and fresh provider evidence. Review the refund records and request a fresh read before continuing.',
            'סיום הבירור מחייב החזר מלא מאומת וראיות ספק עדכניות. יש לבדוק את רישומי ההחזר ולבקש קריאה חדשה לפני ההמשך.')+'</p>',409)
    async def submitted(request,required):
        if request.query_params:raise BrowserFault('request_not_allowed')
        fields=await form_fields(request,origin,required)
        context,mfa=await run_in_threadpool(identity,request)
        if not sessions.csrf_matches(context,fields['csrf']):raise BrowserFault('request_not_allowed')
        return fields,context,mfa
    def consent(context,values,uncertain=False):
        body='<form method="post" action="'+PATH+'/resolve">'
        for key in sorted(CONSENT-{'confirmed'}):body+=hidden(key,context.csrf if key=='csrf' else values[key])
        body+='<p>'+escaped(values['reason'])+'</p>'
        if uncertain:body+=hidden('confirmed','yes')
        else:
            body+='<label><input type="checkbox" name="confirmed" value="yes" required>'+text(context,
                'Record completion based on the full refund shown. This does not issue a refund or grant access.',
                'רישום סיום הבירור לפי ההחזר המלא המוצג. הפעולה אינה מבצעת החזר או מעניקה גישה.')+'</label>'
        return body+'<button>'+text(context,'Retry the same resolution' if uncertain else 'Record completion',
            'חזרה על אותה הכרעה' if uncertain else 'רישום סיום הבירור')+'</button></form>'

    @app.get(PATH)
    async def queue(request:Request):
        context,mfa=await run_in_threadpool(identity,request)
        if mfa:return RedirectResponse('/admin/mfa',303)
        query=request.query_params
        if set(query)-{'environment','offset'} or any(len(query.getlist(k))!=1 for k in query):raise BrowserFault('request_not_allowed')
        env,offset=query.get('environment','sandbox'),query.get('offset','0')
        if not offset.isascii() or not offset.isdecimal() or len(offset)>7:raise BrowserFault('request_not_allowed')
        rows=await run_in_threadpool(service.list,context.access_token,env,int(offset))
        body='<p>'+text(context,'These payments were retained for financial review without granting rights.',
            'תשלומים אלה נשמרו לבירור כספי ללא הענקת זכויות.')+'</p>'
        for selected in ('sandbox','live'):
            body+='<a href="'+PATH+'?'+urlencode({'environment':selected})+'">'+selected.title()+'</a> '
        for row in rows['items']:
            body+='<p dir="ltr">'+escaped(row['purchase_id'])+'<br>'+escaped(row['transaction_id'])+'</p>'
            body+='<p>'+text(context,'Payment: ','תשלום: ')+money(row['amount_minor'])+' USD · '
            body+=text(context,'Refund recorded: ','החזר שנרשם: ')+money(row['refund_minor'])+' USD</p>'
            body+='<form method="post" action="'+PATH+'/preview">'+hidden('csrf',context.csrf)+hidden('purchase_id',row['purchase_id'])
            body+='<label>'+text(context,'Reason','נימוק')+'<input name="reason" maxlength="300" required></label><button>'
            body+=text(context,'Review refund evidence','בדיקת ראיות ההחזר')+'</button></form>'
        if not rows['items']:body+='<p>'+text(context,'No payments awaiting this review.','אין תשלומים הממתינים לבירור זה.')+'</p>'
        for position,label in ((int(offset)-50,text(context,'Previous','הקודם')),(int(offset)+50,text(context,'Next','הבא'))):
            if 0<=position<rows['total']:body+='<a href="'+escaped(PATH+'?'+urlencode(dict(environment=env,offset=position)))+'">'+label+'</a> '
        return display(context,body)

    @app.post(PATH+'/preview')
    async def preview(request:Request):
        values,context,mfa=await submitted(request,FIELDS)
        if mfa:return RedirectResponse('/admin/mfa',303)
        purchase=identifier(values['purchase_id'])
        args=arguments(purchase,'0'*64,str(uuid4()),values['reason'])
        try:result=await run_in_threadpool(service.preview,context.access_token,purchase)
        except AccountFault as error:
            if error.code in ERRORS:return unavailable(context)
            raise
        values|={'action_id':args['p_action_id'],'preview_sha256':result['preview_sha256'],'reason':args['p_reason']}
        body='<p dir="ltr">'+escaped(result['transaction_id'])+'</p><p>'+text(context,'Verified full refund: ','החזר מלא שאומת: ')
        body+=money(result['refund_minor'])+' USD</p>'
        for proof in result['proofs']:
            body+='<p dir="ltr">'+escaped(proof['adjustment_id'])+' · '+escaped(proof['recorded_at'])+'</p>'
        return display(context,body+consent(context,values))

    @app.post(PATH+'/resolve')
    async def resolve(request:Request):
        values,context,mfa=await submitted(request,CONSENT)
        if values['confirmed']!='yes':raise BrowserFault('request_not_allowed')
        if mfa:return RedirectResponse('/admin/mfa',303)
        args=arguments(values['purchase_id'],values['preview_sha256'],values['action_id'],values['reason'])
        try:result=await run_in_threadpool(service.resolve,context.access_token,args)
        except AccountFault as error:
            if error.code in ERRORS:return unavailable(context)
            if error.code not in {'account_service_unavailable','account_response_invalid'}:raise
            try:saved=await run_in_threadpool(service.operation,context.access_token,args)
            except AccountFault as receipt_error:
                if receipt_error.code not in {'account_service_unavailable','account_response_invalid'}:raise
                saved={'state':'not_confirmed'}
            if saved['state']!='committed':
                return display(context,'<p>'+text(context,'The result is uncertain. Keep this same action.',
                    'התוצאה אינה ודאית. יש להמשיך באותה פעולה.')+'</p>'+consent(context,values,True),503)
            result=saved['result']
        return display(context,'<p>'+text(context,'Completion receipt recorded. Later evidence can reopen the review.',
            'נשמרה קבלת סיום בירור. ראיות מאוחרות יכולות לפתוח את הבירור מחדש.')+'</p><p dir="ltr">'
            +escaped(result['action_id'])+' · '+escaped(result['recorded_at'])+'</p>')
