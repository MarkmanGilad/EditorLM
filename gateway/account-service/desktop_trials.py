"""Desktop trial administration on the existing authenticated account website."""
import asyncio
import json
import logging
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault, identifier, credit_amount
from admin_routes import escaped, hidden
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from credit_values import credit_units, format_credit_units, format_aggregate_credits
from desktop_policy import public_desktop, unified_trial
from legal_documents import desktop_document_ready, public_document_ready
from site_layout import admin_shell, card


RPCS = {
    'policy': ('admin_put_editorlm_desktop_trial', {'plan_id', 'target_credits', 'enabled',
        'terms_version', 'privacy_version', 'expected_revision', 'includes_cloud'}),
    'free': ('admin_set_editorlm_desktop_free_access', {'account_id', 'enabled', 'capability_ids', 'expected_revision', 'cloud_assignment_id'}),
    'campaign': ('admin_start_editorlm_desktop_campaign', {'target_credits', 'cohort_hash', 'account_id'}),
    'control': ('admin_control_editorlm_desktop_campaign', {'campaign_id', 'resume'}),
    'cloud': ('admin_put_editorlm_cloud_availability', {'enabled', 'expected_revision'}),
}


def validated(action, payload):
    if action not in RPCS or not isinstance(payload, dict) or set(payload) != RPCS[action][1]:
        raise BrowserFault('request_not_allowed')
    for key, value in payload.items():
        if key == 'cloud_assignment_id':
            if value is not None: identifier(value)
        elif key in {'plan_id', 'account_id', 'campaign_id'}:
            if value is not None or key != 'account_id' or action != 'campaign': identifier(value)
        elif key in {'enabled', 'resume', 'includes_cloud'}:
            if type(value) is not bool: raise BrowserFault('request_not_allowed')
        elif key == 'expected_revision':
            if type(value) is not int or not 0 <= value < 2147483647: raise BrowserFault('request_not_allowed')
        elif key == 'target_credits':
            if not isinstance(value, str) or not 0 < credit_amount(value) <= 1_000_000_000_000:
                raise BrowserFault('request_not_allowed')
        elif key == 'capability_ids':
            if not isinstance(value, list) or len(value) > 100 or any(not isinstance(v, str) for v in value):
                raise BrowserFault('request_not_allowed')
        elif not isinstance(value, str) or not 1 <= len(value) <= 120:
            raise BrowserFault('request_not_allowed')
    return payload


async def campaign_worker(store):
    failed = False
    while True:
        try:
            count = await run_in_threadpool(store.run_desktop_trial_campaigns)
            failed = False
        except Exception:
            if not failed: logging.getLogger(__name__).warning('desktop_trial_campaign_worker_unavailable')
            failed, count = True, 0
        await asyncio.sleep(1 if count else 15)


