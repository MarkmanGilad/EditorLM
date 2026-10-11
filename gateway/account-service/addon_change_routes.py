"""Account website review, durable consent and purchase of recurring add-ons."""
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
from sales_admin_routes import money
from site_layout import account_shell, escaped, text
from subscription_upgrade_gateway import CONSENT_FIELDS

PATH = '/account/addon-changes'


def prepare_form(context, price, revision, *, operation=None):
    body = '<form method="post" action="'+PATH+'/prepare">'+hidden('csrf', context.csrf)
    for key, value in {'operation_id': operation or str(uuid4()), 'price_id': price, 'price_revision': revision}.items():
        body += hidden(key, value)
    return body+'<button>'+text(context, 'Review add-on', 'בדיקת תוספת')+'</button></form>'


def register_addon_changes(app, sessions, service, origin, page):
    if service is None:
        return

    def identity(request):
        return sessions.read(request.cookies.get(SESSION_COOKIE, ''))

    def display(context, body='', *, message='', status=200):
        return page(text(context, 'Add-on review', 'בדיקת תוספת'), message, locale=context.locale,
                    form=body, status=status, nav=account_shell(context, None))

    def link(context, operation=None):
        return '<p><a href="'+(PATH+'/'+operation if operation else PATH)+'">'+text(context,
            'Check this request' if operation else 'Add-ons',
            'בדיקת הבקשה' if operation else 'תוספות')+'</a></p>'

    def failure(context, error, operation=None, retry=''):
        expected = error.code.startswith(('addon_', 'purchase_')) or error.code in (
            'account_inactive', 'checkout_closed', 'subscription_change_already_pending')
        message=text(context,
            'This request cannot proceed yet. Check its status before starting another.',
            'לא ניתן להמשיך כעת. יש לבדוק את מצב הבקשה לפני פתיחת בקשה נוספת.')
        if error.code in ('addon_subscription_unavailable','addon_period_unavailable'):
            message=text(context,'Add-ons require an active paid subscription with time remaining in its paid period.',
                'תוספות מחייבות מנוי פעיל בתשלום, עם זמן שנותר בתקופה ששולמה.')
        back='<p><a href="/account/purchases">'+text(context,'Plans and credits','מנויים וקרדיטים')+'</a></p>'
        return display(context,retry+(link(context,operation) if operation else '')+back,
            message=message,status=409 if expected else 503)

    async def submitted(request, expected):
        context = await run_in_threadpool(identity, request)
        if request.query_params:
            raise BrowserFault('request_not_allowed')
        fields = await form_fields(request, origin, expected|{'csrf'})
        if not sessions.csrf_matches(context, fields.pop('csrf')):
            raise BrowserFault('request_not_allowed')
        return context, fields

    @app.get(PATH)
    def catalog(request: Request):
        context=identity(request)
        if set(request.query_params)-{'after'} or len(request.query_params.multi_items())>1:
            raise BrowserFault('request_not_allowed')
        after=request.query_params.get('after')
        if after is not None:after=identifier(after)
        try:
            current=service.owner.current(context.access_token)
            if current is not None:
                return RedirectResponse(PATH+'/'+current['id'],303)
            rows,next_after=service.owner.offers(context.access_token,after)
        except AccountFault as error:
            return failure(context,error)
        body='<p>'+text(context,'Choose an add-on to review its prorated charge and renewal.',
            'יש לבחור תוספת כדי לבדוק את החיוב היחסי ואת תנאי החידוש.')+'</p>'
        for row in rows:
            cycle=text(context,'year','שנה') if row['billing_cycle']=='year' else text(context,'month','חודש')
            body+='<section class="card"><h2 dir="auto">'+escaped(row['name'])+'</h2>'
            body+='<p dir="ltr">USD '+money(row['amount_minor'])+'</p><p>'+text(context,
                'Including tax; renews every ','כולל מס; מתחדש בכל ')+cycle+'.</p>'
            if row['kind']=='storage':
                body+='<p dir="ltr">'+str(row['storage_gib'])+' GiB</p>'
            body+=prepare_form(context,row['price_id'],row['price_revision'])+'</section>'
        if not rows:
            body+='<p>'+text(context,'No add-ons are available for this subscription.','אין תוספות זמינות למנוי זה.')+'</p>'
        if next_after:
            body+='<p><a href="'+PATH+'?after='+escaped(next_after)+'">'+text(context,'More add-ons','תוספות נוספות')+'</a></p>'
        body+='<p><a href="/account/purchases">'+text(context,'Plans and credits','מנויים וקרדיטים')+'</a></p>'
        return display(context,body)

    @app.post(PATH+'/prepare')
    async def prepare(request: Request):
        context, fields = await submitted(request, {'operation_id', 'price_id', 'price_revision'})
        operation, price = identifier(fields['operation_id']), identifier(fields['price_id'])
        if not re.fullmatch(r'[1-9][0-9]{0,9}', fields['price_revision']):
            raise BrowserFault('request_not_allowed')
        revision = int(fields['price_revision'])
        try:
            item = await run_in_threadpool(service.prepare, context, operation, price, revision)
        except AccountFault as error:
            return failure(context, error, operation, prepare_form(context, price, revision, operation=operation))
        return RedirectResponse(PATH+'/'+item['id'], 303)

    @app.get(PATH+'/{operation}')
    def status(request: Request, operation: str):
        context = identity(request)
        operation = identifier(operation)
        if request.query_params:
            raise BrowserFault('request_not_allowed')
        try:
            item = service.owner.get(context.access_token, operation)
            documents = service.purchases.configuration.legal() if item['state'] in ('quoted', 'accepted') else {}
        except AccountFault as error:
            return failure(context, error, operation)
        offer, quote = item['offer'], item['money_quote']
        cycle = text(context, 'year', 'שנה') if offer['billing_cycle']=='year' else text(context, 'month', 'חודש')
        body = '<h2 dir="auto">'+escaped(offer['name'])+'</h2><p dir="ltr">USD '+money(offer['amount_minor'])+'</p>'
        body += '<p>'+text(context, 'Add-on price including tax; renews every ', 'מחיר התוספת כולל מס; מתחדש בכל ')+cycle+'.</p>'
        body += '<p>'+text(context, 'This add-on does not include extra credits.', 'תוספת זו אינה כוללת קרדיטים נוספים.')+'</p>'
        messages = {
            'waiting': ('The quote is not ready. No purchase has been sent.', 'ההצעה טרם הושלמה. לא נשלחה רכישה.'),
            'quoted': ('Review the charge and renewal before consenting.', 'יש לבדוק את החיוב והחידוש לפני הסכמה.'),
            'accepted': ('Consent recorded. The add-on has not been purchased or activated.', 'ההסכמה נרשמה. התוספת טרם נרכשה או הופעלה.'),
            'cancelled': ('This preparation was cancelled.', 'הכנת הרכישה בוטלה.'),
            'expired': ('The quote expired. Review a new quote before consenting.', 'תוקף ההצעה פג. יש לבדוק הצעה חדשה לפני הסכמה.'),
            'dispatching': ('The purchase outcome is being checked. Payment and activation are not yet confirmed.', 'תוצאת הרכישה בבדיקה. התשלום וההפעלה טרם אושרו.'),
            'uncertain': ('The purchase outcome is unknown. Keep this request while it is checked.', 'תוצאת הרכישה אינה ידועה. יש להמשיך לעקוב אחר בקשה זו בזמן הבירור.'),
            'observed': ('The change was received. Payment and activation are not yet confirmed.', 'השינוי התקבל. התשלום וההפעלה טרם אושרו.'),
            'rejected': ('This purchase did not complete. Review a new quote before trying again.', 'הרכישה לא הושלמה. לניסיון נוסף יש לבדוק הצעה חדשה.'),
            'applied': ('Payment is confirmed. Add-on access follows the paid period and your account and subscription status.', 'התשלום אושר. הגישה לתוספת כפופה לתקופה ששולמה ולמצב החשבון והמנוי.'),
        }
        body += '<p>'+text(context, *messages[item['state']])+'</p>'
        if offer['kind']=='storage':
            body+='<p>'+text(context,'Payment confirmation does not confirm that disk expansion has finished. Additional space is prepared at the next start after safe shutdown when needed.',
                'אישור תשלום אינו אישור שהרחבת הדיסק הושלמה. הכנת מקום נוסף מתבצעת לפי הצורך בהפעלה הבאה לאחר כיבוי בטוח.')+'</p>'
            body+='<p><a href="/cloud/storage">'+text(context,'Check storage expansion status','בדיקת מצב הרחבת האחסון')+'</a></p>'
        if quote:
            body += '<table><tbody>'
            for key, en, he in (
                ('charge_minor', 'Prorated add-on charge', 'חיוב יחסי עבור התוספת'),
                ('existing_credit_applied_minor', 'Existing money credit applied now', 'יתרת זכות כספית שתנוצל כעת'),
                ('due_now_minor', 'Amount due now', 'סכום לתשלום כעת'),
                ('recurring_amount_minor', 'Total subscription renewal price', 'מחיר חידוש המנוי הכולל'),
                ('next_due_minor', 'Expected next payment', 'התשלום הבא הצפוי')):
                body += '<tr><th>'+text(context, en, he)+'</th><td dir="ltr">USD '+money(quote[key])+'</td></tr>'
            body += '</tbody></table>'
            for key, en, he in (('paid_end', 'Next renewal', 'החידוש הבא'), ('expires_at', 'Quote valid until', 'ההצעה בתוקף עד')):
                raw = item[key] if key=='expires_at' else quote[key]
                date = datetime.fromisoformat(raw.replace('Z', '+00:00')).astimezone(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')
                body += '<p>'+text(context, en, he)+': <span dir="ltr">'+escaped(date)+'</span></p>'
        if item['state']=='waiting':
            body += '<form method="post" action="'+PATH+'/'+operation+'/preview">'+hidden('csrf', context.csrf)
            body += '<button>'+text(context, 'Check quote', 'בדיקת ההצעה')+'</button></form>'
        if item['state']=='quoted' and quote:
            for kind, doc in documents.items():
                body += '<p><a href="'+escaped(doc['url'])+'">'+text(context,
                    'Terms of sale' if kind=='terms' else 'Privacy policy',
                    'תנאי המכירה' if kind=='terms' else 'מדיניות פרטיות')+'</a> · '+escaped(doc['version'])+'</p>'
            if set(documents)=={'terms', 'privacy'} and all(doc['version']==offer[kind+'_version'] for kind, doc in documents.items()):
                body += '<form method="post" action="'+PATH+'/'+operation+'/confirm">'+hidden('csrf', context.csrf)
                for key, value in {'action_id':str(uuid4()), 'quote_sha256':item['quote_sha256'],
                        'terms_version':offer['terms_version'], 'privacy_version':offer['privacy_version']}.items():
                    body += hidden(key, value)
                body += '<label><input type="checkbox" name="consent" value="yes" required>'+text(context,
                    'I agree to the add-on, prorated charge, renewal and terms shown.',
                    'אני מסכים לתוספת, לחיוב היחסי, לחידוש ולתנאים המוצגים.')+'</label>'
                body += '<button>'+text(context, 'Record consent', 'רישום הסכמה')+'</button></form>'
            else:
                body += '<p>'+text(context, 'The terms changed. Cancel this preparation and review a new quote.',
                    'התנאים השתנו. יש לבטל הכנה זו ולבדוק הצעה חדשה.')+'</p>'
        if item['state'] in ('waiting', 'quoted', 'accepted'):
            if item['state']=='accepted':
                if set(documents)=={'terms','privacy'} and all(doc['version']==offer[kind+'_version'] for kind,doc in documents.items()):
                    body += '<form method="post" action="'+PATH+'/'+operation+'/send">'+hidden('csrf', context.csrf)
                    body += '<button>'+text(context, 'Purchase add-on', 'רכישת התוספת')+'</button></form>'
                else:
                    body += '<p>'+text(context, 'The terms changed. Cancel this preparation and review a new quote.',
                        'התנאים השתנו. יש לבטל הכנה זו ולבדוק הצעה חדשה.')+'</p>'
            body += '<form method="post" action="'+PATH+'/'+operation+'/cancel">'+hidden('csrf', context.csrf)
            body += '<button>'+text(context, 'Cancel preparation', 'ביטול הכנת הרכישה')+'</button></form>'
        return display(context, body+link(context, operation)+link(context))

    @app.post(PATH+'/{operation}/preview')
    async def preview(request: Request, operation: str):
        context, _ = await submitted(request, set())
        operation = identifier(operation)
        try:
            item = await run_in_threadpool(service.preview, context, operation)
        except AccountFault as error:
            return failure(context, error, operation)
        return RedirectResponse(PATH+'/'+item['id'], 303)

    @app.post(PATH+'/{operation}/confirm')
    async def confirm(request: Request, operation: str):
        context, fields = await submitted(request, CONSENT_FIELDS|{'consent'})
        operation = identifier(operation)
        if fields.pop('consent')!='yes':
            raise BrowserFault('request_not_allowed')
        try:
            item = await run_in_threadpool(service.confirm, context, operation, fields)
        except AccountFault as error:
            return failure(context, error, operation)
        return RedirectResponse(PATH+'/'+item['id'], 303)

    @app.post(PATH+'/{operation}/send')
    async def send(request: Request, operation: str):
        context, _ = await submitted(request, set())
        operation = identifier(operation)
        try:
            item = await run_in_threadpool(service.send, context, operation)
        except AccountFault as error:
            return failure(context, error, operation)
        return RedirectResponse(PATH+'/'+item['id'], 303)

    @app.post(PATH+'/{operation}/cancel')
    async def cancel(request: Request, operation: str):
        context, _ = await submitted(request, set())
        operation = identifier(operation)
        try:
            item = await run_in_threadpool(service.owner.cancel, context.access_token, operation)
        except AccountFault as error:
            return failure(context, error, operation)
        return RedirectResponse(PATH+'/'+item['id'], 303)
