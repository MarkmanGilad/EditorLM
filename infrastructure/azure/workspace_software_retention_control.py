"""Controller-owned, read-back evidence for signed software observation.

Runs only in the existing lifecycle worker with an explicit operator policy.
It cannot close admission, wake a VM, clean software or authorize an update.
The private receipt store is on the controller, outside disposable workspaces.
"""
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import re
import secrets

from cloud_release_contract import require
from cloud_release_installer import codex, plain
from cloud_release_retention import private_document
from workspace_billing import admission_current, identifier, integer
from workspace_billing_prepared_update import response
from workspace_billing_software import expectations, installation_script

FIELD='billingSoftwareRetention'
BOUND=('userId','workspaceId','generation','billingCompute','billingDiskInstance',
       'billingBootstrap','billingSoftware','billingActivation','billingRecovery',
       'billingRelease','releaseTrust','operation','diskId','diskUniqueId',
       'filesystemUuid','diskContract','lifecycle',FIELD)


def serialized(value):return json.dumps(value,sort_keys=True,separators=(',',':')).encode()
def digest(raw):return hashlib.sha256(raw).hexdigest()
def sha(value):return isinstance(value,str) and re.fullmatch('[a-f0-9]{64}',value) is not None


def policy(configuration):
    value=configuration.get('softwareRetention')
    if value is None:return None
    require(configuration.get('deploymentTarget')=='dedicated-test'
        and isinstance(value,dict) and set(value)=={'observationSeconds','sampleSeconds'}
        and type(value['observationSeconds']) is int and 1<=value['observationSeconds']<=2147483647
        and type(value['sampleSeconds']) is int and 60<=value['sampleSeconds']<=86400,
        'retention_policy_invalid')
    return deepcopy(value)


def checked_observation(value, seconds):
    require(isinstance(value,dict),'retention_receipt_invalid')
    if value=={'status':'deferred','reason':'predecessor_unverified'}:return
    require(set(value)=={'status','reason','elapsedSeconds','requiredSeconds','checksArePointInTime'}
        and type(value['elapsedSeconds']) is int and value['elapsedSeconds']>=0
        and type(value['requiredSeconds']) is int and value['requiredSeconds']==seconds
        and value['checksArePointInTime'] is True,'retention_receipt_invalid')
    require((value['status']=='satisfied' and value['reason'] is None and value['elapsedSeconds']>=seconds)
        or (value['status']=='deferred' and value['reason']=='health_unverified')
        or (value['status']=='deferred' and value['reason']=='observation_window_pending'
            and value['elapsedSeconds']<seconds),'retention_receipt_invalid')


class RetentionEvidence:
    def __init__(self, root):self.root=Path(root)

    def save(self,user,value):
        # Reuse controller directory ownership and no-link checks; no user path
        # or guest-reported filename can select a destination.
        from workspace_billing_runtime import directory
        folder=directory(directory(self.root)/identifier(user))
        raw=serialized(value)
        require(len(raw)<=8192,'retention_receipt_limit')
        name=digest(raw)+'.json';path=plain(folder/name)
        if path.exists():require(private_document(path)==raw,'retention_evidence_conflict')
        else:codex.atomic(path,raw,0o600)
        require(private_document(path)==raw,'retention_evidence_readback_failed')
        return name


class BillingRetention:
    def __init__(self, control, provisioner, releases):
        require(control.configuration.get('deploymentTarget')=='dedicated-test'
            and provisioner.c is control and releases.c is control,'retention_target_invalid')
        self.c,self.p,self.releases=control,provisioner,releases
        self.evidence=RetentionEvidence(control.root/'software-retention')

    def _eligible(self,record,now):
        return (record.get('operation') is None and record.get('lifecycle')=='active'
            and record.get('bootstrapped') is True and record.get('billingRecovery') is None
            and admission_current(record,now))

    def _same(self,before):
        current=self.c.read(before['userId'])
        require(current is not None and all(current.get(k)==before.get(k) for k in BOUND)
            and self._eligible(current,self.p.power.meter.clock()),'retention_record_changed')
        proof=self.p.power.observer(current)
        require(proof['power']=='running' and proof['infrastructure_terminal'] is True,
            'retention_machine_unavailable')
        return current

    def observe(self,user):
        user=identifier(user);selected_policy=policy(self.c.configuration)
        if selected_policy is None or user not in self.c.configuration.get('updateActivationTestUsers',[]):
            return {'action':'disabled'}
        with self.c.lock:
            record=self.c.read(user);now=integer(self.p.power.meter.clock())
            if record is None or not self._eligible(record,now):return {'action':'deferred'}
            last=record.get(FIELD)
            if last is not None:
                require(isinstance(last,dict) and set(last)=={'attemptedAtUs','receipt'}
                    and type(last['attemptedAtUs']) is int and 0<=last['attemptedAtUs']<=now
                    and (last['receipt'] is None or isinstance(last['receipt'],str)
                        and re.fullmatch(r'[a-f0-9]{64}\.json',last['receipt'])), 'retention_state_invalid')
                if now-last['attemptedAtUs']<selected_policy['sampleSeconds']*1000000:return {'action':'current'}
            # A timeout or failure is rate limited too. Never reset the guest's
            # monotonic observation window or synthesize elapsed healthy time.
            self._same(record)
            record[FIELD]={'attemptedAtUs':now,'receipt':None}
            self.c._write_record(record)
            record=deepcopy(record)
        selected=self.releases.select(user)
        require('recovery' not in selected and selected['trust']==record['billingSoftware']['trust'],
            'retention_release_changed')
        expected=expectations(selected['checked'],selected['trust'],record,secrets.token_hex(32))
        script=installation_script(expected,selected['configuration'],{},action='observe',
            observation_seconds=selected_policy['observationSeconds'])
        with self.c.lock:self._same(record)
        result=response(self.c.azure.command(record['billingCompute']['vmName'],script),'observe')
        checked={k:expected[k] for k in ('nonce','generation','vmId','releaseId')}
        checked.update(manifestSha256=selected['trust']['manifestSha256'],
            bootId=record['billingActivation']['evidence']['bootId'],action='observe',admissionGranted=False)
        require(isinstance(result,dict) and set(result)==set(checked)|{'details'}
            and all(result[k]==v for k,v in checked.items()) and type(result['generation']) is int
            and result['admissionGranted'] is False,'retention_receipt_invalid')
        details=result['details']
        require(isinstance(details,dict) and set(details)=={'observation','selectionSha256','observationRecordSha256'}
            and sha(details['selectionSha256']),'retention_receipt_invalid')
        checked_observation(details['observation'],selected_policy['observationSeconds'])
        require((details['observation']=={'status':'deferred','reason':'predecessor_unverified'}
                    and details['observationRecordSha256'] is None)
            or sha(details['observationRecordSha256']),'retention_receipt_invalid')
        # Persist and read back before publishing a pointer in the owner record.
        # A racing lifecycle change leaves historical evidence, never authority
        # for that new generation or a pending destructive action.
        name=self.evidence.save(user,{'schemaVersion':1,'userId':user,'workspaceId':record['workspaceId'],
            'instanceId':record['billingCompute']['instanceId'],'policy':selected_policy,
            'requestedAtUs':now,'observedAtUs':integer(self.p.power.meter.clock()),'result':result})
        with self.c.lock:
            current=self._same(record)
            current[FIELD]={'attemptedAtUs':now,'receipt':name}
            self.c._write_record(current)
        return {'action':'observed','status':details['observation']['status']}
