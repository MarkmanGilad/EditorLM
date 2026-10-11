"""Real fresh SQL retention journal; localhost only, no mail or Azure calls."""
from concurrent.futures import ThreadPoolExecutor
import importlib.util
from datetime import timedelta
from pathlib import Path
import json
import re
import secrets
import subprocess
import sys
from uuid import uuid4
from unittest.mock import patch

import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb
from psycopg.conninfo import conninfo_to_dict

ROOT=Path(__file__).resolve().parents[1]


def main():
    if len(sys.argv)!=2 or not sys.argv[1].isdigit() or not 1024<=int(sys.argv[1])<=65535:
        raise ValueError('localhost_port_required')
    parameters=dict(host='127.0.0.1',hostaddr='127.0.0.1',port=sys.argv[1],user='postgres',password='',sslmode='disable',connect_timeout=15)
    name='editorlm_billing_test_'+secrets.token_hex(8)+'_credits'
    assert re.fullmatch('editorlm_billing_test_[a-f0-9]{16}_credits',name)
    baseline=subprocess.run(['node','-e',
        "require('./scripts/prepare-accounts-baseline.cjs').prepareBaseline(process.cwd(),{ledgerUnit:'microcredits'}).then(x=>process.stdout.write(x.sql)).catch(e=>{process.stderr.write(e.message);process.exit(1)})"],
        cwd=ROOT,capture_output=True,text=True,encoding='utf8',timeout=30,check=True).stdout
    with psycopg.connect(**parameters,dbname='postgres',autocommit=True) as manager:
        manager.execute(sql.SQL('create database {}').format(sql.Identifier(name)))
        try:
            with psycopg.connect(**parameters,dbname=name,autocommit=True) as db:
                db.execute("""create schema auth;
                    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
                    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
                    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
                    create function auth.role() returns text language sql stable as $$ select auth.jwt()->>'role' $$;
                    grant usage on schema auth to anon,authenticated,service_role;""")
                db.execute(baseline)
                # The installed product clock is server-owned. Only this fresh,
                # disposable fixture replaces its clock dependency to exercise
                # months of retention without changing any operating-system time.
                body=db.execute("select pg_get_functiondef('editorlm_private.trial_retention_now()'::regprocedure)").fetchone()[0]
                assert 'statement_timestamp()' in body and 'current_setting' not in body
                db.execute("""create or replace function editorlm_private.trial_retention_now() returns timestamptz
                    language sql stable set search_path=pg_catalog as $$ select current_setting('editorlm.test_retention_time')::timestamptz $$""")
                base=db.execute('select clock_timestamp()').fetchone()[0]
                track,trial,personal,controller=[str(uuid4()) for _ in range(4)]
                db.execute('insert into public.editorlm_tracks values(%s,%s,true,true,1)',(track,'Synthetic retention'))
                for plan,kind in ((trial,'trial'),(personal,'personal')):
                    db.execute('insert into public.editorlm_plans values(%s,%s,true,true,1)',(plan,track))
                    db.execute("""insert into public.editorlm_plan_versions(plan_id,revision,name,kind,tokens,duration_unit,duration_count,
                        capability_ids,deployment,machine_resource,disk_gib) values(%s,1,%s,%s,0,'day',14,'{}','cloud','synthetic-machine',16)""",
                        (plan,'Synthetic '+kind,kind))
                current=[base]
                def at(days):
                    current[0]=base+timedelta(days=days)
                    db.execute("select set_config('editorlm.test_retention_time',%s,false)",(current[0].isoformat(),))
                def one(statement,args=()):return db.execute(statement,args).fetchone()[0]
                def rejected(callback,expected):
                    try:callback()
                    except psycopg.Error as error:assert expected in error.diag.message_primary,error.diag.message_primary
                    else:raise AssertionError('expected rejection: '+expected)
                def account(identities=None):
                    user,workspace,instance=identities or [str(uuid4()) for _ in range(3)]
                    assignment=str(uuid4())
                    db.execute('insert into auth.users values(%s,%s,clock_timestamp())',(user,user+'@example.invalid'))
                    db.execute("update public.editorlm_accounts set status='active' where id=%s",(user,))
                    db.execute("""insert into public.editorlm_plan_assignments(id,account_id,plan_id,plan_revision,starts_at,ends_at,source)
                        values(%s,%s,%s,1,%s,%s,'signup')""",(assignment,user,trial,base-timedelta(days=14),base))
                    db.execute("""insert into editorlm_private.machine_billing_bindings(workspace_id,account_id,controller_id,instance_id,
                        resource,disk_gib,target) values(%s,%s,%s,%s,'synthetic-machine',16,'dedicated-test')""",
                        (workspace,user,controller,instance))
                    return user,workspace,instance,assignment
                def history(owner,*,project=False,source=False,complete=True,observed=None):
                    identity=str(uuid4());user,workspace,instance,_=owner
                    db.execute("""insert into editorlm_private.trial_workspace_history(id,account_id,controller_id,workspace_id,instance_id,
                        project_created,source_added,complete_history,observed_at,evidence_sha256)
                        values(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                        (identity,user,controller,workspace,instance,project,source,complete,observed or current[0],'a'*64))
                    return identity
                def plan(owner,proof=None):return one('select editorlm_private.plan_trial_retention(%s,%s)',(owner[0],proof))
                def advance(identity):return one('select editorlm_private.advance_trial_retention(%s)',(identity,))
                def claim(identity,route='b'*64):return one('select editorlm_private.claim_trial_retention_notice(%s,%s)',(identity,route))
                def accept(identity,route='b'*64,provider='synthetic-message'):
                    return one('select editorlm_private.accept_trial_retention_notice(%s,%s,%s)',(identity,route,provider))

                at(59);standard=account();case=plan(standard)['case'];case_id=case['id']
                assert case['mode']=='standard' and case['policy_revision']==1
                assert advance(case_id)['state']=='waiting'
                at(60);first=advance(case_id)['notice'];assert first['stage']==1 and first['lead_days']==30
                assert advance(case_id)['notice']['id']==first['id']
                assert claim(first['id'])['send_allowed'] is True
                assert claim(first['id'])['send_allowed'] is False
                rejected(lambda:claim(first['id'],'c'*64),'trial_retention_notice_conflict')
                one('select editorlm_private.mark_trial_notice_uncertain(%s,%s)',(first['id'],'b'*64))
                at(100);assert advance(case_id)['state']=='notice_pending'
                receipt=accept(first['id'])
                at(101);assert accept(first['id'])==receipt
                rejected(lambda:accept(first['id'],provider='different'),'trial_retention_notice_conflict')
                at(122);assert advance(case_id)['state']=='waiting'
                at(123);final=advance(case_id)['notice'];assert final['stage']==2 and final['lead_days']==7
                assert claim(final['id'])['send_allowed'] is True
                at(124);accept(final['id'],provider='synthetic-final')
                at(130);assert advance(case_id)['state']=='waiting'
                at(131);assert advance(case_id)['state']=='ready_for_resource_verification'
                print('PASS standard 90-day retention requires both accepted notices; late/uncertain mail extends retention and replay never extends twice')

                at(6);empty=account();empty_case=plan(empty,history(empty))['case'];assert empty_case['mode']=='empty'
                empty_notice=advance(empty_case['id'])['notice'];assert empty_notice['lead_days']==1
                claim(empty_notice['id']);accept(empty_notice['id'])
                at(7);assert advance(empty_case['id'])['state']=='ready_for_resource_verification'
                for kwargs in ({'complete':False},{'project':True},{'source':True}):
                    owner=account();assert plan(owner,history(owner,**kwargs))['case']['mode']=='standard'
                owner=account();history(owner,project=True)
                assert plan(owner,history(owner))['case']['mode']=='standard'
                owner=account();selected=plan(owner,history(owner))['case']
                history(owner,source=True)
                assert advance(selected['id'])['state']=='cancelled'
                assert plan(owner)['case']['mode']=='standard'
                for bad in (current[0]-timedelta(seconds=91),current[0]+timedelta(seconds=1)):
                    owner=account();rejected(lambda:plan(owner,history(owner,observed=bad)),'trial_history_invalid')
                other=account();rejected(lambda:plan(other,history(empty)),'trial_history_invalid')
                rejected(lambda:db.execute('update editorlm_private.trial_workspace_history set complete_history=true'),'trial_history_immutable')
                print('PASS empty retention requires complete fresh bound history, never current disk emptiness; later positive activity cancels the shorter case')

                at(61);paid=account();paid_case=plan(paid)['case'];notice=advance(paid_case['id'])['notice']
                db.execute('update public.editorlm_accounts set ever_paid=true where id=%s',(paid[0],))
                assert claim(notice['id'])['send_allowed'] is False
                assert advance(paid_case['id'])['state']=='cancelled'
                assert 'paid_account' in plan(paid)['blockers']
                free=account();free_case=plan(free)['case']
                db.execute("""insert into public.editorlm_plan_assignments(id,account_id,plan_id,plan_revision,starts_at,ends_at,source)
                    values(%s,%s,%s,1,%s,%s,'admin')""",(str(uuid4()),free[0],personal,base,base+timedelta(days=180)))
                assert advance(free_case['id'])['state']=='cancelled'
                assert 'nontrial_entitlement' in plan(free)['blockers']
                extended=account();extended_case=plan(extended)['case']
                db.execute('update public.editorlm_plan_assignments set ends_at=%s where id=%s',(base+timedelta(days=70),extended[3]))
                assert advance(extended_case['id'])['state']=='cancelled'
                assert 'trial_active' in plan(extended)['blockers']
                print('PASS purchase, current free non-trial entitlement and trial extension cancel retention before another notice can dispatch')

                held=account();held_case=plan(held)['case'];held_notice=advance(held_case['id'])['notice']
                claim(held_notice['id'])
                db.execute('insert into public.editorlm_legal_holds(account_id,reason,actor_id,review_at) values(%s,%s,%s,%s)',
                           (held[0],'Synthetic legal hold',str(uuid4()),current[0]+timedelta(days=1)))
                assert 'legal_hold' in plan(held)['blockers']
                assert advance(held_case['id'])['state']=='cancelled'
                # An already accepted message may finish after a legal hold.
                # Its receipt remains true but cannot revive the cancelled case.
                accept(held_notice['id'])
                assert advance(held_case['id'])['state']=='cancelled'
                db.execute('update public.editorlm_legal_holds set released_at=%s where account_id=%s',(current[0],held[0]))
                renewed=plan(held)['case'];assert renewed['id']!=held_case['id']
                assert advance(renewed['id'])['notice']['id']!=held_notice['id']
                admin=account();db.execute('insert into public.editorlm_admins(account_id) values(%s)',(admin[0],))
                assert 'administrator' in plan(admin)['blockers']
                unverified=account();db.execute('update auth.users set email_confirmed_at=null where id=%s',(unverified[0],))
                assert 'identity_unverified' in plan(unverified)['blockers']
                unknown=account();db.execute('delete from editorlm_private.machine_billing_bindings where account_id=%s',(unknown[0],))
                assert 'workspace_unknown' in plan(unknown)['blockers']
                work=account()
                db.execute('update public.embedding_entitlements set allowance_tokens=100,reserved_tokens=1 where account_id=%s',(work[0],))
                assert 'unsettled_work' in plan(work)['blockers']
                print('PASS legal holds, administrator access, unknown identity/workspace and unsettled work prevent cleanup; late mail cannot revive a cancelled case')

                before=one('select delete_not_before from editorlm_private.trial_retention_cases where id=%s',(case_id,))
                policy=one('select definition from editorlm_private.cloud_retention_policy_versions where revision=1')
                policy['trial_retention_days']=120
                db.execute('insert into editorlm_private.cloud_retention_policy_versions values(2,%s,clock_timestamp(),%s,%s)',
                           (Jsonb(policy),admin[0],'Synthetic later policy'))
                assert plan(standard)['case']['policy_revision']==1
                assert one('select delete_not_before from editorlm_private.trial_retention_cases where id=%s',(case_id,))==before
                later=account();later_end=one('select clock_timestamp()')
                db.execute('update public.editorlm_plan_assignments set ends_at=%s where id=%s',(later_end,later[3]))
                assert plan(later)['case']['policy_revision']==2
                print('PASS policy changes affect later trial-end intervals without rewriting an existing deadline or its notice policy')

                at(61);parallel=account();case=plan(parallel)['case'];notice=advance(case['id'])['notice']
                def contender(_):
                    with psycopg.connect(**parameters,dbname=name,autocommit=True) as other:
                        other.execute("select set_config('editorlm.test_retention_time',%s,false)",(current[0].isoformat(),))
                        return other.execute('select editorlm_private.claim_trial_retention_notice(%s,%s)',(notice['id'],'b'*64)).fetchone()[0]
                with ThreadPoolExecutor(max_workers=2) as pool:results=list(pool.map(contender,range(2)))
                assert sorted(v['send_allowed'] for v in results)==[False,True]
                assert {v['notice']['id'] for v in results}=={notice['id']}
                print('PASS concurrent dispatchers receive exactly one send permission with the same durable notice ID')

                functions=['trial_retention_now()','trial_retention_state(uuid)','plan_trial_retention(uuid,uuid)',
                    'advance_trial_retention(uuid)','claim_trial_retention_notice(uuid,text)',
                    'mark_trial_notice_uncertain(uuid,text)','accept_trial_retention_notice(uuid,text,text)']
                for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
                    for function in functions:
                        assert one('select has_function_privilege(%s,%s,\'execute\')',(role,'editorlm_private.'+function)) is False
                    for table in ('trial_workspace_history','trial_retention_cases','trial_retention_notices'):
                        assert one("select has_table_privilege(%s,%s,'insert,update,delete,truncate')",(role,'editorlm_private.'+table)) is False
                rejected(lambda:db.execute((ROOT/'gateway/supabase/credit-trial-retention.sql').read_text(encoding='utf8')),
                         'trial_retention_requires_fresh_installation')
                print('PASS private trial journal denies direct public/web/worker mutation authority')
                spec=importlib.util.spec_from_file_location('trial_notice_probe',ROOT/'scripts/verify-trial-notifications.py')
                module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
                # Local Windows connection startup may exceed the production
                # health reader's two-second limit under test-suite load.
                # Retry connection establishment only: never a SQL operation,
                # committed claim, receipt, provider call, or unknown failure.
                connect=psycopg.connect
                def local_notice_connection(*args,**kwargs):
                    destination=conninfo_to_dict(args[0]) if args else kwargs
                    if destination.get('host')!='127.0.0.1' or destination.get('dbname')!=name:
                        raise ValueError('notice_fixture_connection_outside_local_database')
                    for attempt in range(3):
                        try:return connect(*args,**kwargs)
                        except psycopg.errors.ConnectionTimeout:
                            if attempt==2:raise
                with patch.object(psycopg,'connect',new=local_notice_connection):
                    module.verify(db,parameters,name,account,at,current)
                spec=importlib.util.spec_from_file_location('trial_notice_admin_probe',ROOT/'scripts/verify-trial-notice-admin.py')
                module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
                module.verify(db,account,plan,advance,claim,at,current)
                spec=importlib.util.spec_from_file_location('trial_removal_probe',ROOT/'scripts/verify-trial-removal.py')
                module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
                module.verify(db,account,history,plan,advance,claim,accept,at,current,personal,parameters,name)
                spec=importlib.util.spec_from_file_location('trial_resource_http_probe',ROOT/'scripts/verify-trial-resource-http.py')
                module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
                module.verify(db,account,history,plan,advance,claim,accept,at,current,controller)
                spec=importlib.util.spec_from_file_location('trial_reentry_probe',ROOT/'scripts/verify-trial-reentry.py')
                module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
                module.verify(db,account,history,plan,advance,claim,accept,at,current,controller,personal)
                spec=importlib.util.spec_from_file_location('legal_hold_admin_probe',ROOT/'scripts/verify-legal-hold-admin.py')
                module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
                module.verify(db,account,plan)
        finally:
            manager.execute(sql.SQL('drop database {} with (force)').format(sql.Identifier(name)))


if __name__=='__main__':main()
