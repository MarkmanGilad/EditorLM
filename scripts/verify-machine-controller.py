"""Local-only composition test: durable meter decisions against the real ledger."""
from copy import deepcopy
from datetime import datetime, timezone
from contextlib import ExitStack
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import re
import sys
import threading
import hmac
import time
from uuid import uuid4

import httpx

import psycopg
from psycopg import sql
from psycopg.conninfo import make_conninfo
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'infrastructure' / 'azure'))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'gateway' / 'account-service'))
from workspace_billing import MachineBilling, HOUR_US
from workspace_billing_client import MachineBillingClient
from workspace_registration import MachineRegistration, INTENT_FIELDS
from workspace_billing_observer import MachineObserver, new_compute_intent
from workspace_billing_power import BillingPower
from workspace_billing_azure_activity import read_receipt
from workspace_target import target as azure_target
from workspace import template as workspace_template
from flow_store import FlowStore
from machine_billing import MachineBillingService, MachineControllers, register_machine_billing
from account_deployment import AccountDeployment
from auth_provider import AuthProvider
from machine_provisioning_auth import MachineProvisioningAuth, VerifiedProvisioningIdentity
from machine_provisioning_proof import ProvisioningProof
from machine_provisioning import MachineProvisioningService, register_machine_provisioning, OWNER_HEADER
from web_app import SafeRequests


class Store:
    def __init__(self, user, workspace, controller):
        self.configuration = {'deploymentTarget':'dedicated-test','billingControllerId':controller,
                              'templateId':workspace,'billingMachineSizes':{'standard':'Standard_D2as_v5'}}
        self.configuration.update(sshPublicKey='ssh-ed25519 '+'a'*44,
            imageVersionId=azure_target(self.configuration).scope+'/providers/Microsoft.Compute/galleries/editorlmTestGallery/images/editorlmWorkspace/versions/2.6.48')
        self.lock = threading.RLock()
        self.serialized = json.dumps({'userId':user,'workspaceId':workspace,'coderOwnerId':controller,
                                     'vmName':'editorlm-ws-'+workspace[:8]})

    def read(self, user):
        value = json.loads(self.serialized)
        assert value['userId'] == user
        return value

    def save_billing_fields(self, value, fields):
        assert fields in ({'billing','billingHistory'},{'billingRegistration'},{'billingCompute'})
        with self.lock:
            current=self.read(value['userId'])
            assert current['workspaceId']==value['workspaceId']
            for field in fields:
                if field in value: current[field]=deepcopy(value[field])
                else: current.pop(field,None)
            self.serialized = json.dumps(current)

    def save_billing_grace_policy(self, value, expected):
        from workspace_billing_grace_policy import scope, forward
        with self.lock:
            current=self.read(value['userId'])
            identity=scope(current,self.configuration['billingControllerId'])
            assert current.get('billingGracePolicy')==expected and identity==scope(value,self.configuration['billingControllerId'])
            forward(expected,value['billingGracePolicy'],identity)
            current['billingGracePolicy']=deepcopy(value['billingGracePolicy'])
            self.serialized=json.dumps(current)

    def save_billing_idle_policy(self, value, expected):
        from workspace_billing_idle_policy import scope, forward
        with self.lock:
            current=self.read(value['userId'])
            identity=scope(current,self.configuration['billingControllerId'])
            assert current.get('billingIdlePolicy')==expected and identity==scope(value,self.configuration['billingControllerId'])
            forward(expected,value['billingIdlePolicy'],identity)
            current['billingIdlePolicy']=deepcopy(value['billingIdlePolicy'])
            self.serialized=json.dumps(current)

    def save_billing_power(self, value, expected):
        with self.lock:
            current=self.read(value['userId'])
            assert current['workspaceId']==value['workspaceId'] and current.get('operation')==expected
            assert expected is None or expected.get('kind')=='billing-power'
            current['operation']=deepcopy(value.get('operation'))
            if 'billingPowerLast' in value: current['billingPowerLast']=deepcopy(value['billingPowerLast'])
            self.serialized=json.dumps(current)

    def save_billing_restore(self, value, expected_compute):
        with self.lock:
            current=self.read(value['userId'])
            assert current['workspaceId']==value['workspaceId'] and current.get('operation') is None
            assert current['lifecycle']=='archived' and current['billingCompute']==expected_compute
            assert current['billing']['phase']=='closed'
            assert not any(current['billing'].get(key) for key in ('current','pending','queue'))
            assert all(current[key]==value[key] for key in ('diskId','diskUniqueId','filesystemUuid','diskContract'))
            for key in ('billingCompute','billingComputeHistory','vmName','generation','lifecycle','bootstrapped','status'):
                current[key]=deepcopy(value[key])
            self.serialized=json.dumps(current)


