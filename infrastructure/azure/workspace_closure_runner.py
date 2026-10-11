"""One bounded closure step, with intent before writes and verified receipts.

An uncertain submitted delete is observed, never blindly resubmitted. The same
completion payload survives controller or account-service response loss.
"""
from copy import deepcopy
from datetime import datetime,timezone
import re

from workspace_billing import BillingConflict,identifier
from workspace_closure_execution import ClosureExecutionPreparation,PINNED
from workspace_closure_inventory import digest,require
from workspace_closure_resources import ClosureResources
from workspace_resource_steps import new_steps, validate_steps, advance_resource_steps



class ClosureRunner:
    def __init__(self,preparation,resources=None):
        require(isinstance(preparation,ClosureExecutionPreparation))
        self.p=preparation;self.c=preparation.c
        self.resources=resources or ClosureResources(preparation.observer)

    def _validate(self,journal,prepared):
        require(isinstance(journal,dict) and set(journal)=={'schemaVersion','planSha256','steps','payload','receipt'}
            and type(journal['schemaVersion']) is int and journal['schemaVersion']==1
            and journal['planSha256']==prepared['planSha256'] and isinstance(journal['steps'],list))
        validate_steps(journal['steps'],prepared['plan']['resources'])
        if journal['payload'] is not None:
            require(all(row['state']=='done' for row in journal['steps']))
            plan=prepared['plan'];payload=journal['payload']
            require(isinstance(payload,dict) and set(payload)=={'action_id','inventory_id','manifest_sha256','results','observed_at','evidence_sha256'}
                and payload['action_id']==plan['consent']['action_id'] and payload['inventory_id']==plan['consent']['inventory_id']
                and payload['manifest_sha256']==plan['manifestSha256']
                and payload['results']==[{'id':r['id'],'kind':r['kind'],'state':'preserved' if r['action']=='preserve' else 'deleted'} for r in plan['resources']]
                and isinstance(payload['evidence_sha256'],str) and re.fullmatch('[a-f0-9]{64}',payload['evidence_sha256']))
            require(isinstance(payload['observed_at'],str)
                and re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z',payload['observed_at']))
            datetime.fromisoformat(payload['observed_at'].replace('Z','+00:00'))
        if journal['receipt'] is not None:
            require(journal['payload'] is not None)
            self._receipt(journal['receipt'],prepared['plan'])

    def _receipt(self,value,plan):
        require(isinstance(value,dict) and value==dict(recorded=True,account_id=plan['accountId'],
            controller_id=plan['controllerId'],action_id=plan['consent']['action_id'],inventory_id=plan['consent']['inventory_id'])
            and value['recorded'] is True)

    def _fence(self,prepared):
        plan=prepared['plan'];record=self.c.read(plan['accountId'])
        require(isinstance(record,dict) and record.get('userId')==plan['accountId'] and record.get('email')==plan['email']
            and record.get('operation')=={'kind':'billing-closure','id':plan['consent']['action_id'],
                'inventoryId':plan['consent']['inventory_id'],'planSha256':prepared['planSha256']})
        require(all(record.get(key)==plan['context'].get(key) for key in PINNED))
        billing=record.get('billing')
        require(billing is None or billing.get('phase')=='closed' and not billing.get('current') and not billing.get('pending') and not billing.get('queue'))
        for jobs in (getattr(self.c,'jobs',{}),getattr(getattr(self.c,'lifecycle_manager',None),'jobs',{})):
            job=jobs.get(plan['accountId'])
            if job is not None and not job.done():raise BillingConflict('closure_execution_not_ready')
        return record

    def step(self,token,inventory_id):
        identifier(inventory_id)
        with self.c.lock:
            identity=self.c.verify.closure_receipt_identity(token)
            require(isinstance(identity,dict) and set(identity)=={'userId','email','accountState'}
                and identity['accountState'] in {'closing','deleted'})
            identifier(identity['userId'])
            if identity['accountState']=='deleted':
                return self._recover_receipt(token,inventory_id,identity)
            prepared=self.p.prepare(token,inventory_id);plan=prepared['plan'];user=plan['accountId']
            require((user,plan['email'])==(identity['userId'],identity['email']))
            owner=(user,plan['email'],plan['consent'])
            self.c.save_billing_closure(plan,prepared['planSha256'])
            self._fence(prepared)
            path=self.p.root/(user+'-'+inventory_id+'.progress.json')
            journal=self.p._read(path)
            if journal is None:
                journal=dict(schemaVersion=1,planSha256=prepared['planSha256'],steps=new_steps(plan['resources']),
                    payload=None,receipt=None)
                self._validate(journal,prepared);self.p._write(path,journal,None)
            self._validate(journal,prepared)
            if journal['receipt'] is not None:
                self._finish(prepared)
                return deepcopy(journal['receipt'])
            def authorize():
                self.p.authority(token,inventory_id,owner);self._fence(prepared)
            def persist(value,expected):
                self._validate(value,prepared);self.p._write(path,value,expected)
            outcome=advance_resource_steps(self.resources,plan,journal,
                clock_us=lambda:int(self.p.clock().timestamp()*1_000_000),authorize=authorize,persist=persist)
            if outcome is not None:return outcome|{'action_id':plan['consent']['action_id']}
            evidence=self.resources.complete(plan)
            self.p.authority(token,inventory_id,owner);self._fence(prepared)
            if journal['payload'] is None:
                saved=deepcopy(journal)
                saved['payload']=dict(action_id=plan['consent']['action_id'],inventory_id=inventory_id,
                    manifest_sha256=plan['manifestSha256'],observed_at=self.p.clock().astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%fZ'),
                    evidence_sha256=evidence,results=[{'id':r['id'],'kind':r['kind'],'state':'preserved' if r['action']=='preserve' else 'deleted'} for r in plan['resources']])
                self._validate(saved,prepared);self.p._write(path,saved,journal);journal=saved
            receipt=self.p.client.record_closure_resources(token,deepcopy(journal['payload']))
            self._receipt(receipt,plan)
            saved=deepcopy(journal);saved['receipt']=receipt
            self._validate(saved,prepared);self.p._write(path,saved,journal)
            self._finish(prepared)
            return deepcopy(receipt)

    def _recover_receipt(self,token,inventory_id,identity):
        """Replay only a completed protected payload after financial closure.

        SQL can return the exact already-recorded result for a deleted account;
        it cannot create a first resource receipt in that state. No Azure/Coder
        observation or mutation is allowed on this path.
        """
        user=identity['userId']
        prepared=self.p.recorded_plan(user,inventory_id)
        require(prepared['plan']['email']==identity['email'])
        self._fence(prepared)
        path=self.p.root/(user+'-'+inventory_id+'.progress.json')
        journal=self.p._read(path)
        self._validate(journal,prepared)
        require(journal['payload'] is not None)
        if journal['receipt'] is None:
            receipt=self.p.client.record_closure_resources(token,deepcopy(journal['payload']))
            self._receipt(receipt,prepared['plan'])
            self._fence(prepared)
            saved=deepcopy(journal);saved['receipt']=receipt
            self._validate(saved,prepared);self.p._write(path,saved,journal)
            journal=saved
        self._finish(prepared)
        return deepcopy(journal['receipt'])

    def _finish(self,prepared):
        record=self._fence(prepared)
        if (record.get('lifecycle')=='closed' and record.get('status')=='closed'
                and record.get('computeReserved') is False and record.get('bootstrapped') is False
                and record.get('vmName') is None):return
        record.update(lifecycle='closed',status='closed',computeReserved=False,bootstrapped=False,vmName=None)
        self.c._write_record(record)

    def recover_recorded(self):
        """Finish local bookkeeping after an acknowledged closure, offline.

        No owner credentials, new account command or provider operation is
        available here. Incomplete journals remain fenced and reserved.
        """
        recovered=0
        with self.c.lock:
            for record in self.c.records():
                operation=record.get('operation') or {}
                if operation.get('kind')!='billing-closure':continue
                user=identifier(record.get('userId'));inventory=identifier(operation.get('inventoryId'))
                prepared=self.p.recorded_plan(user,inventory)
                self._fence(prepared)
                journal=self.p._read(self.p.root/(user+'-'+inventory+'.progress.json'))
                if journal is None:continue
                self._validate(journal,prepared)
                if journal['receipt'] is None:continue
                self._finish(prepared);recovered+=1
        return recovered
