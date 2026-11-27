"""Real disposable localhost SQL acceptance. No external Auth, OCR or embedding calls."""
import json
from pathlib import Path
import re
import secrets
import subprocess
import sys
from uuid import uuid4

import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'gateway/account-service'))
from trial_identity import TrialIdentity


def main():
    if len(sys.argv) != 2 or not sys.argv[1].isdigit() or not 1024 <= int(sys.argv[1]) <= 65535:
        raise ValueError('localhost_port_required')
    params = dict(host='127.0.0.1', port=sys.argv[1], user='postgres', password='', sslmode='disable', connect_timeout=15, autocommit=True)
    name = 'editorlm_billing_test_' + secrets.token_hex(8) + '_credits'
    baseline = subprocess.run(['node', '-e', "require('./scripts/prepare-accounts-baseline.cjs').prepareBaseline(process.cwd(),{ledgerUnit:'microcredits'}).then(x=>process.stdout.write(x.sql))"],
                              cwd=ROOT, capture_output=True, text=True, encoding='utf8', check=True, timeout=30).stdout
    with psycopg.connect(**params, dbname='postgres') as manager:
        manager.execute(sql.SQL('create database {}').format(sql.Identifier(name)))
        try:
            with psycopg.connect(**params, dbname=name) as db:
                db.execute("""create schema auth; create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
                create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
                create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
                create function auth.role() returns text language sql stable as $$ select auth.jwt()->>'role' $$;
                grant usage on schema auth to anon,authenticated,service_role;""")
                db.execute(baseline)
                authority_checks(db, params, name)
                admin = verify(db)
                from unified_trial_acceptance import verify as verify_unified
                verify_unified(db, admin, website_checker=website_checks)
        finally:
            manager.execute(sql.SQL('drop database {}').format(sql.Identifier(name)))


def authority_checks(db, params, database):
    from unittest.mock import patch
    from psycopg.conninfo import make_conninfo
    from flow_store import FlowStore
    from secret_records import RecordCipher
    role = 'desktop_trial_web_' + secrets.token_hex(8)
    db.execute(sql.SQL('create role {} login nosuperuser nocreatedb nocreaterole noreplication nobypassrls').format(sql.Identifier(role)))
    try:
        db.execute(sql.SQL('grant editorlm_account_web to {}').format(sql.Identifier(role)))
        dsn = make_conninfo(**({k: v for k, v in params.items() if k != 'autocommit'} | {'dbname': database, 'user': role}))
    except Exception:
        db.execute(sql.SQL('drop role {}').format(sql.Identifier(role)))
        raise
    try:
        store = FlowStore(dsn, RecordCipher('synthetic', {'synthetic': b'x' * 32}), ledger_unit='microcredits')
        with patch.dict('os.environ', {'EDITORLM_DESKTOP_PUBLIC_TRIAL': 'true'}):
            store.verify_authority()
        db.execute('revoke execute on function editorlm_web.run_desktop_trial_campaigns(integer) from editorlm_account_web')
        with patch.dict('os.environ', {'EDITORLM_DESKTOP_PUBLIC_TRIAL': 'false'}):
            store.verify_authority()
        with patch.dict('os.environ', {'EDITORLM_DESKTOP_PUBLIC_TRIAL': 'true'}):
            try: store.verify_authority()
            except RuntimeError: pass
            else: raise AssertionError('public rollout must require installed worker contract')
        db.execute('grant execute on function editorlm_web.run_desktop_trial_campaigns(integer) to editorlm_account_web')
        print('PASS restricted web role verifies public trial authority while closed deployments retain their prior required contract')
    finally:
        db.execute(sql.SQL('drop role {}').format(sql.Identifier(role)))


