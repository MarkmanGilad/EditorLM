"""Real policy SQL and website on a fresh disposable localhost database only."""
import json
from pathlib import Path
import re
import secrets
import subprocess
import sys
from contextlib import contextmanager
from types import SimpleNamespace
from uuid import uuid4

import httpx
import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'gateway' / 'account-service'))
from test_browser import USER
from test_grace_admin import GraceAdminTests, initial


def verify_controller(db):
    import hashlib
    import tempfile
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from machine_billing import MachineBillingService, MachineControllers, register_machine_billing
    sys.path.insert(0,str(ROOT/'infrastructure/azure'))
    from workspace_billing_client import MachineBillingClient
    from workspace_billing_grace_policy import GracePolicies
    from workspace_billing import BillingUnavailable
    from test_workspace_billing import Store
    controller,workspace,instance = (str(uuid4()) for _ in range(3))
    db.execute("insert into editorlm_private.machine_billing_bindings(workspace_id,account_id,controller_id,instance_id,resource,disk_gib,target,enabled) values(%s,%s,%s,%s,'standard',16,'dedicated-test',false)",
        (workspace,USER,controller,instance))
    @contextmanager
    def transaction():
        with db.transaction():
            db.execute('set local role editorlm_account_web')
            yield SimpleNamespace(connection=db,allow=lambda *args:True)
    credentials = MachineControllers(((hashlib.sha256(('a'*43).encode()).hexdigest(),controller),))
    service = MachineBillingService(SimpleNamespace(ledger_unit='microcredits',transaction=transaction),credentials)
    app = FastAPI();register_machine_billing(app,service)
    with TestClient(app) as http, tempfile.TemporaryDirectory() as folder:
        class Bridge:
            unavailable=False
            def call(self,method,url,*,headers,body):
                assert method=='POST' and url=='https://test-account.editorlm.com/internal/cloud-billing/grace-policy'
                if self.unavailable: raise TimeoutError('synthetic account outage')
                response=http.post('/internal/cloud-billing/grace-policy',headers=headers,json=body)
                return response.status_code,dict(response.headers),response.json()
        bridge=Bridge()
        client=MachineBillingClient('https://test-account.editorlm.com','a'*43,target='dedicated-test',http=bridge)
        records=Store(folder);records.configuration['billingControllerId']=controller
        records._write_record({'userId':USER,'workspaceId':workspace,'billingRegistration':{'current':{'controller_id':controller,'account_id':USER,'workspace_id':workspace,'instance_id':instance,'target':'dedicated-test'}}})
        policies=GracePolicies(records,client)
        selected=policies.read(USER,require_fresh=True)
        assert selected['revision']==3 and selected['definition']=={'grace_minutes':20}
        saved=records.read(USER)
        bridge.unavailable=True
        assert GracePolicies(records,client).read(USER)==selected
        assert records.read(USER)==saved
        try:policies.read(USER,require_fresh=True)
        except BillingUnavailable:pass
        else:raise AssertionError('first start must require a current policy response')
        base={'account_id':USER,'workspace_id':workspace,'instance_id':instance}
        for key in base:
            response=http.post('/internal/cloud-billing/grace-policy',json=base|{key:str(uuid4())},
                headers={'Authorization':'Bearer '+'a'*43})
            assert response.status_code==403
        for role in ('anon','authenticated','service_role','editorlm_payment_worker','editorlm_payment_monitor'):
            assert db.execute("select has_function_privilege(%s,'editorlm_web.machine_grace_policy(uuid,uuid,uuid,uuid)','execute')",(role,)).fetchone()[0] is False
    print('PASS controller grace policy HTTP, restricted SQL, persistent cache and account outage')


