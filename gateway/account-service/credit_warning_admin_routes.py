"""Credit warning thresholds through the existing administrator MFA and CSRF gates."""
import re
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault,identifier
from admin_routes import escaped,hidden
from browser_routes import SESSION_COOKIE,form_fields
from browser_sessions import BrowserFault
from credit_warning_policy import CreditWarningPolicy,FIELDS,definition
from site_layout import admin_shell,card,text

PATH='/admin/credit-warnings'
LABELS={
    'monthly_percent':('Monthly allocation used (%)','ניצול ההקצאה החודשית (%)'),
    'remaining_minutes':('Warn below remaining machine time (minutes)','התראה מתחת לזמן מכונה שנותר (דקות)'),
    'inactive_minutes':('Repeat warning while running without work (minutes)','מרווח התראה כשהמכונה פועלת ללא עבודה (דקות)'),
}


def register_credit_warning_admin_routes(app,sessions,gateway,origin,page):
    if getattr(gateway,'ledger_unit',None)!='microcredits':return
    policy=CreditWarningPolicy(gateway)

    def identity(request):
        context=sessions.read(request.cookies.get(SESSION_COOKIE,''))
        return context,gateway.admin_context(context.access_token)

    def display(context,body,*,status=200):
        return page(text(context,'Credit usage warnings','התראות ניצול קרדיטים'),'',locale=context.locale,
                    form=body,status=status,wide=True,nav=admin_shell(context,None))

    def values(context,value):
        return '<dl class="kv">'+''.join('<dt>'+escaped(text(context,*LABELS[k]))+'</dt><dd>'+str(value[k])+'</dd>' for k in FIELDS)+'</dl>'

    def confirmation(context,fields,value,*,uncertain=False):
        body=values(context,value)+'<p>'+escaped(fields['reason'])+'</p>'
        if uncertain:
            body+='<p>'+text(context,'The result is not confirmed. Retry this same change to check or complete it.',
                'התוצאה לא אושרה. ניתן לנסות את אותו שינוי שוב כדי לברר או להשלים אותו.')+'</p>'
        body+='<form method="post" action="'+PATH+'/commit">'+''.join(hidden(k,v) for k,v in fields.items())
        body+='<button>'+text(context,'Confirm policy change','אישור שינוי המדיניות')+'</button></form>'
        return display(context,card(body),status=503 if uncertain else 200)

    @app.get(PATH)
    async def view(request: Request):
        context,mfa=await run_in_threadpool(identity,request)
        if mfa:return RedirectResponse('/admin/mfa',303)
        snapshot=await run_in_threadpool(policy.get,context.access_token);current=snapshot['current']
        body='<p>'+text(context,
            'Changes apply to new observations. They do not change credit balances or charges. Warnings about running without work do not replace safe session disconnection and shutdown.',
            'שינויים חלים על תצפיות חדשות ואינם משנים יתרות קרדיטים או חיובים. התראות על מכונה שפועלת ללא עבודה אינן מחליפות ניתוק סשן וכיבוי בטוח.')+'</p>'
        body+='<form method="post" action="'+PATH+'/preview">'+hidden('csrf',context.csrf)
        body+=hidden('action_id',str(uuid4()))+hidden('expected_revision',current['revision'])
        for key in FIELDS:
            maximum=100 if key=='monthly_percent' else 35791394
            body+='<label>'+escaped(text(context,*LABELS[key]))+'<input required type="number" min="1" max="'+str(maximum)+'" name="'+key+'" value="'+str(current['definition'][key])+'"></label>'
        body+='<label>'+text(context,'Reason','סיבה')+'<input required name="reason" maxlength="300"></label>'
        body+='<button>'+text(context,'Review change','הצגת השינוי')+'</button></form>'
        body+='<h2>'+text(context,'Recent policy versions','גרסאות המדיניות האחרונות')+'</h2>'
        for item in snapshot['history']:
            body+='<details><summary>'+str(item['revision'])+' — '+escaped(item['effective_at'])+'</summary>'
            body+=values(context,item['definition'])+'<p>'+escaped(item['reason'])+'</p></details>'
        return display(context,card(body))

    async def form(request):
        fields=await form_fields(request,origin,set(FIELDS)|{'csrf','action_id','expected_revision','reason'})
        context,mfa=await run_in_threadpool(identity,request)
        if not sessions.csrf_matches(context,fields['csrf']):raise BrowserFault('request_not_allowed')
        identifier(fields['action_id'])
        if any(not re.fullmatch('[1-9][0-9]{0,9}',fields[k]) for k in (*FIELDS,'expected_revision')):
            raise BrowserFault('request_not_allowed')
        value=definition({k:int(fields[k]) for k in FIELDS})
        if not 1<=len(fields['reason'].strip())<=300 or int(fields['expected_revision'])>=2147483647:
            raise BrowserFault('request_not_allowed')
        return context,mfa,fields,value

    @app.post(PATH+'/preview')
    async def preview(request: Request):
        context,mfa,fields,value=await form(request)
        if mfa:return RedirectResponse('/admin/mfa',303)
        current=await run_in_threadpool(policy.get,context.access_token)
        if current['current']['revision']!=int(fields['expected_revision']):raise AccountFault('credit_warning_conflict')
        return confirmation(context,fields,value)

    @app.post(PATH+'/commit')
    async def commit(request: Request):
        context,mfa,fields,value=await form(request)
        if mfa:return RedirectResponse('/admin/mfa',303)
        try:
            await run_in_threadpool(policy.put,context.access_token,int(fields['expected_revision']),value,fields['action_id'],fields['reason'])
        except AccountFault as error:
            if error.code not in {'account_service_unavailable','account_response_invalid'}:raise
            return confirmation(context,fields,value,uncertain=True)
        return RedirectResponse(PATH,303)
