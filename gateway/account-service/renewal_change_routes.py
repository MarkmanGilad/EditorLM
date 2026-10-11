"""Deferred plan review using the account website session and consent forms."""
from datetime import datetime, timezone
import re
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault, identifier
from admin_routes import hidden
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from credit_values import format_credit_units
from sales_admin_routes import money
from site_layout import account_shell, escaped, text
from subscription_upgrade_gateway import CONSENT_FIELDS
from deferred_items_routes import register_deferred_items


PATH='/account/renewal-changes'


def prepare_form(context,price,revision,*,operation=None,parent=None):
    destination='/'+parent+'/replace' if parent else '/prepare'
    body='<form method="post" action="'+PATH+destination+'">'+hidden('csrf',context.csrf)
    for key,value in {'operation_id':operation or str(uuid4()),'price_id':price,'price_revision':revision}.items():
        body+=hidden(key,value)
    return body+'<button>'+text(context,'Review next-renewal change','בדיקת שינוי בחידוש הבא')+'</button></form>'


def restore_form(context,parent,operation=None):
    return ('<form method="post" action="'+PATH+'/'+parent+'/restore">'+hidden('csrf',context.csrf)
        +hidden('operation_id',operation or str(uuid4()))+'<button>'
        +text(context,'Review keeping my current plan','בדיקת השארת המסלול הנוכחי')+'</button></form>')


