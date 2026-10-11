"""Fresh localhost authorization records; no provider, deployment or migration."""
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
from uuid import uuid4
from unittest.mock import patch

import psycopg
from psycopg import sql

ROOT = Path(__file__).resolve().parents[1]
ADMIN = 'cf000000-0000-4000-8000-000000000001'
OTHER = 'cf000000-0000-4000-8000-000000000002'
OPS = ['skill', 'workflow', 'reference', 'schedule', 'capability_catalog', 'capability_resolve', 'capability_authorize', 'capability_asset']


def service_http_checks(call, report):
    sys.path.insert(0, str(ROOT / 'gateway/skill-service'))
    import httpx
    from fastapi.testclient import TestClient
    from app import app, store
    env = {'EDITORLM_SKILL_ACCOUNTING': 'credits-new-azure', 'EDITORLM_SKILL_PROJECT_REF': 'abcdefghijklmnopqrst',
           'SUPABASE_URL': 'https://abcdefghijklmnopqrst.supabase.co', 'SUPABASE_PUBLISHABLE_KEY': 'synthetic'}
    headers = {'Authorization': 'Bearer synthetic-admin', 'X-EditorLM-Client-Version': store.manifest['minimumClientVersion'],
               'X-Client-Request-Id': str(uuid4())}
    state = {'lose': False}; received = []
    def rpc(request):
        assert request.url.host == 'abcdefghijklmnopqrst.supabase.co'
        assert request.url.path == '/rest/v1/rpc/authorize_editorlm_managed_call'
        args = json.loads(request.content); received.append(args)
        assert set(args) == {'p_call_id', 'p_operation', 'p_client_version'}
        actor = ADMIN if request.headers['authorization'] == 'Bearer synthetic-admin' else OTHER
        result = call('select public.authorize_editorlm_managed_call(%s,%s,%s)',
                      (args['p_call_id'], args['p_operation'], args['p_client_version']), actor=actor)
        if state['lose']:
            state['lose'] = False
            raise httpx.ReadError('synthetic lost committed reply')
        return httpx.Response(200, json=result)
    factory = httpx.AsyncClient
    before = int(report(ADMIN)['total_calls'])
    with patch.dict(os.environ, env, clear=True), patch('managed_usage.httpx.AsyncClient',
            side_effect=lambda **kw: factory(transport=httpx.MockTransport(rpc), **kw)), TestClient(app) as client:
        reply = client.post('/v1/project-workflow/get', headers=headers, json={})
        assert reply.status_code == 200 and reply.json()['body']
        assert int(report(ADMIN)['total_calls']) == before + 1
        state['lose'] = True
        reply = client.post('/v1/project-workflow/get', headers=headers, json={})
        assert reply.status_code == 503 and reply.json() == {'error': 'managed_usage_unavailable'}
        assert int(report(ADMIN)['total_calls']) == before + 2
        reply = client.post('/v1/project-workflow/get', headers=headers, json={})
        assert reply.status_code == 200 and int(report(ADMIN)['total_calls']) == before + 3
        reply = client.post('/v1/skills/get', headers=headers | {'Authorization': 'Bearer synthetic-other'}, json={'name': 'private-source-name'})
        assert reply.status_code == 403 and 'body' not in reply.json()
        assert 'private' not in json.dumps(received) and len(received) == 4
        assert len({r['p_call_id'] for r in received}) == 4
    print('PASS real managed service HTTP and SQL record before delivery; lost replies remain recorded and retries never charge')


