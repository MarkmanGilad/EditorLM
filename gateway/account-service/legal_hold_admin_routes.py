"""Manual legal-request holds. Metadata only; never reads or delivers files."""
import json
from datetime import datetime
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault, identifier, timestamp
from admin_routes import escaped, hidden
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from site_layout import admin_shell, card, text

PATH = '/admin/legal-hold'


def snapshot(value, account):
    if (not isinstance(value, dict) or set(value) != {'account_id', 'hold'}
            or value['account_id'] != account):
        raise AccountFault('account_response_invalid')
    hold = value['hold']
    if hold is not None:
        if (not isinstance(hold, dict) or set(hold) != {'reason', 'actor_id', 'created_at', 'review_at', 'released_at'}
                or not isinstance(hold['reason'], str) or not 1 <= len(hold['reason'].strip()) <= 300):
            raise AccountFault('account_response_invalid')
        identifier(hold['actor_id'])
        for key in ('created_at', 'review_at'): timestamp(hold[key])
        if hold['released_at'] is not None: timestamp(hold['released_at'])
    return value


def register_legal_hold_admin_routes(app, sessions, gateway, origin, page):
    if getattr(gateway, 'ledger_unit', None) != 'microcredits': return

    def identity(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ''))
        return context, gateway.admin_context(context.access_token)

    def read(context, account):
        return snapshot(gateway._rpc('admin_get_editorlm_legal_hold', context.access_token,
                                    {'p_account_id': account}), account)

    def display(context, body, status=200):
        return page(text(context, 'Legal retention hold', 'החזקת שימור משפטית'), '', locale=context.locale,
                    form=card(body), status=status, wide=True, nav=admin_shell(context, None))

    def confirmation(context, fields, uncertain=False):
        operation = text(context, 'Release hold', 'שחרור החזקת שימור') if fields['release'] == 'yes' else text(context, 'Set or extend hold', 'קביעה או הארכת החזקת שימור')
        body = '<p>' + operation + '</p><pre>' + escaped(fields['expected']) + '</pre>'
        body += '<p>' + escaped(fields['reason']) + ' — ' + escaped(fields['review_at']) + '</p>'
        body += '<p>' + text(context,
            'Release permits scheduled deletion to resume after its other checks. Review all open legal requests first.',
            'שחרור מאפשר למחיקה המתוזמנת להמשיך לאחר יתר הבדיקות. יש לבדוק תחילה את כל הבקשות המשפטיות הפתוחות.') + '</p>'
        if uncertain:
            body += '<p>' + text(context, 'Result unknown. Retry this same operation to recover its receipt.',
                'התוצאה אינה ידועה. יש לחזור על אותה פעולה כדי לשחזר את הקבלה.') + '</p>'
        body += '<form method="post" action="' + PATH + '/commit">'
        body += ''.join(hidden(k, v) for k, v in fields.items())
        body += '<button>' + text(context, 'Confirm', 'אישור') + '</button></form>'
        return display(context, body, 503 if uncertain else 200)

    @app.get(PATH)
    async def view(request: Request):
        context, mfa = await run_in_threadpool(identity, request)
        if mfa: return RedirectResponse('/admin/mfa', 303)
        account = request.query_params.get('account_id')
        body = '<p>' + text(context,
            'Use a documented case reference only; do not enter source text, secrets or identity documents. This hold does not restore access, charge credits or export files. The review date never releases it automatically.',
            'יש להזין אסמכתה לתיק מתועד בלבד, ללא תוכן מקורות, סודות או מסמכי זיהוי. ההחזקה אינה משיבה גישה, מחייבת קרדיטים או מייצאת קבצים. מועד הבדיקה אינו משחרר אותה אוטומטית.') + '</p>'
        if not account:
            body += '<form method="get"><label>Account ID<input name="account_id" required></label><button>' + text(context, 'Find', 'איתור') + '</button></form>'
            return display(context, body)
        account = identifier(account)
        value = await run_in_threadpool(read, context, account)
        body += '<pre>' + escaped(json.dumps(value, ensure_ascii=False)) + '</pre>'
        body += '<form method="post" action="' + PATH + '/preview">'
        fields = {'csrf': context.csrf, 'action_id': str(uuid4()), 'account_id': account,
                  'expected': json.dumps(value, ensure_ascii=False)}
        body += ''.join(hidden(k, v) for k, v in fields.items())
        body += '<label>' + text(context, 'Case reference / reason', 'אסמכתה לתיק / סיבה') + '<input name="reason" maxlength="300" required></label>'
        body += '<label>' + text(context, 'Review at (UTC, ISO 8601; empty for release)', 'מועד בדיקה (UTC בפורמט ISO 8601; ריק לשחרור)') + '<input name="review_at" placeholder="2026-12-01T12:00:00Z"></label>'
        body += '<select name="release"><option value="no">' + text(context, 'Set / extend', 'קביעה / הארכה') + '</option><option value="yes">' + text(context, 'Release', 'שחרור') + '</option></select>'
        body += '<button>' + text(context, 'Review change', 'הצגת השינוי') + '</button></form>'
        return display(context, body)

    async def form(request):
        fields = await form_fields(request, origin, {'csrf', 'action_id', 'account_id', 'expected', 'reason', 'review_at', 'release'})
        context, mfa = await run_in_threadpool(identity, request)
        if not sessions.csrf_matches(context, fields['csrf']): raise BrowserFault('request_not_allowed')
        fields['account_id'] = identifier(fields['account_id']); identifier(fields['action_id'])
        if fields['release'] not in {'yes', 'no'} or not 1 <= len(fields['reason'].strip()) <= 300:
            raise BrowserFault('request_not_allowed')
        try: expected = snapshot(json.loads(fields['expected']), fields['account_id'])
        except (ValueError, AccountFault): raise BrowserFault('request_not_allowed') from None
        if fields['release'] == 'yes':
            if fields['review_at']: raise BrowserFault('request_not_allowed')
        else:
            try: timestamp(fields['review_at'])
            except AccountFault: raise BrowserFault('request_not_allowed') from None
        return context, mfa, fields, expected

    @app.post(PATH + '/preview')
    async def preview(request: Request):
        context, mfa, fields, expected = await form(request)
        if mfa: return RedirectResponse('/admin/mfa', 303)
        if await run_in_threadpool(read, context, fields['account_id']) != expected:
            raise AccountFault('legal_hold_conflict')
        return confirmation(context, fields)

    @app.post(PATH + '/commit')
    async def commit(request: Request):
        context, mfa, fields, expected = await form(request)
        if mfa: return RedirectResponse('/admin/mfa', 303)
        try:
            result = await run_in_threadpool(gateway._rpc, 'admin_put_editorlm_legal_hold', context.access_token,
                {'p_account_id': fields['account_id'], 'p_expected': expected, 'p_action_id': fields['action_id'],
                 'p_reason': fields['reason'].strip(), 'p_review_at': fields['review_at'] or None,
                 'p_release': fields['release'] == 'yes'})
            snapshot(result, fields['account_id'])
            if result['hold'] is None or ((result['hold']['released_at'] is not None) != (fields['release'] == 'yes')):
                raise AccountFault('account_response_invalid')
            if fields['release'] == 'no' and (result['hold']['reason'] != fields['reason'].strip()
                    or datetime.fromisoformat(result['hold']['review_at'].replace('Z', '+00:00'))
                    != datetime.fromisoformat(fields['review_at'].replace('Z', '+00:00'))):
                raise AccountFault('account_response_invalid')
            if fields['release'] == 'yes' and (expected['hold'] is None
                    or any(result['hold'][key] != expected['hold'][key]
                           for key in ('reason', 'actor_id', 'created_at', 'review_at'))):
                raise AccountFault('account_response_invalid')
        except AccountFault as error:
            if error.code not in {'account_service_unavailable', 'account_response_invalid'}: raise
            return confirmation(context, fields, True)
        return RedirectResponse(PATH + '?account_id=' + fields['account_id'], 303)
