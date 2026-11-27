"""Real populated-schema rehearsal on two caller-owned disposable localhost DBs."""
import json
from pathlib import Path
import secrets
import subprocess
import sys
from uuid import uuid4

import psycopg
from psycopg import sql

from public_trial_schema import ROOT, build, old_baseline, apply, preflight, function_inventory, PREVIOUS_ID, PREVIOUS_SHA, READ_SIGNATURE, PREVIOUS_READ_SHA

AUTH = """create schema auth; create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
create function auth.role() returns text language sql stable as $$ select auth.jwt()->>'role' $$;
grant usage on schema auth to anon,authenticated,service_role;"""


def snapshot(db):
    tables=('auth.users','public.editorlm_accounts','public.embedding_entitlements','public.credit_ledger',
            'public.editorlm_plan_assignments','public.editorlm_trial_activations','public.editorlm_free_allocations',
            'public.embedding_requests','public.editorlm_request_allocations','editorlm_private.ocr_credit_jobs',
            'editorlm_private.ocr_credit_allocations','editorlm_private.machine_credit_hours','editorlm_private.machine_credit_allocations',
            'public.account_capability_entitlements','public.editorlm_admins','public.embedding_service_config')
    return {table:db.execute(sql.SQL("select coalesce(jsonb_agg(row order by row::text),'[]'::jsonb) from (select to_jsonb(t)-'unmetered' row from {} t) x").format(sql.Identifier(*table.split('.')))).fetchone()[0] for table in tables}


def exercise(base, candidate):
    package=build(base,candidate)
    actor,member,track,plan=(str(uuid4()) for _ in range(4))
    for who in (actor,member):
        base.execute('insert into auth.users values(%s,%s,now())',(who,who+'@example.invalid'))
        base.execute("update public.editorlm_accounts set status='active' where id=%s",(who,))
    base.execute('insert into public.editorlm_admins(account_id) values(%s)',(actor,))
    def call(statement,args=(),role='authenticated'):
        with base.transaction():
            base.execute(sql.SQL('set local role {}').format(sql.Identifier(role)))
            base.execute("select set_config('request.jwt.claims',%s,true)",(json.dumps(dict(sub=actor,role=role,aal='aal2')),))
            return base.execute(statement,args).fetchone()[0]
    def rpc(function,**args):
        return call(sql.SQL('select public.{}({})').format(sql.Identifier(function),sql.SQL(',').join(
            sql.SQL('{} => %s').format(sql.Identifier('p_'+key)) for key in args)),tuple(args.values()))
    rpc('admin_put_editorlm_track',id=track,name='Existing cloud',public=True,active=True,expected_revision=0,
        action_id=str(uuid4()),reason='Synthetic old track')
    for kind,resource,credits in [('embedding','text-embedding-3-large','30'),('ocr','azure-read','300'),('machine','standard','40')]:
        rpc('admin_put_editorlm_credit_rate',kind=kind,resource=resource,credits=credits,enabled=True,
            expected_revision=0,action_id=str(uuid4()),reason='Synthetic old rate')
    rpc('admin_put_editorlm_credit_plan',id=plan,track_id=track,name='Existing trial',kind='trial',credits='200',
        duration_unit='month',duration_count=1,capability_ids=[],public=True,active=True,expected_revision=0,
        action_id=str(uuid4()),reason='Synthetic old plan',deployment='cloud',machine_resource='standard',disk_gib=32)
    rpc('admin_assign_editorlm_plan',account_id=member,plan_id=plan,expected_revision=1,action_id=str(uuid4()),reason='Synthetic existing access')
    rpc('admin_grant_editorlm_credits',account_id=member,credits='200',expires_at='2030-01-01T00:00:00Z',action_id=str(uuid4()),reason='Synthetic existing credit')
    request=str(uuid4())
    held=call('select public.reserve_embedding_request(%s,%s,1000,1,%s,null)',(member,request,'a'*64),'service_role')
    attempt=held['attempt_id']
    call('select public.begin_embedding_dispatch(%s,%s,%s)',(member,request,attempt),'service_role')
    ocr=str(uuid4())
    base.execute("select editorlm_private.reserve_ocr_credit(%s,%s,%s,4,'azure-read','synthetic','northeurope','he')",(ocr,member,'b'*64))
    base.execute('select editorlm_private.dispatch_ocr_credit(%s,%s)',(member,ocr))
    machine=str(uuid4())
    base.execute("select editorlm_private.reserve_machine_credit_hour(%s,%s,%s,%s,%s,0,'standard')",
                 (machine,member,str(uuid4()),str(uuid4()),str(uuid4())))
    before=snapshot(base)
    try:
        apply(base,package,local_test=True,inject_failure=True)
    except RuntimeError as error:
        assert str(error)=='synthetic_update_failure'
    else: raise AssertionError('injected late failure must abort installation')
    assert snapshot(base)==before
    with base.transaction():
        assert preflight(base,package)=='ready'
    first=apply(base,package,local_test=True)
    assert first['replayed'] is False and snapshot(base)==before
    replay=apply(base,package,local_test=True)
    assert replay['replayed'] is True and snapshot(base)==before
    print('PASS populated credit update preserves identities plans grants consent ledger and all in-flight funding; late failure rolls back and replay is inert')
    call("select public.complete_embedding_request(%s,%s,%s,900,'measured')",(member,request,attempt),'service_role')
    base.execute("select editorlm_private.finish_ocr_credit(%s,%s,3,'delivered',%s)",(member,ocr,'c'*64))
    base.execute('select editorlm_private.finish_machine_credit_hour(%s,%s,1800000000,false)',(member,machine))
    assert call("select coalesce(jsonb_agg(x),'[]'::jsonb) from public.reconcile_editorlm_credit() x",role='service_role')==[]
    # The same connection prepared this function before closure; replacing in
    # place must not leave an old-OID route around the new cloud gate.
    base.execute('prepare old_cloud_gate(uuid) as select editorlm_private.machine_provisioning_offer($1)')
    rpc('admin_put_editorlm_cloud_availability',enabled=False,expected_revision=1,action_id=str(uuid4()),reason='Synthetic closed service')
    assert base.execute(sql.SQL('execute old_cloud_gate({})').format(sql.Literal(member))).fetchone()[0]=={'error':'machine_access_disabled'}
    print('PASS held embedding OCR and machine work settles after upgrade and an existing prepared caller honors cloud closure')
    # Reproduce the exact already-deployed v1 getter, not a relaxed schema.
    # PostgREST runs STABLE RPCs in read-only transactions; account locking in
    # v1 made the cloud choice disappear after successful registration.
    old_read=package['previous_update_sql'].replace(
        "  -- PostgREST executes STABLE RPCs in a read-only transaction. Authorization\n"
        "  -- for this read must not take the account's write lock.\n"
        "  if not editorlm_private.active_verified_account(auth.uid()) then raise exception 'account_inactive'; end if;",
        '  perform editorlm_private.active_account(auth.uid());')
    candidate.execute(old_read)
    assert function_inventory(candidate,{'public.get_editorlm_cloud_availability'})[READ_SIGNATURE]['definition_sha256']==PREVIOUS_READ_SHA
    candidate.execute('insert into editorlm_private.schema_updates(id,content_sha256,installed_by) values(%s,%s,current_user)',(PREVIOUS_ID,PREVIOUS_SHA))
    preserved=snapshot(candidate)
    assert preflight(candidate,package)=='ready-previous'
    try:apply(candidate,package,local_test=True,inject_failure=True)
    except RuntimeError as error:assert str(error)=='synthetic_update_failure'
    else:raise AssertionError('followup_failure_must_roll_back')
    assert preflight(candidate,package)=='ready-previous'
    assert apply(candidate,package,local_test=True)['replayed'] is False
    assert snapshot(candidate)==preserved
    candidate.execute('insert into auth.users values(%s,%s,now())',(member,member+'@example.invalid'))
    candidate.execute("update public.editorlm_accounts set status='active' where id=%s",(member,))
    with candidate.transaction():
        candidate.execute('set transaction read only')
        candidate.execute('set local role authenticated')
        candidate.execute("select set_config('request.jwt.claims',%s,true)",(json.dumps(dict(sub=member,role='authenticated',aal='aal1')),))
        assert candidate.execute('select public.get_editorlm_cloud_availability()').fetchone()[0]['enabled'] is True
    print('PASS exact deployed v1 follow-up rolls back or replays safely and authenticated cloud availability works in a read-only PostgREST transaction')
    target=ROOT/'.test-runtime/desktop-public-trial/public-trial-schema-update.json'
    target.write_text(json.dumps(package,indent=2),encoding='utf-8')
    print('Prepared fingerprinted schema package:',package['sha256'])