class SyntheticCloud:
    """Provider data only; production MachineObserver derives every proof."""
    def __init__(self, store, user, physical):
        self.store,self.user,self.physical=store,user,physical
        self.scope=azure_target(store.configuration).scope
        self.deployments=set()
        self.pending=set()
        self.vm_id='bf000000-0000-4000-8000-000000000099'
        self.writes=[]
        self.lose_write=False
        self.fail_start=False
        self.activity_events=[]
        self.activity_reads=0

    def start_billing_vm(self, name, request_id):
        record=self.store.read(self.user)
        assert request_id==record['operation']['id'] and name==record['billingCompute']['vmName']
        return self.call('POST',self.scope+'/providers/Microsoft.Compute/virtualMachines/'+name+'/start?api-version=2024-03-01')

    def read_start_activity(self, name, request_id, since_us, until_us):
        self.activity_reads+=1
        resource=self.scope+'/providers/Microsoft.Compute/virtualMachines/'+name
        return read_receipt(lambda path:(200,{}, {'value':deepcopy(self.activity_events)}),
                            azure_target(self.store.configuration),resource,request_id,since_us,until_us)

    def call(self, method, path, body=None):
        record=self.store.read(self.user)
        workspace=record['workspaceId']
        if path=='/workspaces/'+workspace:
            assert method=='GET'
            return {'id':workspace,'owner_id':record['coderOwnerId'],'template_id':self.store.configuration['templateId'],
                    'name':'integration-workspace','deleted':False,
                    'latest_build':{'id':workspace,'workspace_id':workspace,'job':{'status':'succeeded'}}}
        assert path.startswith(self.scope+'/providers/')
        resource=path.split('?')[0]
        if method!='GET':
            operation=record['operation']
            assert operation['phase']=='submitted' and operation['request']=={'method':method,'path':path,'body':body}
            assert record['billing']['current']['receipt']['state']=='reserved'
            assert method==('PUT' if operation['action']=='create' else 'POST')
            self.writes.append(deepcopy(operation))
            if operation['action']=='create':
                self.deployments.add(record['billingCompute']['deploymentName'])
                self.vm_id=str(uuid4())
                self.physical['instance_id']=record['billingCompute']['instanceId']
            if operation['action']=='start' and self.fail_start:
                self.fail_start=False
                self.activity_events=[{'resourceId':resource.removesuffix('/start'),
                    'subscriptionId':self.scope.split('/')[2],
                    'operationName':{'value':'Microsoft.Compute/virtualMachines/start/action'},
                    'category':{'value':'Administrative'},'operationId':str(uuid4()),'eventDataId':str(uuid4()),
                    'eventName':{'value':'EndRequest'},'status':{'value':'Failed'},'subStatus':{'value':'BadRequest'},
                    'eventTimestamp':datetime.fromtimestamp(operation['activity']['sinceUs']/1_000_000,timezone.utc).isoformat(),
                    'httpRequest':{'method':'POST','clientRequestId':operation['id']}}]
            else:
                self.physical['power']='running'
            if self.lose_write:
                self.lose_write=False
                raise RuntimeError('synthetic lost Azure acknowledgement')
            return 202,{},{}
        if '/Microsoft.Resources/deployments/' in resource:
            name=resource.rsplit('/',1)[1]
            if name not in self.deployments: return 404,{},None
            return 200,{}, {'id':resource,'properties':{'provisioningState':'Running' if name in self.pending else 'Succeeded'}}
        compute=record['billingCompute']
        root=self.scope+'/providers/Microsoft.Compute/'
        name=record.get('vmName') or compute['vmName']
        vm=root+'virtualMachines/'+name; disk=root+'disks/'+name+'-data'
        fresh={disk,root+'disks/'+name+'-os',
               self.scope+'/providers/Microsoft.Network/networkInterfaces/'+name+'-nic'}
        if not self.deployments and resource in fresh: return 404,{},None
        if self.physical['power']=='absent' and resource in fresh-{disk}: return 404,{},None
        tags={'product':'EditorLM','ownerId':self.user,'workspaceId':workspace,'billingInstanceId':self.physical['instance_id']}
        rendered={item['type']:item for item in workspace_template(billing={key:compute[key] for key in ('instanceId','vmSize','diskGiB')})['resources']}
        if resource==vm:
            if self.physical['power']=='absent': return 404,{},None
            return 200,{}, {'id':vm,'location':'israelcentral','tags':tags,'properties':{
                'vmId':self.vm_id,'provisioningState':'Succeeded',
                'hardwareProfile':rendered['Microsoft.Compute/virtualMachines']['properties']['hardwareProfile'],
                'storageProfile':{'dataDisks':[{'lun':0,'deleteOption':'Detach','managedDisk':{'id':disk}}]},
                'instanceView':{'statuses':[{'code':'PowerState/'+self.physical['power']}]}}}
        assert resource==disk
        return 200,{}, {'id':disk,'location':'israelcentral','tags':tags,'managedBy':vm if self.physical['power']!='absent' else None,
                        'properties':{'diskSizeGB':rendered['Microsoft.Compute/disks']['properties']['diskSizeGB'],
                                      'diskState':'Attached' if self.physical['power']!='absent' else 'Unattached',
                                      'provisioningState':'Succeeded','uniqueId':self.user}}


