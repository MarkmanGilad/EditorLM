"""Read-only history distinguishes recorded correction receipts from current work."""
from urllib.parse import urlencode
import re

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault,identifier,timestamp
from admin_routes import escaped
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserFault
from credit_values import credit_units,format_credit_units
from refund_admin import CHOICES,STATES,digest,scope
from site_layout import admin_shell,card,text

PATH='/admin/payment-refunds/correction/history'


def history(gateway,token,environment,original,offset):
    scope(environment,original,'keep')
    if type(offset) is not int or not 0<=offset<=1000000:
        raise AccountFault('refund_review_invalid')
    result=gateway._rpc('admin_get_editorlm_refund_correction_history',token,
        dict(p_environment=environment,p_original=original,p_offset=offset,p_limit=30))
    try:
        if not isinstance(result,dict) or set(result)!={'environment','original_adjustment','original_action','account_id','purchase_id',
            'choice','original_refund_minor','effective_refund_minor','denominator_minor','decision_current','work_state','offset','limit','total','rows'}:
            raise ValueError()
        if (result['environment']!=environment or result['original_adjustment']!=original or result['choice'] not in CHOICES
            or type(result['decision_current']) is not bool or result['work_state'] not in (None,*STATES)
            or type(result['offset']) is not int or result['offset']!=offset or type(result['limit']) is not int or result['limit']!=30
            or type(result['total']) is not int or result['total']<0 or not isinstance(result['rows'],list)
            or len(result['rows'])!=min(30,max(0,result['total']-offset))):
            raise ValueError()
        for key in ('original_action','account_id','purchase_id'):
            identifier(result[key])
        denominator=credit_units(result['denominator_minor'])
        if denominator<=0 or any(credit_units(result[k])>denominator for k in ('original_refund_minor','effective_refund_minor')):
            raise ValueError()
        ids=set()
        for row in result['rows']:
            if not isinstance(row,dict) or set(row)!={'action_id','actor_id','reason','recorded_at','previous_refund_minor',
                'net_refund_minor','preview_sha256','confirmed_result','evidence'}:
                raise ValueError()
            identifier(row['action_id']);identifier(row['actor_id']);timestamp(row['recorded_at']);digest(row['preview_sha256'])
            if row['action_id'] in ids or not isinstance(row['reason'],str) or not 1<=len(row['reason'].strip())<=300:
                raise ValueError()
            ids.add(row['action_id'])
            if any(credit_units(row[k])>denominator for k in ('previous_refund_minor','net_refund_minor')):
                raise ValueError()
            receipt=row['confirmed_result']
            if not isinstance(receipt,dict) or set(receipt)!={'state','cancelled_units','restored_units','forfeited_units'} or receipt['state'] not in STATES:
                raise ValueError()
            for key in ('cancelled_units','restored_units','forfeited_units'):
                credit_units(receipt[key])
            if not isinstance(row['evidence'],list) or not row['evidence']:
                raise ValueError()
            read_ids=set();adjustments=set()
            for proof in row['evidence']:
                if not isinstance(proof,dict) or set(proof)!={'read_id','adjustment_id','provider_updated_at','projection_sha256'}:
                    raise ValueError()
                identifier(proof['read_id']);scope(environment,proof['adjustment_id'],'keep')
                timestamp(proof['provider_updated_at']);digest(proof['projection_sha256'])
                if proof['read_id'] in read_ids or proof['adjustment_id'] in adjustments:
                    raise ValueError()
                read_ids.add(proof['read_id']);adjustments.add(proof['adjustment_id'])
            if original not in adjustments:
                raise ValueError()
        return result
    except (ValueError,TypeError,KeyError,AccountFault):
        raise AccountFault('account_response_invalid') from None


