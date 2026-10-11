"""Resource projection through real plan gates, with synthetic paid-right rows.

This isolates the cloud-resource adapter. It is not an end-to-end purchase or
Azure resize test. The temporary rights function is restored by SQL rollback.
"""
from uuid import uuid4

import psycopg
from psycopg.types.json import Jsonb


def verify_addon_cloud_resources(db,manage):
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    with db.transaction(force_rollback=True):
        owner,track,plan=str(uuid4()),str(uuid4()),str(uuid4())
        db.execute('insert into auth.users(id,email,email_confirmed_at) values(%s,%s,clock_timestamp())',(owner,owner+'@example.invalid'))
        db.execute("update public.editorlm_accounts set status='active' where id=%s",(owner,))
        manage('select public.admin_put_editorlm_track(%s,%s,true,true,0,%s,%s)',(track,'Synthetic addon resources',str(uuid4()),'Synthetic resource track'))
        for resource,price in (('addon-small-test','40'),('addon-large-test','80')):
            manage("select public.admin_put_editorlm_credit_rate('machine',%s,%s,true,0,%s,%s)",
                (resource,price,str(uuid4()),'Synthetic resource rate'))
        # The admin assignment API only grants trials. Use that supported base
        # fixture here; paid purchase admission is tested by the settlement probe.
        manage("select public.admin_put_editorlm_credit_plan(%s,%s,%s,'trial','100','day',14,array[]::text[],true,true,0,%s,%s,'cloud','addon-small-test',16)",
            (plan,track,'Synthetic cloud plan',str(uuid4()),'Synthetic cloud rights'))
        manage('select public.admin_assign_editorlm_plan(%s,%s,1,%s,%s)',(owner,plan,str(uuid4()),'Synthetic cloud assignment'))
        # Replace only the already separately tested paid-rights boundary,
        # preserving real plan admission and resource/provisioning functions.
        db.execute('create table editorlm_private.test_addon_resource_rights(account_id uuid,preparation_id uuid,kind text,offer jsonb,paid_end timestamptz,retrying boolean)')
        db.execute("""create or replace function editorlm_private.paid_addon_rights(p_owner uuid,p_at timestamptz default statement_timestamp())
          returns table(preparation_id uuid,kind text,offer jsonb,paid_end timestamptz,retrying boolean)
          language sql stable security definer set search_path=pg_catalog as $$
          select preparation_id,kind,offer,paid_end,retrying from editorlm_private.test_addon_resource_rights where account_id=p_owner $$""")
        def insert(kind,offer):
            db.execute("insert into editorlm_private.test_addon_resource_rights values(%s,%s,%s,%s,clock_timestamp()+interval '1 day',false)",
                (owner,str(uuid4()),kind,Jsonb(offer)))
        def offer():return scalar('select editorlm_private.machine_provisioning_offer(%s)',(owner,))
        def allowed(resource,disk):return scalar('select editorlm_private.machine_plan_access_allowed(%s,%s,%s)',(owner,resource,disk))
        before=offer();assert (before['resource'],before['disk_gib'])==('addon-small-test',16)
        insert('storage',dict(storage_gib=32));insert('compute',dict(machine_resource='addon-large-test'))
        upgraded=offer()
        assert (upgraded['resource'],upgraded['disk_gib'])==('addon-large-test',48)
        assert all(upgraded[key]==before[key] for key in ('account_id','assignment_id','plan_id','plan_revision'))
        assert allowed('addon-large-test',48) and allowed('addon-small-test',48)
        assert not allowed('addon-large-test',49) and not allowed('foreign-resource',16)
        assert not scalar('select editorlm_private.machine_plan_access_allowed(%s,%s,%s)',(str(uuid4()),'addon-large-test',48))
        with db.transaction(force_rollback=True):
            insert('compute',dict(machine_resource='another-resource'))
            try:
                with db.transaction():offer()
            except psycopg.Error as error:assert error.diag.message_primary=='addon_resource_conflict'
            else:raise AssertionError('conflicting paid resources selected silently')
        db.execute("delete from editorlm_private.test_addon_resource_rights where kind='compute'")
        assert offer()['resource']=='addon-small-test' and not allowed('addon-large-test',48)
        db.execute('delete from editorlm_private.test_addon_resource_rights')
        assert offer()==before and not allowed('addon-small-test',48)
        manage("select public.admin_grant_editorlm_credits(%s,'100',clock_timestamp()+interval '1 day',%s,%s)",
            (owner,str(uuid4()),'Synthetic retained disk admission balance'))
        verify_storage_policy(db,owner,insert,manage)
    print('PASS cloud add-on resource projection preserves base identity and running base size, expands only paid quota, rejects conflicts and returns to base after synthetic rights end')


