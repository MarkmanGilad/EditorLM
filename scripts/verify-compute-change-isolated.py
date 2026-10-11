"""Real owner/controller HTTP and SQL for resizing; all cloud responses synthetic.

Only the paid-addon-rights boundary uses synthetic rows. Plan gates, signed
binding, scoped policy reads, credit reservation and settlement are real. This
is not a Paddle checkout or a live Azure acceptance test.
"""
from contextlib import contextmanager
import hashlib
import json
from pathlib import Path
import re
import secrets
import subprocess
import sys
import time
from types import SimpleNamespace
from uuid import uuid4

import httpx
import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb
from fastapi import FastAPI
from fastapi.testclient import TestClient

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'gateway/account-service'))
sys.path.insert(0,str(ROOT/'infrastructure/azure'))
from account_deployment import AccountDeployment
from auth_provider import AuthProvider
from machine_billing import MachineBillingService,MachineControllers,register_machine_billing
from machine_provisioning import MachineProvisioningService,register_machine_provisioning
from machine_provisioning_auth import MachineProvisioningAuth
from machine_provisioning_proof import ProvisioningProof
from web_app import SafeRequests
from workspace_billing_client import MachineBillingClient
from test_workspace_compute_change import ComputeChangeTests
from test_workspace_disk_growth import DiskGrowthTests
from test_workspace_billing import USER,CONTROLLER,HOUR_US
from test_workspace_registration import OWNER