def register_refund_history_routes(app,sessions,gateway,origin,page):
    @app.get(PATH)
    async def view(request:Request):
        params=dict(request.query_params)
        if (set(params)-{'environment','original_adjustment','offset'} or 'original_adjustment' not in params
            or len(params)!=len(request.query_params.multi_items()) or not re.fullmatch(r'0|[1-9][0-9]{0,6}',params.get('offset','0'))):
            raise BrowserFault('request_not_allowed')
        context=await run_in_threadpool(sessions.read,request.cookies.get(SESSION_COOKIE,''))
        mfa=await run_in_threadpool(gateway.admin_context,context.access_token)
        if mfa:
            return RedirectResponse('/admin/mfa',303)
        value=await run_in_threadpool(history,gateway,context.access_token,params.get('environment','sandbox'),params['original_adjustment'],int(params.get('offset','0')))
        def money(amount):
            whole,cents=divmod(int(amount),100)
            return f'USD {whole:,}.{cents:02d}'
        def state(code):
            labels={'queued':('Queued','ממתין'), 'waiting_for_holds':('Waiting for reserved work','ממתין לעבודה שמורה'),
                'waiting_for_upgrade':('Waiting for subscription change','ממתין לשינוי מנוי'),'attention':('Review required','נדרש בירור'),
                'done':('Applied','יושם'),None:('No pending correction work recorded','לא נרשמה עבודת תיקון ממתינה')}
            return text(context,*labels[code])
        body='<p dir="ltr">'+escaped(value['account_id'])+'<br>'+escaped(value['original_adjustment'])+'</p>'
        body+='<p>'+text(context,'Original refund / current recorded net: ','החזר מקורי / נטו רשום כיום: ')+money(value['original_refund_minor'])+' / '+money(value['effective_refund_minor'])+'</p>'
        body+='<p>'+text(context,'Original credit choice: ','בחירת הקרדיטים המקורית: ')+text(context,
            'Keep credits' if value['choice']=='keep' else 'Remove proportional unused credits',
            'השארת הקרדיטים' if value['choice']=='keep' else 'גריעת קרדיטים יחסית')+'</p>'
        body+='<p>'+text(context,'Current purchase processing: ','מצב הטיפול ברכישה כעת: ')+state(value['work_state'])+'</p>'
        if not value['decision_current']:
            body+='<p>'+text(context,'Current evidence requires another review.','הראיות הנוכחיות מחייבות בירור נוסף.')+'</p>'
        body+='<p>'+text(context,'Each entry shows the receipt at confirmation. Later work or corrections do not rewrite that receipt.',
            'כל רשומה מציגה את הקבלה במועד האישור. עבודה או תיקונים מאוחרים אינם משכתבים אותה.')+'</p>'
        for row in value['rows']:
            content='<h2>'+money(row['previous_refund_minor'])+' → '+money(row['net_refund_minor'])+'</h2>'
            content+='<p>'+escaped(row['reason'])+'</p><p dir="ltr">'+escaped(row['actor_id'])+' · '+escaped(row['recorded_at'])+'</p>'
            receipt=row['confirmed_result']
            content+='<p>'+text(context,'At confirmation: ','במועד האישור: ')+state(receipt['state'])+'</p>'
            for key,label in (('cancelled_units',text(context,'Credits removed: ','קרדיטים שנגרעו: ')),
                              ('restored_units',text(context,'Credits restored: ','קרדיטים שהושבו: ')),
                              ('forfeited_units',text(context,'Credits not restored due to expiry or closure: ','קרדיטים שלא הושבו בשל פקיעה או סגירה: '))):
                content+='<p>'+label+format_credit_units(credit_units(receipt[key]))+'</p>'
            for proof in row['evidence']:
                url='/admin/payment-refunds/evidence?'+urlencode(dict(environment=value['environment'],adjustment_id=proof['adjustment_id']))
                content+='<p><a href="'+escaped(url)+'">'+escaped(proof['adjustment_id'])+'</a><br><span dir="ltr">'+escaped(proof['read_id'])+'</span></p>'
            body+=card(content)
        if not value['rows']:
            body+='<p>'+text(context,'No financial corrections recorded.','לא נרשמו תיקונים כספיים.')+'</p>'
        for offset,label in ((value['offset']-30,text(context,'Previous','הקודם')),(value['offset']+30,text(context,'Next','הבא'))):
            if 0<=offset<value['total']:
                url=PATH+'?'+urlencode(dict(environment=value['environment'],original_adjustment=value['original_adjustment'],offset=offset))
                body+='<a href="'+escaped(url)+'">'+label+'</a> '
        body+='<p><a href="/admin/payment-refunds">'+text(context,'Return to refunds','חזרה להחזרים')+'</a></p>'
        return page(text(context,'Financial correction history','היסטוריית תיקונים כספיים'),'',locale=context.locale,form=body,wide=True,nav=admin_shell(context,None))