def verify_storage_policy(db,owner,insert,manage):
    """Actual controller client -> HTTP -> constrained SQL, no Azure calls."""
    from contextlib import contextmanager
    import hashlib
    from pathlib import Path
    import sys
    from types import SimpleNamespace
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from machine_billing import MachineBillingService,MachineControllers,register_machine_billing
    sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'infrastructure'/'azure'))
    from workspace_billing_client import MachineBillingClient
    from workspace_billing import BillingDenied,BillingUnavailable
    controller,workspace,instance=(str(uuid4()) for _ in range(3))
    db.execute("insert into editorlm_private.machine_billing_bindings(workspace_id,account_id,controller_id,instance_id,resource,disk_gib,target,enabled) values(%s,%s,%s,%s,'addon-small-test',48,'dedicated-test',true)",
        (workspace,owner,controller,instance))
    before=db.execute('select to_jsonb(b) from editorlm_private.machine_billing_bindings b where account_id=%s',(owner,)).fetchone()[0]
    ledger=db.execute('select count(*) from public.credit_ledger').fetchone()[0]
    @contextmanager
    def transaction():
        try:
            with db.transaction():
                db.execute('set local role editorlm_account_web')
                yield SimpleNamespace(connection=db,allow=lambda *args:True)
        finally:db.execute('reset role')
    controllers=MachineControllers(((hashlib.sha256(('a'*43).encode()).hexdigest(),controller),))
    service=MachineBillingService(SimpleNamespace(ledger_unit='microcredits',transaction=transaction),controllers)
    app=FastAPI();register_machine_billing(app,service)
    route='/internal/cloud-billing/storage-policy'
    headers={'Authorization':'Bearer '+'a'*43}
    payload=dict(account_id=owner,workspace_id=workspace,instance_id=instance,binding_revision=before['revision'])
    with TestClient(app) as http:
        class Bridge:
            lose_disk_reply=False
            def call(self,method,url,*,headers,body):
                assert method=='POST' and url in {'https://test-account.editorlm.com'+route,
                    'https://test-account.editorlm.com/internal/cloud-billing/observe-disk'}
                selected=url.removeprefix('https://test-account.editorlm.com')
                reply=http.post(selected,headers=headers,json=body)
                if self.lose_disk_reply and selected.endswith('/observe-disk') and reply.status_code==200:
                    self.lose_disk_reply=False
                    raise RuntimeError('synthetic lost committed disk receipt')
                return reply.status_code,dict(reply.headers),reply.json()
        client=MachineBillingClient('https://test-account.editorlm.com','a'*43,target='dedicated-test',http=Bridge())
        def read():return client.storage_policy(controller,owner,workspace,instance,before['revision'])
        first=read()
        assert first['quota_gib']==16 and first['registered_disk_gib']==48
        current=manage('select public.admin_get_editorlm_storage_warning_policy()',())['current']
        assert first['warnings']==current['definition']|{'revision':current['revision']}
        with db.transaction(force_rollback=True):
            changed=manage('select public.admin_put_editorlm_storage_warning_policy(%s,%s,%s,%s)',
                (current['revision'],Jsonb(dict(first_percent=63,final_percent=87)),str(uuid4()),'Synthetic warning delivery'))
            next_policy=read()
            assert next_policy['warnings']==dict(revision=changed['revision'],first_percent=63,final_percent=87)
            assert first['warnings']==current['definition']|{'revision':current['revision']}
            assert next_policy['quota_gib']==first['quota_gib'] and next_policy['binding_revision']==first['binding_revision']
        insert('storage',dict(storage_gib=32))
        assert read()['quota_gib']==48
        db.execute("delete from editorlm_private.test_addon_resource_rights where kind='storage'")
        assert read()['quota_gib']==16
        # Very large valid quotas stay integer GiB. Conversion to bytes belongs
        # to an exact integer consumer, never JSON floating-point arithmetic.
        insert('storage',dict(storage_gib=2147483631))
        assert read()['quota_gib']==2147483647
        db.execute("delete from editorlm_private.test_addon_resource_rights where kind='storage'")
        for field in ('account_id','workspace_id','instance_id'):
            assert http.post(route,headers=headers,json=payload|{field:str(uuid4())}).status_code==403
        assert http.post(route,headers=headers,json=payload|{'binding_revision':before['revision']+1}).status_code==403
        assert http.post(route,headers=headers,json=payload|{'controller_id':controller}).status_code==400
        for extra in ({'Origin':'https://test-account.editorlm.com'},{'Cookie':'session=test'}):
            assert http.post(route,headers=headers|extra,json=payload).status_code==403
        assert http.post(route,json=payload).status_code==403
        def denial():
            try:read()
            except BillingDenied:return
            raise AssertionError('ineligible storage policy accepted')
        db.execute('update editorlm_private.machine_billing_bindings set enabled=false where account_id=%s',(owner,))
        denial()
        db.execute('update editorlm_private.machine_billing_bindings set enabled=true where account_id=%s',(owner,))
        db.execute("update public.editorlm_accounts set status='suspended' where id=%s",(owner,));denial()
        db.execute("update public.editorlm_accounts set status='active' where id=%s",(owner,))
        db.execute('update public.editorlm_plan_assignments set revoked_at=clock_timestamp() where account_id=%s',(owner,));denial()
        db.execute('update public.editorlm_plan_assignments set revoked_at=null where account_id=%s',(owner,))
        # Conflicting rights do not silently fall back to the base quota.
        insert('storage',dict(storage_gib=16));insert('storage',dict(storage_gib=32))
        try:read()
        except BillingUnavailable:pass
        else:raise AssertionError('conflicting storage rights accepted')
        db.execute('delete from editorlm_private.test_addon_resource_rights')
        assert read()['quota_gib']==16
        verify_disk_observation(db,client,http,headers,controller,payload,before,transaction)
    assert db.execute('select to_jsonb(b) from editorlm_private.machine_billing_bindings b where account_id=%s',(owner,)).fetchone()[0]==before
    assert db.execute('select count(*) from public.credit_ledger').fetchone()[0]==ledger
    for role in ('anon','authenticated','service_role','editorlm_payment_worker','editorlm_payment_monitor'):
        assert db.execute("select has_function_privilege(%s,'editorlm_web.machine_storage_policy(uuid,uuid,uuid,uuid,integer)','execute')",(role,)).fetchone()[0] is False
    print('PASS current storage quota through controller HTTP and restricted SQL: exact binding, downgrade without changing capacity, denial, conflicts and no ledger writes')