def verify(db,manage,*,archived=False):
    track,plan=str(uuid4()),str(uuid4())
    manage('select public.admin_put_editorlm_track(%s,%s,true,true,0,%s,%s)',
           (track,'Synthetic compute change',str(uuid4()),'Local compute test'))
    for resource,price in (('standard','40'),('large','80')):
        manage("select public.admin_put_editorlm_credit_rate('machine',%s,%s,true,0,%s,%s)",
               (resource,price,str(uuid4()),'Local compute rate'))
    manage("select public.admin_put_editorlm_credit_plan(%s,%s,%s,'trial','100','day',14,array[]::text[],true,true,0,%s,%s,'cloud','standard',16)",
           (plan,track,'Synthetic compute plan',str(uuid4()),'Local compute plan'))
    manage('select public.admin_assign_editorlm_plan(%s,%s,1,%s,%s)',(USER,plan,str(uuid4()),'Local compute assignment'))
    manage("select public.admin_grant_editorlm_credits(%s,'100',clock_timestamp()+interval '1 day',%s,%s)",
           (USER,str(uuid4()),'Local compute test balance'))
    # Paid settlement has its own acceptance probe. Keep that boundary explicit
    # here rather than synthesizing payment-provider events in this test.
    db.execute('create table editorlm_private.test_compute_rights(account_id uuid,preparation_id uuid,kind text,offer jsonb,paid_end timestamptz,retrying boolean)')
    db.execute("""create or replace function editorlm_private.paid_addon_rights(p_owner uuid,p_at timestamptz default statement_timestamp())
      returns table(preparation_id uuid,kind text,offer jsonb,paid_end timestamptz,retrying boolean)
      language sql stable security definer set search_path=pg_catalog as $$
      select preparation_id,kind,offer,paid_end,retrying from editorlm_private.test_compute_rights where account_id=p_owner $$""")
    @contextmanager
    def transaction():
        try:
            with db.transaction():
                db.execute('set local role editorlm_account_web')
                yield SimpleNamespace(connection=db,allow=lambda *args:True)
        finally:db.execute('reset role')
    store=SimpleNamespace(ledger_unit='microcredits',transaction=transaction)
    token='a'*43
    controllers=MachineControllers(((hashlib.sha256(token.encode()).hexdigest(),CONTROLLER),))
    deployment=AccountDeployment('credits-new-azure','abcdefghijklmnopqrst','https://test-account.editorlm.com','microcredits')
    def identity(request):
        assert str(request.url)==deployment.supabase_origin+'/auth/v1/user'
        if request.headers.get('authorization')!='Bearer '+OWNER:return httpx.Response(401,json={})
        return httpx.Response(200,json=dict(id=USER,email='compute@example.invalid',email_confirmed_at='now'))
    provider=AuthProvider(deployment.supabase_origin+'/auth/v1','sb_publishable_fixture',deployment.web_origin,USER,
                          'fixture-secret',deployment=deployment,transport=httpx.MockTransport(identity))
    signer=ProvisioningProof(deployment,'compute-test-key','ab'*32)
    db.execute('insert into editorlm_private.machine_provisioning_keys values(%s,%s,%s,%s,true)',
               ('compute-test-key',bytes.fromhex('ab'*32),signer.audience,[CONTROLLER]))
    app=FastAPI();app.add_middleware(SafeRequests,origin=deployment.web_origin)
    register_machine_billing(app,MachineBillingService(store,controllers))
    register_machine_provisioning(app,MachineProvisioningService(store,MachineProvisioningAuth(controllers,provider,deployment),signer))
    case=DiskGrowthTests() if archived else ComputeChangeTests()
    case.setUp()
    if archived:
        case.archived_tier_fixture();case.resize_calls=[]
    try:
        with TestClient(app,base_url=deployment.web_origin) as browser:
            class Bridge:
                lose_bind=False
                def call(self,method,url,*,headers,body):
                    assert method=='POST' and url.startswith(deployment.web_origin+'/internal/cloud-')
                    path=url.removeprefix(deployment.web_origin)
                    reply=browser.post(path,headers=headers,json=body)
                    # Inject a synchronized controller clock. Windows' Python
                    # and PostgreSQL wall-clock APIs can differ by microseconds;
                    # production's future-timestamp rejection stays unchanged.
                    current_us=db.execute('select floor(extract(epoch from clock_timestamp())*1000000)::bigint').fetchone()[0]
                    case.now=max(case.now,current_us)
                    if self.lose_bind and path.endswith('/bind') and reply.status_code==200:
                        self.lose_bind=False
                        raise TimeoutError('synthetic reply lost after binding commit')
                    return reply.status_code,dict(reply.headers),reply.json()
            bridge=Bridge()
            client=MachineBillingClient(deployment.web_origin,token,target='dedicated-test',http=bridge)
            record=case.store.read(USER);compute=record['billingCompute']
            offer=client.provisioning_offer(OWNER)
            initial=client.bind_workspace(OWNER,dict(operation_id=str(uuid4()),workspace_id=record['workspaceId'],
                instance_id=compute['instanceId'],assignment_id=offer['assignment_id'],resource='standard',disk_gib=16,expected_revision=0))
            record['billingRegistration']={'schemaVersion':1,'current':initial,'pending':None}
            # The pre-existing physical-machine fixture used a synthetic
            # account service. Seed its current caches from this SQL service;
            # two different revision-one definitions must never be reconciled
            # by weakening the production immutable-policy checks.
            record['billingGracePolicy']=client.grace_policy(USER,record['workspaceId'],compute['instanceId'])
            record['billingIdlePolicy']=client.idle_policy(USER,record['workspaceId'],compute['instanceId'])
            case.store._write_record(record)
            case.accounts=client;case.now=int(time.time()*1_000_000);case.restart()
            for kind,value in (('compute',dict(machine_resource='large')),('storage',dict(storage_gib=32))):
                db.execute("insert into editorlm_private.test_compute_rights values(%s,%s,%s,%s,clock_timestamp()+interval '1 day',false)",
                           (USER,str(uuid4()),kind,Jsonb(value)))
            assert client.provisioning_offer(OWNER)['disk_gib']==48
            bridge.lose_bind=True;case.patch_lost=True;case.resize_lost=True
            assert case.launch()=={'action':'wait'}
            intent=case.store.read(USER)['operation']['intent']
            assert db.execute('select resource,disk_gib,revision from editorlm_private.machine_billing_bindings where account_id=%s',(USER,)).fetchone()==('large',48,2)
            assert case.patch_calls==case.resize_calls==[]
            assert case.launch()=={'action':'reconcile'}
            assert case.power.tick(USER)=={'action':'grown' if archived else 'wait'}
            # Replayed binding authorization does not override a disabled
            # current binding when the VM step has yet to be dispatched.
            db.execute('update editorlm_private.machine_billing_bindings set enabled=false where account_id=%s',(USER,))
            assert case.launch()=={'action':'denied'} and case.resize_calls==[]
            db.execute('update editorlm_private.machine_billing_bindings set enabled=true where account_id=%s',(USER,))
            if archived:
                bridge.lose_bind=True
                assert case.launch()=={'action':'wait'}
                case.lost=True
                assert case.launch()=={'action':'reconcile'}
                case.restart();assert case.power.tick(USER)['action']=='continue'
                restored=case.store.read(USER)
                assert restored['generation']==2 and restored['billingCompute']['instanceId']!=compute['instanceId']
                assert restored['billingComputeHistory'][-1]['resource']=='standard'
                assert restored['billingCompute']['resource']=='large' and restored['billingCompute']['diskGiB']==48
                assert restored['diskUniqueId']==USER
                assert restored['billingRegistration']['current']['revision']==3
                assert len(case.patch_calls)==1 and case.resize_calls==[]
                assert len(case.calls)==1 and case.calls[0][0]=='PUT'
                assert not any(r['type']=='Microsoft.Compute/disks' for r in case.calls[0][2]['properties']['template']['resources'])
                assert case.store.read(USER)['billingDiskGrowthLast']['receipt']['operation_id']==intent['operation_id']
            else:
                assert case.launch()=={'action':'reconcile'}
                case.restart();assert case.power.tick(USER)=={'action':'configured'}
                launched=case.launch()
                assert launched['action']=='continue', launched
                assert len(case.patch_calls)==len(case.resize_calls)==1
                assert case.store.read(USER)['billingRegistration']['current']['operation_id']==intent['operation_id']
            assert db.execute('select count(*) from editorlm_private.machine_binding_operations where controller_id=%s and operation_id=%s',
                              (CONTROLLER,intent['operation_id'])).fetchone()[0]==1
            held=case.store.read(USER)['billing']['current']['receipt']
            assert held['reserved_credit_units']=='80000000' and held['state']=='reserved'
            case.now=case.store.read(USER)['billing']['current']['start']+HOUR_US//4
            case.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/deallocated'}]
            assert case.power.tick(USER)['action']=='closed'
            assert db.execute('select used_tokens,reserved_tokens from public.embedding_entitlements where account_id=%s',(USER,)).fetchone()==(20000000,0)
            assert db.execute("select count(*) from public.credit_ledger where account_id=%s and kind='machine_usage'",(USER,)).fetchone()[0]==1
            mode='archived' if archived else 'stopped'
            print('PASS '+mode+' tier and disk change through owner-authenticated HTTP and restricted SQL; lost replies do not repeat provider writes; revoked binding blocks continuation; next hour reserves 80 credits and 15 minutes settle once at 20 credits')
    finally:
        case.doCleanups();provider.close()