def main():
    if len(sys.argv)!=2 or not sys.argv[1].isdigit() or not 1024<=int(sys.argv[1])<=65535:
        raise ValueError('localhost_port_required')
    params=dict(host='127.0.0.1',port=int(sys.argv[1]),user='postgres',password='',sslmode='disable',autocommit=True,connect_timeout=15)
    prefix='editorlm_billing_test_'+secrets.token_hex(8)
    names=(prefix+'_credits',prefix+'_candidate')
    previous=old_baseline()
    current=subprocess.run(['node','-e',"require('./scripts/prepare-accounts-baseline.cjs').prepareBaseline(process.cwd(),{ledgerUnit:'microcredits'}).then(x=>process.stdout.write(x.sql))"],
        cwd=ROOT,capture_output=True,text=True,encoding='utf-8',check=True,timeout=60).stdout
    with psycopg.connect(**params,dbname='postgres') as manager:
        made=[]
        try:
            for name,baseline in zip(names,(previous,current)):
                manager.execute(sql.SQL('create database {}').format(sql.Identifier(name))); made.append(name)
                with psycopg.connect(**params,dbname=name) as database:
                    database.execute(AUTH); database.execute(baseline)
            with psycopg.connect(**params,dbname=names[0]) as base, psycopg.connect(**params,dbname=names[1]) as candidate:
                exercise(base,candidate)
        finally:
            for name in reversed(made): manager.execute(sql.SQL('drop database {}').format(sql.Identifier(name)))


if __name__=='__main__': main()
