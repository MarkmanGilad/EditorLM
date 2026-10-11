"""Read-only, non-financial service admission counts inside the existing admin UI."""
import re

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault, identifier, timestamp
from admin_routes import escaped
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserFault
from site_layout import admin_shell, card, text

PATH = '/admin/service-usage'
OPERATIONS = {
    'skill': ('Skill delivery', 'מסירת כישור'), 'workflow': ('Workflow delivery', 'מסירת תהליך עבודה'),
    'reference': ('Reference delivery', 'מסירת חומר עזר'), 'schedule': ('Regulations lookup', 'חיפוש בתקנות'),
    'capability_catalog': ('Package catalog', 'קטלוג חבילות'), 'capability_resolve': ('Package selection', 'בחירת גרסאות חבילה'),
    'capability_authorize': ('Package authorization', 'בדיקת גישה לחבילה'), 'capability_asset': ('Package download', 'הורדת חבילה'),
}
DECISIONS = {'allowed': ('Admitted', 'הותרה כניסה'), 'entitlement_required': ('Access denied', 'גישה נדחתה'),
             'rate_limited': ('Rate limited', 'מגבלת קצב')}


def snapshot(gateway, token, account, days):
    result = gateway._rpc('admin_get_editorlm_managed_usage', token, {'p_account_id': account, 'p_days': days})
    def count(value):
        if not isinstance(value, str) or not re.fullmatch(r'0|[1-9][0-9]{0,24}', value):
            raise AccountFault('account_response_invalid')
        return int(value)
    if (not isinstance(result, dict) or set(result) != {'contract', 'account_id', 'days', 'as_of', 'total_calls', 'rows', 'truncated'}
            or result['contract'] != 'managed-calls-v1' or result['account_id'] != account
            or type(result['days']) is not int or result['days'] != days or type(result['truncated']) is not bool
            or not isinstance(result['rows'], list) or len(result['rows']) > 200):
        raise AccountFault('account_response_invalid')
    timestamp(result['as_of']); total = count(result['total_calls']); shown = 0; seen = set()
    for row in result['rows']:
        if (not isinstance(row, dict) or set(row) != {'operation', 'client_version', 'decision', 'calls', 'last_call_at'}
                or not isinstance(row['operation'], str) or row['operation'] not in OPERATIONS
                or not isinstance(row['decision'], str) or row['decision'] not in DECISIONS
                or not isinstance(row['client_version'], str) or len(row['client_version']) > 64
                or not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?', row['client_version'])):
            raise AccountFault('account_response_invalid')
        identity = row['operation'], row['client_version'], row['decision']
        n = count(row['calls'])
        if identity in seen or n == 0: raise AccountFault('account_response_invalid')
        seen.add(identity); shown += n; timestamp(row['last_call_at'])
    if shown > total or (not result['truncated'] and shown != total): raise AccountFault('account_response_invalid')
    return result


def register_managed_usage_admin_routes(app, sessions, gateway, page):
    if getattr(gateway, 'ledger_unit', None) != 'microcredits': return

    def identity(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ''))
        return context, gateway.admin_context(context.access_token)

    @app.get(PATH)
    async def view(request: Request):
        context, mfa = await run_in_threadpool(identity, request)
        if mfa: return RedirectResponse('/admin/mfa', 303)
        params = request.query_params
        if set(params) - {'account', 'days'} or any(len(params.getlist(k)) != 1 for k in params):
            raise BrowserFault('request_not_allowed')
        try:
            account = identifier(params['account']) if params.get('account') else None
        except AccountFault:
            raise BrowserFault('request_not_allowed') from None
        days = params.get('days', '30')
        if not re.fullmatch(r'[1-9][0-9]?', days) or int(days) > 90: raise BrowserFault('request_not_allowed')
        result = await run_in_threadpool(snapshot, gateway, context.access_token, account, int(days))
        body = '<p>' + text(context,
            'Authenticated requests at the service authorization gate. Included at no per-call charge. Admission does not prove successful delivery; retries count as separate calls. No request content is retained. Times are UTC.',
            'בקשות מזוהות בשער ההרשאה של השירות. כלולות ללא חיוב לפי קריאה. אישור כניסה אינו מעיד על מסירה מוצלחת; בקשות חוזרות נספרות בנפרד. תוכן הבקשה אינו נשמר. הזמנים לפי UTC.') + '</p>'
        body += '<form method="get"><label>' + text(context, 'Account ID (empty for all)', 'מזהה חשבון (ריק לכל החשבונות)')
        body += '<input name="account" value="' + escaped(account or '') + '"></label><label>' + text(context, 'Days', 'ימים')
        body += '<input name="days" type="number" min="1" max="90" value="' + days + '"></label><button>' + text(context, 'Show', 'הצגה') + '</button></form>'
        body += '<p>' + text(context, 'Calls: ', 'קריאות: ') + f'{int(result["total_calls"]):,}' + '</p><table><thead><tr>'
        for en, he in [('Operation', 'פעולה'), ('Client version', 'גרסת לקוח'), ('Admission', 'הרשאה'), ('Calls', 'קריאות'), ('Last call', 'קריאה אחרונה')]:
            body += '<th>' + text(context, en, he) + '</th>'
        body += '</tr></thead><tbody>'
        for row in result['rows']:
            values = [text(context, *OPERATIONS[row['operation']]), row['client_version'], text(context, *DECISIONS[row['decision']]),
                      f'{int(row["calls"]):,}', row['last_call_at']]
            body += '<tr>' + ''.join('<td>' + escaped(v) + '</td>' for v in values) + '</tr>'
        body += '</tbody></table>'
        if result['truncated']: body += '<p>' + text(context, 'Showing the 200 largest groups. Narrow the account or date range.', 'מוצגות 200 הקבוצות הגדולות ביותר. צמצם את החשבון או טווח הימים.') + '</p>'
        return page(text(context, 'Service calls', 'קריאות שירות'), '', locale=context.locale, form=card(body), wide=True,
                    nav=admin_shell(context, None))
