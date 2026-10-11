"""Read-only monthly cloud cost and usage inside the existing administrator UI."""
from datetime import datetime, timezone
from fractions import Fraction
import re

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault, identifier
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserFault
from cost_estimates import rounded_up
from credit_values import format_aggregate_credits
from resource_cost_periods import read_period, micros
from site_layout import admin_shell, card, escaped, text

PATH='/admin/resource-costs'
ROLES={'machine':('Machine','מכונה'),'os_disk':('System disk','דיסק מערכת'),'documents_disk':('Documents disk','דיסק מסמכים')}
GAPS={'sampling_gap':('Sampling gap','פער דגימה'),'resource_changed':('Resource or state changed','משאב או מצב השתנה'),
      'unknown_resource':('Resource unknown','משאב לא ידוע'),'unknown_power':('Power state uncertain','מצב הפעלה לא ודאי'),
      'missing_price':('Missing supplier price','מחיר ספק חסר'),'ambiguous_price':('Multiple matching prices','כמה מחירים תואמים'),
      'unobserved_edge':('No bounding observations','אין תצפיות שתוחמות את הזמן')}


def decimal(value, places=6):
    value=Fraction(value); scaled=rounded_up(value*10**places)
    return f'{scaled//10**places:,}.{scaled%10**places:0{places}d}'


def hours(value): return decimal(Fraction(int(value),3600_000_000),6)
def dollars(value): return 'USD '+decimal(Fraction(value,1_000_000),6)


def period(month, now):
    if not isinstance(month,str) or re.fullmatch(r'[0-9]{4}-(0[1-9]|1[0-2])',month) is None:
        raise BrowserFault('request_not_allowed')
    try:
        start=datetime.strptime(month,'%Y-%m').replace(tzinfo=timezone.utc)
        end=datetime(start.year+1,1,1,tzinfo=timezone.utc) if start.month==12 else start.replace(month=start.month+1)
    except ValueError: raise BrowserFault('request_not_allowed') from None
    end=min(end,now.replace(second=0,microsecond=0))
    if end<=start: raise BrowserFault('request_not_allowed')
    return start.isoformat(),end.isoformat()


