"""Storage warning settings through existing administrator MFA and CSRF checks."""
import re
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault, identifier
from admin_routes import escaped, hidden
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from storage_warning_policy import StorageWarningPolicy, FIELDS, definition
from site_layout import admin_shell, card, text

PATH = '/admin/storage-warnings'
LABELS = {
    'first_percent': ('First warning (% of quota)', 'התראה ראשונה (% מהמכסה)'),
    'final_percent': ('Final warning (% of quota)', 'התראה אחרונה (% מהמכסה)'),
}


def register_storage_warning_admin_routes(app, sessions, gateway, origin, page):
    if getattr(gateway, 'ledger_unit', None) != 'microcredits': return
    policy = StorageWarningPolicy(gateway)

    def identity(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ''))
        return context, gateway.admin_context(context.access_token)

    def display(context, body, *, status=200):
        return page(text(context, 'Storage warnings', 'התראות אחסון'), '', locale=context.locale,
                    form=body, status=status, wide=True, nav=admin_shell(context, None))

    def values(context, value):
        return '<dl class="kv">' + ''.join('<dt>' + escaped(text(context, *LABELS[k])) + '</dt><dd>'
            + str(value[k]) + '</dd>' for k in FIELDS) + '</dl>'

    def confirmation(context, fields, value, *, uncertain=False):
        body = values(context, value) + '<p>' + escaped(fields['reason']) + '</p>'
        if uncertain:
            body += '<p>' + text(context, 'The result is not confirmed. Retry this same change to check or complete it.',
                'התוצאה לא אושרה. ניתן לנסות את אותו שינוי שוב כדי לברר או להשלים אותו.') + '</p>'
        body += '<form method="post" action="' + PATH + '/commit">'
        body += ''.join(hidden(k, v) for k, v in fields.items())
        body += '<button>' + text(context, 'Confirm policy change', 'אישור שינוי המדיניות') + '</button></form>'
        return display(context, card(body), status=503 if uncertain else 200)

    @app.get(PATH)
    async def view(request: Request):
        context, mfa = await run_in_threadpool(identity, request)
        if mfa: return RedirectResponse('/admin/mfa', 303)
        snapshot = await run_in_threadpool(policy.get, context.access_token)
        current = snapshot['current']
        body = '<p>' + text(context,
            'Changes apply to new storage observations. Existing observations keep their recorded thresholds until refreshed. This does not change quota, prices or saved files.',
            'שינויים חלים על מדידות אחסון חדשות. מדידה קיימת שומרת את הספים שנמסרו עד לרענון. אין שינוי במכסה, במחירים או בקבצים.') + '</p>'
        body += '<form method="post" action="' + PATH + '/preview">' + hidden('csrf', context.csrf)
        body += hidden('action_id', str(uuid4())) + hidden('expected_revision', current['revision'])
        for key in FIELDS:
            body += '<label>' + escaped(text(context, *LABELS[key])) + '<input required type="number" min="1" max="99" name="' + key + '" value="' + str(current['definition'][key]) + '"></label>'
        body += '<label>' + text(context, 'Reason', 'סיבה') + '<input required name="reason" maxlength="300"></label>'
        body += '<button>' + text(context, 'Review change', 'הצגת השינוי') + '</button></form>'
        body += '<h2>' + text(context, 'Recent policy versions', 'גרסאות המדיניות האחרונות') + '</h2>'
        for item in snapshot['history']:
            body += '<details><summary>' + str(item['revision']) + ' — ' + escaped(item['effective_at']) + '</summary>'
            body += values(context, item['definition']) + '<p>' + escaped(item['reason']) + '</p></details>'
        return display(context, card(body))

    async def form(request):
        fields = await form_fields(request, origin, set(FIELDS) | {'csrf', 'action_id', 'expected_revision', 'reason'})
        context, mfa = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields['csrf']): raise BrowserFault('request_not_allowed')
        identifier(fields['action_id'])
        if any(not re.fullmatch('[1-9][0-9]{0,9}', fields[k]) for k in (*FIELDS, 'expected_revision')):
            raise BrowserFault('request_not_allowed')
        value = definition({k: int(fields[k]) for k in FIELDS})
        if not 1 <= len(fields['reason'].strip()) <= 300 or int(fields['expected_revision']) >= 2147483647:
            raise BrowserFault('request_not_allowed')
        return context, mfa, fields, value

    @app.post(PATH + '/preview')
    async def preview(request: Request):
        context, mfa, fields, value = await form(request)
        if mfa: return RedirectResponse('/admin/mfa', 303)
        current = await run_in_threadpool(policy.get, context.access_token)
        if current['current']['revision'] != int(fields['expected_revision']): raise AccountFault('storage_warning_conflict')
        return confirmation(context, fields, value)

    @app.post(PATH + '/commit')
    async def commit(request: Request):
        context, mfa, fields, value = await form(request)
        if mfa: return RedirectResponse('/admin/mfa', 303)
        try:
            await run_in_threadpool(policy.put, context.access_token, int(fields['expected_revision']), value,
                                    fields['action_id'], fields['reason'])
        except AccountFault as error:
            if error.code not in {'account_service_unavailable', 'account_response_invalid'}: raise
            return confirmation(context, fields, value, uncertain=True)
        return RedirectResponse(PATH, 303)
