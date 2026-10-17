"""Durable compute archiving through the shared resource-removal steps.

Only the existing lifecycle scheduler calls this coordinator. It preserves the
personal disk and Coder identity, and cannot close an account or change credits.
"""
from copy import deepcopy
import re
from uuid import uuid4

from workspace_billing import identifier, integer, HOUR_US
from workspace_billing_archive import ArchivePreparation, require, validate_replacement
from workspace_billing_deallocation import binding, checked
from workspace_closure_execution import PINNED
from workspace_closure_inventory import digest
from workspace_resource_steps import new_steps, validate_steps, advance_resource_steps


class ArchiveRunner:
    def __init__(self, preparation):
        require(isinstance(preparation, ArchivePreparation))
        self.p, self.c = preparation, preparation.c

    def _validate(self, journal):
        require(isinstance(journal,dict) and set(journal)=={'schemaVersion','id','plan','planSha256','steps','completion'}
                and type(journal['schemaVersion']) is int and journal['schemaVersion']==1)
        identifier(journal['id'])
        plan=journal['plan']
        replacement=isinstance(plan,dict) and plan.get('purpose')=='release-update-compute'
        require(isinstance(plan,dict) and set(plan)=={'schemaVersion','purpose','accountId','controllerId','scope',
            'context','resources','deallocation','notBeforeUs','observedAtUs','inventorySha256'} | ({'targetRelease'} if replacement else set())
            and type(plan['schemaVersion']) is int and plan['schemaVersion']==1 and plan['purpose'] in {'archive-compute','release-update-compute'}
            and plan['controllerId']==self.p.inventory.controller and plan['scope']==self.p.inventory.target.scope
            and journal['planSha256']==digest(plan))
        identifier(plan['accountId'])
        require(isinstance(plan['context'],dict) and plan['context'].get('userId')==plan['accountId']
            and plan['context'].get('operation') is None and plan['context'].get('lifecycle')=='sleeping'
            and plan['context'].get('bootstrapped') is False
            and isinstance(plan['inventorySha256'],str) and re.fullmatch('[a-f0-9]{64}',plan['inventorySha256']))
        interval=checked(plan['deallocation'],self.p.inventory.controller)
        if replacement:
            validate_replacement(self.c,plan['context'],plan['targetRelease'],verify=False,authorize=False)
        else:
            require(interval['policy'] is not None)
        duration=0 if replacement else interval['policy']['definition']['archive_after_hours']*HOUR_US
        require(integer(plan['notBeforeUs'])==interval['sinceUs']+duration
            and integer(plan['observedAtUs'])>=plan['notBeforeUs']
            and interval['lastObservedUs']<=plan['observedAtUs']
            and interval['observationClock']['lastNs']-interval['observationClock']['startNs']>=duration*1000)
        resources=plan['resources']
        require(isinstance(resources,list) and len(resources)==4 and all(isinstance(r,dict) for r in resources)
            and {r.get('kind') for r in resources}=={'vm','os_disk','network','documents_disk'})
        for resource in resources:
            require(isinstance(resource,dict) and set(resource)=={'id','kind','identity','action'}
                and resource['action']==('preserve' if resource['kind']=='documents_disk' else 'delete'))
            identifier(resource['identity'])
        disk=next(r for r in resources if r['kind']=='documents_disk')
        require(disk['id']==plan['context'].get('diskId') and disk['identity']==plan['context'].get('diskUniqueId'))
        self.p.power.observer.retained_binding(plan['context'])
        validate_steps(journal['steps'],resources)
        if journal['completion'] is not None:
            value=journal['completion']
            require(isinstance(value,dict) and set(value)=={'evidenceSha256','observedAtUs'}
                and isinstance(value['evidenceSha256'],str) and re.fullmatch('[a-f0-9]{64}',value['evidenceSha256'])
                and integer(value['observedAtUs'])>=plan['observedAtUs']
                and all(row['state']=='done' for row in journal['steps']))

    def _operation(self,journal):
        return {'kind':'billing-archive','id':journal['id'],'planSha256':journal['planSha256']}

    def _fence(self,user,journal):
        self._validate(journal)
        record=self.c.read(identifier(user));plan=journal['plan']
        require(plan['accountId']==user and isinstance(record,dict) and record.get('operation')==self._operation(journal)
            and record.get('billingArchive')==journal and record.get('lifecycle')=='archiving'
            and record.get('bootstrapped') is False and record.get('vmName')==plan['context']['vmName']
            and all(record.get(k)==plan['context'].get(k) for k in PINNED)
            and record.get('billingDeallocation')==plan['deallocation']
            and binding(record)==plan['deallocation']['binding'])
        if plan['purpose']=='release-update-compute':
            require(all(record.get(k)==plan['context'].get(k) for k in
                ('releaseTrust','billingRelease','billingSoftware','billingRecovery','billingPreparedUpdate')))
            validate_replacement(self.c,record,plan['targetRelease'],verify=False)
        billing=record['billing']
        require(billing.get('phase')=='closed' and not any(billing.get(k) for k in ('current','pending','queue')))
        job=self.c.jobs.get(user)
        require(job is None or job.done())
        return record

    def _persist(self,user,value,expected):
        current=self._fence(user,expected)
        self._validate(value)
        require(all(value[k]==expected[k] for k in ('schemaVersion','id','plan','planSha256')))
        current['billingArchive']=deepcopy(value)
        self.c._write_record(current)

    def _begin(self,user,release=None):
        candidate=self.p.candidate(user) if release is None else self.p.replacement_candidate(user,release)
        if candidate['action']!='candidate':return candidate
        plan=candidate['plan'];record=self.c.read(user)
        require(record.get('operation') is None and record.get('billingDeallocation')==plan['deallocation']
                and all(record.get(k)==plan['context'].get(k) for k in PINNED)
                and binding(record)==plan['deallocation']['binding'])
        previous=record.get('billingArchive')
        if previous is not None:
            self._validate(previous);require(previous['completion'] is not None)
            history=record.setdefault('billingArchiveHistory',[]);require(isinstance(history,list))
            history.append(deepcopy(previous))
        journal={'schemaVersion':1,'id':str(uuid4()),'plan':deepcopy(plan),'planSha256':candidate['planSha256'],
                 'steps':new_steps(plan['resources']),'completion':None}
        self._validate(journal)
        record.update(operation=self._operation(journal),billingArchive=journal,lifecycle='archiving',status='pending',bootstrapped=False)
        record.pop('billingAdmission',None)
        # Fence, inventory and untouched step journal share one atomic write.
        self.c._write_record(record)
        return {'action':'archiving'}

    def _finish(self,user,journal):
        require(journal['completion'] is not None)
        record=self._fence(user,journal)
        record.update(operation=None,lifecycle='archived',status='pending',bootstrapped=False,vmName=None,computeReserved=False)
        record.pop('billingAdmission',None)
        # Only verified archive completion ends this boot's release assignment.
        # The next build pins the current signed channel before provisioning;
        # retained releaseTrust still rejects replay and conflicting sequences.
        if journal['plan']['purpose']=='release-update-compute':
            record['billingRelease']=deepcopy(journal['plan']['targetRelease'])
        else:
            record.pop('billingRelease',None)
        # A discarded OS cannot resume a software transaction or admit a
        # restored inventory from that machine. Retain its receipts as history.
        for field,history in (('billingPreparedUpdate','billingPreparedUpdateHistory'),
                              ('billingRecovery','billingRecoveryHistory')):
            if field in record:
                entries=record.setdefault(history,[]);require(isinstance(entries,list))
                entries.append(deepcopy(record.pop(field)))
        self.c._write_record(record)
        return {'action':'archived'}

    def step(self,user,*,release=None):
        with self.c.lock:
            record=self.c.read(identifier(user));require(isinstance(record,dict))
            if record.get('lifecycle')=='archived':
                journal=record.get('billingArchive');self._validate(journal)
                require(journal['completion'] is not None and record.get('operation') is None
                    and record.get('vmName') is None and record.get('bootstrapped') is False
                    and all(record.get(k)==journal['plan']['context'].get(k) for k in PINNED))
                return {'action':'archived'}
            operation=record.get('operation')
            if operation is None:return self._begin(user,release)
            if operation.get('kind')!='billing-archive':return {'action':'wait'}
            journal=record.get('billingArchive');self._fence(user,journal)
            if journal['plan']['purpose']=='release-update-compute':
                # Once per serialized continuation, before any provider write.
                # Subsequent fences compare the same immutable authority.
                validate_replacement(self.c,record,journal['plan']['targetRelease'])
            if journal['completion'] is not None:return self._finish(user,journal)
            result=advance_resource_steps(self.p.resources,journal['plan'],journal,
                clock_us=lambda:integer(self.p.power.meter.clock()),authorize=lambda:self._fence(user,journal),
                persist=lambda value,expected:self._persist(user,value,expected))
            if result is not None:return {'action':'archiving','state':result['state']}
            evidence=self.p.resources.complete(journal['plan'])
            self._fence(user,journal)
            self.p.power.observer.retained_disk(record,detached=True)
            saved=deepcopy(journal)
            saved['completion']={'evidenceSha256':evidence,'observedAtUs':integer(self.p.power.meter.clock())}
            self._persist(user,saved,journal)
            return self._finish(user,saved)