def register_renewal_changes(app,sessions,service,origin,page):
    if service is None:
        return
    def identity(request):
        return sessions.read(request.cookies.get(SESSION_COOKIE,''))
    def display(context,body='',*,message='',status=200):
        return page(text(context,'Change at next renewal','שינוי בחידוש הבא'),message,locale=context.locale,
            form=body,status=status,nav=account_shell(context,None))
    def link(context,operation=None):
        return '<p><a href="'+(PATH+'/'+operation if operation else '/account/purchases')+'">'+text(context,
            'Check this request' if operation else 'Plans and credits','בדיקת הבקשה' if operation else 'מנויים וקרדיטים')+'</a></p>'
    def failure(context,error,operation=None,retry=''):
        expected=error.code.startswith(('renewal_change_','renewal_replacement_','purchase_')) or error.code in ('account_inactive','checkout_closed','subscription_change_already_pending')
        message=text(context,'This request cannot proceed yet. Check its status before starting another.',
            'לא ניתן להמשיך כעת. יש לבדוק את מצב הבקשה לפני פתיחת בקשה נוספת.')
        if error.code=='renewal_change_requires_downgrade':
            message=text(context,'This offer requires the immediate upgrade review.','הצעה זו מחייבת בדיקת שדרוג מיידי.')
        return display(context,retry+link(context,operation),message=message,status=409 if expected else 503)
    async def submitted(request,expected):
        context=await run_in_threadpool(identity,request)
        if request.query_params:
            raise BrowserFault('request_not_allowed')
        fields=await form_fields(request,origin,expected|{'csrf'})
        if not sessions.csrf_matches(context,fields.pop('csrf')):
            raise BrowserFault('request_not_allowed')
        return context,fields

    register_deferred_items(app,sessions,service,origin,path=PATH,identity=identity,display=display,failure=failure)

    @app.get(PATH)
    def current(request:Request):
        context=identity(request)
        if request.query_params:
            raise BrowserFault('request_not_allowed')
        try:
            item=service.owner.current(context.access_token)
        except AccountFault as error:
            return failure(context,error)
        if item:
            return RedirectResponse(PATH+'/'+item['id'],303)
        return display(context,link(context),message=text(context,'No renewal change is recorded.','לא רשום שינוי לחידוש הבא.'))

    @app.post(PATH+'/prepare')
    async def prepare(request:Request):
        context,fields=await submitted(request,{'operation_id','price_id','price_revision'})
        operation,price=identifier(fields['operation_id']),identifier(fields['price_id'])
        if not re.fullmatch(r'[1-9][0-9]{0,9}',fields['price_revision']):
            raise BrowserFault('request_not_allowed')
        revision=int(fields['price_revision'])
        try:
            item=await run_in_threadpool(service.prepare,context,operation,price,revision)
        except AccountFault as error:
            return failure(context,error,operation,prepare_form(context,price,revision,operation=operation))
        return RedirectResponse(PATH+'/'+item['id'],303)

    @app.post(PATH+'/{parent}/restore')
    async def restore(request:Request,parent:str):
        context,fields=await submitted(request,{'operation_id'})
        parent,operation=identifier(parent),identifier(fields['operation_id'])
        try:
            item=await run_in_threadpool(service.restore,context,operation,parent)
        except AccountFault as error:
            return failure(context,error,operation,restore_form(context,parent,operation))
        return RedirectResponse(PATH+'/'+item['id'],303)

    @app.post(PATH+'/{parent}/replace')
    async def replace(request:Request,parent:str):
        context,fields=await submitted(request,{'operation_id','price_id','price_revision'})
        parent,operation,price=identifier(parent),identifier(fields['operation_id']),identifier(fields['price_id'])
        if not re.fullmatch(r'[1-9][0-9]{0,9}',fields['price_revision']):
            raise BrowserFault('request_not_allowed')
        revision=int(fields['price_revision'])
        try:
            item=await run_in_threadpool(service.replace,context,operation,parent,price,revision)
        except AccountFault as error:
            return failure(context,error,operation,prepare_form(context,price,revision,operation=operation,parent=parent))
        return RedirectResponse(PATH+'/'+item['id'],303)

    @app.get(PATH+'/{parent}/replacement')
    def replacement_options(request:Request,parent:str):
        context=identity(request); parent=identifier(parent)
        if set(request.query_params)-{'after'} or len(request.query_params.multi_items())>1:
            raise BrowserFault('request_not_allowed')
        after=request.query_params.get('after')
        if after is not None:after=identifier(after)
        try:
            current=service.owner.get(context.access_token,parent)
            if current['state']!='scheduled':raise AccountFault('renewal_replacement_parent_changed')
            offers,next_after=service.purchases.offers(context.access_token,after)
        except AccountFault as error:
            return failure(context,error,parent)
        body='<p>'+text(context,'Review a replacement. The confirmed change stays in place until a new change is confirmed.',
            'בדיקת שינוי חלופי. השינוי שאושר נשאר בתוקף עד שיאושר שינוי חדש.')+'</p>'+restore_form(context,parent)
        for offer in offers:
            if offer['kind']!='base' or (offer['price_id'],offer['price_revision'])==(current['price_id'],current['price_revision']):continue
            body+='<h2 dir="auto">'+escaped(offer['name'])+'</h2><p dir="ltr">USD '+money(offer['amount_minor'])+'</p>'
            body+=prepare_form(context,offer['price_id'],offer['price_revision'],parent=parent)
        if next_after:
            body+='<p><a href="'+PATH+'/'+parent+'/replacement?after='+escaped(next_after)+'">'+text(context,'More plans','תוכניות נוספות')+'</a></p>'
        return display(context,body+link(context,parent))

    @app.get(PATH+'/{operation}')
    def status(request:Request,operation:str):
        context=identity(request); operation=identifier(operation)
        if request.query_params:
            raise BrowserFault('request_not_allowed')
        try:
            item=service.owner.get(context.access_token,operation)
        except AccountFault as error:
            return failure(context,error)
        offer,quote=item['offer'],item['money_quote']
        date=datetime.fromisoformat(item['effective_at'].replace('Z','+00:00')).astimezone(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')
        cycle=text(context,'year','שנה') if offer['billing_cycle']=='year' else text(context,'month','חודש')
        body='<h2 dir="auto">'+escaped(offer['name'])+'</h2><p>'+text(context,'Effective from: ','מועד התחולה: ')+escaped(date)+'</p>'
        body+='<p>'+text(context,'Your current paid rights remain until this date.','הזכויות הנוכחיות ששולמו נשמרות עד למועד זה.')+'</p>'
        body+='<p dir="ltr">USD '+money(offer['amount_minor'])+'</p><p>'+text(context,'Including tax; renews every ','כולל מס; מתחדש בכל ')+cycle+'.</p>'
        body+='<p>'+escaped(format_credit_units(int(offer['credit_units'])))+text(context,' credits each month.',' קרדיטים בכל חודש.')+'</p>'
        changes=item.get('addon_changes')
        if changes:
            for role,en,he in [('retained','Add-ons retained at renewal','תוספות שיישארו בחידוש'),
                    ('removed','Add-ons removed at renewal','תוספות שיוסרו בחידוש')]:
                body+='<h3>'+text(context,en,he)+'</h3><ul>'
                for row in changes[role]:
                    cadence=text(context,'year','שנה') if row['offer']['billing_cycle']=='year' else text(context,'month','חודש')
                    body+='<li dir="auto">'+escaped(row['offer']['name'])+' · <span dir="ltr">USD '+money(row['offer']['amount_minor'])+'</span> / '+cadence+'</li>'
                body+='</ul>'
            if changes['removed']:
                body+='<p>'+text(context,'Removed add-ons remain available until the effective date; no refund is made for the paid remainder.',
                    'התוספות שיוסרו נשארות זמינות עד מועד התחולה; לא ניתן החזר על יתרת התקופה ששולמה.')+'</p>'
            if any(row['offer']['kind']=='storage' for row in changes['removed']):
                body+='<p>'+text(context,'Your files remain. If usage exceeds the new storage allowance, adding and processing new sources is blocked until space is available or storage is purchased again.',
                    'הקבצים נשמרים. אם השימוש חורג מהמכסה החדשה, הוספה ועיבוד של מקורות חדשים נחסמים עד לפינוי מקום או לרכישת אחסון מחדש.')+'</p>'
        if offer['billing_cycle']=='year':
            body+='<p>'+text(context,'Yearly payment; credits are allocated monthly.','התשלום שנתי; הקרדיטים מוקצים מדי חודש.')+'</p>'
        messages={
            'waiting':('The quote is not ready. No change has been sent.','ההצעה טרם הושלמה. לא נשלח שינוי.'),
            'quoted':('Review the next-renewal terms before confirming.','יש לבדוק את תנאי החידוש הבא לפני אישור.'),
            'accepted':('Consent recorded. Continue this same request to submit the change.','ההסכמה נרשמה. יש להמשיך באותה בקשה לשליחת השינוי.'),
            'dispatching':('The change is being checked.','השינוי בבדיקה.'),
            'uncertain':('The change outcome is being checked. Keep this request.','תוצאת השינוי בבירור. יש להמשיך לעקוב אחר בקשה זו.'),
            'observed':('The change was received; independent confirmation is pending.','השינוי התקבל; ממתינים לאימותו.'),
            'scheduled':('The provider confirmed the next-renewal terms. The next payment is not yet confirmed.','תנאי החידוש הבא אושרו אצל הספק. התשלום הבא טרם אושר.'),
            'applied':('Payment for the new plan is confirmed. Its rights apply to the paid period.','התשלום לתוכנית החדשה אושר. זכויותיה חלות בתקופה ששולמה.'),
            'superseded':('A later confirmed change replaced these next-renewal terms.','שינוי מאוחר יותר שאושר החליף את תנאי החידוש האלה.'),
            'subscription_ended':('The subscription ended. This next-renewal request is closed; its earlier send history is retained.',
                'המנוי הסתיים. הבקשה לחידוש הבא נסגרה, והיסטוריית השליחה שלה נשמרה.'),
            'cancelled':('This preparation was cancelled.','הכנת השינוי בוטלה.'),
            'expired':('The quote expired. Review a new quote before confirming.','תוקף ההצעה פג. יש לבדוק הצעה חדשה לפני אישור.'),
            'rejected':('The change did not complete. Review a new quote before trying again.','השינוי לא הושלם. לניסיון נוסף יש לבדוק הצעה חדשה.'),
        }
        body+='<p>'+text(context,*messages[item['state']])+'</p>'
        if quote:
            body+='<table><tbody>'
            for key,en,he in [('due_now_minor','Charge for this change now','חיוב עבור השינוי כעת'),
                    ('recurring_amount_minor','Recurring price','מחיר החידוש'),
                    ('existing_credit_applied_minor','Existing money credit applied at renewal','יתרת זכות כספית שתנוצל בחידוש'),
                    ('next_due_minor','Expected next payment','התשלום הבא הצפוי')]:
                body+='<tr><th>'+text(context,en,he)+'</th><td dir="ltr">USD '+money(quote[key])+'</td></tr>'
            body+='</tbody></table>'
        if item['state']=='waiting':
            body+='<form method="post" action="'+PATH+'/'+operation+'/preview">'+hidden('csrf',context.csrf)
            body+='<button>'+text(context,'Check quote','בדיקת ההצעה')+'</button></form>'
        if item['state'] in ('quoted','accepted') and quote:
            documents=service.purchases.configuration.legal()
            for kind,doc in documents.items():
                body+='<p><a href="'+escaped(doc['url'])+'">'+text(context,'Terms of sale' if kind=='terms' else 'Privacy policy',
                    'תנאי המכירה' if kind=='terms' else 'מדיניות פרטיות')+'</a> · '+escaped(doc['version'])+'</p>'
            if all(doc['version']==item['consent_terms'][kind+'_version'] for kind,doc in documents.items()):
                body+='<form method="post" action="'+PATH+'/'+operation+'/confirm">'+hidden('csrf',context.csrf)
                for key,value in {'action_id':item['consent_action_id'] or str(uuid4()),'quote_sha256':item['quote_sha256'],
                        **item['consent_terms']}.items():
                    body+=hidden(key,value)
                body+='<label><input type="checkbox" name="consent" value="yes" required>'+text(context,
                    'I agree to the plan, price, effective date, renewal and terms shown.',
                    'אני מסכים לתוכנית, למחיר, למועד התחולה, לחידוש ולתנאים המוצגים.')+'</label>'
                body+='<button>'+text(context,'Confirm change for next renewal','אישור השינוי לחידוש הבא')+'</button></form>'
            else:
                body+='<p>'+text(context,'The terms changed. Cancel this preparation and review a new quote.',
                    'התנאים השתנו. יש לבטל הכנה זו ולבדוק הצעה חדשה.')+'</p>'
        if item['state'] in ('waiting','quoted','accepted'):
            body+='<form method="post" action="'+PATH+'/'+operation+'/cancel">'+hidden('csrf',context.csrf)
            body+='<button>'+text(context,'Cancel preparation','ביטול הכנת השינוי')+'</button></form>'
        if item['state']=='scheduled':
            body+=restore_form(context,operation)
            body+='<p><a href="'+PATH+'/'+operation+'/replacement">'+text(context,'Review another plan for renewal','בדיקת מסלול אחר לחידוש')+'</a></p>'
        return display(context,body+link(context,operation)+link(context))

    @app.post(PATH+'/{operation}/preview')
    async def preview(request:Request,operation:str):
        context,_=await submitted(request,set()); operation=identifier(operation)
        try:
            item=await run_in_threadpool(service.preview,context,operation)
        except AccountFault as error:
            return failure(context,error,operation)
        return RedirectResponse(PATH+'/'+item['id'],303)

    @app.post(PATH+'/{operation}/confirm')
    async def confirm(request:Request,operation:str):
        context,fields=await submitted(request,CONSENT_FIELDS|{'consent'}); operation=identifier(operation)
        if fields.pop('consent')!='yes':
            raise BrowserFault('request_not_allowed')
        try:
            item=await run_in_threadpool(service.confirm,context,operation,fields)
        except AccountFault as error:
            return failure(context,error,operation)
        return RedirectResponse(PATH+'/'+item['id'],303)

    @app.post(PATH+'/{operation}/cancel')
    async def cancel(request:Request,operation:str):
        context,_=await submitted(request,set()); operation=identifier(operation)
        try:
            item=await run_in_threadpool(service.owner.cancel,context.access_token,operation)
        except AccountFault as error:
            return failure(context,error,operation)
        return RedirectResponse(PATH+'/'+item['id'],303)