def main():
    if (len(sys.argv) not in (2,3) or len(sys.argv)==3 and sys.argv[2]!='archived'
            or not sys.argv[1].isdigit() or not 1024<=int(sys.argv[1])<=65535):
        raise ValueError('localhost_port_required')
    params=dict(host='127.0.0.1',hostaddr='127.0.0.1',port=sys.argv[1],user='postgres',password='',sslmode='disable',connect_timeout=15)
    name='editorlm_billing_test_'+secrets.token_hex(8)+'_credits'
    assert re.fullmatch('editorlm_billing_test_[a-f0-9]{16}_credits',name)
    baseline=subprocess.run(['node','-e',
        "require('./scripts/prepare-accounts-baseline.cjs').prepareBaseline(process.cwd(),{ledgerUnit:'microcredits'}).then(x=>process.stdout.write(x.sql)).catch(()=>process.exit(1))"],
        cwd=ROOT,capture_output=True,text=True,encoding='utf8',timeout=30,check=True).stdout
    with psycopg.connect(**params,dbname='postgres',autocommit=True) as manager:
        manager.execute(sql.SQL('create database {}').format(sql.Identifier(name)))
        try:
            with psycopg.connect(**params,dbname=name,autocommit=True) as db:
                db.execute("""create schema auth;
                    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
                    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
                    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
                    create function auth.role() returns text language sql stable as $$ select auth.jwt()->>'role' $$;
                    grant usage on schema auth to anon,authenticated,service_role;""")
                db.execute(baseline)
                db.execute('insert into auth.users values(%s,%s,clock_timestamp())',(USER,'compute@example.invalid'))
                db.execute("update public.editorlm_accounts set status='active' where id=%s",(USER,))
                db.execute('insert into public.editorlm_admins(account_id) values(%s)',(USER,))
                def manage(statement,args=()):
                    try:
                        with db.transaction():
                            db.execute('set local role authenticated')
                            db.execute("select set_config('request.jwt.claims',%s,true)",(json.dumps(dict(sub=USER,role='authenticated',aal='aal2')),))
                            return db.execute(statement,args).fetchone()[0]
                    finally:db.execute('reset role')
                verify(db,manage,archived=len(sys.argv)==3)
        finally:manager.execute(sql.SQL('drop database {} with (force)').format(sql.Identifier(name)))


if __name__=='__main__':main()