def verify(db):
    admin, member, family, later, low = (str(uuid4()) for _ in range(5))
    identities = TrialIdentity('synthetic', {'synthetic': b'x' * 32})
    email = lambda who: who + '@example.invalid'
    for who in (admin, member, family, later, low):
        db.execute('insert into auth.users values(%s,%s,now())', (who, email(who)))
    db.execute("update public.editorlm_accounts set status='active' where id=%s", (admin,))
    db.execute('insert into public.editorlm_admins(account_id) values(%s)', (admin,))

    def call(statement, args=(), *, who=admin, role='authenticated', aal='aal2'):
        with db.transaction():
            db.execute(sql.SQL('set local role {}').format(sql.Identifier(role)))
            db.execute("select set_config('request.jwt.claims',%s,true)", (json.dumps(dict(sub=who, role=role, aal=aal)),))
            return db.execute(statement, args).fetchone()[0]

    def deny(callback, message):
        try: callback()
        except psycopg.Error as error:
            assert message in error.diag.message_primary, error.diag.message_primary
        else: raise AssertionError('expected ' + message)

    def rpc(function, **args):
        assert re.fullmatch('[a-z_]+', function)
        statement = sql.SQL('select public.{}({})').format(sql.Identifier(function), sql.SQL(',').join(
            sql.SQL('{} => %s').format(sql.Identifier('p_' + k)) for k in args))
        return call(statement, tuple(args.values()))

    track, general, desktop = (str(uuid4()) for _ in range(3))
    rpc('admin_put_editorlm_track', id=track, name='Synthetic trial', public=True, active=True,
        expected_revision=0, action_id=str(uuid4()), reason='Synthetic track')
    for model, kind, price in [('text-embedding-3-large', 'embedding', '30'), ('azure-read', 'ocr', '300')]:
        rpc('admin_put_editorlm_credit_rate', kind=kind, resource=model, credits=price, enabled=True,
            expected_revision=0, action_id=str(uuid4()), reason='Synthetic prices')
    for plan in (general, desktop):
        rpc('admin_put_editorlm_credit_plan', id=plan, track_id=track, name='Synthetic desktop', kind='trial', credits='200',
            duration_unit='month', duration_count=1, capability_ids=[], public=True, active=True, expected_revision=0,
            action_id=str(uuid4()), reason='Synthetic trial', deployment='customer', machine_resource='', disk_gib=0)
    rpc('admin_set_editorlm_default_trial', plan_id=general, action_id=str(uuid4()), reason='Synthetic general default')
    db.execute("update public.embedding_service_config set signup_enabled=true,grants_enabled=true,web_trial_mode=true,trial_terms_version='general-v2',trial_privacy_version='general-privacy-v2'")
    policy = dict(plan_id=desktop, target_credits='200', enabled=True, terms_version='desktop-trial-terms-v1', privacy_version='desktop-trial-privacy-v1',
                  expected_revision=0, action_id=str(uuid4()), reason='Synthetic desktop policy')
    rpc('admin_put_editorlm_desktop_trial', **policy)
    ordinary_preview = call('select editorlm_web.preview_credit_trial(%s,%s)', (member, email(member)), role='editorlm_account_web')
    assert ordinary_preview['offers'][0]['plan_id'] == general
    assert str(db.execute('select default_trial_plan_id from public.embedding_service_config').fetchone()[0]) == general
    db.execute('update public.embedding_service_config set signup_enabled=false,grants_enabled=false')
    assert not call('select editorlm_web.signin_policy(null)', role='editorlm_account_web')['registration_open']
    assert call('select editorlm_web.desktop_signin_policy(null)', role='editorlm_account_web')['registration_open']

    def activate(who):
        preview = call('select editorlm_web.preview_desktop_credit_trial(%s,%s)', (who, email(who)), role='editorlm_account_web')
        offer = preview['offers'][0]
        assert offer['plan_id'] == desktop and offer['credit_units'] == '200000000'
        assert preview['terms_version'] == 'desktop-trial-terms-v1'
        args = (who, email(who), str(uuid4()), 'default', None, desktop, 1, preview['terms_version'], preview['privacy_version'],
                db.execute('select now()').fetchone()[0], Jsonb(identities.verified_identity(email(who))), identities.active_key)
        result = call('select editorlm_web.activate_desktop_credit_trial(' + ','.join(['%s'] * 12) + ')', args, role='editorlm_account_web')
        assert call('select editorlm_web.activate_desktop_credit_trial(' + ','.join(['%s'] * 12) + ')', args, role='editorlm_account_web') == result
        return result

    first = activate(member)
    assert db.execute('select allowance_tokens from public.embedding_entitlements where account_id=%s', (member,)).fetchone()[0] == 200_000_000
    assert not call('select get_current_editorlm_credit_billing()', who=admin)['unmetered_access']
    rpc('admin_remove_editorlm_credits', account_id=member, credits='200', action_id=str(uuid4()), reason='Synthetic exhausted allowance')
    exhausted = call('select get_current_editorlm_credit_billing()', who=member)
    assert exhausted['plan_active'] and exhausted['desktop_access'] and exhausted['overview']['available_credit_units'] == '0'
    assert call('select reserve_embedding_request(%s,%s,1,1,%s)', (member, str(uuid4()), 'a' * 64), role='service_role')['error'] == 'allowance_exhausted'
    assert db.execute('select editorlm_private.reserve_ocr_credit(%s,%s,%s,1,%s,%s,%s,%s)',
        (str(uuid4()), member, 'a' * 64, 'azure-read', 'synthetic-consent', 'northeurope', 'he')).fetchone()[0]['error'] == 'allowance_exhausted'
    print('PASS open desktop registration uses separate versioned offer and grants exactly once without replacing the general default')

    db.execute("update public.editorlm_accounts set status='active' where id=%s", (family,))
    cap = db.execute("select capability_id from public.capability_catalog where active and category='expertise' order by capability_id limit 1").fetchone()
    free = dict(account_id=family, enabled=True, capability_ids=[cap[0]] if cap else [], expected_revision=0, action_id=str(uuid4()), reason='Synthetic free family')
    deny(lambda: call('select public.admin_set_editorlm_desktop_free_access(%s,true,%s,0,%s,%s)',
        (family, [], str(uuid4()), 'Must require MFA'), aal='aal1'), 'admin_mfa_required')
    deny(lambda: call('select public.admin_set_editorlm_desktop_free_access(%s,true,%s,0,%s,%s)',
        (family, [], str(uuid4()), 'Must require administrator'), who=member), 'admin_required')
    rpc('admin_set_editorlm_desktop_free_access', **free)
    assert rpc('admin_set_editorlm_desktop_free_access', **free)['revision'] == 1
    assert not db.execute('select exists(select 1 from public.editorlm_admins where account_id=%s)', (family,)).fetchone()[0]
    billing = call('select get_current_editorlm_credit_billing()', who=family)
    assert billing['unmetered_access'] and billing['desktop_access'] and billing['plan_active']
    assert billing['overview']['available_credit_units'] == '0'
    assert call('select authorize_skill_request()', who=family) == 'allowed'
    if cap: assert db.execute('select editorlm_private.plan_capability_allowed(%s,%s)', (family, cap[0])).fetchone()[0]
    request = str(uuid4())
    held = call('select reserve_embedding_request(%s,%s,1000,1,%s)', (family, request, 'a' * 64), role='service_role')
    assert held['should_execute']
    assert call('select begin_embedding_dispatch(%s,%s,%s)', (family, request, held['attempt_id']), role='service_role')
    settled = call('select complete_embedding_request(%s,%s,%s,1000,%s)', (family, request, held['attempt_id'], 'measured'), role='service_role')
    assert settled['charged_credit_units'] == '0'
    assert db.execute('select actual_tokens,provider_cost_microusd from public.embedding_requests where request_id=%s', (request,)).fetchone()[0] == 1000
    ocr = str(uuid4())
    ocr_hold = db.execute('select editorlm_private.reserve_ocr_credit(%s,%s,%s,1,%s,%s,%s,%s)',
        (ocr, family, 'a' * 64, 'azure-read', 'synthetic-consent', 'northeurope', 'he')).fetchone()[0]
    assert ocr_hold['unmetered'] and ocr_hold['reserved_credit_units'] == '0'
    db.execute('select editorlm_private.dispatch_ocr_credit(%s,%s)', (family, ocr))
    ocr_settled = db.execute('select editorlm_private.finish_ocr_credit(%s,%s,1,%s,%s)', (family, ocr, 'delivered', 'b' * 64)).fetchone()[0]
    assert ocr_settled['measured_pages'] == 1 and ocr_settled['charged_credit_units'] == '0'
    assert db.execute('select count(*) from public.credit_ledger where account_id=%s', (family,)).fetchone()[0] == 0
    print('PASS free family entitlement is separate from administrator authority and records embedding/OCR without fabricated credit')

    # A metered reservation still succeeds up to the allowance; a queued free
    # request cannot be dispatched after revocation even with another active plan.
    request = str(uuid4())
    held = call('select reserve_embedding_request(%s,%s,1000,1,%s)', (family, request, 'c' * 64), role='service_role')
    rpc('admin_set_editorlm_desktop_free_access', **(free | dict(enabled=False, expected_revision=1, action_id=str(uuid4()))))
    assert not call('select begin_embedding_dispatch(%s,%s,%s)', (family, request, held['attempt_id']), role='service_role')
    assert call('select release_embedding_request(%s,%s,%s)', (family, request, held['attempt_id']), role='service_role')

    # Expired trial credit is not revived by the group extension.
    db.execute("update public.editorlm_plan_assignments set starts_at=now()-interval '2 months',ends_at=now()-interval '1 day' where id=%s", (first['assignment_id'],))
    db.execute("update public.editorlm_free_allocations set expires_at=now()-interval '1 day' where account_id=%s", (member,))
    campaign_preview = rpc('admin_preview_editorlm_desktop_campaign', target_credits='200')
    assert campaign_preview['count'] == 1
    campaign = dict(target_credits='200', cohort_hash=campaign_preview['cohort_hash'], action_id=str(uuid4()), reason='Synthetic group extension')
    activate(low)
    deny(lambda: rpc('admin_start_editorlm_desktop_campaign', **campaign), 'desktop_cohort_changed')
    db.execute("update public.editorlm_accounts set status='suspended' where id=%s", (low,))
    receipt = rpc('admin_start_editorlm_desktop_campaign', **campaign)
    assert rpc('admin_start_editorlm_desktop_campaign', **campaign) == receipt
    activate(later)  # Signup after confirmation does not join the frozen cohort.
    assert call('select editorlm_web.run_desktop_trial_campaigns()', role='editorlm_account_web') == 1
    row = db.execute('select state,result from editorlm_private.desktop_trial_campaign_items where account_id=%s', (member,)).fetchone()
    assert row[0] == 'completed', row
    assert row[1]['added_credit_units'] == '200000000'
    assert call('select editorlm_web.run_desktop_trial_campaigns()', role='editorlm_account_web') == 0
    assert db.execute('select count(*) from editorlm_private.desktop_trial_campaign_items').fetchone()[0] == 1
    balance = call('select get_current_editorlm_credit_billing()', who=member)
    assert balance['desktop_access'] and balance['overview']['available_credit_units'] == '200000000'
    assert db.execute('select count(*) from public.credit_ledger where account_id=%s and kind=%s', (member, 'admin_manual_grant')).fetchone()[0] == 1
    print('PASS group extension freezes membership, preserves one shared balance, expires old credit and retries without duplicate gifts')
    rpc('admin_remove_editorlm_credits', account_id=member, credits='100', action_id=str(uuid4()), reason='Synthetic partial consumption')
    rpc('admin_grant_editorlm_credits', account_id=later, credits='100', expires_at=db.execute("select now()+interval '3 months'").fetchone()[0], action_id=str(uuid4()), reason='Synthetic higher balance')
    db.execute("update public.editorlm_plan_assignments set ends_at=now()+interval '2 months' where account_id=%s", (later,))
    original_end = db.execute('select ends_at from public.editorlm_plan_assignments where account_id=%s', (member,)).fetchone()[0]
    longer_end = db.execute('select ends_at from public.editorlm_plan_assignments where account_id=%s', (later,)).fetchone()[0]
    cohort = rpc('admin_preview_editorlm_desktop_campaign', target_credits='200')
    operation = str(uuid4())
    rpc('admin_start_editorlm_desktop_campaign', target_credits='200', cohort_hash=cohort['cohort_hash'], action_id=operation, reason='Synthetic rollback and resume')
    db.execute(sql.SQL("""create function public.synthetic_desktop_failure() returns trigger language plpgsql as $$ begin
        if new.account_id={} and new.kind='admin_manual_grant' then raise exception 'synthetic_desktop_failure'; end if;
        return new; end $$;
        create trigger synthetic_desktop_failure before insert on public.credit_ledger for each row execute function public.synthetic_desktop_failure();""").format(sql.Literal(member)))
    assert call('select editorlm_web.run_desktop_trial_campaigns()', role='editorlm_account_web') == 2
    assert db.execute('select state from editorlm_private.desktop_trial_campaign_items where campaign_id=%s and account_id=%s', (operation, member)).fetchone()[0] == 'failed'
    assert db.execute('select ends_at from public.editorlm_plan_assignments where account_id=%s', (member,)).fetchone()[0] == original_end
    assert db.execute('select ends_at from public.editorlm_plan_assignments where account_id=%s', (later,)).fetchone()[0] == longer_end
    assert call('select get_current_editorlm_credit_billing()', who=later)['overview']['available_credit_units'] == '300000000'
    db.execute('drop trigger synthetic_desktop_failure on public.credit_ledger; drop function public.synthetic_desktop_failure()')
    resume = dict(campaign_id=operation, resume=True, action_id=str(uuid4()), reason='Synthetic resume after fault')
    rpc('admin_control_editorlm_desktop_campaign', **resume)
    assert call('select editorlm_web.run_desktop_trial_campaigns()', role='editorlm_account_web') == 1
    rpc('admin_control_editorlm_desktop_campaign', **resume)
    assert call('select editorlm_web.run_desktop_trial_campaigns()', role='editorlm_account_web') == 0
    assert call('select get_current_editorlm_credit_billing()', who=member)['overview']['available_credit_units'] == '200000000'
    print('PASS exhausted allowance keeps editor entitlement, late failures roll back one account, and resume preserves higher balances and longer periods')
    website_checks(call, admin, member)
    for _ in range(9):
        who = str(uuid4())
        db.execute('insert into auth.users values(%s,%s,now())', (who, email(who)))
        activate(who)
    assert db.execute('select count(*) from editorlm_private.desktop_trial_accounts').fetchone()[0] > 8
    rpc('admin_put_editorlm_credit_rate', kind='ocr', resource='azure-read', credits='300', enabled=False,
        expected_revision=1, action_id=str(uuid4()), reason='Synthetic unavailable rate')
    rpc('admin_put_editorlm_desktop_trial', **(policy | dict(enabled=False, expected_revision=1, action_id=str(uuid4()))))
    assert not call('select editorlm_web.desktop_signin_policy(null)', role='editorlm_account_web')['registration_open']
    assert call('select editorlm_web.desktop_signin_policy(%s)', (email(member),), role='editorlm_account_web')['send_allowed']
    assert call('select get_current_editorlm_credit_billing()', who=member)['desktop_access']
    print('PASS more than eight users can enroll and registration can close during a price outage without revoking existing access')
    return admin