def main():
    if len(sys.argv) != 2 or not sys.argv[1].isdigit() or not 1024 <= int(sys.argv[1]) <= 65535:
        raise ValueError('localhost_port_required')
    params = dict(host='127.0.0.1', hostaddr='127.0.0.1', port=sys.argv[1], user='postgres',
                  password='', sslmode='disable', connect_timeout=15)
    name = 'editorlm_billing_test_' + secrets.token_hex(8) + '_credits'
    assert re.fullmatch('editorlm_billing_test_[a-f0-9]{16}_credits', name)
    baseline = subprocess.run(['node', '-e',
        "require('./scripts/prepare-accounts-baseline.cjs').prepareBaseline(process.cwd(),{ledgerUnit:'microcredits'}).then(x=>process.stdout.write(x.sql)).catch(()=>process.exit(1))"],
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
                db.execute('insert into auth.users values(%s,%s,clock_timestamp())', (USER, 'retention@example.invalid'))
                db.execute("update public.editorlm_accounts set status='active' where id=%s", (USER,))
                db.execute('insert into public.editorlm_admins(account_id) values(%s)', (USER,))
                state = {'aal': 'aal2', 'owner': USER, 'lose': False}
                def manage(statement, args=()):
                    with db.transaction():
                        db.execute('set local role authenticated')
                        db.execute("select set_config('request.jwt.claims',%s,true)",
                            (json.dumps({'sub': state['owner'], 'role': 'authenticated', 'aal': state['aal']}),))
                        return db.execute(statement, args).fetchone()[0]
                def rejected(callback, code):
                    try: callback()
                    except psycopg.Error as error: assert error.diag.message_primary == code, error.diag.message_primary
                    else: raise AssertionError('expected policy rejection: ' + code)
                read = 'select public.admin_get_editorlm_grace_policy()'
                put = 'select public.admin_put_editorlm_grace_policy(%s,%s,%s,%s)'
                first = manage(read)['current']
                assert first['revision'] == 1 and first['definition'] == initial()['definition']
                proposed = dict(first['definition'], grace_minutes=25)
                action = str(uuid4()); args = (1, Jsonb(proposed), action, 'Approved prospective SQL test')
                second = manage(put, args)
                assert second['revision'] == 2 and second['definition'] == proposed
                assert manage(put, args) == second
                assert db.execute('select editorlm_private.grace_policy_at(%s)', (first['effective_at'],)).fetchone()[0] == first
                assert db.execute('select editorlm_private.grace_policy_at(%s)', (second['effective_at'],)).fetchone()[0] == second
                rejected(lambda: manage(put, (1, Jsonb(proposed), str(uuid4()), 'Stale')), 'grace_conflict')
                rejected(lambda: manage(put, (2, Jsonb(proposed | {'grace_minutes': 0}), str(uuid4()), 'Invalid')), 'grace_invalid')
                rejected(lambda: manage(put, (2, Jsonb(proposed | {'grace_minutes': True}), str(uuid4()), 'Boolean')), 'grace_invalid')
                rejected(lambda: manage(put, (2, Jsonb(proposed | {'extra': 1}), str(uuid4()), 'Extra')), 'grace_invalid')
                state['aal'] = 'aal1'
                rejected(lambda: manage(read), 'admin_mfa_required')
                rejected(lambda: manage(put, args), 'admin_mfa_required')
                state['aal'] = 'aal2'; state['owner'] = str(uuid4())
                rejected(lambda: manage(read), 'admin_required')
                state['owner'] = USER
                rejected(lambda: db.execute('update editorlm_private.grace_policy_versions set reason=reason'), 'grace_immutable')
                rejected(lambda: db.execute('delete from editorlm_private.grace_policy_versions'), 'grace_immutable')
                rejected(lambda: db.execute('truncate editorlm_private.grace_policy_versions'), 'grace_immutable')
                rejected(lambda: db.execute((ROOT/'gateway/supabase/credit-grace-policy.sql').read_text(encoding='utf8')),
                         'grace_requires_fresh_installation')
                for role in ('anon', 'service_role', 'editorlm_account_web', 'editorlm_payment_worker', 'editorlm_payment_monitor'):
                    assert db.execute("select has_function_privilege(%s,'public.admin_get_editorlm_grace_policy()','execute')", (role,)).fetchone()[0] is False
                    assert db.execute("select has_function_privilege(%s,'public.admin_put_editorlm_grace_policy(integer,jsonb,uuid,text)','execute')", (role,)).fetchone()[0] is False
                # A late audit failure rolls the new policy row back too.
                db.execute("create function public.fail_retention_audit() returns trigger language plpgsql as $$ begin raise exception 'synthetic_retention_audit_failure'; end $$")
                db.execute('create trigger fail_retention_audit before insert on public.editorlm_admin_audit for each row execute function public.fail_retention_audit()')
                rejected(lambda: manage(put, (2, Jsonb(proposed), str(uuid4()), 'Rollback')), 'synthetic_retention_audit_failure')
                db.execute('drop trigger fail_retention_audit on public.editorlm_admin_audit')
                assert manage(read)['current'] == second
                # Actual website routes and AccountGateway; only login/PostgREST
                # transport are synthetic, SQL authorization remains real.
                case = GraceAdminTests(); case.setUp()
                try:
                    def rpc(request):
                        endpoint = request.url.path.rsplit('/', 1)[-1]; payload = json.loads(request.content)
                        assert request.url.host == '127.0.0.1' and request.headers['authorization'] == 'Bearer browser-access'
                        try:
                            if endpoint == 'get_editorlm_admin_context': result = manage('select public.get_editorlm_admin_context()')
                            elif endpoint == 'admin_get_editorlm_grace_policy': result = manage(read)
                            else:
                                assert endpoint == 'admin_put_editorlm_grace_policy'
                                result = manage(put, (payload['p_expected_revision'], Jsonb(payload['p_definition']), payload['p_action_id'], payload['p_reason']))
                                if state['lose']:
                                    state['lose'] = False
                                    raise httpx.ReadError('synthetic lost committed response')
                            return httpx.Response(200, json=result)
                        except psycopg.Error as error: return httpx.Response(400, json={'message': error.diag.message_primary})
                    case.gateway.client.close()
                    case.gateway.client = httpx.Client(transport=httpx.MockTransport(rpc))
                    assert case.client.get('/admin/grace-policy').status_code == 200
                    fields = case.fields(expected_revision='2', grace_minutes='20', action_id=str(uuid4()))
                    assert case.post('/preview', fields).status_code == 200
                    state['lose'] = True
                    assert case.post('/commit', fields).status_code == 503
                    assert case.post('/commit', fields).status_code == 303
                    history = manage(read)['history']
                    assert len(history) == 3 and history[0]['definition']['grace_minutes'] == 20 and history[1] == second and history[2] == first
                    assert db.execute("select count(*) from public.editorlm_admin_audit where operation_key=%s", ('billing:' + fields['action_id'],)).fetchone()[0] == 1
                finally: case.doCleanups()
                print('PASS grace policy real website and SQL: MFA, roles, immutable history, prospective selection, stale revision, rollback and one commit after lost reply')
                verify_controller(db)
        finally: manager.execute(sql.SQL('drop database {} with (force)').format(sql.Identifier(name)))


if __name__ == '__main__': main()
