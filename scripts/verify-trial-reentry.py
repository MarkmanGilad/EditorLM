"""Fresh binding after completed trial removal; real signed HTTP/SQL, no cloud."""
from contextlib import contextmanager
from datetime import timedelta
import hashlib
from pathlib import Path
import sys
from types import SimpleNamespace
from uuid import uuid4

from psycopg.types.json import Jsonb
from fastapi import FastAPI
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'gateway/account-service'))
from account_deployment import AccountDeployment
from auth_provider import AuthProvider, AuthFault
from machine_billing import MachineControllers
from machine_provisioning_auth import MachineProvisioningAuth
from machine_provisioning_proof import ProvisioningProof
from machine_provisioning import MachineProvisioningService, register_machine_provisioning
sys.path.insert(0,str(ROOT/'infrastructure/azure'))
from workspace_billing_client import MachineBillingClient
from workspace_billing import BillingUnavailable, BillingConflict


def verify(db,account,history,plan,advance,claim,accept,at,current,controller,personal):
    def one(sql,args=()): return db.execute(sql,args).fetchone()[0]
    at(6); owner=account()
    db.execute('update editorlm_private.machine_billing_bindings set enabled=true where account_id=%s',(owner[0],))
    case=plan(owner,history(owner))['case']
    notice=advance(case['id'])['notice'];claim(notice['id']);accept(notice['id']);at(7)
    history(owner)  # Recheck full history at physical removal, not only at notice time.
    old=one('select editorlm_private.credit_closure_binding(%s)',(owner[0],))
    inventory,action=str(uuid4()),str(uuid4())
    resources=[dict(id='/subscriptions/test/resourceGroups/test/providers/Microsoft.Compute/disks/docs',kind='documents_disk'),
               dict(id=owner[1],kind='workspace')]
    manifest=dict(controller_id=controller,workspace_id=owner[1],resources=resources)
    db.execute('insert into editorlm_private.credit_closure_inventories values(%s,%s,%s,%s,%s,%s,%s,%s)',
        (inventory,owner[0],Jsonb(old),Jsonb(manifest),'a'*64,'b'*64,current[0],current[0]+timedelta(minutes=10)))
    one('select editorlm_private.begin_trial_resource_removal(%s,%s,%s,%s)',(case['id'],action,inventory,'c'*64))
    one('select editorlm_private.finish_trial_resource_removal(%s,%s,%s,%s)',
        (action,'c'*64,Jsonb([dict(row,state='deleted') for row in resources]),'d'*64))
    target=AccountDeployment('credits-new-azure','a'*20,'https://billing-test.editorlm.com','microcredits')
    proof=ProvisioningProof(target,'trial-reentry-test','cd'*32)
    db.execute('insert into editorlm_private.machine_provisioning_keys values(%s,%s,%s,%s,true)',
        (proof.key_id,bytes.fromhex('cd'*32),proof.audience,[controller]))
    controllers=MachineControllers(((hashlib.sha256(('a'*43).encode()).hexdigest(),controller),))
    provider=object.__new__(AuthProvider)
    provider.auth_url=target.supabase_origin+'/auth/v1';provider.web_origin=target.web_origin
    token='owner_'+('b'*40)
    def verified(value):
        if value!=token:raise AuthFault('authentication_rejected')
        return {'id':owner[0]}
    provider.verified_user=verified
    @contextmanager
    def transaction():
        with db.transaction():
            db.execute('set local role editorlm_account_web')
            yield SimpleNamespace(connection=db,allow=lambda *args:True)
    service=MachineProvisioningService(SimpleNamespace(ledger_unit='microcredits',transaction=transaction),
        MachineProvisioningAuth(controllers,provider,target),proof)
    original=service.execute;lost=[False]
    def execute(*args):
        result=original(*args)
        if args[2]=='bind' and result[0]==200 and lost[0]:
            lost[0]=False;raise RuntimeError('synthetic response lost after binding commit')
        return result
    service.execute=execute
    app=FastAPI();register_machine_provisioning(app,service)
    with TestClient(app) as http:
        class LocalHTTP:
            def call(self,method,url,*,headers,body):
                assert method=='POST' and url.startswith(target.web_origin+'/internal/cloud-provisioning/')
                reply=http.post(url[len(target.web_origin):],json=body,headers=headers)
                return reply.status_code,dict(reply.headers),reply.json()
        root=MachineBillingClient(target.web_origin,'a'*43,target='dedicated-test',http=LocalHTTP())
        path='/internal/cloud-provisioning/bind'
        headers={'Authorization':'Bearer '+'a'*43,'X-EditorLM-Owner-Authorization':'Bearer '+token}
        # An old deletion receipt never grants a fresh trial or entitlement.
        reply=http.post('/internal/cloud-provisioning/offer',json={},headers=headers)
        assert reply.status_code==402,reply.text
        db.execute("insert into editorlm_private.credit_rate_versions(kind,resource,revision,rate_units,basis_quantity,measure) "
                   "values('machine','synthetic-machine',1,40000000,3600000000,'microseconds')")
        db.execute("insert into editorlm_private.credit_rates values('machine','synthetic-machine',1,true)")
        db.execute("insert into public.editorlm_plan_assignments(id,account_id,plan_id,plan_revision,starts_at,ends_at,source) "
            "values(%s,%s,%s,1,now()-interval '1 minute',now()+interval '30 days','admin')",
            (str(uuid4()),owner[0],personal))
        offer=root.provisioning_offer(token)
        intent=dict(operation_id=str(uuid4()),workspace_id=str(uuid4()),instance_id=str(uuid4()),
            assignment_id=offer['assignment_id'],resource=offer['resource'],disk_gib=offer['disk_gib'],
            expected_revision=old['revision'],replaces_trial_removal=action)
        for change in ({'replaces_trial_removal':str(uuid4())},{'workspace_id':owner[1]},
                       {'instance_id':owner[2]},{'expected_revision':old['revision']+1}):
            reply=http.post(path,json=intent|change,headers=headers)
            assert reply.status_code==409,(change,reply.text)
        assert http.post(path,json=intent,headers={'Authorization':headers['Authorization']}).status_code==403
        assert http.post(path,json=intent,headers=headers|{'X-EditorLM-Owner-Authorization':'Bearer '+'z'*43}).status_code==403
        assert http.post(path,json=intent|{'retained_disk':{}},headers=headers).status_code==400
        unchanged=one('select to_jsonb(a) from public.editorlm_accounts a where id=%s',(owner[0],))
        lost[0]=True
        try:root.bind_workspace(token,intent)
        except BillingUnavailable:pass
        else:raise AssertionError('lost binding response exposed success')
        receipt=root.bind_workspace(token,intent)
        assert receipt['workspace_id']==intent['workspace_id'] and receipt['revision']==old['revision']+1
        assert one('select count(*) from editorlm_private.machine_binding_operations where operation_id=%s',
            (intent['operation_id'],))==1
        assert one('select to_jsonb(a) from public.editorlm_accounts a where id=%s',(owner[0],))==unchanged
        assert one('select count(*) from auth.users where id=%s',(owner[0],))==1
        assert one('select state from editorlm_private.trial_retention_cases where id=%s',(case['id'],))=='deleted'
        assert one('select editorlm_private.credit_closure_binding(%s)',(owner[0],))['workspace_id']==intent['workspace_id']
        another=intent|dict(operation_id=str(uuid4()),workspace_id=str(uuid4()),instance_id=str(uuid4()),expected_revision=receipt['revision'])
        try:root.bind_workspace(token,another)
        except BillingConflict:pass
        else:raise AssertionError('same deletion receipt replaced a second environment')
        assert root.bind_workspace(token,intent)==receipt
    for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_trial_notifier'):
        assert one("select has_function_privilege(%s,'editorlm_private.trial_reentry_allowed(uuid,uuid,uuid,jsonb)','execute')",(role,)) is False
    print('PASS owner-authenticated trial reentry requires new entitlement and exact completed deletion, replaces one binding once, recovers lost receipts and preserves Auth/account history')
