"""Explicit consent to release only a verified failed subscription change's barrier."""
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault,identifier
from admin_routes import escaped,hidden
from browser_routes import SESSION_COOKIE,form_fields
from browser_sessions import BrowserFault
from site_layout import admin_shell,text
from upgrade_nonpayment_admin import UpgradeNonpaymentAdmin,arguments,ERRORS

PATH='/admin/payment-upgrades/nonpayment'
FIELDS={'csrf','preparation_id','reason'}
CONSENT=FIELDS|{'preview_sha256','action_id','confirmed'}


def register_upgrade_nonpayment_routes(app,sessions,gateway,origin,page,*,kind='upgrade'):
    service=UpgradeNonpaymentAdmin(gateway,kind=kind)
    path=PATH if kind=='upgrade' else '/admin/payment-addons/nonpayment'
    back_path='/admin/payment-upgrades' if kind=='upgrade' else '/admin/payment-addons'
    def identity(request):
        context=sessions.read(request.cookies.get(SESSION_COOKIE,''))
        return context,gateway.admin_context(context.access_token)
    def back(context):
        return '<p><a href="'+back_path+'">'+text(context,'Return to payment review','חזרה לבירור תשלומים')+'</a></p>'
    def display(context,body,status=200):
        return page(text(context,'Resolve an unpaid subscription change','סיום בירור שינוי מנוי שלא שולם'),'',locale=context.locale,
            form=body+back(context),status=status,wide=True,nav=admin_shell(context,None))
    def unavailable(context):
        return display(context,'<p>'+text(context,
            'Current evidence cannot close this attempt. Request a fresh provider recheck and review again. The change remains unresolved.',
            'הראיות הנוכחיות אינן מאפשרות לסגור את הניסיון. יש לבקש בדיקה חדשה אצל הספק ולבחון שוב. השינוי נשאר בבירור.')+'</p>',409)
    def consent(context,fields,uncertain=False):
        body='<form method="post" action="'+path+'">'
        for key in sorted(CONSENT-{'confirmed'}):
            body+=hidden(key,context.csrf if key=='csrf' else fields[key])
        if uncertain:
            body+=hidden('confirmed','yes')
        else:
            body+='<label><input type="checkbox" name="confirmed" value="yes" required>'+text(context,
                'Confirm this unpaid attempt has ended and release its hold.',
                'אישור סיום הניסיון שלא שולם ושחרור ההמתנה לפעולה זו.')+'</label>'
        return body+'<button>'+text(context,'Retry same resolution' if uncertain else 'Confirm resolution',
            'חזרה על אותה הכרעה' if uncertain else 'אישור ההכרעה')+'</button></form>'
    async def submitted(request,required):
        if request.query_params:
            raise BrowserFault('request_not_allowed')
        fields=await form_fields(request,origin,required)
        context,mfa=await run_in_threadpool(identity,request)
        if not sessions.csrf_matches(context,fields['csrf']):
            raise BrowserFault('request_not_allowed')
        return fields,context,mfa

    @app.get(path)
    async def form(request:Request):
        if set(request.query_params)!={'preparation_id'} or len(request.query_params.multi_items())!=1:
            raise BrowserFault('request_not_allowed')
        preparation=identifier(request.query_params['preparation_id'])
        context,mfa=await run_in_threadpool(identity,request)
        if mfa:
            return RedirectResponse('/admin/mfa',303)
        body='<form method="post" action="'+path+'/preview">'+hidden('csrf',context.csrf)+hidden('preparation_id',preparation)
        body+='<label>'+text(context,'Reason for resolution','נימוק להכרעה')+'<input name="reason" maxlength="300" required></label><button>'
        return display(context,body+text(context,'Review evidence','בדיקת הראיות')+'</button></form>')

    @app.post(path+'/preview')
    async def preview(request:Request):
        fields,context,mfa=await submitted(request,FIELDS)
        if mfa:
            return RedirectResponse('/admin/mfa',303)
        args=arguments(fields['preparation_id'],'0'*64,str(uuid4()),fields['reason'])
        try:
            value=await run_in_threadpool(service.preview,context.access_token,args['p_id'])
        except AccountFault as error:
            if error.code in ERRORS:
                return unavailable(context)
            raise
        fields.update(reason=args['p_reason'],preview_sha256=value['preview_sha256'],action_id=str(uuid4()))
        body='<p>'+text(context,
            'The transaction was canceled without captured payment or applied credit. The old subscription terms were verified unchanged.',
            'העסקה בוטלה ללא תשלום שנגבה או זיכוי שיושם. אומת שתנאי המנוי הקודמים נשארו ללא שינוי.')+'</p>'
        for label,key in ((text(context,'Account: ','חשבון: '),'account_id'),(text(context,'Transaction: ','עסקה: '),'transaction_id'),
            (text(context,'Evidence read: ','קריאת הראיות: '),'recorded_at'),(text(context,'Old paid period end: ','סוף התקופה הקודמת: '),'old_paid_end')):
            body+='<p>'+label+escaped(value[key])+'</p>'
        body+='<p>'+escaped(args['p_reason'])+'</p><p>'+text(context,
            'This ends only this attempt. It does not charge, change credits or reactivate the account. A future change requires new consent.',
            'הפעולה מסיימת רק את הניסיון הזה. היא אינה מחייבת, משנה קרדיטים או מפעילה חשבון מחדש. שינוי עתידי דורש הסכמה חדשה.')+'</p>'
        return display(context,body+consent(context,fields))

    @app.post(path)
    async def resolve(request:Request):
        fields,context,mfa=await submitted(request,CONSENT)
        if fields['confirmed']!='yes':
            raise BrowserFault('request_not_allowed')
        if mfa:
            return RedirectResponse('/admin/mfa',303)
        args=arguments(fields['preparation_id'],fields['preview_sha256'],fields['action_id'],fields['reason'])
        try:
            await run_in_threadpool(service.resolve,context.access_token,args)
        except AccountFault as error:
            if error.code in ERRORS:
                return unavailable(context)
            if error.code not in ('account_service_unavailable','account_response_invalid'):
                raise
            try:
                saved=await run_in_threadpool(service.operation,context.access_token,args)
            except AccountFault as receipt_error:
                if receipt_error.code not in ('account_service_unavailable','account_response_invalid'):
                    raise
                saved={'state':'not_confirmed'}
            if saved['state']!='committed':
                return display(context,'<p>'+text(context,'The result is uncertain. Retry this same resolution.',
                    'התוצאה אינה ודאית. יש לחזור על אותה הכרעה.')+'</p>'+consent(context,fields,True),503)
        return display(context,'<p>'+text(context,'Unpaid subscription change closed.','ניסיון שינוי המנוי שלא שולם נסגר.')+'</p>')