def register_desktop_trial_admin(app, sessions, gateway, origin, page, *, legal=None):
    if getattr(gateway, 'ledger_unit', None) != 'microcredits' or not public_desktop():
        return

    def t(context, en, he): return he if context.locale == 'he' else en
    legal_ready = public_document_ready if unified_trial() else desktop_document_ready

    def context_for(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ''))
        return context, gateway.admin_context(context.access_token)

    def form(context, action, title, payload, fields=''):
        return '<form method="post" action="/admin/desktop-trials/preview">' + hidden('csrf', context.csrf) + \
            hidden('action', action) + hidden('payload', json.dumps(payload, separators=(',', ':'))) + \
            hidden('action_id', str(uuid4())) + fields + '<label>' + t(context, 'Reason', 'סיבה') + \
            '<input name="reason" required maxlength="300"></label><button>' + escaped(title) + '</button></form>'

    @app.get('/admin/trials')
    @app.get('/admin/desktop-trials')
    def desktop_trials(request: Request):
        context, needs_mfa = context_for(request)
        if needs_mfa: return RedirectResponse('/admin/mfa', 303)
        params = request.query_params
        if set(params) - {'account'} or len(params.getlist('account')) > 1:
            raise BrowserFault('request_not_allowed')
        account = identifier(params['account']) if 'account' in params else None
        value = gateway._rpc('admin_get_editorlm_desktop_trials', context.access_token, {'p_account_id': account})
        policy = value['policy']
        catalog = gateway.admin_plans(context.access_token)
        public_tracks = {t['id'] for t in catalog['tracks'] if t['active'] and t['is_public']}
        plans = [p for p in catalog['plans'] if p['kind'] == 'trial' and p.get('deployment') == ('cloud' if unified_trial() else 'customer')
                 and (p['active'] and p['is_public'] and p['track_id'] in public_tracks or policy and p['id'] == policy['plan_id'])]
        body = '<p><a href="/admin/plans">' + t(context, 'Manage trial plans and per-account extensions', 'ניהול תוכניות והארכות אישיות') + '</a></p>'
        if unified_trial():
            cloud = gateway._rpc('admin_get_editorlm_cloud_availability', context.access_token, {})['history'][0]
            title = t(context, 'Disable cloud work' if cloud['enabled'] else 'Enable cloud work',
                      'כיבוי העבודה בענן' if cloud['enabled'] else 'הפעלת העבודה בענן')
            body += card('<p>' + t(context, 'Cloud work is enabled.' if cloud['enabled'] else 'Cloud work is disabled.',
                'העבודה בענן פעילה.' if cloud['enabled'] else 'העבודה בענן כבויה.') + '</p>' + form(context, 'cloud', title,
                {'enabled': not cloud['enabled'], 'expected_revision': cloud['revision']}),
                title=t(context, 'Cloud availability', 'זמינות הענן'), intro=t(context,
                'Local work and registration continue. Active cloud work saves and stops through the existing lifecycle. Retained storage may still incur cost.',
                'העבודה המקומית וההרשמה ממשיכות. עבודה פעילה בענן תישמר ותיעצר דרך המנגנון הקיים. אחסון שנשמר עשוי להמשיך ליצור עלות.'))
        if plans:
            default = next((p for p in plans if policy and p['id'] == policy['plan_id']), plans[0])
            amount = format_credit_units(policy['target_units']).replace(',', '') if policy else format_credit_units(credit_units(default['credit_units'])).replace(',', '')
            options = ''.join('<option value="' + p['id'] + '"' + (' selected' if p['id'] == default['id'] else '') + '>' + escaped(p['name']) + '</option>' for p in plans)
            fields = '<label>' + t(context, 'Trial plan', 'תוכנית ניסיון') + '<select name="plan_id">' + options + '</select></label>'
            fields += '<label>' + t(context, 'Target balance (credits)', 'יעד יתרה (קרדיטים)') + '<input name="target_credits" required inputmode="decimal" value="' + amount + '"></label>'
            fields += '<label>' + t(context, 'New registrations', 'הרשמות חדשות') + '<select name="enabled"><option value="false">' + t(context, 'Closed', 'סגור') + '</option><option value="true"' + (' selected' if policy and policy['enabled'] else '') + '>' + t(context, 'Open', 'פתוח') + '</option></select></label>'
            versions = {kind + '_version': ((legal or {})[kind]['version'] if legal_ready((legal or {}).get(kind), kind)
                        else (policy or {}).get(kind + '_version', '')) for kind in ('terms', 'privacy')}
            payload = dict(plan_id=default['id'], target_credits=amount, enabled=False,
                expected_revision=policy['revision'] if policy else 0, includes_cloud=unified_trial(), **versions)
            body += card(form(context, 'policy', t(context, 'Review trial settings', 'הצגת הגדרות הניסיון'), payload, fields),
                         title=t(context, 'Public trial registration', 'הרשמה לניסיון ציבורי'))
            campaign_fields = '<label>' + t(context, 'Complete balance to (credits)', 'השלמת יתרה עד (קרדיטים)') + '<input name="target_credits" required inputmode="decimal" value="' + amount + '"></label>'
            body += card(form(context, 'campaign', t(context, 'Extend all trials and complete balance', 'הארכת ניסיון לכולם והשלמת מכסה'),
                {'target_credits': amount, 'cohort_hash': 'preview', 'account_id': None}, campaign_fields),
                title=t(context, 'One month from confirmation', 'חודש ממועד האישור'),
                intro=t(context, 'Only the shortfall is granted. Existing longer periods and higher balances are preserved.', 'מוענק רק החסר. תקופה ארוכה ויתרה גבוהה נשמרות.'))
        if account:
            if plans:
                body += card(form(context, 'campaign', t(context, 'Extend this trial and complete balance', 'הארכת הניסיון והשלמת המכסה לחשבון זה'),
                    {'target_credits': amount, 'cohort_hash': 'preview', 'account_id': account}, campaign_fields))
            grant = value['free_access']
            payload = dict(account_id=account, enabled=not bool(grant and grant['enabled']),
                capability_ids=grant['capability_ids'] if grant else [], expected_revision=grant['revision'] if grant else 0,
                cloud_assignment_id=grant.get('cloud_assignment_id') if grant else None)
            fields = '<fieldset><legend>' + t(context, 'Professional packages', 'חבילות מקצועיות') + '</legend>' + hidden('capabilities', '')
            for capability in sorted(set(catalog['capability_ids']) | set(payload['capability_ids'])):
                checked = ' checked' if capability in payload['capability_ids'] else ''
                fields += '<label><input type="checkbox" name="capabilities" value="' + escaped(capability) + '"' + checked + '>' + escaped(capability) + '</label>'
            fields += '</fieldset>'
            if unified_trial() and value.get('cloud_assignment'):
                assigned = value['cloud_assignment']
                fields += '<label>' + t(context, 'Free cloud computing', 'מחשוב ענן חינם') + '<select name="cloud_assignment_id"><option value="">' + t(context, 'Not granted', 'לא מוענק') + '</option><option value="' + escaped(assigned['id']) + '"' + (' selected' if payload['cloud_assignment_id'] == assigned['id'] else '') + '>' + escaped(assigned['name']) + '</option></select></label>'
            body += card('<p><bdi>' + escaped(account) + '</bdi></p>' + form(context, 'free',
                t(context, 'Disable free unlimited access' if grant and grant['enabled'] else 'Grant free unlimited access',
                  'ביטול זכאות חינמית בלתי מוגבלת' if grant and grant['enabled'] else 'הענקת זכאות חינמית בלתי מוגבלת'), payload, fields),
                intro=t(context, 'This changes no administrator role. Server usage still incurs supplier costs.', 'אין שינוי בהרשאת מנהל. השימוש בשירותים ממשיך ליצור עלות ספק.'))
        else:
            body += '<form method="get"><label>' + t(context, 'Account ID for free unlimited access', 'מזהה חשבון לזכאות חינמית בלתי מוגבלת') + '<input name="account" required></label><button>' + t(context, 'Open account', 'פתיחת חשבון') + '</button></form>'
        for campaign in value['campaigns']:
            content = '<p><bdi>' + escaped(campaign['id']) + '</bdi> · ' + escaped(campaign['target_end']) + '</p><p>' + \
                ' · '.join(t(context, *{'pending': ('Waiting', 'ממתינים'), 'completed': ('Completed', 'הושלמו'),
                    'skipped': ('Skipped after eligibility change', 'דולגו לאחר שינוי זכאות'), 'failed': ('Failed', 'נכשלו')}[state])
                    + ': ' + str(count) for state, count in (campaign['counts'] or {}).items()) + '</p>'
            for resume, en, he in [(True, 'Resume pending work and failed accounts', 'המשך טיפול וביצוע חוזר של כשלים'), (False, 'Stop pending work', 'עצירת טיפול שטרם בוצע')]:
                content += form(context, 'control', t(context, en, he), {'campaign_id': campaign['id'], 'resume': resume})
            body += card(content, title=t(context, 'Trial extension progress', 'מצב הארכת הניסיון'))
        return page(t(context, 'Trials and free access', 'ניסיון וגישה חינמית'), '', locale=context.locale, form=body,
                    wide=True, nav=admin_shell(context, '/admin/desktop-trials'))

    @app.post('/admin/desktop-trials/preview')
    async def preview(request: Request):
        fields = await form_fields(request, origin, {'csrf', 'action', 'payload', 'action_id', 'reason'},
            repeated='capabilities', optional={'target_credits', 'plan_id', 'enabled', 'capabilities', 'cloud_assignment_id'})
        context, needs_mfa = await run_in_threadpool(context_for, request)
        if needs_mfa: return RedirectResponse('/admin/mfa', 303)
        if not sessions.csrf_matches(context, fields['csrf']): raise BrowserFault('request_not_allowed')
        try:
            payload = json.loads(fields['payload'])
            for key in ('target_credits', 'plan_id'):
                if key in fields: payload[key] = fields[key]
            if 'enabled' in fields:
                if fields['enabled'] not in ('true', 'false'): raise ValueError()
                payload['enabled'] = fields['enabled'] == 'true'
            if 'capabilities' in fields: payload['capability_ids'] = [c.strip() for c in fields['capabilities'].split(',') if c.strip()]
            if 'cloud_assignment_id' in fields: payload['cloud_assignment_id'] = fields['cloud_assignment_id'] or None
            payload = validated(fields['action'], payload)
        except (ValueError, TypeError, KeyError): raise BrowserFault('request_not_allowed') from None
        if fields['action'] == 'campaign':
            cohort = await run_in_threadpool(gateway._rpc, 'admin_preview_editorlm_desktop_campaign', context.access_token,
                {'p_target_credits': payload['target_credits'], 'p_account_id': payload['account_id']})
            payload['cohort_hash'] = cohort['cohort_hash']
            details = '<p>' + t(context, 'Accounts included: ', 'מספר חשבונות: ') + str(cohort['count']) + '</p>'
            details += '<p>' + t(context, 'Estimated credits to grant: ', 'השלמת קרדיטים משוערת: ') + format_aggregate_credits(int(cohort['estimated_add_credit_units'])) + '</p>'
            details += '<p>' + t(context, 'Extend until one month from confirmation; retain any longer existing period.', 'הארכה עד חודש ממועד האישור; תקופה קיימת ארוכה יותר נשמרת.') + '</p>'
        else:
            details = ''
        labels = {'plan_id': ('Trial plan', 'תוכנית ניסיון'), 'account_id': ('Account', 'חשבון'),
                  'target_credits': ('Target balance (credits)', 'יעד יתרה (קרדיטים)'),
                  'enabled': ('Access enabled', 'זכאות פעילה'), 'resume': ('Resume unfinished work', 'המשך טיפול שטרם הושלם'),
                  'includes_cloud': ('Includes cloud and desktop', 'כולל ענן ומחשב'), 'cloud_assignment_id': ('Free cloud plan', 'מסלול ענן חינם'),
                  'capability_ids': ('Professional packages', 'חבילות מקצועיות')}
        details += '<dl>'
        for key, label in labels.items():
            if key not in payload or payload[key] is None: continue
            value = payload[key]
            if type(value) is bool: value = t(context, 'Yes', 'כן') if value else t(context, 'No', 'לא')
            elif isinstance(value, list): value = ', '.join(value) or t(context, 'None', 'ללא')
            details += '<dt>' + t(context, *label) + '</dt><dd><bdi>' + escaped(value) + '</bdi></dd>'
        details += '</dl>'
        if fields['action'] == 'free':
            details += '<p>' + t(context, 'No administrator authority is granted. Unlimited server use can incur uncapped supplier cost.', 'לא מוענקת הרשאת מנהל. שימוש בלתי מוגבל בשירותים עלול ליצור עלות ספק ללא תקרת הניסיון.') + '</p>'
        if fields['action'] == 'cloud':
            details += '<p>' + t(context, 'This controls cloud entry, provisioning, wake and the warm pool. Local access, accounts and retained files remain. Existing work stops safely; storage cost can continue.',
                'השינוי חל על כניסה לענן, הקמה, התעוררות ומאגר מכונות. הגישה המקומית, החשבונות והקבצים שנשמרו נשארים. עבודה קיימת תיעצר בבטחה; עלות אחסון עשויה להימשך.') + '</p>'
        confirm = '<form method="post" action="/admin/desktop-trials/apply">' + ''.join(hidden(k, v) for k, v in {
            'csrf': context.csrf, 'action': fields['action'], 'action_id': identifier(fields['action_id']),
            'payload': json.dumps(payload), 'reason': fields['reason'], 'confirmed': 'yes'}.items())
        confirm += '<button>' + t(context, 'Confirm change', 'אישור השינוי') + '</button></form>'
        return page(t(context, 'Review desktop trial change', 'בדיקת השינוי בניסיון'), fields['reason'], locale=context.locale,
                    form=details + confirm, nav=admin_shell(context, '/admin/desktop-trials'))

    @app.post('/admin/desktop-trials/apply')
    async def apply(request: Request):
        fields = await form_fields(request, origin, {'csrf', 'action', 'payload', 'action_id', 'reason', 'confirmed'})
        context, needs_mfa = await run_in_threadpool(context_for, request)
        if needs_mfa: return RedirectResponse('/admin/mfa', 303)
        if not sessions.csrf_matches(context, fields['csrf']) or fields['confirmed'] != 'yes': raise BrowserFault('request_not_allowed')
        try: payload = validated(fields['action'], json.loads(fields['payload']))
        except (ValueError, TypeError, KeyError): raise BrowserFault('request_not_allowed') from None
        if not 1 <= len(fields['reason'].strip()) <= 300: raise BrowserFault('request_not_allowed')
        if fields['action'] == 'policy' and payload['enabled']:
            if payload['includes_cloud'] != unified_trial() or any(not legal_ready((legal or {}).get(kind), kind)
                   or payload[kind + '_version'] != legal[kind]['version'] for kind in ('terms', 'privacy')):
                return page(t(context, 'Trial terms are required', 'נדרשים תנאי ניסיון'),
                    t(context, 'Publish and configure the approved trial terms and privacy documents before opening registration.',
                      'לפני פתיחת הרשמה יש לפרסם ולהגדיר את מסמכי התנאים והפרטיות המאושרים לניסיון.'),
                    locale=context.locale, status=409, nav=admin_shell(context, '/admin/desktop-trials'))
        args = {'p_' + key: value for key, value in payload.items()}
        args.update(p_action_id=identifier(fields['action_id']), p_reason=fields['reason'].strip())
        try:
            await run_in_threadpool(gateway._rpc, RPCS[fields['action']][0], context.access_token, args)
        except AccountFault as error:
            if error.code in {'desktop_cohort_changed', 'plan_revision_conflict'}:
                return page(t(context, 'Review the change again', 'יש לבדוק את השינוי מחדש'),
                    t(context, 'The accounts or settings changed after preview. Refresh before confirming.', 'החשבונות או ההגדרות השתנו לאחר התצוגה המקדימה. יש לרענן לפני אישור.'),
                    locale=context.locale, status=409, form='<a href="/admin/desktop-trials">' + t(context, 'Return to desktop trials', 'חזרה לניסיון השולחני') + '</a>')
            if error.code in {'admin_required', 'admin_mfa_required', 'browser_sign_in_required'}:
                raise
            retry = '<form method="post" action="/admin/desktop-trials/apply">' + ''.join(hidden(k, v) for k, v in fields.items())
            retry += '<button>' + t(context, 'Retry this same approval', 'ניסיון חוזר של אותו אישור') + '</button></form>'
            return page(t(context, 'Result not confirmed', 'התוצאה טרם אומתה'),
                t(context, 'The request may have completed. Retry this same approval to recover its result without granting twice.', 'ייתכן שהבקשה הושלמה. ניסיון חוזר של אותו אישור משחזר את התוצאה בלי להעניק פעמיים.'),
                locale=context.locale, form=retry, status=503, nav=admin_shell(context, '/admin/desktop-trials'))
        return RedirectResponse('/admin/desktop-trials' + ('?account=' + payload['account_id'] if payload.get('account_id') else ''), 303)