class AccountsTransport:
    def __init__(self, client):
        self.client = client
        self.unavailable = self.lose_reserve = self.lose_finish = self.lose_bind = False
        self.last_response = None
        self.before_bind = lambda body: None

    def call(self, method, url, *, headers, body):
        assert method=='POST' and any(url.startswith('https://test-account.editorlm.com/internal/'+prefix+'/')
                                     for prefix in ('cloud-billing','cloud-provisioning'))
        if self.unavailable:
            raise RuntimeError('synthetic transport unavailable')
        if url.endswith('/bind'): self.before_bind(body)
        response=self.client.post(url,json=body,headers=headers)
        self.last_response=(response.status_code,response.json())
        if url.endswith('/bind') and self.lose_bind:
            self.lose_bind = False
            raise RuntimeError('synthetic lost response')
        if url.endswith('/reserve') and self.lose_reserve:
            self.lose_reserve = False
            raise RuntimeError('synthetic lost response')
        if url.endswith('/finish') and self.lose_finish:
            self.lose_finish = False
            raise RuntimeError('synthetic lost response')
        return response.status_code,dict(response.headers),response.json()


def main():
    database, port, user = sys.argv[1:]
    if (not re.fullmatch(r'editorlm_billing_test_[a-f0-9]{16}_credits',database)
            or not port.isdigit() or not 1024 <= int(port) <= 65535
            or not re.fullmatch(r'be000000-0000-4000-8000-[0-9]{12}',user)):
        raise ValueError('disposable_local_database_required')
    workspace = 'bf000000-0000-4000-8000-000000000001'
    instance = 'bf000000-0000-4000-8000-000000000002'
    controller='bf000000-0000-4000-8000-000000000003'
    now = [1_000_000_000_000]
    proof = {'target':'dedicated-test','account_id':user,'workspace_id':workspace,'instance_id':instance,
             'resource':'standard','power':'absent','operation_terminal':True}
    store = Store(user,workspace,controller)
    with ExitStack() as resources:
        params=dict(host='127.0.0.1',hostaddr='127.0.0.1',port=port,dbname=database,password='',sslmode='disable',connect_timeout='5')
        db=resources.enter_context(psycopg.connect(**params,user='postgres',autocommit=True))
        role='machine_probe_'+database.split('_')[-2]
        db.execute(sql.SQL('create role {} login inherit').format(sql.Identifier(role)))
        def cleanup():
            db.execute(sql.SQL('drop owned by {}').format(sql.Identifier(role)))
            db.execute(sql.SQL('drop role {}').format(sql.Identifier(role)))
        resources.callback(cleanup)
        db.execute(sql.SQL('grant editorlm_account_web to {}').format(sql.Identifier(role)))
        db.execute(sql.SQL('revoke create on database {} from public').format(sql.Identifier(database)))
        flow_store=FlowStore(make_conninfo(**params,user=role),None,ledger_unit='microcredits')
        flow_store.verify_authority()
        token='a'*43
        controllers=MachineControllers(((hashlib.sha256(token.encode()).hexdigest(),controller),))
        target=AccountDeployment('credits-new-azure','abcdefghijklmnopqrst','https://test-account.editorlm.com','microcredits')
        owner_token='owner_fixture_'+'b'*40
        owner_tokens={owner_token:user}
        def verify_owner(request):
            assert str(request.url)==target.supabase_origin+'/auth/v1/user'
            identity=owner_tokens.get(request.headers.get('authorization','')[7:])
            if identity is None:
                return httpx.Response(401,json={})
            return httpx.Response(200,json={'id':identity,'email':'owner@example.invalid','email_confirmed_at':'now'})
        provider=AuthProvider(target.supabase_origin+'/auth/v1','sb_publishable_fixture',target.web_origin,user,
            'fixture-secret',deployment=target,transport=httpx.MockTransport(verify_owner))
        resources.callback(provider.close)
        proof_signer=ProvisioningProof(target,'fixture-key','ab'*32)
        db.execute('insert into editorlm_private.machine_provisioning_keys values(%s,%s,%s,%s,true)',
                   ('fixture-key',bytes.fromhex('ab'*32),proof_signer.audience,[controller]))
        # PostgreSQL's fixed-key HMAC must agree with Python's standard library
        # across empty, binary and multi-block messages, without extensions.
        for key in (bytes.fromhex('ab'*32),bytes(range(32)),b'Jefe'+bytes(28)):
            for message in (b'',b'known message',bytes(range(256)),b'a'*4096):
                actual=db.execute('select editorlm_private.provisioning_hmac(%s,%s)',(message,key)).fetchone()[0]
                assert bytes(actual)==hmac.new(key,message,hashlib.sha256).digest()
        rfc=db.execute('select editorlm_private.provisioning_hmac(%s,%s)',
            (b'what do ya want for nothing?',b'Jefe'+bytes(28))).fetchone()[0]
        assert bytes(rfc).hex()=='5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843'
        app=FastAPI()
        app.add_middleware(SafeRequests,origin='https://test-account.editorlm.com')
        register_machine_billing(app,MachineBillingService(flow_store,controllers))
        register_machine_provisioning(app,MachineProvisioningService(flow_store,MachineProvisioningAuth(controllers,provider,target),proof_signer))
        browser=resources.enter_context(TestClient(app,base_url='https://test-account.editorlm.com'))
        headers={'Authorization':'Bearer '+token,OWNER_HEADER:'Bearer '+owner_token}
        assert browser.post('/internal/cloud-provisioning/offer',json={},headers={'Authorization':'Bearer '+token}).status_code==403
        offer=browser.post('/internal/cloud-provisioning/offer',json={},headers=headers)
        assert offer.status_code==200,offer.text
        offered=offer.json()
        proof.update(resource=offered['resource'],disk_gib=offered['disk_gib'])
        record=store.read(user)
        compute=new_compute_intent(record,offered,store.configuration)
        instance=compute['instanceId']; proof['instance_id']=instance
        record['billingCompute']=compute; store.save_billing_fields(record,{'billingCompute'})
        cloud=SyntheticCloud(store,user,proof)
        store.azure=store.coder=cloud
        transport=AccountsTransport(browser)
        client=MachineBillingClient('https://test-account.editorlm.com',token,target='dedicated-test',http=transport)
        def restart_registration():
            return MachineRegistration(store,client,MachineObserver(store))
        def restart():
            return MachineBilling(store,client,MachineObserver(store),clock=lambda:now[0])
        def restart_power():
            return BillingPower(store,client,clock=lambda:now[0])
        def check_durable_intent(body):
            assert store.read(user)['billingRegistration']['pending']==body
            assert owner_token not in store.serialized and token not in store.serialized
        transport.before_bind=check_durable_intent
        assert restart().authorize_start(user)['action']=='wait'
        transport.lose_bind=True
        assert restart_registration().register(user,owner_token)['action']=='wait'
        binding=deepcopy(store.read(user)['billingRegistration']['pending'])
        assert restart().authorize_start(user)['action']=='wait'
        assert db.execute('select count(*) from editorlm_private.machine_credit_hours where account_id=%s',(user,)).fetchone()==(0,)
        registration=restart_registration().register(user,owner_token)
        assert registration['action']=='bound',transport.last_response
        bound=registration['binding']
        assert {key:bound[key] for key in INTENT_FIELDS}==binding
        assert db.execute('select count(*) from editorlm_private.machine_binding_operations where account_id=%s',(user,)).fetchone()==(1,)
        assert browser.post('/internal/cloud-provisioning/bind',json=binding,headers=headers).json()==bound
        assert browser.post('/internal/cloud-provisioning/bind',json=binding|{'disk_gib':offered['disk_gib']+1},headers=headers).status_code==409
        for table in ('machine_provisioning_keys','machine_binding_operations','machine_billing_bindings'):
            try:
                with flow_store.transaction() as tx: tx.connection.execute('select * from editorlm_private.'+table)
                raise AssertionError('web role accessed private provisioning data')
            except psycopg.errors.InsufficientPrivilege: pass
        identity=VerifiedProvisioningIdentity(controller,user)
        good=proof_signer.sign(identity,'offer',{})
        expired=ProvisioningProof(target,'fixture-key','ab'*32,clock=lambda:time.time()-120).sign(identity,'offer',{})
        future=ProvisioningProof(target,'fixture-key','ab'*32,clock=lambda:time.time()+120).sign(identity,'offer',{})
        tampered=(good[0].replace(user,workspace),good[1])
        wrong_action=proof_signer.sign(identity,'bind',binding)
        wrong_controller=proof_signer.sign(VerifiedProvisioningIdentity(workspace,user),'offer',{})
        for evidence in [('{}','0'*64),(good[0],'0'*64),expired,future,tampered,wrong_action,wrong_controller]:
            try:
                with flow_store.transaction() as tx:
                    tx.connection.execute('select editorlm_web.machine_provisioning_offer(%s,%s)',evidence)
                raise AssertionError('SQL accepted absent expired or forged provenance')
            except psycopg.Error as error:
                assert error.diag.message_primary=='machine_provisioning_proof_invalid'
        invalid={'id':'bf000000-0000-4000-8000-000000000009','account_id':workspace,'workspace_id':workspace,
                 'instance_id':instance,'cycle_id':'bf000000-0000-4000-8000-000000000010','hour_number':0,'resource':'standard'}
        denied=browser.post('/internal/cloud-billing/reserve',json=invalid,headers={'Authorization':'Bearer '+token})
        assert denied.status_code==403
        bucket=hashlib.sha256(('machine-billing:'+controller).encode()).hexdigest()
        assert db.execute('select attempts from editorlm_web.rate_limits where id=%s',(bucket,)).fetchone()==(1,)
        rejected=browser.post('/internal/cloud-billing/reserve',json=invalid,headers={'Authorization':'Bearer '+'b'*43})
        assert rejected.status_code==403
        assert db.execute('select attempts from editorlm_web.rate_limits where id=%s',(bucket,)).fetchone()==(1,)
        meter = restart()
        assert meter.authorize_start(user)['action']=='start',transport.last_response
        replacement=binding|{'operation_id':'bf000000-0000-4000-8000-000000000021',
                             'instance_id':'bf000000-0000-4000-8000-000000000022','expected_revision':1}
        assert browser.post('/internal/cloud-provisioning/bind',json=replacement,headers=headers).status_code==409
        cloud.lose_write=True
        assert restart_power().launch(user,owner_token)['action']=='reconcile'
        assert store.read(user)['operation']['phase']=='submitted'
        assert len(cloud.writes)==1
        assert restart_power().tick(user)['action']=='continue'
        assert store.read(user)['operation'] is None and len(cloud.writes)==1
        assert store.read(user)['billingCompute']['azureVmId']==cloud.vm_id
        now[0]+=HOUR_US//4
        proof['power']='deallocated'
        assert meter.tick(user)['action']=='closed'
        transport.lose_reserve=True
        assert restart_power().launch(user,owner_token)['action']=='wait'
        meter=restart()
        resumed_start = restart_power().launch(user,owner_token)
        assert resumed_start['action']=='continue', resumed_start
        assert len(cloud.writes)==2 and cloud.writes[-1]['action']=='start'
        now[0]+=HOUR_US
        transport.unavailable=True
        assert meter.tick(user)['allow_new_work']
        now[0]+=HOUR_US//2
        transport.unavailable=False
        meter=restart()
        assert meter.tick(user)['allow_new_work']
        now[0]+=HOUR_US//4
        proof['power']='deallocated'
        transport.lose_finish=True
        assert meter.tick(user)['action']=='reconcile'
        meter=restart()
        assert meter.tick(user)['action']=='closed'
        state=store.read(user)['billing']
        assert state['operator_microseconds']==HOUR_US//2
        assert db.execute('select allowance_tokens,used_tokens,reserved_tokens from public.embedding_entitlements where account_id=%s',
                          (user,)).fetchone()==(100000000,60000000,0)
        assert db.execute("select count(*),sum(delta_tokens) from public.credit_ledger where account_id=%s and kind='machine_usage'",
                          (user,)).fetchone()==(3,-60000000)
        assert db.execute('select count(*),sum(measured_microseconds) from editorlm_private.machine_credit_hours where account_id=%s',
                          (user,)).fetchone()==(3,HOUR_US+HOUR_US//2)
        assert db.execute('select sum(used_tokens),sum(reserved_tokens) from public.editorlm_free_allocations where account_id=%s',
                          (user,)).fetchone()==(60000000,0)
        # The remaining 40 credits fully fund one held hour. Admission needs
        # that valid hold, not another hour of available money.
        assert meter.authorize_start(user)['action']=='start'
        assert db.execute('select allowance_tokens-used_tokens-reserved_tokens from public.embedding_entitlements where account_id=%s',
                          (user,)).fetchone()==(0,)
        db.execute("update public.editorlm_accounts set status='suspended' where id=%s",(user,))
        transport.lose_finish=True
        assert meter.authorize_start(user)['action']=='wait'
        assert store.read(user)['billing']['phase']=='stopped'
        meter=restart()
        assert meter.authorize_start(user)['action']=='wait'
        assert meter.tick(user)['action']=='closed'
        assert db.execute('select used_tokens,reserved_tokens from public.embedding_entitlements where account_id=%s',
                          (user,)).fetchone()==(60000000,0)
        assert db.execute("select count(*) from public.credit_ledger where account_id=%s and kind='machine_usage'",
                          (user,)).fetchone()==(3,)
        db.execute("update public.editorlm_accounts set status='active' where id=%s",(user,))
        # A failed start with a completely lost reply retains its hold until
        # the production parser correlates a terminal provider audit event.
        cloud.fail_start=cloud.lose_write=True
        assert restart_power().launch(user,owner_token)['action']=='reconcile'
        lost_request=store.read(user)['operation']['id']
        assert db.execute('select used_tokens,reserved_tokens from public.embedding_entitlements where account_id=%s',
                          (user,)).fetchone()==(60000000,40000000)
        assert restart_power().tick(user)['action']=='reconcile'
        assert cloud.activity_reads==0
        now[0]+=60_000_000
        transport.lose_finish=True
        assert restart_power().tick(user)['action']=='reconcile'
        assert store.read(user)['billingPowerLast']['azureActivityReceipt']['clientRequestId']==lost_request
        assert restart_power().tick(user)['action']=='closed'
        assert cloud.activity_reads==1 and len(cloud.writes)==3
        assert db.execute('select used_tokens,reserved_tokens from public.embedding_entitlements where account_id=%s',
                          (user,)).fetchone()==(60000000,0)
        assert db.execute("select count(*) from public.credit_ledger where account_id=%s and kind='machine_usage'",
                          (user,)).fetchone()==(3,)
        # Synthetic completion of the shared archive contract, not an Azure
        # deletion: preserve the same personal disk and closed billing record.
        record=store.read(user)
        retained=cloud.scope+'/providers/Microsoft.Compute/disks/'+record['vmName']+'-data'
        previous_vm=record['billingCompute']['azureVmId']
        record.update(diskContract=1,diskId=retained,diskUniqueId=user,filesystemUuid=workspace,
                      generation=1,lifecycle='archived',bootstrapped=False,vmName=None)
        store.serialized=json.dumps(record)
        proof['power']='absent'
        cloud.pending.add(compute['deploymentName'])
        assert restart_power().launch(user,owner_token)['action']=='wait'
        assert store.read(user)['generation']==1
        cloud.pending.clear()
        transport.lose_bind=True
        assert restart_power().launch(user,owner_token)['action']=='wait'
        replacement=deepcopy(store.read(user)['billingRegistration']['pending'])
        assert restart().authorize_start(user)['action']=='wait'
        cloud.lose_write=True
        assert restart_power().launch(user,owner_token)['action']=='reconcile'
        assert restart_power().tick(user)['action']=='continue'
        restored=store.read(user)
        assert restored['billingRegistration']['current']['revision']==2
        assert restored['generation']==2 and restored['bootstrapped'] is False and restored['lifecycle']=='restoring'
        assert restored['billingCompute']['azureVmId']!=previous_vm and restored['billingCompute']['azureDiskUniqueId']==user
        assert len(cloud.writes)==4
        rendered=cloud.writes[-1]['request']['body']['properties']['template']
        assert all(resource['type']!='Microsoft.Compute/disks' for resource in rendered['resources'])
        machine=next(resource for resource in rendered['resources'] if resource['type']=='Microsoft.Compute/virtualMachines')
        assert machine['properties']['storageProfile']['dataDisks'][0]['managedDisk']['id']==retained
        now[0]+=HOUR_US//4
        proof['power']='deallocated'
        assert restart_power().tick(user)['action']=='closed'
        assert db.execute('select used_tokens,reserved_tokens from public.embedding_entitlements where account_id=%s',
                          (user,)).fetchone()==(70000000,0)
        assert db.execute("select count(*),sum(delta_tokens) from public.credit_ledger where account_id=%s and kind='machine_usage'",
                          (user,)).fetchone()==(4,-70000000)
        assert owner_token not in store.serialized and token not in store.serialized
        assert browser.post('/internal/cloud-provisioning/bind',json=binding,headers=headers).json()==bound
        assert db.execute('select instance_id::text,revision from editorlm_private.machine_billing_bindings where account_id=%s',
                          (user,)).fetchone()==(replacement['instance_id'],2)
        assert browser.post('/internal/cloud-provisioning/bind',json=replacement|{'operation_id':str(uuid4())},headers=headers).status_code==409
        # Two eligible, independently authenticated owners race for one workspace.
        # The losing insertion must not overwrite the winner's binding or receipt.
        race_workspace=str(uuid4())
        evidence=[]
        for index in range(2):
            new_user=str(uuid4())
            db.execute('insert into auth.users values(%s,%s,now())',(new_user,f'race-{index}@example.invalid'))
            db.execute("update public.editorlm_accounts set status='active' where id=%s",(new_user,))
            assignment=str(uuid4())
            db.execute('insert into public.editorlm_plan_assignments(id,account_id,plan_id,plan_revision,starts_at,ends_at,source) '
                       'select %s,%s,plan_id,plan_revision,starts_at,ends_at,source from public.editorlm_plan_assignments where id=%s',
                       (assignment,new_user,offered['assignment_id']))
            owner_key='owner_race_'+str(index)+'_'+'c'*40
            owner_tokens[owner_key]=new_user
            verified=MachineProvisioningAuth(controllers,provider,target).authenticate('Bearer '+token,'Bearer '+owner_key)
            request=binding|{'operation_id':str(uuid4()),'workspace_id':race_workspace,'instance_id':str(uuid4()),'assignment_id':assignment}
            evidence.append(proof_signer.sign(verified,'bind',request))
        def bind_race(signed):
            try:
                with flow_store.transaction() as tx:
                    return tx.connection.execute('select editorlm_web.bind_machine_workspace(%s,%s)',signed).fetchone()[0]
            except psycopg.Error as error:
                assert error.diag.message_primary=='machine_binding_conflict'
                return None
        with ThreadPoolExecutor(max_workers=2) as executor:
            outcomes=list(executor.map(bind_race,evidence))
        winners=[value for value in outcomes if value is not None]
        assert len(winners)==1
        assert db.execute('select account_id::text,instance_id::text from editorlm_private.machine_billing_bindings where workspace_id=%s',
                          (race_workspace,)).fetchone()==(winners[0]['account_id'],winners[0]['instance_id'])
        db.execute("update editorlm_private.machine_provisioning_keys set enabled=false where key_id='fixture-key'")
        assert browser.post('/internal/cloud-provisioning/offer',json={},headers=headers).status_code==503
    print('PASS local machine controller and ledger composition')


if __name__=='__main__':
    from local_postgres_test import disposable_connection_budget
    with disposable_connection_budget(sys.argv[2]):
        main()
