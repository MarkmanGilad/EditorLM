"""MFA comparison and explicit acceptance of a fresh adjustment read."""
import json
from urllib.parse import urlencode
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault
from adjustment_review import AdjustmentReview, ERRORS, review_arguments
from admin_routes import escaped, hidden
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from site_layout import admin_shell, card, text

PATH = '/admin/payment-refunds/evidence/review'
FIELDS = {'csrf','environment','adjustment_id','read_id','reason'}
CONSENT = FIELDS | {'preview_sha256','action_id','confirmed'}


def register_adjustment_review_routes(app,sessions,gateway,origin,page):
    service = AdjustmentReview(gateway)

    def identity(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE,''))
        return context,gateway.admin_context(context.access_token)

    def display(context,body,status=200):
        return page(text(context,'Review adjustment evidence','בירור ראיות ההתאמה'),'',locale=context.locale,
            form=body,status=status,wide=True,nav=admin_shell(context,None))

    def back(context,fields):
        url = '/admin/payment-refunds/evidence?' + urlencode({k: fields[k] for k in ('environment','adjustment_id')})
        return '<p><a href="'+escaped(url)+'">'+text(context,'Return to read history','חזרה להיסטוריית הקריאות')+'</a></p>'

    def unavailable(context,fields):
        return display(context,'<p>'+text(context,
            'This read cannot be accepted. Request a fresh read, wait for it to complete and review the latest evidence.',
            'לא ניתן לקבל ראיה זו. יש לבקש קריאה עדכנית, להמתין להשלמתה ולבדוק את הראיה האחרונה.')+'</p>'+back(context,fields),409)

    def confirmation(context,fields,uncertain=False):
        body='<form method="post" action="'+PATH+'">'
        for key in sorted(CONSENT-{'confirmed'}):
            body+=hidden(key,context.csrf if key=='csrf' else fields[key])
        if uncertain:
            body+=hidden('confirmed','yes')
        else:
            body+='<label><input type="checkbox" name="confirmed" value="yes" required>'+text(context,
                'Accept this fresh provider evidence while preserving earlier records and credit decisions.',
                'קבלת ראיית הספק העדכנית תוך שימור הרישומים והחלטות הקרדיטים הקודמים.')+'</label>'
        return body+'<button>'+text(context,'Retry same decision' if uncertain else 'Accept evidence',
            'חזרה על אותה החלטה' if uncertain else 'קבלת הראיה')+'</button></form>'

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
        if set(fields)!={'environment','adjustment_id','read_id'} or len(request.query_params.multi_items())!=3:
            raise BrowserFault('request_not_allowed')
        review_arguments(fields['environment'],fields['adjustment_id'],fields['read_id'],'0'*64,str(uuid4()),'Preview')
        context,mfa=await run_in_threadpool(identity,request)
        if mfa:
            return RedirectResponse('/admin/mfa',303)
        body='<p dir="ltr">'+escaped(fields['adjustment_id'])+'</p><form method="post" action="'+PATH+'/preview">'
        for key,value in fields.items():
            body+=hidden(key,value)
        body+=hidden('csrf',context.csrf)+'<label>'+text(context,'Reason for accepting this evidence','נימוק לקבלת הראיה')
        body+='<input name="reason" required maxlength="300"></label><button>'+text(context,'Compare evidence','השוואת הראיות')+'</button></form>'
        return display(context,body+back(context,fields))

    @app.post(PATH+'/preview')
    async def preview(request:Request):
        fields,context,mfa=await submitted(request,FIELDS)
        if mfa:
            return RedirectResponse('/admin/mfa',303)
        args=review_arguments(fields['environment'],fields['adjustment_id'],fields['read_id'],'0'*64,str(uuid4()),fields['reason'])
        try:
            value=await run_in_threadpool(service.preview,context.access_token,args['p_environment'],args['p_adjustment'],args['p_read'])
        except AccountFault as error:
            if error.code in ERRORS:
                return unavailable(context,fields)
            raise
        fields.update(reason=args['p_reason'],preview_sha256=value['preview_sha256'],action_id=str(uuid4()))
        body='<p dir="ltr">'+escaped(value['account_id'])+'<br>'+escaped(value['adjustment_id'])+'</p>'
        for key,label in (('previous_projection',text(context,'Previously used evidence','הראיה ששימשה עד כה')),
                          ('projection',text(context,'Fresh evidence to accept','הראיה העדכנית לקבלה'))):
            p=value[key];whole,cents=divmod(int(p['total_minor']),100)
            body+=card('<h2>'+label+'</h2><p dir="ltr">'+escaped(p['action'])+' · '+escaped(p['status'])+' · USD '+f'{whole:,}.{cents:02d}'+'</p>'
                +'<details><summary>'+text(context,'All provider facts','כל פרטי הספק')+'</summary><pre dir="ltr">'
                +escaped(json.dumps(p,indent=2,ensure_ascii=False))+'</pre></details>')
        body+='<p>'+escaped(args['p_reason'])+'</p><p>'+text(context,
            'This accepts evidence without changing credits or removing dispute holds. Dispute evidence may suspend access. Earlier credit decisions that no longer match require a separate financial review.',
            'פעולה זו מקבלת את הראיה בלי לשנות קרדיטים או להסיר חסימות מחלוקת. ראיית מחלוקת עשויה להשעות גישה. החלטות קרדיטים קודמות שאינן תואמות עוד מחייבות בירור כספי נפרד.')+'</p>'
        return display(context,body+confirmation(context,fields))

    @app.post(PATH)
    async def accept(request:Request):
        fields,context,mfa=await submitted(request,CONSENT)
        if mfa:
            return RedirectResponse('/admin/mfa',303)
        if fields['confirmed']!='yes':
            raise BrowserFault('request_not_allowed')
        args=review_arguments(fields['environment'],fields['adjustment_id'],fields['read_id'],fields['preview_sha256'],fields['action_id'],fields['reason'])
        try:
            result=await run_in_threadpool(service.accept,context.access_token,args)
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
                return display(context,'<p>'+text(context,'Result uncertain. Retry the same decision.',
                    'התוצאה אינה ודאית. יש לחזור על אותה החלטה.')+'</p>'+confirmation(context,fields,True),503)
            result=saved['result']
        body='<p>'+text(context,'Evidence accepted. Earlier records remain available.','הראיה התקבלה. הרישומים הקודמים נשמרו.')+'</p>'
        if result['financial_review_required']:
            body+='<p>'+text(context,'Financial review is still required before this adjustment is complete.',
                'עדיין נדרש בירור כספי לפני השלמת הטיפול בהתאמה זו.')+'</p>'
        return display(context,body+back(context,fields))
