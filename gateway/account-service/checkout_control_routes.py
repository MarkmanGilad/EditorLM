"""MFA-protected purchase policy, staged readiness and checkout admission."""
import json
from uuid import uuid4
from urllib.parse import quote

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault, identifier
from admin_routes import escaped, hidden
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from paddle_api import PaddleFault
from sales_admin_routes import form_integer
from site_layout import admin_shell, text


PATH = '/admin/checkout'
PROBLEMS = {
    'purchase_deployment_unconfigured': ('Payment deployment is not bound.', 'יעד התשלומים טרם קושר.'),
    'purchase_policy_unavailable': ('Purchase policy is not configured.', 'מדיניות הרכישה טרם הוגדרה.'),
    'checkout_catalog_empty': ('No published offers.', 'אין הצעות שפורסמו.'),
    'checkout_base_price_missing': ('Publish a subscription price before opening checkout.', 'יש לפרסם מחיר תוכנית מנוי לפני פתיחת הקופה.'),
    'checkout_topup_price_missing': ('Publish a topup pack before opening checkout.', 'יש לפרסם חבילת טעינה לפני פתיחת הקופה.'),
    'checkout_catalog_invalid': ('A published offer or its legal versions needs review.', 'נדרשת בדיקה של הצעה שפורסמה או של גרסאות המסמכים שלה.'),
    'checkout_embedding_rate_missing': ('Embedding credit rate is not configured.', 'תעריף ההטמעה בקרדיטים אינו מוגדר.'),
    'checkout_documents_unavailable': ('Approved payment documents do not match the purchase policy.', 'מסמכי התשלום המאושרים אינם מוגדרים או אינם תואמים למדיניות הרכישה.'),
    'checkout_provider_unconfigured': ('Payment connection is not configured for this target.', 'חיבור התשלום אינו מוגדר ליעד זה.'),
    'checkout_webhook_unconfigured': ('Payment event reception is not configured for this target.', 'קבלת אירועי התשלום אינה מוגדרת ליעד זה.'),
    'checkout_catalog_connection_unconfigured': ('Paddle catalog verification is not configured for this target.', 'אימות קטלוג Paddle אינו מוגדר ליעד זה.'),
}
BASE = {'csrf', 'action', 'action_id', 'reason'}
SHAPES = {'open': BASE | {'revision', 'enabled', 'catalog_sha256', 'approval_reference'},
          'close': BASE | {'revision', 'enabled'}, 'policy': BASE | {'revision', 'quote_seconds', 'legal'}}