def report_body(context,result):
    label=lambda en,he:text(context,en,he)
    body='<p>'+label('Sampled Azure operating cost, not a provider invoice. Unmeasured time is excluded from the amount, never priced as zero.',
        'אומדן עלות Azure לפי דגימות, לא חשבונית ספק. זמן שלא נמדד אינו כלול בסכום ואינו מתומחר כאפס.')+'</p>'
    body+='<p dir="ltr">'+escaped(result['start'])+' — '+escaped(result['end'])+' (UTC)</p>'
    amount=dollars(result['exact_microusd'])
    body+='<p><strong>'+label('Cost for covered time: ','עלות הזמן המכוסה במדידה: ')+amount+'</strong></p>'
    if not result['complete']:
        body+='<p role="status">'+label('Partial coverage — this is not the full cost for the month.','כיסוי חלקי — זו אינה העלות המלאה לחודש.')+'</p>'
    body+='<div class="table-wrap"><table><thead><tr>'
    for en,he in [('Resource','משאב'),('Estimated cost','עלות משוערת'),('Covered hours','שעות מכוסות'),('Unmeasured hours','שעות לא מדודות')]:
        body+='<th>'+label(en,he)+'</th>'
    body+='</tr></thead><tbody>'
    for row in result['resources']:
        cost=dollars(row['exact_microusd']) if row['covered_us'] else label('Unknown','לא ידוע')
        body+='<tr>'+''.join('<td>'+escaped(v)+'</td>' for v in [label(*ROLES[row['role']]),cost,hours(row['covered_us']),hours(row['unknown_us'])])+'</tr>'
    body+='</tbody></table></div>'
    for row in result['resources']:
        if row['gaps']:
            body+='<p>'+label(*ROLES[row['role']])+': '+', '.join(label(*GAPS[key])+' — '+hours(value)+' h' for key,value in row['gaps'].items())+'</p>'
    machine=result['resources'][0]
    body+='<p>'+label('Sampled running hours: ','שעות פעולה לפי דגימות: ')+hours(machine['durations'].get('running',0))
    body+='; '+label('Stopped but allocated: ','כבויה אך מוקצית: ')+hours(machine['durations'].get('stopped',0))+'</p>'
    body+='<h2>'+label('Settled consumption','צריכה שנסגרה בספר החיוב')+'</h2><p>'+label(
        'Credits and measured machine hours below are grouped by settlement time in the selected month. They do not represent all Azure running time or operator-covered work.',
        'הקרדיטים ושעות המכונה הבאות מקובצים לפי מועד סגירת החיוב בחודש שנבחר. הם אינם מייצגים את מלוא זמן Azure או עבודה על חשבוננו.')+'</p><ul>'
    for key,en,he in [('machine','Machine','מכונה'),('embedding','Embedding','הטמעה'),('ocr','OCR','OCR')]:
        body+='<li>'+label(en,he)+': '+format_aggregate_credits(int(result['credit_units'][key]))+' '+label('credits','קרדיטים')+'</li>'
    body+='</ul><p>'+label('Settled measured machine hours: ','שעות מכונה מדודות שחיובן נסגר: ')+hours(result['settled_machine_microseconds'])+'</p>'
    latest=next((s for s in reversed(result['samples']) if micros(s['sampled_at'])<=micros(result['end'])),None)
    body+='<h2>'+label('Latest resource observation in or before the period','תצפית המשאבים האחרונה בתקופה או לפניה')+'</h2>'
    if latest is None: body+='<p>'+label('No resource observations.','אין תצפיות משאבים.')+'</p>'
    else:
        body+='<p dir="ltr">'+escaped(latest['sampled_at'])+'</p><ul>'
        for resource in latest['resources']:
            description=label('Absent','לא קיים') if resource['state']=='absent' else label('Unknown','לא ידוע')
            if resource['state']=='present':
                description=resource['provider_sku']+' / '+resource['region']
                if resource['role']=='machine': description+=' / '+resource['resource']+' / '+resource['power']
                else:
                    description+=' / '+str(resource['capacity_gib'])+' GiB'
                    if resource['role']=='documents_disk':
                        description+='; '+label('used: ','בשימוש: ')+(decimal(Fraction(int(resource['used_bytes']),1073741824))+' GiB' if resource['used_bytes'] is not None else label('unknown','לא ידוע'))
            body+='<li>'+label(*ROLES[resource['role']])+': <bdi>'+escaped(description)+'</bdi></li>'
        body+='</ul><p>'+label('Historical observation; it does not assert the current live state. Capacity is distinct from plan quota.',
            'תצפית היסטורית; אינה קביעה של המצב החי כעת. הקיבולת הפיזית נפרדת ממכסת התוכנית.')+'</p>'
    body+='<h2>'+label('Price evidence used','מקורות המחירים ששימשו לחישוב')+'</h2><ul>'
    for quote in result['quotes']:
        d=quote['definition']
        capacity=(' / '+str(d['capacity_gib'])+' GiB') if d['capacity_gib'] is not None else ''
        detail=f"{d['provider_sku']} / {d['region']} / {d['resource']}{capacity} / v{quote['revision']} / {d['source_date']} / {d['source_reference']}"
        body+='<li><bdi>'+escaped(detail)+'</bdi><br>'+label('Effective: ','בתוקף מ־')+escaped(quote['effective_at'])
        body+='; '+dollars(int(d['cost_microusd']))+' / '+hours(d['basis_quantity'])+' h</li>'
    return body+'</ul>'


def register_resource_cost_routes(app,sessions,gateway,page):
    if getattr(gateway,'ledger_unit',None)!='microcredits':return
    def identity(request):
        context=sessions.read(request.cookies.get(SESSION_COOKIE,''))
        return context,gateway.admin_context(context.access_token)

    @app.get(PATH)
    async def view(request:Request):
        context,mfa=await run_in_threadpool(identity,request)
        if mfa:return RedirectResponse('/admin/mfa',303)
        params=request.query_params
        if set(params)-{'account','month'} or any(len(params.getlist(k))!=1 for k in params):raise BrowserFault('request_not_allowed')
        try:account=identifier(params.get('account',''))
        except AccountFault:raise BrowserFault('request_not_allowed') from None
        now=datetime.now(timezone.utc);month=params.get('month',now.strftime('%Y-%m'))
        start,end=period(month,now)
        result=await run_in_threadpool(read_period,gateway,context.access_token,account,start,end)
        body='<p><a href="/admin/plans?account='+escaped(account)+'">'+text(context,'Account details','פרטי החשבון')+'</a> <bdi>'+escaped(account)+'</bdi></p>'
        body+='<form method="get"><input type="hidden" name="account" value="'+escaped(account)+'"><label>'+text(context,'Month (UTC)','חודש (UTC)')
        body+='<input type="month" name="month" value="'+escaped(month)+'"></label><button>'+text(context,'Show','הצגה')+'</button></form>'
        body+=report_body(context,result)
        return page(text(context,'Cloud costs and usage','עלויות ושימוש בענן'),'',locale=context.locale,form=card(body),wide=True,nav=admin_shell(context,'/admin/users'))