def website_checks(call, admin, member, *, unified=False):
    import html
    import httpx
    from fastapi.testclient import TestClient
    from unittest.mock import patch
    from account_gateway import AccountGateway
    from auth_provider import AuthSession
    from browser_routes import SESSION_COOKIE
    from browser_sessions import BrowserSessions
    from email_signin import EmailSignIn
    from test_auth import MemoryStore
    from test_browser import BrowserProvider
    from web_app import create_app

    authority = {'aal': 'aal2', 'lose': False}
    def transport(request):
        function = request.url.path.rsplit('/', 1)[-1]
        assert request.url.host == '127.0.0.1' and re.fullmatch('[a-z_]+', function)
        args = json.loads(request.content)
        statement = sql.SQL('select public.{}({})').format(sql.Identifier(function), sql.SQL(',').join(
            sql.SQL('{} => %s').format(sql.Identifier(key)) for key in args))
        try:
            result = call(statement, tuple(args.values()), aal=authority['aal'])
            if function == 'admin_start_editorlm_desktop_campaign' and authority['lose']:
                authority['lose'] = False
                raise httpx.ReadTimeout('Synthetic lost committed reply', request=request)
            return httpx.Response(200, json=result)
        except psycopg.Error as error:
            print('Synthetic desktop RPC rejection:', function, error.diag.message_primary)
            return httpx.Response(400, json={'message': error.diag.message_primary})

    store = MemoryStore(lambda: 1_000_000)
    class Auth(BrowserProvider):
        def verified_user(self, token):
            return super().verified_user(token) | {'id': admin}
    provider = Auth()
    sessions = BrowserSessions(store, provider, clock=store.clock)
    with store.transaction() as tx:
        cookie = sessions.issue(tx, AuthSession('browser-access', 'browser-refresh', 3600, admin), 'he')
    gateway = AccountGateway('http://127.0.0.1', 'sb_publishable_fixture', local_test=True,
                             ledger_unit='microcredits', transport=httpx.MockTransport(transport))
    def hidden(response):
        return {k: html.unescape(v) for k, v in re.findall(r'<input type="hidden" name="([^"]+)" value="([^"]*)"', response.text)}
    try:
        origin = 'https://editorlm.com'
        with patch.dict('os.environ', {'EDITORLM_DESKTOP_PUBLIC_TRIAL': 'true', 'EDITORLM_PUBLIC_TRIAL': 'true' if unified else 'false'}), \
             TestClient(create_app(EmailSignIn(store, provider, b'x' * 32, clock=store.clock), origin, gateway),
                        base_url=origin, follow_redirects=False) as browser:
            browser.cookies.set(SESSION_COOKIE, cookie)
            response = browser.get('/admin/desktop-trials?account=' + member)
            assert response.status_code == 200, response.text
            assert any(label in response.text for label in ('הארכת ניסיון לכולם', 'Extend all trials'))
            assert any(label in response.text for label in ('בלתי מוגבלת', 'unlimited access'))
            if unified:
                def submit(form):
                    reviewed = browser.post('/admin/desktop-trials/preview', data=form, headers={'origin':origin})
                    assert reviewed.status_code == 200, reviewed.text
                    applied = browser.post('/admin/desktop-trials/apply', data=hidden(reviewed), headers={'origin':origin})
                    assert applied.status_code == 303, applied.text
                def action_form(page, action):
                    forms = re.findall(r'<form method="post" action="/admin/desktop-trials/preview">(.*?)</form>',page.text,re.S)
                    return next((f,hidden(type('Page',(),{'text':f})())) for f in forms
                                if hidden(type('Page',(),{'text':f})()).get('action') == action)
                _, fields = action_form(response, 'cloud')
                fields['reason'] = 'Synthetic cloud switch website approval'
                submit(fields)
                assert call('select public.get_editorlm_cloud_availability()')['enabled'] is False
                page = browser.get('/admin/desktop-trials?account=' + member)
                fragment,fields = action_form(page,'free')
                selection = re.search(r'<select name="cloud_assignment_id">(.*?)</select>',fragment,re.S).group(1)
                owned = re.search(r'<option value="([a-f0-9-]{36})"',selection).group(1)
                fields.update(cloud_assignment_id=owned,reason='Synthetic free cloud checkbox approval')
                submit(fields)
                assert call('select public.admin_get_editorlm_desktop_trials(%s)',(member,))['free_access']['cloud_assignment_id']==owned
                page=browser.get('/admin/desktop-trials?account='+member)
                _,fields=action_form(page,'free')
                fields['reason']='Synthetic website free grant revocation'
                submit(fields)
                assert call('select public.admin_get_editorlm_desktop_trials(%s)',(member,))['free_access']['enabled'] is False
                response=browser.get('/admin/desktop-trials?account='+member)
            forms = re.findall(r'<form method="post" action="/admin/desktop-trials/preview">(.*?)</form>', response.text, re.S)
            fields = next(hidden(type('Page', (), {'text': f})()) for f in forms
                          if hidden(type('Page', (), {'text': f})()).get('action') == 'campaign')
            fields.update(target_credits='200', reason='Synthetic website extension')
            assert browser.post('/admin/desktop-trials/preview', data=fields | {'csrf': 'wrong'}, headers={'origin': origin}).status_code == 403
            reviewed = browser.post('/admin/desktop-trials/preview', data=fields, headers={'origin': origin})
            assert reviewed.status_code == 200, reviewed.text
            approval = hidden(reviewed)
            authority['lose'] = True
            lost = browser.post('/admin/desktop-trials/apply', data=approval, headers={'origin': origin})
            assert lost.status_code == 503
            assert hidden(lost) == approval
            for _ in range(2):
                applied = browser.post('/admin/desktop-trials/apply', data=approval, headers={'origin': origin})
                assert applied.status_code == 303, applied.text
            authority['aal'] = 'aal1'
            assert browser.get('/admin/desktop-trials').headers['location'] == '/admin/mfa'
        print('PASS real desktop admin website uses MFA, exact-origin CSRF, preview and repeat-safe approval on the main origin')
        if unified:
            print('PASS unified administrator website controls cloud availability and grants or revokes owned free cloud access without administrator elevation')
    finally:
        gateway.close()


if __name__ == '__main__':
    main()