def verify_disk_observation(db,client,http,headers,controller,payload,binding,transaction):
    """Real constrained SQL receipt, limited to an already observed disk."""
    from workspace_billing import BillingUnavailable, BillingDenied
    route='/internal/cloud-billing/observe-disk'
    value=payload|dict(disk_gib=binding['disk_gib'],disk_unique_id=str(uuid4()),
        disk_id='/subscriptions/'+str(uuid4())+'/resourceGroups/synthetic-test/providers/Microsoft.Compute/disks/editorlm-ws-'+payload['workspace_id'][:8]+'-data')
    def count():return db.execute('select count(*) from editorlm_private.machine_disk_observations where account_id=%s',(payload['account_id'],)).fetchone()[0]
    assert count()==0, 'planned registration cannot synthesize physical evidence'
    def admission():return db.execute('select editorlm_private.machine_plan_access_allowed(%s,%s,%s)',
        (payload['account_id'],binding['resource'],binding['disk_gib'])).fetchone()[0]
    assert admission() is False
    reserve=dict(id=str(uuid4()),account_id=payload['account_id'],workspace_id=payload['workspace_id'],
        instance_id=payload['instance_id'],cycle_id=str(uuid4()),hour_number=0,resource=binding['resource'])
    def reserve_hour():
        with transaction() as tx:
            return tx.connection.execute('select editorlm_web.reserve_machine_credit_hour(%s,%s,%s,%s,%s,%s,%s,%s)',
                (controller,*(reserve[k] for k in ('id','account_id','workspace_id','instance_id','cycle_id','hour_number','resource')))).fetchone()[0]
    assert reserve_hour()=={'error':'entitlement_required'}
    client.http.lose_disk_reply=True
    try:client.observe_disk(controller,value)
    except BillingUnavailable:pass
    else:raise AssertionError('lost disk receipt was reported as received')
    assert count()==1
    first=client.observe_disk(controller,value)
    assert first==client.observe_disk(controller,value) and count()==1
    assert first==value|dict(controller_id=controller,recorded_at=first['recorded_at'])
    for change in ({'account_id':str(uuid4())},{'instance_id':str(uuid4())},
                   {'binding_revision':payload['binding_revision']+1},{'disk_gib':value['disk_gib']+1},
                   {'disk_unique_id':str(uuid4())},{'disk_id':value['disk_id'].replace('synthetic-test','other-test')}):
        assert http.post(route,headers=headers,json=value|change).status_code==403
        assert count()==1
    db.execute('update editorlm_private.machine_billing_bindings set enabled=false where account_id=%s',(payload['account_id'],))
    try:client.observe_disk(controller,value)
    except BillingDenied:pass
    else:raise AssertionError('disabled disk binding accepted')
    db.execute('update editorlm_private.machine_billing_bindings set enabled=true where account_id=%s',(payload['account_id'],))
    assert admission() is True
    held=reserve_hour()
    assert held.get('state')=='reserved',held
    with transaction() as tx:
        assert tx.connection.execute('select editorlm_web.admit_machine_start(%s,%s,%s)',
            (controller,payload['account_id'],reserve['id'])).fetchone()[0]['admitted'] is True
        released=tx.connection.execute('select editorlm_web.finish_machine_credit_hour(%s,%s,%s,0,true)',
            (controller,payload['account_id'],reserve['id'])).fetchone()[0]
        assert released['state']=='released' and released['charged_credit_units']=='0'
    # Evidence for the old incarnation/revision cannot authorize another one.
    for change in ('revision=revision+1',"instance_id='"+str(uuid4())+"'"):
        with db.transaction(force_rollback=True):
            db.execute('update editorlm_private.machine_billing_bindings set '+change+' where account_id=%s',(payload['account_id'],))
            assert admission() is False
    with db.transaction(force_rollback=True):
        db.execute('update public.editorlm_plan_assignments set revoked_at=clock_timestamp() where account_id=%s',(payload['account_id'],))
        assert admission() is False
    for statement in ('update editorlm_private.machine_disk_observations set disk_gib=disk_gib+1',
                      'delete from editorlm_private.machine_disk_observations',
                      'truncate editorlm_private.machine_disk_observations'):
        try:
            with db.transaction():db.execute(statement)
        except psycopg.Error as error:assert error.diag.message_primary=='machine_disk_observation_immutable'
        else:raise AssertionError('saved physical evidence changed')
    signature='editorlm_web.record_machine_disk_observation(uuid,uuid,uuid,uuid,integer,text,uuid,integer)'
    for role in ('anon','authenticated','service_role','editorlm_payment_worker','editorlm_payment_monitor','editorlm_account_web'):
        assert db.execute("select has_table_privilege(%s,'editorlm_private.machine_disk_observations','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')",(role,)).fetchone()[0] is False
        assert db.execute('select has_function_privilege(%s,%s,\'execute\')',(role,signature)).fetchone()[0] is (role=='editorlm_account_web')
    assert client.observe_disk(controller,value)==first
    verify_retained_binding(db,client,controller,value,binding,transaction)
    print('PASS physical disk observation receipt through controller HTTP and restricted SQL: exact binding, immutable evidence, lost response, retained capacity only')


