"""Synthetic unified-trial checks on the caller-owned disposable local database."""
import json
from uuid import uuid4
from psycopg import sql
from psycopg.types.json import Jsonb


def verify(db, admin, *, website_checker=None):
    from trial_identity import TrialIdentity
    def call(statement, args=(), *, who=admin, role='authenticated', aal='aal2'):
        with db.transaction():
            db.execute(sql.SQL('set local role {}').format(sql.Identifier(role)))
            db.execute("select set_config('request.jwt.claims',%s,true)", (json.dumps(dict(sub=who,role=role,aal=aal)),))
            return db.execute(statement,args).fetchone()[0]
    def rpc(function, **args):
        statement=sql.SQL('select public.{}({})').format(sql.Identifier(function),sql.SQL(',').join(
            sql.SQL('{} => %s').format(sql.Identifier('p_'+key)) for key in args))
        return call(statement,tuple(args.values()))
    def current(who): return call('select public.get_current_editorlm_credit_billing()',who=who)

    identities=TrialIdentity('synthetic',{'synthetic':b'x'*32})
    track, plan, user, free_user, controller=(str(uuid4()) for _ in range(5))
    for who in (user,free_user):
        db.execute('insert into auth.users values(%s,%s,now())',(who,who+'@example.invalid'))
    rpc('admin_put_editorlm_track',id=track,name='Unified synthetic',public=True,active=True,
        expected_revision=0,action_id=str(uuid4()),reason='Synthetic unified track')
    rpc('admin_put_editorlm_credit_rate',kind='machine',resource='standard',credits='40',enabled=True,
        expected_revision=0,action_id=str(uuid4()),reason='Synthetic cloud rate')
    ocr_revision=db.execute("select revision from editorlm_private.credit_rates where kind='ocr' and resource='azure-read'").fetchone()[0]
    rpc('admin_put_editorlm_credit_rate',kind='ocr',resource='azure-read',credits='300',enabled=True,
        expected_revision=ocr_revision,action_id=str(uuid4()),reason='Synthetic OCR restoration')
    rpc('admin_put_editorlm_credit_plan',id=plan,track_id=track,name='One shared trial',kind='trial',credits='200',
        duration_unit='month',duration_count=1,capability_ids=[],public=True,active=True,expected_revision=0,
        action_id=str(uuid4()),reason='Synthetic unified plan',deployment='cloud',machine_resource='standard',disk_gib=32)
    revision=db.execute('select revision from editorlm_private.desktop_trial_policy').fetchone()[0]
    rpc('admin_put_editorlm_desktop_trial',plan_id=plan,target_credits='200',enabled=True,
        terms_version='public-trial-terms-v1',privacy_version='public-trial-privacy-v1',expected_revision=revision,
        action_id=str(uuid4()),reason='Synthetic unified registration',includes_cloud=True)
    assignments={}
    for who in (user,free_user):
        email=who+'@example.invalid'
        preview=call('select editorlm_web.preview_desktop_credit_trial(%s,%s)',(who,email),role='editorlm_account_web')
        assert {row['kind'] for row in preview['usage_rates']}=={'embedding','ocr','machine'}
        args=(who,email,str(uuid4()),'default',None,plan,1,preview['terms_version'],preview['privacy_version'],
              db.execute('select now()').fetchone()[0],Jsonb(identities.verified_identity(email)),identities.active_key)
        statement='select editorlm_web.activate_desktop_credit_trial('+','.join(['%s']*12)+')'
        result=call(statement,args,role='editorlm_account_web')
        assert call(statement,args,role='editorlm_account_web')==result
        assignments[who]=result['assignment_id']
        billing=current(who)
        assert billing['desktop_access'] and billing['trial_includes_cloud'] and billing['plan_active']
        assert billing['overview']['available_credit_units']=='200000000'
        assert db.execute('select count(*) from public.editorlm_plan_assignments where account_id=%s',(who,)).fetchone()[0]==1
    db.execute("insert into editorlm_private.machine_provisioning_keys values('unified',decode(repeat('31',32),'hex'),'synthetic',%s,true)",([controller],))
    bindings={}
    for who in (user,free_user):
        workspace,instance,cycle=(str(uuid4()) for _ in range(3))
        bindings[who]=(workspace,instance,cycle)
        db.execute("""insert into editorlm_private.machine_billing_bindings
            (workspace_id,account_id,controller_id,instance_id,resource,disk_gib,target,enabled)
            values(%s,%s,%s,%s,'standard',32,'dedicated-test',true)""",(workspace,who,controller,instance))
    def reserve(who,hour):
        request=str(uuid4()); workspace,instance,cycle=bindings[who]
        value=call('select editorlm_web.reserve_machine_credit_hour(%s,%s,%s,%s,%s,%s,%s,%s)',
            (controller,request,who,workspace,instance,cycle,hour,'standard'),role='editorlm_account_web')
        return request,value
    def finish(who,request,micros):
        return call('select editorlm_web.finish_machine_credit_hour(%s,%s,%s,%s,false)',
                    (controller,who,request,micros),role='editorlm_account_web')
    request,held=reserve(user,0)
    assert held['reserved_credit_units']=='40000000'
    assert current(user)['overview']['available_credit_units']=='160000000'
    assert finish(user,request,1_800_000_000)['charged_credit_units']=='20000000'
    assert current(user)['overview']['available_credit_units']=='180000000'
    print('PASS unified registration grants one identity one period and one shared balance for desktop and metered cloud')

    request,held=reserve(user,1)
    before=current(user)['overview']['available_credit_units']
    operation=str(uuid4())
    change=rpc('admin_put_editorlm_cloud_availability',enabled=False,expected_revision=1,action_id=operation,reason='Synthetic cloud closure')
    assert rpc('admin_put_editorlm_cloud_availability',enabled=False,expected_revision=1,action_id=operation,reason='Synthetic cloud closure')==change
    assert not call('select public.get_editorlm_cloud_availability()',who=user)['enabled']
    assert not call('select editorlm_web.machine_cloud_availability(%s)',(controller,),role='editorlm_account_web')['enabled']
    assert reserve(user,2)[1]=={'error':'entitlement_required'}
    assert call('select editorlm_web.admit_machine_start(%s,%s,%s)',(controller,user,request),role='editorlm_account_web')=={'error':'entitlement_required'}
    assert db.execute('select editorlm_private.machine_provisioning_offer(%s)',(user,)).fetchone()[0]=={'error':'machine_access_disabled'}
    assert current(user)['desktop_access'] and current(user)['overview']['available_credit_units']==before
    assert finish(user,request,900_000_000)['charged_credit_units']=='10000000'
    rpc('admin_put_editorlm_cloud_availability',enabled=True,expected_revision=2,action_id=str(uuid4()),reason='Synthetic cloud reopening')
    assert current(user)['overview']['available_credit_units']=='170000000'
    print('PASS cloud closure refuses direct provisioning reservation and admission while local entitlement and original settlement survive')

    for hour in range(5):
        request,held=reserve(free_user,hour)
        assert finish(free_user,request,3_600_000_000)['charged_credit_units']=='40000000'
    assert current(free_user)['overview']['available_credit_units']=='0'
    rpc('admin_set_editorlm_desktop_free_access',account_id=free_user,enabled=True,capability_ids=[],expected_revision=0,
        action_id=str(uuid4()),reason='Synthetic explicit free cloud grant',cloud_assignment_id=assignments[free_user])
    ledger=db.execute('select count(*) from public.credit_ledger where account_id=%s',(free_user,)).fetchone()[0]
    request,held=reserve(free_user,5)
    assert held['unmetered'] is True and held['reserved_credit_units']=='0'
    settled=finish(free_user,request,1_800_000_000)
    assert settled['unmetered'] and settled['charged_credit_units']=='0' and settled['measured_microseconds']=='1800000000'
    assert db.execute('select count(*) from public.credit_ledger where account_id=%s',(free_user,)).fetchone()[0]==ledger
    assert not current(free_user)['plan']['administrator_access']
    request,held=reserve(free_user,6)
    rpc('admin_set_editorlm_desktop_free_access',account_id=free_user,enabled=False,capability_ids=[],expected_revision=1,
        action_id=str(uuid4()),reason='Synthetic free grant revocation',cloud_assignment_id=assignments[free_user])
    assert call('select editorlm_web.admit_machine_start(%s,%s,%s)',(controller,free_user,request),role='editorlm_account_web')=={'error':'entitlement_required'}
    assert finish(free_user,request,0)['charged_credit_units']=='0'
    assert call("select coalesce(jsonb_agg(x),'[]'::jsonb) from public.reconcile_editorlm_credit() x",role='service_role')==[]
    print('PASS explicit unlimited cloud records measured use with zero balance and no fabricated money; revocation blocks queued free admission')
    if website_checker is not None:
        website_checker(call,admin,user,unified=True)
