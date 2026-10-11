"""Real website + encrypted store + authenticated closure SQL on disposable localhost.

Only identity verification, controller inventory and PostgREST transport are
synthetic. No cloud observation, deletion, Paddle request or deployment occurs.
"""
import json
from pathlib import Path
import re
import secrets
import sys
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from uuid import uuid4

import httpx
import psycopg
from psycopg import sql
from psycopg.conninfo import make_conninfo
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'gateway' / 'account-service'))
from account_gateway import AccountGateway
from auth_provider import AuthSession
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserSessions
from credit_closure_flow import CreditClosureFlow, PURPOSE
from email_signin import EmailSignIn
from flow_store import FlowStore
from secret_records import RecordCipher
from test_account_deployment import TARGET
from test_admin_web import hidden_fields
from web_app import create_app


def main():
    database, port = sys.argv[1:]
    if not re.fullmatch(r'editorlm_billing_test_[a-f0-9]{16}_credits', database) or not port.isdigit() or not 1024 <= int(port) <= 65535:
        raise ValueError('disposable_local_database_required')
    params = dict(host='127.0.0.1', hostaddr='127.0.0.1', port=port, dbname=database,
                  sslmode='disable', password='', connect_timeout='5')
    role = 'closure_web_' + database.split('_')[-2]
    owner, controller = str(uuid4()), str(uuid4())
    writes, state = [], {'lose': True, 'preview_down': False,'finish_lose':False}

    class Identity:
        def verified_user(self, token):
            assert token == 'synthetic-owner'
            return {'id': owner, 'email': owner + '@example.invalid', 'email_confirmed_at': '2026-10-10T00:00:00Z', 'factors': []}

        def close(self):
            pass

    with psycopg.connect(**params, user='postgres', autocommit=True) as db:
        db.execute(sql.SQL('create role {} login inherit').format(sql.Identifier(role)))
        try:
            try:
                with db.transaction():
                    db.execute((Path(__file__).resolve().parents[1]/'gateway/supabase/credit-closure-finalization.sql').read_text(encoding='utf8'))
            except psycopg.Error as error:assert error.diag.message_primary=='closure_finalization_requires_fresh_installation'
            else:raise AssertionError('finalization schema accepted a nonfresh installation')
            db.execute(sql.SQL('grant editorlm_account_web to {}').format(sql.Identifier(role)))
            db.execute(sql.SQL('revoke create on database {} from public').format(sql.Identifier(database)))
            db.execute('insert into auth.users values(%s,%s,clock_timestamp())', (owner, owner + '@example.invalid'))
            db.execute("update public.editorlm_accounts set status='active' where id=%s", (owner,))
            db.execute("select editorlm_private.post_free_credit(%s,%s,'manual',400000001,clock_timestamp()+interval '1 year',%s,'Synthetic closure grant',%s)",
                       (str(uuid4()),owner,'closure-web-grant:'+owner,owner))
            cipher = RecordCipher('local', {'local': secrets.token_bytes(32)})
            store = FlowStore(make_conninfo(**params, user=role), cipher, ledger_unit='microcredits')
            provider = Identity()
            sessions = BrowserSessions(store, provider)
            def cookie():
                with store.transaction() as tx:
                    return sessions.issue(tx, AuthSession('synthetic-owner', 'synthetic-refresh', 3600, owner), 'en')
            initial_cookie = cookie()
            context = sessions.read(initial_cookie)

            def transport(request):
                assert request.headers['authorization'] == 'Bearer synthetic-owner'
                name, arguments = request.url.path.rsplit('/', 1)[-1], json.loads(request.content)
                assert name in ('get_current_editorlm_credit_closure', 'request_editorlm_credit_account_closure','finish_editorlm_credit_account_closure')
                if state['preview_down'] and name == 'get_current_editorlm_credit_closure':
                    raise httpx.ReadError('Synthetic preview unavailable')
                if name == 'request_editorlm_credit_account_closure':
                    writes.append(arguments)
                    with store.transaction() as tx:
                        saved = tx.get(PURPOSE, closure.key(context))
                        assert saved['command'] == arguments and saved['phase'] == 'sending'
                try:
                    # This connection is separate from web-store transactions.
                    with psycopg.connect(**params, user='postgres') as caller:
                        caller.execute('set local role authenticated')
                        caller.execute("select set_config('request.jwt.claims',%s,true)",
                                       (json.dumps({'sub': owner, 'role': 'authenticated', 'aal': 'aal1'}),))
                        statement = sql.SQL('select public.{}({})').format(sql.Identifier(name),
                            sql.SQL(',').join(sql.SQL('{} => %s').format(sql.Identifier(k)) for k in arguments))
                        result = caller.execute(statement, list(arguments.values())).fetchone()[0]
                except psycopg.Error as error:
                    return httpx.Response(400, json={'message': error.diag.message_primary})
                if state['lose'] and name == 'request_editorlm_credit_account_closure':
                    state['lose'], state['preview_down'] = False, True
                    raise httpx.ReadError('Synthetic reply lost after SQL commit')
                if state['finish_lose'] and name=='finish_editorlm_credit_account_closure':
                    state['finish_lose']=False
                    raise httpx.ReadError('Synthetic finalization reply lost after commit')
                return httpx.Response(200, json=result)

            gateway = AccountGateway('http://127.0.0.1', 'sb_publishable_fixture', local_test=True,
                                     ledger_unit='microcredits', transport=httpx.MockTransport(transport))
            closure = CreditClosureFlow(sessions, gateway)
            app = create_app(EmailSignIn(store, provider, secrets.token_bytes(32)), TARGET.web_origin, gateway)
            def inventory(token, user, inventory_id, **kwargs):
                assert (token, user) == ('synthetic-owner', owner)
                # Empty, never-provisioned inventory is synthetic DB-owner
                # evidence here; the controller's unprovisioned path stays open.
                manifest = {'controller_id': controller, 'workspace_id': None, 'resources': []}
                receipt = db.execute('select editorlm_private.record_credit_closure_inventory(%s,%s,%s::jsonb,%s)',
                                     (inventory_id, owner, json.dumps(manifest), 'a' * 64)).fetchone()[0]
                # The signed web wrapper adds the authenticated identities and
                # binding revision to the private primitive's three-field receipt.
                return receipt | {'account_id': owner, 'controller_id': controller,
                                  'workspace_id': None, 'binding_revision': 0}

            with patch('credit_closure_flow.prepare_closure_inventory', side_effect=inventory) as prepare, \
                    TestClient(app, base_url=TARGET.web_origin, follow_redirects=False) as client:
                client.cookies.set(SESSION_COOKIE, initial_cookie)
                post = lambda path, fields: client.post(path, data=fields, headers={'origin': TARGET.web_origin})
                # Two independent store transactions must preserve one initial
                # operation even when both encounter an absent encrypted row.
                with ThreadPoolExecutor(max_workers=2) as pool:
                    first = list(pool.map(lambda _: closure.view(context), range(2)))
                assert first[0]['inventory_id'] == first[1]['inventory_id']
                page = client.get('/account/close')
                assert page.status_code == 200, page.text
                prepare.assert_not_called()
                fields = hidden_fields(page)
                assert post('/account/close/prepare', fields | {'resources': '[]'}).status_code == 403
                reviewed = post('/account/close/prepare', fields)
                assert reviewed.status_code == 200, reviewed.text
                approval = hidden_fields(reviewed) | {'scope': 'retain_documents', 'confirm': 'yes', 'reason': 'Local acceptance'}
                assert post('/account/close', approval | {'scope': 'delete_documents'}).status_code == 403
                response = post('/account/close', approval)
                assert response.status_code == 503, response.text
                assert db.execute('select status from public.editorlm_accounts where id=%s', (owner,)).fetchone() == ('closing',)
                sealed = db.execute('select sealed,expires_at from editorlm_web.records where purpose=%s and account_id=%s', (PURPOSE, owner)).fetchone()
                assert sealed[1] is None and 'Local acceptance' not in sealed[0] and 'synthetic-owner' not in sealed[0]
                # Fresh browser and flow recover the committed command through
                # the encrypted store even while the preview is unavailable.
                closure = CreditClosureFlow(BrowserSessions(store, provider), gateway)
                client.cookies.set(SESSION_COOKIE, cookie())
                retry = hidden_fields(client.get('/account/close'))
                assert retry['action_id'] == approval['review_id']
                assert post('/account/close/retry', retry | {'scope': 'delete_documents'}).status_code == 403
                recovered = post('/account/close/retry', retry)
                assert recovered.status_code == 200 and 'Closure is still in progress' in recovered.text, recovered.text
                assert len(writes) == 2 and writes[0] == writes[1]
                assert db.execute('select count(*) from public.editorlm_account_closures where account_id=%s', (owner,)).fetchone() == (1,)
                assert db.execute('select count(*) from public.credit_ledger where account_id=%s', (owner,)).fetchone() == (1,)
                state['preview_down'] = False
                final_page = client.get('/account/close')
                assert final_page.status_code == 200, (final_page.status_code, final_page.text)
                assert 'Cloud resource handling confirmation' in final_page.text, final_page.text
                # The web DB role still has no private finalization authority.
                with store.transaction() as tx:
                    # Resolve via readable catalogs: regprocedure name lookup
                    # itself needs USAGE on the deliberately inaccessible schema.
                    rights = tx.connection.execute("""select has_function_privilege(current_user,p.oid,'EXECUTE')
                      from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                      where n.nspname='editorlm_private' and p.proname='finalize_credit_account_closure'""").fetchall()
                    assert rights == [(False,)]
                from verify_subscription_upgrade import owner_call
                action=approval['review_id']
                finish_sql='select public.finish_editorlm_credit_account_closure(%s)'
                pending=owner_call(db,owner,finish_sql,(action,))
                assert pending['state']=='closing' and 'resource_confirmation_pending' in pending['blockers']
                for actor,operation in ((str(uuid4()),action),(owner,str(uuid4()))):
                    try:owner_call(db,actor,finish_sql,(operation,))
                    except psycopg.Error as error:assert error.diag.message_primary in {'closure_not_pending','closure_action_invalid'}
                    else:raise AssertionError('foreign finalization accepted')
                for caller in ('anon','service_role','editorlm_account_web','editorlm_payment_worker'):
                    try:
                        with db.transaction():
                            db.execute(sql.SQL('set local role {}').format(sql.Identifier(caller)))
                            db.execute(finish_sql,(action,))
                    except psycopg.errors.InsufficientPrivilege:pass
                    else:raise AssertionError('untrusted finalizer accepted')
                executions=[]
                completed=[]
                def execute(token,user,inventory_id,action_id,**kwargs):
                    assert (token,user,inventory_id,action_id)==('synthetic-owner',owner,pending['inventory_id'],action)
                    executions.append(inventory_id)
                    if completed:return completed[0]
                    # Synthetic controller evidence only; real completion and
                    # financial invariants are verified by the SQL functions.
                    digest=db.execute('select manifest_sha256 from editorlm_private.credit_closure_inventories where id=%s',
                                      (inventory_id,)).fetchone()[0]
                    receipt=db.execute("select editorlm_private.record_credit_closure_resources(%s,%s,%s,%s,%s,'[]'::jsonb,clock_timestamp(),repeat('b',64))",
                                       (owner,action,inventory_id,controller,digest)).fetchone()[0]
                    db.execute("insert into public.editorlm_incidents(operation_key,account_id,code) values(%s,%s,'synthetic_financial_review')",
                               ('late-closure-check:'+owner,owner))
                    completed.append(receipt|{'account_id':owner,'controller_id':controller})
                    return completed[0]
                fields=hidden_fields(final_page)
                assert fields['action_id']==action
                assert post('/account/close/continue',fields|{'scope':'delete_documents'}).status_code==403
                with patch('credit_closure_flow.execute_closure_step',side_effect=execute):
                    blocked=post('/account/close/continue',fields)
                    assert blocked.status_code==200 and 'Financial review' in blocked.text,blocked.text
                    assert 'Account closed.' not in blocked.text
                assert db.execute('select allowance_tokens-used_tokens from public.embedding_entitlements where account_id=%s',(owner,)).fetchone()==(400000001,)
                db.execute('update public.editorlm_incidents set resolved_at=clock_timestamp() where operation_key=%s',('late-closure-check:'+owner,))
                db.execute("create function editorlm_private.fail_closure_finish_test() returns trigger language plpgsql as $$ begin raise exception 'synthetic_finish_failure'; end $$")
                db.execute('create trigger zz_finish_failure after insert on editorlm_private.credit_closure_results for each row execute function editorlm_private.fail_closure_finish_test()')
                try:
                    with patch('credit_closure_flow.execute_closure_step',side_effect=execute):
                        failed=post('/account/close/continue',fields)
                        assert failed.status_code==503,failed.text
                    assert db.execute('select status from public.editorlm_accounts where id=%s',(owner,)).fetchone()==('closing',)
                    assert db.execute('select allowance_tokens-used_tokens from public.embedding_entitlements where account_id=%s',(owner,)).fetchone()==(400000001,)
                    assert db.execute('select count(*) from editorlm_private.credit_closure_results where account_id=%s',(owner,)).fetchone()==(0,)
                finally:
                    db.execute('drop trigger zz_finish_failure on editorlm_private.credit_closure_results')
                    db.execute('drop function editorlm_private.fail_closure_finish_test()')
                state['finish_lose']=True
                with patch('credit_closure_flow.execute_closure_step',side_effect=execute):
                    finished=post('/account/close/continue',fields)
                    assert finished.status_code==503 and 'Account closed.' in finished.text,finished.text
                    replay=post('/account/close/continue',fields)
                    assert replay.status_code==200 and '400.000001' in replay.text,replay.text
                first=owner_call(db,owner,finish_sql,(action,))
                assert owner_call(db,owner,finish_sql,(action,))==first
                assert first['cancelled_credit_units']=='400000001' and first['state']=='closed_auth_cleanup_pending'
                assert len(executions)==3
                assert db.execute('select count(*) from public.credit_ledger where account_id=%s',(owner,)).fetchone()==(2,)
                assert db.execute('select allowance_tokens-used_tokens from public.embedding_entitlements where account_id=%s',(owner,)).fetchone()==(0,)
                assert db.execute('select count(*) from editorlm_private.credit_closure_results where account_id=%s',(owner,)).fetchone()==(1,)
                assert db.execute('select count(*) from auth.users where id=%s',(owner,)).fetchone()==(1,)
        finally:
            db.execute(sql.SQL('drop owned by {}').format(sql.Identifier(role)))
            db.execute(sql.SQL('drop role {}').format(sql.Identifier(role)))
    print('PASS local credit closure website encrypted consent and authenticated SQL recovery')
    print('PASS manual owner closure finalization preserves resource blockers, rolls back late failure and recovers committed cancellation without duplicate debits')


if __name__ == '__main__':
    from local_postgres_test import disposable_connection_budget
    with disposable_connection_budget(sys.argv[2]):
        main()