def main():
    if len(sys.argv) != 2 or not sys.argv[1].isdigit() or not 1024 <= int(sys.argv[1]) <= 65535:
        raise ValueError('localhost_port_required')
    params = dict(host='127.0.0.1', hostaddr='127.0.0.1', port=sys.argv[1], user='postgres', password='', sslmode='disable', connect_timeout=15)
    name = 'editorlm_billing_test_' + secrets.token_hex(8) + '_credits'
    assert re.fullmatch('editorlm_billing_test_[a-f0-9]{16}_credits', name)
    baseline = subprocess.run(['node', '-e', "require('./scripts/prepare-accounts-baseline.cjs').prepareBaseline(process.cwd(),{ledgerUnit:'microcredits'}).then(x=>process.stdout.write(x.sql)).catch(()=>process.exit(1))"],
        cwd=ROOT, capture_output=True, text=True, encoding='utf8', timeout=30, check=True).stdout
    with psycopg.connect(**params, dbname='postgres', autocommit=True) as manager:
        manager.execute(sql.SQL('create database {}').format(sql.Identifier(name)))
        try:
            with psycopg.connect(**params, dbname=name, autocommit=True) as db:
                db.execute("""create schema auth;
                    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
                    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
                    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
                    create function auth.role() returns text language sql stable as $$ select auth.jwt()->>'role' $$;
                    grant usage on schema auth to anon,authenticated,service_role;""")
                db.execute(baseline)
                for who in (ADMIN, OTHER): db.execute('insert into auth.users values(%s,%s,now())', (who, who + '@example.invalid'))
                db.execute("update public.editorlm_accounts set status='active'")
                db.execute('insert into public.editorlm_admins(account_id) values(%s)', (ADMIN,))

                def call(statement, args=(), actor=ADMIN, role='authenticated', aal='aal2'):
                    with db.transaction():
                        db.execute(sql.SQL('set local role {}').format(sql.Identifier(role)))
                        db.execute("select set_config('request.jwt.claims',%s,true)", (json.dumps({'sub': actor, 'role': role, 'aal': aal}),))
                        return db.execute(statement, args).fetchone()[0]

                def deny(callback, code):
                    try: callback()
                    except psycopg.Error as error: assert code in error.diag.message_primary, error.diag.message_primary
                    else: raise AssertionError('expected ' + code)

                admit_sql = 'select public.authorize_editorlm_managed_call(%s,%s,%s)'
                def admit(op='skill', **kw): return call(admit_sql, (str(uuid4()), op, '2.6.50'), **kw)
                report_sql = 'select public.admin_get_editorlm_managed_usage(%s,%s)'
                def report(account=None, **kw): return call(report_sql, (account, 30), **kw)
                financial = db.execute('select count(*),coalesce(sum(delta_tokens),0) from public.credit_ledger').fetchone()
                for op in OPS:
                    result = admit(op)
                    assert result['decision'] == 'allowed' and result['recorded'] is True
                assert report()['total_calls'] == '8' and report(ADMIN)['total_calls'] == '8'
                assert {r['operation'] for r in report()['rows']} == set(OPS)
                assert admit(actor=OTHER)['decision'] == 'entitlement_required'
                assert report(OTHER)['total_calls'] == '1'
                assert report(OTHER)['rows'][0]['decision'] == 'entitlement_required'
                assert admit(actor=None)['recorded'] is False
                print('PASS all managed admission operations record account version server time and denials without financial changes')

                for role in ('anon', 'service_role', 'editorlm_account_web'):
                    deny(lambda role=role: admit(role=role), 'permission denied')
                deny(lambda: report(actor=OTHER), 'admin_required')
                deny(lambda: report(aal='aal1'), 'admin_mfa_required')
                deny(lambda: call('select count(*) from editorlm_private.managed_service_calls'), 'permission denied')
                deny(lambda: call(report_sql, (None, 91)), 'invalid_managed_usage_query')
                for op, version in [('private query', '2.6.50'), ('skill', 'private version'), ('skill', '1.0.0-' + 'a' * 70)]:
                    deny(lambda: call(admit_sql, (str(uuid4()), op, version)), 'invalid_managed_call')
                cols = [r[0] for r in db.execute("select column_name from information_schema.columns where table_schema='editorlm_private' and table_name='managed_service_calls' order by ordinal_position")]
                assert cols == ['call_id', 'account_id', 'operation', 'client_version', 'requested_at', 'decision']
                print('PASS closed metadata shape, private storage and administrator MFA reporting hold')

                first = str(uuid4()); assert call(admit_sql, (first, 'skill', '2.6.50'))['decision'] == 'allowed'
                deny(lambda: call(admit_sql, (first, 'skill', '2.6.50')), 'duplicate key')
                db.execute("update public.editorlm_accounts set status='suspended' where id=%s", (ADMIN,))
                assert admit()['decision'] == 'entitlement_required'
                db.execute("update public.editorlm_accounts set status='active' where id=%s", (ADMIN,))
                for statement in ['update editorlm_private.managed_service_calls set decision=decision', 'delete from editorlm_private.managed_service_calls', 'truncate editorlm_private.managed_service_calls']:
                    deny(lambda: db.execute(statement), 'managed_service_call_immutable')
                before = report()['total_calls']
                db.execute("""create function public.synthetic_record_failure() returns trigger language plpgsql as $$ begin raise exception 'synthetic_record_failure'; end $$;
                    create trigger synthetic_record_failure before insert on editorlm_private.managed_service_calls for each row execute function public.synthetic_record_failure();""")
                deny(lambda: admit(), 'synthetic_record_failure')
                assert report()['total_calls'] == before
                db.execute('drop trigger synthetic_record_failure on editorlm_private.managed_service_calls; drop function public.synthetic_record_failure()')
                assert db.execute('select count(*),coalesce(sum(delta_tokens),0) from public.credit_ledger').fetchone() == financial
                assert db.execute('select count(*) from editorlm_private.payment_deployment').fetchone()[0] == 0
                print('PASS duplicate calls cannot reuse stale authorization; failed recording rolls back and Paddle is unnecessary')
                service_http_checks(call, report)
                for _ in range(61): last = admit()
                assert last['decision'] == 'rate_limited' and last['recorded'] is True
                assert any(r['decision'] == 'rate_limited' for r in report()['rows'])
                assert db.execute('select count(*),coalesce(sum(delta_tokens),0) from public.credit_ledger').fetchone() == financial
                print('PASS existing skill rate limit remains effective and visible without per-call charges')
        finally:
            manager.execute(sql.SQL('drop database {}').format(sql.Identifier(name)))


if __name__ == '__main__': main()
