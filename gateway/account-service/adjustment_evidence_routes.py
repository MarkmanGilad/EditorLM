"""MFA-only, read-only comparison of immutable provider adjustment reads."""
from urllib.parse import urlencode
import re

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault,identifier,timestamp
from admin_routes import escaped
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserFault
from credit_values import credit_units
from paddle_adjustment import ACTIONS,STATUSES
from refund_admin import scope,digest
from site_layout import admin_shell,card,text

PATH='/admin/payment-refunds/evidence'


def evidence(gateway,token,environment,adjustment,offset):
    scope(environment,adjustment,'keep')
    if type(offset) is not int or not 0<=offset<=1000000:
        raise AccountFault('refund_review_invalid')
    value=gateway._rpc('admin_get_editorlm_adjustment_evidence',token,
        dict(p_environment=environment,p_adjustment=adjustment,p_offset=offset,p_limit=30))
    try:
        if not isinstance(value,dict) or set(value)!={'environment','adjustment_id','offset','limit','total','rows'}:
            raise ValueError()
        if (value['environment']!=environment or value['adjustment_id']!=adjustment or value['offset']!=offset
            or value['limit']!=30 or type(value['total']) is not int or value['total']<0
            or not isinstance(value['rows'],list) or len(value['rows'])!=min(30,max(0,value['total']-offset))):
            raise ValueError()
        ids=set()
        for row in value['rows']:
            if not isinstance(row,dict) or set(row)!={'id','purchase_id','account_id','recorded_at','provider_updated_at',
                'projection_sha256','projection','conflict','canonical','accepted'}:
                raise ValueError()
            for key in ('id','purchase_id','account_id'):
                identifier(row[key])
            if row['id'] in ids or any(type(row[k]) is not bool for k in ('conflict','canonical','accepted')):
                raise ValueError()
            ids.add(row['id'])
            timestamp(row['recorded_at']);timestamp(row['provider_updated_at']);digest(row['projection_sha256'])
            p=row['projection']
            if (not isinstance(p,dict) or p.get('id')!=adjustment or p.get('action') not in ACTIONS
                or p.get('status') not in STATUSES or p.get('currency')!='USD'
                or not isinstance(p.get('transaction_id'),str) or not re.fullmatch(r'txn_[a-z0-9]{26}',p['transaction_id'])):
                raise ValueError()
            amounts=[credit_units(p[key]) for key in ('subtotal_minor','tax_minor','total_minor')]
            if amounts[0]+amounts[1]!=amounts[2]:
                raise ValueError()
        return value
    except (ValueError,TypeError,KeyError,AccountFault):
        raise AccountFault('account_response_invalid') from None


def register_adjustment_evidence_routes(app,sessions,gateway,origin,page):
    from adjustment_recheck_routes import register_adjustment_recheck_routes
    register_adjustment_recheck_routes(app,sessions,gateway,origin,page)
    from adjustment_review_routes import register_adjustment_review_routes
    register_adjustment_review_routes(app,sessions,gateway,origin,page)
    @app.get(PATH)
    async def history(request:Request):
        params=dict(request.query_params)
        if (len(params)!=len(request.query_params.multi_items()) or set(params)-{'environment','adjustment_id','offset'}
            or 'adjustment_id' not in params or not re.fullmatch(r'0|[1-9][0-9]{0,6}',params.get('offset','0'))):
            raise BrowserFault('request_not_allowed')
        context=await run_in_threadpool(sessions.read,request.cookies.get(SESSION_COOKIE,''))
        mfa=await run_in_threadpool(gateway.admin_context,context.access_token)
        if mfa:
            return RedirectResponse('/admin/mfa',303)
        value=await run_in_threadpool(evidence,gateway,context.access_token,params.get('environment','sandbox'),
            params['adjustment_id'],int(params.get('offset','0')))
        body='<p dir="ltr">'+escaped(value['adjustment_id'])+'</p><p>'+text(context,
            'Read history does not resolve a conflict or change credits. Conflicting versions remain available for review.',
            'היסטוריית הקריאות אינה מסירה סתירה ואינה משנה קרדיטים. הגרסאות הסותרות נשמרות לבירור.')+'</p>'
        for row in value['rows']:
            p=row['projection']
            whole,cents=divmod(int(p['total_minor']),100)
            label=text(context,'Conflicting evidence' if row['conflict'] else 'Recorded evidence',
                'ראיה סותרת' if row['conflict'] else 'ראיה שנרשמה')
            content='<h2>'+label+'</h2><p dir="ltr">'+escaped(p['action'])+' · '+escaped(p['status'])+' · USD '+f'{whole:,}.{cents:02d}'+'</p>'
            if row['accepted']:
                content+='<p>'+text(context,'This read was accepted in an administrator review. Later reads may require further review.',
                    'קריאה זו התקבלה בבירור מנהלי. קריאות מאוחרות יותר עשויות לדרוש בירור נוסף.')+'</p>'
            content+='<p>'+text(context,'Read at: ','מועד הקריאה: ')+escaped(row['recorded_at'])+'</p>'
            content+='<p>'+text(context,'Provider update: ','עדכון אצל הספק: ')+escaped(row['provider_updated_at'])+'</p>'
            content+='<p dir="ltr">'+escaped(row['account_id'])+'<br>'+escaped(p['transaction_id'])+'</p>'
            content+='<p>'+text(context,'Matches a stored observation: ','תואמת לתצפית שמורה: ')+text(context,
                'Yes' if row['canonical'] else 'No','כן' if row['canonical'] else 'לא')+'</p>'
            content+='<p dir="ltr">'+escaped(row['projection_sha256'])+'</p>'
            body+=card(content)
            if value['offset']==0 and row is value['rows'][0]:
                body+='<p><a href="'+escaped(PATH+'/review?'+urlencode(dict(environment=value['environment'],adjustment_id=value['adjustment_id'],read_id=row['id'])))+'">'+text(context,'Review latest evidence','בירור הראיה האחרונה')+'</a></p>'
        if not value['rows']:
            body+='<p>'+text(context,'No read evidence recorded.','לא נרשמו ראיות קריאה.')+'</p>'
        if value['total']:
            body+='<p><a href="'+escaped(PATH+'/recheck?'+urlencode(dict(environment=value['environment'],adjustment_id=value['adjustment_id'])))+'">'+text(context,'Request a fresh read','בקשת קריאה עדכנית')+'</a></p>'
        for offset,label in ((value['offset']-30,text(context,'Previous','הקודם')),(value['offset']+30,text(context,'Next','הבא'))):
            if 0<=offset<value['total']:
                body+='<a href="'+escaped(PATH+'?'+urlencode(dict(environment=value['environment'],adjustment_id=value['adjustment_id'],offset=offset)))+'">'+label+'</a> '
        body+='<p><a href="/admin/payment-refunds">'+text(context,'Return to refunds','חזרה להחזרים')+'</a></p>'
        return page(text(context,'Adjustment evidence','ראיות ההתאמה'),'',locale=context.locale,form=body,wide=True,nav=admin_shell(context,None))
