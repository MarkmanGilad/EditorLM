"""Stopped-wake cleanup fenced by the existing controller operation slot.

No public route, power start, service stop or release reassignment. A lost reply
keeps the operation fenced until its exact guest outcome is read back externally.
"""
from copy import deepcopy
import re
import secrets
from uuid import uuid4

from cloud_release_contract import parse, require, ReleaseError
from cloud_release_retention import private_document
from workspace_billing import identifier, integer
from workspace_billing_prepared_update import response
from workspace_billing_software import expectations, installation_script
from workspace_software_retention_control import RetentionEvidence, FIELD, BOUND, policy, digest

KIND='billing-software-cleanup'


class BillingSoftwareCleanup:
    def __init__(self,control,provisioner,releases):
        require(control.configuration.get('deploymentTarget')=='dedicated-test'
            and provisioner.c is control and releases.c is control,'cleanup_target_invalid')
        self.c,self.p,self.releases=control,provisioner,releases
        self.evidence=RetentionEvidence(control.root/'software-retention')
        self.running=set()

    def _same(self,before):
        current=self.c.read(before['userId'])
        require(current is not None and all(current.get(k)==before.get(k) for k in BOUND)
            and current.get('bootstrapped') is False and current.get('status')=='pending'
            and current.get('billingAdmission') is None,'cleanup_controller_changed')
        proof=self.p.power.observer(current)
        require(proof['power']=='running' and proof['infrastructure_terminal'] is True,'cleanup_machine_unavailable')
        return current

    def _observation(self,record,selected_policy):
        name=(record.get(FIELD) or {}).get('receipt')
        if name is None:return None
        require(isinstance(name,str) and re.fullmatch(r'[a-f0-9]{64}\.json',name),'cleanup_evidence_invalid')
        raw=private_document(self.evidence.root/record['userId']/name)
        require(digest(raw)+'.json'==name,'cleanup_evidence_invalid')
        value=parse(raw,8192);result=value['result'];details=result['details']
        require(value['userId']==record['userId'] and value['workspaceId']==record['workspaceId']
            and value['instanceId']==record['billingCompute']['instanceId'] and value['policy']==selected_policy
            and result['generation']==record['generation'] and type(result['generation']) is int
            and result['vmId']==record['billingCompute']['azureVmId'] and result['action']=='observe'
            and result['manifestSha256']==record['billingSoftware']['trust']['manifestSha256']
            and result['releaseId']==record['billingSoftware']['releaseId']
            and result['bootId']==record['billingActivation']['evidence']['bootId'], 'cleanup_evidence_changed')
        if details['observation']['status']!='satisfied':return None
        from workspace_software_retention_control import checked_observation
        checked_observation(details['observation'],selected_policy['observationSeconds'])
        return name,{k:details[k] for k in ('selectionSha256','observationRecordSha256')}|{'bootId':result['bootId']}

    def begin(self,user):
        user=identifier(user)
        if (user in self.c.configuration.get('replacementTestUsers', [])
                or self.c.configuration.get('softwareCleanupEnabled') is not True
                or user not in self.c.configuration.get('updateActivationTestUsers',[])):return None
        selected_policy=policy(self.c.configuration)
        if selected_policy is None:return None
        decision=self.p.power.tick(user)
        if decision.get('allow_new_work') is not True:return decision
        with self.c.lock:
            record=self.c.read(user)
            if (record is None or record.get('operation') is not None or record.get('billingRecovery') is not None
                    or record.get('billingAdmission') is not None or record.get('bootstrapped') is True
                    or not record.get('billingSoftware') or not record.get('billingActivation')
                    or record.get('lifecycle') not in ('starting','active')):return None
            pending=record.get('billingPreparedUpdate') or {}
            if pending.get('phase') in ('installing','recovering','installed','aborting','recovered'):return None
            try:evidence=self._observation(record,selected_policy)
            except (ReleaseError,KeyError,TypeError,OSError):return None
            if evidence is None:return None
            before=deepcopy(record)
        selected=self.releases.select(user)
        require('recovery' not in selected and selected['trust']==before['billingSoftware']['trust'], 'cleanup_release_changed')
        with self.c.lock:
            current=self.c.read(user)
            require(all(current.get(k)==before.get(k) for k in BOUND),'cleanup_controller_changed')
            proof=self.p.power.observer(current)
            if proof['power']!='running' or proof['infrastructure_terminal'] is not True:return None
            operation={'kind':KIND,'id':uuid4().hex,'nonce':secrets.token_hex(32),
                'observationReceipt':evidence[0],'observation':evidence[1], 'policy':selected_policy,
                'releaseId':selected['checked']['releaseId'],'trust':deepcopy(selected['trust']),
                'binding':deepcopy(current['billingSoftware']['binding']),
                'createdAtUs':integer(self.p.power.meter.clock())}
            current.update(operation=operation,bootstrapped=False,status='pending')
            current.pop('billingAdmission',None);self.c._write_record(current)
        return self.resume(user)

    def resume(self,user,owner_token=None):
        user=identifier(user)
        with self.c.lock:
            if user in self.running:return {'action':'wait'}
            self.running.add(user)
        try:return self._resume(user,owner_token)
        finally:
            with self.c.lock:self.running.remove(user)

    def _resume(self,user,owner_token):
        from workspace_software_cleanup_wake import WAKE, checked_wake, owner_start
        with self.c.lock:
            record=self.c.read(user)
            if (record or {}).get(WAKE) is not None:
                checked_wake(record)
                self.p.power.tick(user)
                record=self.c.read(user)
                if record.get(WAKE) is not None:return {'action':'wait'}
            op=(record or {}).get('operation') or {}
            if op.get('kind')!=KIND:return None
            proof=self.p.power.observer(record)
            if proof['power']=='deallocated' and owner_token is not None:
                observed=self._observation(record,op['policy'])
                require(observed==(op['observationReceipt'],op['observation']),'cleanup_evidence_changed')
                decision=owner_start(self.c,self.p.power,user,owner_token)
                record=self.c.read(user)
                if record.get(WAKE) is not None:return {'action':'wait'}
                proof=self.p.power.observer(record)
                if proof['power']!='running':return decision
                op=record.get('operation') or {}
            if proof['power']!='running':
                self.p.power.tick(user)
                return {'action':'wait'}
            require(set(op)=={'kind','id','nonce','observationReceipt','observation','policy','releaseId','trust','binding','createdAtUs'}
                and isinstance(op['id'],str) and re.fullmatch('[a-f0-9]{32}',op['id'])
                and isinstance(op['nonce'],str) and re.fullmatch('[a-f0-9]{64}',op['nonce'])
                and op['binding']==record['billingSoftware']['binding']
                and op['trust']==record['billingSoftware']['trust'],'cleanup_operation_invalid')
            record=deepcopy(record)
        # Financial renewal remains independent; recovery never grants work.
        self.p.power.tick(user)
        selected=self.releases.select(user)
        require('recovery' not in selected and selected['trust']==op['trust']
            and selected['checked']['releaseId']==op['releaseId'],'cleanup_release_changed')
        # Re-read the exported evidence even on retries. Removing/corrupting it
        # cannot silently convert a cleanup intent into unfenced activation.
        observed=self._observation(record,op['policy'])
        require(observed==(op['observationReceipt'],op['observation']),'cleanup_evidence_changed')
        expected=expectations(selected['checked'],selected['trust'],record,op['nonce'])
        script=installation_script(expected,selected['configuration'],{},action='cleanup_cycle',
            observation_seconds=op['policy']['observationSeconds'],
            cleanup_request={'operationId':op['id'],'observation':op['observation']})
        with self.c.lock:self._same(record)
        result=response(self.c.azure.command(record['billingCompute']['vmName'],script),'cleanup_cycle')
        checked={k:expected[k] for k in ('nonce','generation','vmId','releaseId')}
        checked.update(manifestSha256=op['trust']['manifestSha256'],action='cleanup_cycle',admissionGranted=False)
        require(isinstance(result,dict) and set(result)==set(checked)|{'bootId','details'}
            and all(result[k]==v for k,v in checked.items()) and type(result['generation']) is int
            and result['admissionGranted'] is False and identifier(result['bootId'])==result['bootId'],
            'cleanup_controller_receipt_invalid')
        details=result['details']
        require(isinstance(details,dict) and details.get('operationId')==op['id']
            and type(details.get('directoriesRemoved')) is int,'cleanup_controller_receipt_invalid')
        if details.get('phase')=='deferred':
            require(set(details)=={'phase','directoriesRemoved','operationId','reason'} and details['directoriesRemoved']==0
                and details['reason'] in {'retention_guest_admission_open','bootstrap_admission_open','retention_guest_user_work_present',
                    'retention_cleanup_requires_new_boot','retention_cleanup_evidence_changed','cleanup_observation_unverified',
                    'cleanup_selection_unverified','cleanup_references_unverified'},'cleanup_controller_receipt_invalid')
        else:
            require({'phase','directoriesRemoved','operationId'}<=set(details)<= {'phase','directoriesRemoved','operationId','receipt'}
                and details['phase'] in ('complete','rolled_back') and 0<=details['directoriesRemoved']<=1024
                and result['bootId']!=op['observation']['bootId']
                and (details['phase']!='rolled_back' or details['directoriesRemoved']==0)
                and ('receipt' in details or details['phase']=='complete' and details['directoriesRemoved']==0)
                and ('receipt' not in details or isinstance(details['receipt'],str)
                    and re.fullmatch(r'[a-f0-9]{64}\.json',details['receipt'])),'cleanup_controller_receipt_invalid')
        name=self.evidence.save(user,{'schemaVersion':1,'kind':'software-cleanup-result','userId':user,
            'workspaceId':record['workspaceId'],'instanceId':record['billingCompute']['instanceId'],
            'observationReceipt':op['observationReceipt'],'result':result,
            'recordedAtUs':integer(self.p.power.meter.clock())})
        with self.c.lock:
            current=self._same(record)
            current['billingSoftwareCleanupLast']={'operationId':op['id'],'receipt':name}
            current['operation']=None;self.c._write_record(current)
        return None