def verify_retained_binding(db,client,controller,observation,binding,transaction):
    """Signed bind SQL plus the real controller HTTP disk/quota boundaries."""
    import secrets
    from account_deployment import AccountDeployment
    from machine_provisioning import validate_provisioning
    from machine_provisioning_auth import VerifiedProvisioningIdentity
    from machine_provisioning_proof import ProvisioningProof
    deployment=AccountDeployment('credits-new-azure','d'*20,'https://test-account.editorlm.com','microcredits')
    key=secrets.token_hex(32)
    signer=ProvisioningProof(deployment,'disk-test',key)
    identity=VerifiedProvisioningIdentity(controller,observation['account_id'])
    retained={key:observation[key] for key in ('disk_id','disk_unique_id','disk_gib')}
    with db.transaction(force_rollback=True):
        db.execute('insert into editorlm_private.machine_provisioning_keys values(%s,%s,%s,%s,true)',
            ('disk-test',bytes.fromhex(key),signer.audience,[controller]))
        offer=db.execute('select editorlm_private.machine_provisioning_offer(%s)',(observation['account_id'],)).fetchone()[0]
        request=dict(operation_id=str(uuid4()),workspace_id=observation['workspace_id'],instance_id=str(uuid4()),
            assignment_id=offer['assignment_id'],resource=offer['resource'],disk_gib=observation['disk_gib'],
            expected_revision=binding['revision'],retained_disk=retained)
        def bind(value):
            validate_provisioning('bind',value)
            signed=signer.sign(identity,'bind',value)
            with transaction() as tx:
                return tx.connection.execute('select editorlm_web.bind_machine_workspace(%s,%s)',signed).fetchone()[0]
        for bad in (dict(request,retained_disk=retained|{'disk_unique_id':str(uuid4())}),
                    dict(request,retained_disk=retained|{'disk_id':retained['disk_id'].replace('synthetic-test','other-test')}),
                    {k:v for k,v in request.items() if k!='retained_disk'}):
            try:bind(bad)
            except psycopg.Error as error:assert error.diag.message_primary=='machine_binding_conflict'
            else:raise AssertionError('unproven larger disk was bound')
        first=bind(request)
        assert first==bind(request), 'lost bind reply must recover the same immutable operation'
        assert first['disk_gib']==observation['disk_gib'] and first['revision']==binding['revision']+1
        assert db.execute('select editorlm_private.machine_plan_access_allowed(%s,%s,%s)',
            (identity.account_id,request['resource'],request['disk_gib'])).fetchone()[0] is False
        current=observation|dict(instance_id=request['instance_id'],binding_revision=first['revision'])
        client.observe_disk(controller,current)
        assert db.execute('select editorlm_private.machine_plan_access_allowed(%s,%s,%s)',
            (identity.account_id,request['resource'],request['disk_gib'])).fetchone()[0] is True
        quota=client.storage_policy(controller,identity.account_id,request['workspace_id'],request['instance_id'],first['revision'])
        assert quota['quota_gib']==16 and quota['registered_disk_gib']==48
        # Same-incarnation growth uses a new signed binding only after current
        # hours close. Synthetic paid rights are the only replaced boundary;
        # binding, policy, observation and ledger functions remain real SQL.
        db.execute("insert into editorlm_private.test_addon_resource_rights values(%s,%s,'storage',%s,clock_timestamp()+interval '1 day',false)",
            (identity.account_id,str(uuid4()),Jsonb(dict(storage_gib=96))))
        hour,cycle=str(uuid4()),str(uuid4())
        with transaction() as tx:
            held=tx.connection.execute('select editorlm_web.reserve_machine_credit_hour(%s,%s,%s,%s,%s,%s,0,%s)',
                (controller,hour,identity.account_id,request['workspace_id'],request['instance_id'],cycle,request['resource'])).fetchone()[0]
            assert held['state']=='reserved'
        growth={k:v for k,v in request.items() if k!='retained_disk'}
        growth.update(operation_id=str(uuid4()),disk_gib=112,expected_revision=first['revision'])
        try:bind(growth)
        except psycopg.Error as error:assert error.diag.message_primary=='machine_binding_conflict'
        else:raise AssertionError('disk binding changed with an open financial hour')
        with transaction() as tx:
            released=tx.connection.execute('select editorlm_web.finish_machine_credit_hour(%s,%s,%s,0,true)',
                (controller,identity.account_id,hour)).fetchone()[0]
            assert released['state']=='released' and released['charged_credit_units']=='0'
        grown=bind(growth)
        assert grown==bind(growth) and grown['instance_id']==first['instance_id']
        assert grown['revision']==first['revision']+1 and grown['disk_gib']==112
        policy=client.storage_policy(controller,identity.account_id,request['workspace_id'],request['instance_id'],grown['revision'])
        assert policy['quota_gib']==112 and policy['registered_disk_gib']==112
        evidence=current|dict(binding_revision=grown['revision'],disk_gib=112)
        assert client.observe_disk(controller,evidence)['disk_gib']==112
        db.execute('delete from editorlm_private.test_addon_resource_rights where account_id=%s',(identity.account_id,))
        policy=client.storage_policy(controller,identity.account_id,request['workspace_id'],request['instance_id'],grown['revision'])
        assert policy['quota_gib']==16 and policy['registered_disk_gib']==112
    print('PASS retained disk rebind after quota downgrade: signed exact prior evidence, stable replay, fresh instance assertion and unchanged logical quota')
    print('PASS same-instance disk growth registration: signed replay, closed-hour requirement, fresh policy and physical receipt without extra charges')