def register_checkout_control_routes(app, sessions, service, origin, page):
    if service is None:
        return

    def display(context, body, status=200):
        title = text(context, 'Checkout readiness', 'מוכנות הקופה')
        return page(title, '', form=body, locale=context.locale, status=status, wide=True, nav=admin_shell(context, None))

    def identity(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ''))
        return context, service.gateway.admin_context(context.access_token)

    def problem(context, error, request=None):
        if isinstance(error, AccountFault) and error.code in {'admin_required', 'browser_sign_in_required'}:
            raise error
        if isinstance(error, AccountFault) and error.code == 'admin_mfa_required':
            return RedirectResponse('/admin/mfa', 303)
        message = text(context, 'The check or change could not be confirmed. Reload the recorded state before continuing.',
                        'לא ניתן לאשר את הבדיקה או את השינוי. יש לטעון את המצב הרשום לפני המשך.')
        if isinstance(error, AccountFault) and error.code in {'checkout_control_changed', 'checkout_control_expired'}:
            message = text(context, 'The review expired or its configuration changed. Start a new review.',
                           'תוקף הבדיקה פג או שההגדרות השתנו. יש להתחיל בדיקה חדשה.')
            request = None
        target = PATH + ('?request=' + request if request else '')
        return display(context, '<p>' + message + '</p><a href="' + target + '">' + text(context, 'Review recorded state', 'בדיקת המצב הרשום') + '</a>', 409)

    def initial_form(context, action, values, controls, button):
        common = {'csrf': context.csrf, 'action': action, 'action_id': str(uuid4()), **values}
        return '<form method="post" action="' + PATH + '/preview">' + ''.join(hidden(k, v) for k, v in common.items()) + controls + '<label>' + text(context, 'Reason', 'סיבה') + '<input name="reason" required maxlength="300"></label><button>' + button + '</button></form>'

    def document_links(context, legal):
        body = ''
        for kind, en, he in [('terms', 'Terms', 'תנאים'), ('privacy', 'Privacy', 'פרטיות')]:
            if isinstance(legal.get(kind), dict) and isinstance(legal[kind].get('version'), str):
                version = legal[kind]['version']
                body += '<p>' + text(context, en, he) + ': <a href="/legal/' + quote(version, safe='') + '">' + escaped(version) + '</a></p>'
        return body

    def operation_form(context, request, action, button):
        values = {'csrf': context.csrf, 'request': request, 'action': action, 'confirmed': 'yes'}
        return '<form method="post" action="' + PATH + '/operation">' + ''.join(hidden(k, v) for k, v in values.items()) + '<button>' + button + '</button></form>'

    @app.get(PATH)
    async def view(request: Request):
        context, mfa = await run_in_threadpool(identity, request)
        if mfa:
            return RedirectResponse('/admin/mfa', 303)
        query = request.query_params
        if set(query) - {'request'} or any(len(query.getlist(k)) != 1 for k in query):
            raise BrowserFault('request_not_allowed')
        try:
            current = await run_in_threadpool(service.status, context)
            body = '<p role="status">' + text(context, 'Checkout is open' if current['enabled'] else 'Checkout is closed',
                'הקופה פתוחה' if current['enabled'] else 'הקופה סגורה') + '</p>'
            if current['target']:
                body += '<p>' + text(context, 'Environment: ', 'סביבה: ') + escaped(current['target']['environment']) + '</p>'
            body += '<p>' + text(context, 'Closing checkout stops new purchases. Existing payment settlement continues.',
                                 'סגירת הקופה עוצרת רכישות חדשות. הסדרת תשלומים קיימים נמשכת.') + '</p>'
            body += initial_form(context, 'close', {'revision': current['revision'], 'enabled': str(current['enabled']).lower()}, '',
                                 text(context, 'Review closing checkout', 'בדיקת סגירת הקופה'))
            if 'request' in query:
                op = await run_in_threadpool(service.view, context, identifier(query['request']))
                body += '<p>' + escaped(op['approval_reference']) + '</p><p>' + escaped(op['reason']) + '</p>'
                if op['state'] == 'applied':
                    body += '<p>' + text(context, 'This opening was recorded. The current checkout state is shown above.',
                        'פתיחה זו נרשמה. מצב הקופה הנוכחי מוצג למעלה.') + '</p>'
                else:
                    body += '<p>' + text(context, 'Freshly verified prices: ', 'מחירים שאומתו לאחרונה: ') + str(op['verified_count']) + ' / ' + str(op['offer_count']) + '</p>'
                    body += '<p>' + text(context, 'Price evidence expires after five minutes. Each check reads up to two prices without creating a product or payment.',
                        'אימות המחירים תקף לחמש דקות. כל בדיקה קוראת עד שני מחירים, בלי ליצור מוצר או תשלום.') + '</p>'
                    if op['next'] is not None:
                        body += operation_form(context, op['id'], 'verify', text(context, 'Verify next prices', 'אימות המחירים הבאים'))
                    else:
                        body += '<p>' + text(context, 'Confirm that the referenced release record includes completed operational acceptance and, for Live, Paddle approval and accounting approval.',
                            'יש לאשר שתיק ההפעלה שצוין כולל קבלה תפעולית שהושלמה, וב־Live גם אישור Paddle ואישור חשבונאי.') + '</p>'
                        body += operation_form(context, op['id'], 'enable', text(context, 'Confirm approvals and open checkout', 'אישור ופתיחת הקופה'))
                body += '<p><a href="' + PATH + '">' + text(context, 'Return to readiness', 'חזרה למוכנות הקופה') + '</a></p>'
                return display(context, body)
            for code in current['problems'] + current['runtime_problems']:
                body += '<p>' + text(context, *PROBLEMS[code]) + '</p>'
            if not current['worker_healthy']:
                body += '<p>' + text(context, 'Payment worker, monitor or reconciliation evidence is missing or stale.',
                    'המידע מעובד התשלומים, המנטר או תהליך ההתאמה חסר או אינו עדכני.') + '</p>'
            if not current['problems'] and not current['runtime_problems'] and current['worker_healthy']:
                controls = '<label>' + text(context, 'Operational acceptance and approval record reference', 'מזהה תיק הקבלה התפעולית ואישורי ההפעלה') + '<input name="approval_reference" required maxlength="300"></label>'
                body += initial_form(context, 'open', {'revision': current['revision'], 'enabled': str(current['enabled']).lower(),
                    'catalog_sha256': current['catalog_sha256']}, controls, text(context, 'Review readiness check', 'בדיקת בקשת המוכנות'))
            try:
                legal = await run_in_threadpool(service.policy_documents, context)
            except AccountFault as error:
                if error.code != 'checkout_not_ready':
                    raise
            else:
                policy = current['policy']
                body += '<h2>' + text(context, 'Purchase policy', 'מדיניות רכישה') + '</h2>'
                body += document_links(context, legal)
                controls = '<label>' + text(context, 'Price acceptance window (seconds)', 'תוקף אישור מחיר (בשניות)') + '<input name="quote_seconds" type="number" min="1" max="86400" required value="' + str(policy['quote_seconds'] if policy else '') + '"></label>'
                body += initial_form(context, 'policy', {'revision': policy['revision'] if policy else 0, 'legal': json.dumps(legal, separators=(',', ':'))},
                    controls, text(context, 'Review purchase policy', 'בדיקת מדיניות הרכישה'))
            body += '<p><a href="/admin/sales-prices">' + text(context, 'Sales prices', 'מחירי מכירה') + '</a></p>'
            return display(context, body)
        except (AccountFault, PaddleFault) as error:
            return problem(context, error)

    async def reviewed_form(request, applying=False):
        extras = set().union(*SHAPES.values()) - BASE
        fields = await form_fields(request, origin, BASE | ({'confirmed'} if applying else set()), optional=extras)
        action = fields['action']
        if action not in SHAPES or set(fields) != SHAPES[action] | ({'confirmed'} if applying else set()):
            raise BrowserFault('request_not_allowed')
        if applying and fields['confirmed'] != 'yes':
            raise BrowserFault('request_not_allowed')
        context, mfa = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields['csrf']):
            raise BrowserFault('request_not_allowed')
        return fields, context, mfa

    def confirmation(context, fields, status=200):
        action = fields['action']
        labels = {'open': ('Prepare price verification; checkout remains unchanged until a separate confirmation.', 'הכנת אימות מחירים; מצב הקופה ישתנה רק באישור נפרד.'),
            'close': ('Close checkout for new purchases.', 'סגירת הקופה לרכישות חדשות.'),
            'policy': ('Save the displayed approved document versions and price acceptance window.', 'שמירת גרסאות המסמכים המאושרות ותוקף אישור המחיר שהוצגו.')}
        body = '<p>' + text(context, *labels[action]) + '</p>'
        body += '<p dir="ltr">' + escaped(service.deployment.web_origin) + '</p>'
        for key in ('approval_reference', 'reason'):
            if key in fields:
                body += '<p dir="auto">' + escaped(fields[key]) + '</p>'
        if 'quote_seconds' in fields:
            body += '<p>' + text(context, 'Price acceptance window (seconds): ', 'תוקף אישור מחיר (בשניות): ') + escaped(fields['quote_seconds']) + '</p>'
        if 'legal' in fields:
            legal = json.loads(fields['legal'])
            if isinstance(legal, dict):
                body += document_links(context, legal)
        body += '<form method="post" action="' + PATH + '/apply">' + ''.join(hidden(k, v) for k, v in fields.items() if k != 'confirmed')
        body += hidden('confirmed', 'yes') + '<button>' + text(context, 'Retry the same change' if status != 200 else 'Confirm reviewed change',
            'ניסיון חוזר לאותו שינוי' if status != 200 else 'אישור השינוי שנבדק') + '</button></form>'
        return display(context, body, status)

    @app.post(PATH + '/preview')
    async def preview(request: Request):
        fields, context, mfa = await reviewed_form(request)
        if mfa:
            return RedirectResponse('/admin/mfa', 303)
        try:
            identifier(fields['action_id']); form_integer(fields['revision'])
            if not 1 <= len(fields['reason'].strip()) <= 300:
                raise AccountFault('checkout_control_invalid')
            if fields['action'] == 'policy':
                legal = await run_in_threadpool(service.policy_documents, context)
                if json.loads(fields['legal']) != legal or not 1 <= form_integer(fields['quote_seconds']) <= 86400:
                    raise AccountFault('purchase_policy_invalid')
            else:
                current = await run_in_threadpool(service.status, context)
                if fields['enabled'] not in {'true', 'false'} or current['revision'] != int(fields['revision']) or current['enabled'] != (fields['enabled'] == 'true'):
                    raise AccountFault('checkout_control_changed')
                if fields['action'] == 'open' and (current['catalog_sha256'] != fields['catalog_sha256']
                        or current['problems'] or current['runtime_problems'] or not current['worker_healthy']
                        or not 1 <= len(fields['approval_reference'].strip()) <= 300):
                    raise AccountFault('checkout_not_ready')
        except (ValueError, AccountFault) as error:
            return problem(context, error)
        return confirmation(context, fields)

    @app.post(PATH + '/apply')
    async def apply(request: Request):
        fields, context, mfa = await reviewed_form(request, True)
        if mfa:
            return RedirectResponse('/admin/mfa', 303)
        try:
            revision = form_integer(fields['revision'])
            if fields['action'] == 'policy':
                await run_in_threadpool(service.set_policy, context, revision, form_integer(fields['quote_seconds']),
                                       json.loads(fields['legal']), fields['action_id'], fields['reason'])
            else:
                if fields['enabled'] not in {'true', 'false'}:
                    raise AccountFault('checkout_control_invalid')
                if fields['action'] == 'close':
                    await run_in_threadpool(service.close, context, revision, fields['enabled'] == 'true', fields['action_id'], fields['reason'])
                else:
                    item = await run_in_threadpool(service.prepare, context, revision, fields['enabled'] == 'true', fields['catalog_sha256'],
                        fields['approval_reference'], fields['action_id'], fields['reason'])
                    return RedirectResponse(PATH + '?request=' + item['id'], 303)
        except (ValueError, AccountFault) as error:
            if isinstance(error, AccountFault) and error.code in {'account_service_unavailable', 'account_response_invalid'}:
                return confirmation(context, fields, 503)
            return problem(context, error)
        return RedirectResponse(PATH, 303)

    @app.post(PATH + '/operation')
    async def operation(request: Request):
        fields = await form_fields(request, origin, {'csrf', 'request', 'action', 'confirmed'})
        context, mfa = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields['csrf']) or fields['confirmed'] != 'yes' or fields['action'] not in {'verify', 'enable'}:
            raise BrowserFault('request_not_allowed')
        if mfa:
            return RedirectResponse('/admin/mfa', 303)
        request_id = identifier(fields['request'])
        try:
            method = service.verify_next if fields['action'] == 'verify' else service.enable
            await run_in_threadpool(method, context, request_id)
        except (AccountFault, PaddleFault) as error:
            return problem(context, error, request_id)
        return RedirectResponse(PATH + '?request=' + request_id, 303)
