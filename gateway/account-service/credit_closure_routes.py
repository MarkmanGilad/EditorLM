"""Explicit cloud-resource and credit consent, separate from legacy token closure."""
from collections import Counter
from html import escape
from pathlib import Path

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response

from account_gateway import AccountFault
from admin_routes import hidden
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from credit_closure_flow import CreditClosureFlow, DEFINITE_REJECTIONS
from credit_values import credit_units, format_credit_units
from site_layout import account_shell


def register_credit_closure_routes(app, sessions, gateway, origin, page):
    flow = CreditClosureFlow(sessions, gateway)

    @app.get('/assets/closure-progress.js')
    async def progress_script():
        return Response((Path(__file__).parent/'closure-progress.js').read_text(encoding='utf8'),media_type='text/javascript')

    def text(context, en, he):
        return he if context.locale == 'he' else en

    def amount(value):
        return format_credit_units(credit_units(value))

    def form(context, path, name, value, label, *, automatic=False):
        return ('<form method="post" action="' + path + '"'+(' data-automatic-closure="true"' if automatic else '')+'>' + hidden('csrf', context.csrf)
                + hidden(name, value) + '<button>' + label + '</button></form>')

    def render(context, view, *, status=200, warning=''):
        body = '<p role="status">' + escape(warning) + '</p>' if warning else ''
        phase = view['phase']
        if phase == 'prepare':
            body += '<p>' + text(context,
                'Prepare the current balance and cloud resource list before reviewing closure. This step does not close the account or delete documents.',
                'יש להכין את היתרה ואת רשימת משאבי הענן לפני בדיקת הסגירה. שלב זה אינו סוגר את החשבון ואינו מוחק מסמכים.') + '</p>'
            body += form(context, '/account/close/prepare', 'inventory_id', view['inventory_id'],
                         text(context, 'Prepare closure details', 'הכנת פרטי הסגירה'))
        elif phase == 'review':
            snapshot = view['snapshot']
            body += '<p>' + text(context,
                'Remaining credits: ' + amount(snapshot['remaining_credit_units']) + '. Reserved for work: ' + amount(snapshot['reserved_credit_units']) + '.',
                'יתרת קרדיטים: ' + amount(snapshot['remaining_credit_units']) + '. שמורים לעבודה: ' + amount(snapshot['reserved_credit_units']) + '.') + '</p>'
            body += '<p>' + text(context,
                'The reserved amount is included in the balance. Work already started is settled before the unused balance is permanently cancelled. New work is blocked after confirmation. Registering again will not restore cancelled credits.',
                'הסכום השמור כלול ביתרה. עבודה שכבר החלה תוסדר לפני ביטול היתרה שלא נוצלה לצמיתות. עבודה חדשה תיחסם לאחר האישור. הרשמה מחדש לא תשחזר קרדיטים שבוטלו.') + '</p>'
            names = {'workspace': ('Personal environment', 'סביבה אישית'), 'vm': ('Compute machine', 'מכונת עבודה'),
                     'os_disk': ('System disk', 'דיסק מערכת'), 'documents_disk': ('Documents disk', 'דיסק מסמכים'),
                     'network': ('Private network interface', 'ממשק רשת אישי')}
            counts = Counter(item['kind'] for item in snapshot['manifest']['resources'])
            body += '<ul>' + ''.join('<li>' + text(context, *names[kind]) + ': ' + str(count) + '</li>'
                                    for kind, count in sorted(counts.items())) + '</ul>'
            if not counts:
                body += '<p>' + text(context, 'No personal cloud resources were recorded.', 'לא נרשמו משאבי ענן אישיים.') + '</p>'
            body += '<p>' + text(context, 'Review valid until: ', 'הבדיקה תקפה עד: ') + escape(snapshot['expires_at']) + '</p>'
            body += '<p>' + text(context,
                'Closure removes the personal environment, compute machine, system disk and private network resources listed above. Choose separately what happens to the documents disk.',
                'הסגירה מסירה את הסביבה האישית, מכונת העבודה, דיסק המערכת ומשאבי הרשת האישיים שברשימה. יש לבחור בנפרד מה ייעשה בדיסק המסמכים.') + '</p>'
            body += '<p>' + text(context,
                'Minimum account-record retention is one year for a free account and seven years for a paid account; holds may extend it. Retaining documents does not keep the closed account accessible.',
                'רשומות החשבון נשמרות לפחות שנה בחשבון חינמי ושבע שנים בחשבון ששילם; החזקות שימור עשויות להאריך זאת. שמירת מסמכים אינה משאירה גישה לחשבון שנסגר.') + '</p>'
            body += '<form method="post" action="/account/close">' + hidden('csrf', context.csrf) + hidden('review_id', view['review_id'])
            for scope, en, he in (('retain_documents', 'Retain the documents disk under the retention policy', 'שמירת דיסק המסמכים לפי מדיניות השימור'),
                                  ('delete_documents', 'Delete the documents disk and its contents', 'מחיקת דיסק המסמכים ותוכנו')):
                body += '<label class="check"><input type="radio" name="scope" value="' + scope + '" required>' + text(context, en, he) + '</label>'
            body += '<label class="check"><input type="checkbox" name="delete_documents" value="yes">' + text(context,
                'If I chose deletion, I separately confirm permanent deletion of the documents disk and its contents.',
                'אם בחרתי במחיקה, אני מאשר בנפרד למחוק לצמיתות את דיסק המסמכים ותוכנו.') + '</label>'
            body += '<label>' + text(context, 'Reason for closure', 'סיבת הסגירה') + '<input name="reason" maxlength="300" required></label>'
            body += '<label class="check"><input type="checkbox" name="confirm" value="yes" required>' + text(context,
                'I confirm closing this account, removing the listed resources according to my choice, and permanently cancelling unused credits.',
                'אני מאשר לסגור את החשבון, להסיר את המשאבים שברשימה לפי בחירתי ולבטל לצמיתות את הקרדיטים שלא נוצלו.') + '</label>'
            body += '<button class="danger">' + text(context, 'Confirm account closure', 'אישור סגירת החשבון') + '</button></form>'
        elif phase == 'sending':
            body += '<p>' + text(context,
                'The outcome of your saved request is not yet confirmed. Checking again reuses that exact request and your document choice.',
                'תוצאת הבקשה השמורה טרם אושרה. בדיקה חוזרת משתמשת באותה בקשה ובאותה בחירה לגבי המסמכים.') + '</p>'
            command = view['command']
            body += '<p>' + text(context, 'Approved credits: ', 'קרדיטים שאושרו: ') + amount(command['p_confirmed_credit_units']) + '</p>'
            body += '<p>' + (text(context, 'Documents: retain', 'מסמכים: שמירה') if command['p_scope'] == 'retain_documents'
                            else text(context, 'Documents: delete', 'מסמכים: מחיקה')) + '</p>'
            body += form(context, '/account/close/retry', 'action_id', command['p_action_id'],
                         text(context, 'Check saved closure request', 'בדיקת בקשת הסגירה השמורה'))
        else:
            result = view['result']
            if result['state'] == 'closing':
                body += '<p>' + text(context, 'Your closure request is recorded. New work is blocked. Closure is still in progress.',
                                    'בקשת הסגירה נשמרה. עבודה חדשה נחסמה. הסגירה עדיין בתהליך.') + '</p>'
                labels = {
                    'administrator_coordination_required': ('Administrator coordination', 'תיאום מנהל'),
                    'company_coordination_required': ('Company-account coordination', 'תיאום חשבון חברה'),
                    'unsettled_work': ('Completion of work already started', 'הסדרת עבודה שכבר החלה'),
                    'subscription_cancellation_pending': ('Subscription cancellation confirmation', 'אישור ביטול המנוי'),
                    'payment_reconciliation_pending': ('Payment reconciliation', 'בדיקת תשלומים'),
                    'adjustment_reconciliation_pending': ('Refund or adjustment reconciliation', 'בדיקת החזרים או התאמות'),
                    'financial_review_pending': ('Financial review', 'בדיקה כספית'),
                    'legal_hold': ('Retention hold', 'החזקת שימור'),
                    'resource_confirmation_pending': ('Cloud resource handling confirmation', 'אישור הטיפול במשאבי הענן')}
                body += '<ul>' + ''.join('<li>' + text(context, *labels[item]) + '</li>' for item in result['blockers']) + '</ul>'
                if view.get('execution')=='requires_attention':
                    body += '<p role="status">'+text(context,'Cloud closure requires operator attention. Your saved request remains in effect.',
                        'סגירת סביבת הענן דורשת טיפול של מפעיל המערכת. הבקשה השמורה נשארת בתוקף.')+'</p>'
                elif not set(result['blockers'])-{'resource_confirmation_pending'}:
                    body += '<p>'+text(context,'Continue the saved closure request. You can return to this page later to resume it.',
                        'ניתן להמשיך את בקשת הסגירה השמורה כעת, או לחזור לדף זה בהמשך.')+'</p>'
                    body += form(context,'/account/close/continue','action_id',result['action_id'],
                        text(context,'Continue closure','המשך סגירה'),automatic=view.get('automatic') is True)
                    if view.get('automatic') is True:
                        body += '<p>'+text(context,'Closure is continuing automatically. If it remains pending, your saved request can be checked again.',
                            'הסגירה נמשכת אוטומטית. אם תישאר בהמתנה, ניתן לבדוק שוב את הבקשה השמורה.')+'</p><script src="/assets/closure-progress.js" defer></script>'
            else:
                body += '<p>' + text(context, 'Account closed. Cancelled credits: ', 'החשבון נסגר. קרדיטים שבוטלו: ') + amount(result['cancelled_credit_units']) + '</p>'
                body += '<p>' + text(context, 'Records retained until at least: ', 'הרשומות נשמרות לפחות עד: ') + escape(result['retention_until']) + '</p>'
                if result['state'] == 'closed_auth_cleanup_pending':
                    body += '<p>' + text(context, 'Removal of the sign-in identity is still pending.', 'הסרת זהות ההתחברות עדיין ממתינה.') + '</p>'
            body += '<p>' + (text(context, 'Document choice: retain', 'הבחירה לגבי המסמכים: שמירה') if result['scope'] == 'retain_documents'
                            else text(context, 'Document choice: delete', 'הבחירה לגבי המסמכים: מחיקה')) + '</p>'
        body += '<p><a href="/account/close">' + text(context, 'Refresh closure status', 'רענון מצב הסגירה') + '</a> · <a href="/account">' + text(context, 'My account', 'החשבון שלי') + '</a></p>'
        return page(text(context, 'Close account', 'סגירת חשבון'), text(context, 'Cloud resources and unused credits', 'משאבי ענן וקרדיטים שלא נוצלו'),
                    locale=context.locale, form=body, status=status, nav=account_shell(context, None))

    def failed(context, error):
        warning = text(context, 'The request could not be confirmed. Refresh to review the current details or check the saved request.',
                       'לא ניתן לאשר את הבקשה. יש לרענן כדי לבדוק את הפרטים העדכניים או את הבקשה השמורה.')
        if error.code in ('administrator_closure_coordination_required', 'company_closure_coordination_required', 'closure_legal_hold'):
            warning = text(context, 'Closure requires coordination with the account operator.', 'הסגירה דורשת תיאום עם מפעיל החשבון.')
        status = 409 if error.code in DEFINITE_REJECTIONS or error.code == 'closure_inventory_required' else 503
        try:
            view = flow.view(context)
        except AccountFault:
            return page(text(context, 'Closure unavailable', 'הסגירה אינה זמינה'), warning, locale=context.locale,
                        form='<a href="/account/close">' + text(context, 'Check again', 'בדיקה חוזרת') + '</a>', status=status)
        return render(context, view, status=status, warning=warning)

    @app.get('/account/close')
    def show(request: Request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ''))
        return render(context, flow.view(context))

    async def submitted(request, expected, optional=None):
        fields = await form_fields(request, origin, {'csrf'} | expected, optional=optional)
        context = await run_in_threadpool(sessions.read, request.cookies.get(SESSION_COOKIE, ''))
        if not sessions.csrf_matches(context, fields['csrf']):
            raise BrowserFault('request_not_allowed')
        return context, fields

    @app.post('/account/close/prepare')
    async def prepare(request: Request):
        context, fields = await submitted(request, {'inventory_id'})
        try:
            return render(context, await run_in_threadpool(flow.prepare, context, fields['inventory_id']))
        except AccountFault as error:
            return await run_in_threadpool(failed, context, error)

    @app.post('/account/close')
    async def accept(request: Request):
        context, fields = await submitted(request, {'review_id', 'scope', 'reason', 'confirm'}, {'delete_documents'})
        try:
            return render(context, await run_in_threadpool(flow.accept, context, fields['review_id'], fields['scope'],
                          fields['reason'], fields['confirm'], fields.get('delete_documents', '')))
        except AccountFault as error:
            return await run_in_threadpool(failed, context, error)

    @app.post('/account/close/retry')
    async def retry(request: Request):
        context, fields = await submitted(request, {'action_id'})
        try:
            return render(context, await run_in_threadpool(flow.retry, context, fields['action_id']))
        except AccountFault as error:
            return await run_in_threadpool(failed, context, error)

    @app.post('/account/close/continue')
    async def advance(request: Request):
        context,fields=await submitted(request,{'action_id'})
        try:
            return render(context,await run_in_threadpool(flow.advance,context,fields['action_id']))
        except AccountFault as error:
            return await run_in_threadpool(failed,context,error)
