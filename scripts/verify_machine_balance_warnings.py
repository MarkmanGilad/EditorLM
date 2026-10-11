"""Actual local credit reservations, rates and expiry for the warning estimate."""
from uuid import uuid4
from psycopg.types.json import Jsonb
from credit_usage_warnings import snapshot, machine_balance_notice


def verify(db,manage,owner):
    read='select public.get_current_editorlm_credit_usage_warnings()'
    assert manage(read)['machine_balance']=={'status':'not_applicable'}
    policy=manage('select public.admin_get_editorlm_credit_warning_policy()')['current']
    manage('select public.admin_put_editorlm_credit_warning_policy(%s,%s,%s,%s)',
           (policy['revision'],Jsonb(policy['definition']|dict(remaining_minutes=120)),str(uuid4()),'Local two-hour boundary'))
    track,plan=str(uuid4()),str(uuid4())
    def rate(resource,credits,expected,enabled=True):
        return manage("select public.admin_put_editorlm_credit_rate('machine',%s,%s,%s,%s,%s,%s)",
                      (resource,credits,enabled,expected,str(uuid4()),'Local warning rate'))
    rate('warning-standard','40',0)
    manage('select public.admin_put_editorlm_track(%s,%s,true,true,0,%s,%s)',
           (track,'Warning fixture',str(uuid4()),'Local track'))
    manage("select public.admin_put_editorlm_credit_plan(%s,%s,%s,'trial','80','day',14,array[]::text[],true,true,0,%s,%s,'cloud','warning-standard',16)",
           (plan,track,'Warning trial',str(uuid4()),'Local cloud plan'))
    manage('select public.admin_assign_editorlm_plan(%s,%s,1,%s,%s)',(owner,plan,str(uuid4()),'Local cloud access'))
    manage("select public.admin_grant_editorlm_credits(%s,'80',clock_timestamp()+interval '1 day',%s,%s)",
           (owner,str(uuid4()),'Local spendable funds'))
    exact=manage(read)['machine_balance']
    assert exact==dict(status='estimated',basis='plan',resource='warning-standard',rate_revision=1,
                      hourly_units='40000000',available_units='80000000',reserved_units='0',threshold_reached=False),exact
    reservation,workspace,instance,cycle=(str(uuid4()) for _ in range(4))
    receipt=db.execute("select editorlm_private.reserve_machine_credit_hour(%s,%s,%s,%s,%s,0,'warning-standard')",
                       (reservation,owner,workspace,instance,cycle)).fetchone()[0]
    assert 'error' not in receipt,receipt
    held=manage(read)['machine_balance']
    assert held['available_units']=='40000000' and held['reserved_units']=='40000000' and held['threshold_reached'] is True
    rate('warning-standard','80',1)
    changed=manage(read)['machine_balance']
    assert changed['hourly_units']=='80000000' and changed['rate_revision']==2
    assert db.execute('select reserved_units,rate_revision from editorlm_private.machine_credit_hours where id=%s',
                      (reservation,)).fetchone()==(40000000,1)
    db.execute('select editorlm_private.finish_machine_credit_hour(%s,%s,0,true)',(owner,reservation))
    rate('warning-standard','40',2)
    assert manage(read)['machine_balance']['threshold_reached'] is False
    boundary_reservation=str(uuid4())
    db.execute("select editorlm_private.reserve_machine_credit_hour(%s,%s,%s,%s,%s,1,'warning-standard')",
               (boundary_reservation,owner,workspace,instance,cycle))
    db.execute('select editorlm_private.finish_machine_credit_hour(%s,%s,1,false)',(owner,boundary_reservation))
    boundary=manage(read)['machine_balance']
    assert boundary['available_units']=='79999999' and boundary['threshold_reached'] is True,boundary
    manage("select public.admin_grant_editorlm_credits(%s,'0.000001',clock_timestamp()+interval '1 day',%s,%s)",
           (owner,str(uuid4()),'Restore exact local threshold'))
    assert manage(read)['machine_balance']['threshold_reached'] is False
    # Expired but not yet swept grants never buy extra estimated time; reading
    # warnings does not itself post expiry, mutate balances or consume credit.
    manage("select public.admin_grant_editorlm_credits(%s,'10',clock_timestamp()+interval '1 second',%s,%s)",
           (owner,str(uuid4()),'Short-lived synthetic funding'))
    db.execute('select pg_sleep(1.1)')
    before=db.execute('select allowance_tokens,used_tokens,reserved_tokens from public.embedding_entitlements where account_id=%s',(owner,)).fetchone()
    assert before[0]-before[1]==90000000 and before[2]==0,before
    assert manage(read)['machine_balance']['available_units']=='80000000'
    assert db.execute('select allowance_tokens,used_tokens,reserved_tokens from public.embedding_entitlements where account_id=%s',(owner,)).fetchone()==before
    rate('warning-large','80',0)
    controller=str(uuid4())
    db.execute("insert into editorlm_private.machine_billing_bindings(workspace_id,account_id,controller_id,instance_id,resource,disk_gib,target,enabled) values(%s,%s,%s,%s,'warning-large',16,'dedicated-test',true)",
               (workspace,owner,controller,instance))
    registered=manage(read)
    assert registered['machine_balance']['basis']=='registered'
    assert registered['machine_balance']['resource']=='warning-large'
    assert registered['machine_balance']['threshold_reached'] is True
    assert '80 credits per hour' in machine_balance_notice(snapshot(registered),'en')
    selected=manage('select public.admin_get_editorlm_credit_warning_policy()')['current']
    manage('select public.admin_put_editorlm_credit_warning_policy(%s,%s,%s,%s)',
           (selected['revision'],Jsonb(selected['definition']|dict(remaining_minutes=60)),str(uuid4()),'Local configured threshold'))
    assert manage(read)['machine_balance']['threshold_reached'] is False
    rate('warning-large','80',1,False)
    assert manage(read)['machine_balance']=={'status':'unavailable'}
    db.execute('update editorlm_private.machine_billing_bindings set enabled=false where account_id=%s',(owner,))
    assert manage(read)['machine_balance']=={'status':'unavailable'}
    for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
        assert db.execute("select has_function_privilege(%s,'editorlm_private.credit_machine_balance(uuid,timestamptz,integer)','execute')",(role,)).fetchone()[0] is False
    print('PASS machine balance warning SQL: exact threshold, held time, current rate, expiry, registered tier and missing authority')
