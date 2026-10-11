"""Cloud retention settings through existing administrator MFA and CSRF checks."""
import re
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault, identifier
from admin_routes import escaped, hidden
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from cloud_retention_policy import CloudRetentionPolicy, FIELDS, definition
from site_layout import admin_shell, card, text

PATH = '/admin/cloud-retention'
LABELS = {
    'archive_after_hours': ('Archive after deallocation (hours)', 'ארכוב אחרי כיבוי מאומת (שעות)'),
    'trial_retention_days': ('Trial documents: days after trial ends', 'מסמכי ניסיון: ימים מסיום הניסיון'),
    'trial_first_notice_days': ('First notice: days before deletion', 'התראה ראשונה: ימים לפני המחיקה'),
    'trial_final_notice_days': ('Final notice: days before deletion', 'התראה אחרונה: ימים לפני המחיקה'),
    'empty_trial_retention_days': ('Empty trial: days after trial ends', 'ניסיון ריק: ימים מסיום הניסיון'),
    'empty_trial_notice_days': ('Empty trial notice: days before deletion', 'התראת ניסיון ריק: ימים לפני המחיקה'),
}


def register_cloud_retention_admin_routes(app, sessions, gateway, origin, page):
    if getattr(gateway, 'ledger_unit', None) != 'microcredits': return
    policy = CloudRetentionPolicy(gateway)

    def identity(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ''))
        return context, gateway.admin_context(context.access_token)

    def display(context, body, *, status=200):
        return page(text(context, 'Cloud retention', 'ארכוב ושימור בענן'), '', locale=context.locale,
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
        support = '<p><a href="/admin/legal-hold">' + text(context, 'Legal retention hold', 'החזקת שימור משפטית') + '</a></p>'
        body = '<p>' + text(context,
            'Changes apply to new retention periods. Existing periods keep their recorded policy. Archiving keeps documents; trial document deletion requires its notices and eligibility checks.',
            'שינויים חלים על תקופות שימור חדשות. תקופות קיימות שומרות את המדיניות שנקבעה להן. ארכוב שומר מסמכים; מחיקת מסמכי ניסיון מחייבת התראות ובדיקות זכאות.') + '</p>'
        body += '<form method="post" action="' + PATH + '/preview">' + hidden('csrf', context.csrf)
        body += hidden('action_id', str(uuid4())) + hidden('expected_revision', current['revision'])
        for key in FIELDS:
            body += '<label>' + escaped(text(context, *LABELS[key])) + '<input required type="number" min="1" name="' + key + '" value="' + str(current['definition'][key]) + '"></label>'
        body += '<label>' + text(context, 'Reason', 'סיבה') + '<input required name="reason" maxlength="300"></label>'
        body += '<button>' + text(context, 'Review change', 'הצגת השינוי') + '</button></form>'
        body += '<h2>' + text(context, 'Recent policy versions', 'גרסאות המדיניות האחרונות') + '</h2>'
        for item in snapshot['history']:
            body += '<details><summary>' + str(item['revision']) + ' — ' + escaped(item['effective_at']) + '</summary>'
            body += values(context, item['definition']) + '<p>' + escaped(item['reason']) + '</p></details>'
        return display(context, card(support + body))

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
        if current['current']['revision'] != int(fields['expected_revision']): raise AccountFault('cloud_retention_conflict')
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
