"""Reuse signed update leases without occupying credit-workspace operations.

This adapter currently permits preparation only. Activation must use the billing
admission/receipt coordinator; a guest phase report cannot authorize cutover.
"""
from copy import deepcopy
from types import SimpleNamespace

from workspace_billing import BillingStateError, identifier
from workspace_billing_release import BillingRelease
from workspace_billing_recovery import installed_trust
from workspace_http import Fault
from workspace_rebuild import Rebuild
from workspace_release_broker import ReleaseBroker
from workspace_updates import Updates

BOUND = ('userId','email','workspaceId','generation','billingCompute','billingBootstrap',
         'billingSoftware','billingActivation','billingRecovery','billingPreparedUpdate','releaseTrust','diskId','diskUniqueId',
         'filesystemUuid','diskContract','bootstrapped','lifecycle','operation')


def binding(record):
    return {'generation':record.get('generation'),
            'instanceId':(record.get('billingCompute') or {}).get('instanceId')}


def eligible(control, record):
    if (record.get('userId') in control.configuration.get('replacementTestUsers', [])
            or not Rebuild(control).eligible(record) or record.get('billingEntry') is not True
            or (record.get('billingPreparedUpdate') or {}).get('phase') in ('installing','recovering','installed','aborting','recovered')):
        return False
    software=record.get('billingSoftware') or {}; installed=software.get('binding')
    trust=record.get('releaseTrust')
    return (isinstance(installed,dict) and isinstance(trust,dict)
            and installed.get('generation')==record.get('generation')
            and installed.get('instanceId')==(record.get('billingCompute') or {}).get('instanceId')
            and installed==(record.get('billingBootstrap') or {}).get('binding')
            and installed==(record.get('billingActivation') or {}).get('binding')
            and installed_trust(record) is not None
            and installed_trust(record)==software.get('trust')==(record.get('billingActivation') or {}).get('trust')
            and trust==(record.get('billingRelease') or {}).get('trust'))


class Record(dict):
    def __init__(self, original):
        super().__init__(deepcopy(original));self.original=deepcopy(original)
        journal=original.get('billingMaintenance')
        if journal is not None:
            if (not isinstance(journal,dict) or not {'schemaVersion','binding','operation'} <= set(journal)
                    or set(journal) - {'schemaVersion','binding','operation','maintenanceIdentity','lastUpdate'}
                    or type(journal['schemaVersion']) is not int or journal['schemaVersion']!=1
                    or not isinstance(journal['binding'],dict) or set(journal['binding'])!={'generation','instanceId'}
                    or type(journal['binding']['generation']) is not int or journal['binding']['generation']<1
                    or journal['operation'] is not None and not isinstance(journal['operation'],dict)
                    or any(key in journal and not isinstance(journal[key],dict) for key in ('maintenanceIdentity','lastUpdate'))):
                raise Fault('workspace_maintenance_state_invalid')
            try:identifier(journal['binding']['instanceId'])
            except BillingStateError:raise Fault('workspace_maintenance_state_invalid') from None
        journal=journal or {}
        current=journal.get('binding')==binding(original)
        self['operation']=deepcopy(journal.get('operation')) if current else None
        for key in ('maintenanceIdentity','lastUpdate'):
            self.pop(key,None)
            if current and key in journal:self[key]=deepcopy(journal[key])
        # The ordinary provisioning operation remains in original and is never
        # copied back from the generic update protocol's projected operation.


class PreparationStore:
    def __init__(self, control):
        self.real=control
        self.lock=control.lock;self.configuration=control.configuration;self.azure=control.azure
        rebuild=Rebuild(control)
        # Immutable software preparation does not need to wait for document or
        # transfer activity. This adapter cannot activate; actual provisioning
        # operations are separately fenced by available() and the scoped write.
        self.rebuild=SimpleNamespace(eligible=lambda record:eligible(control,record),
                                    busy=lambda user:False,disk=rebuild.disk)
        self.verified_workspace=control.verified_workspace

    def read(self,user):
        record=self.real.read(user)
        return Record(record) if record is not None else None

    def records(self):
        return [Record(record) for record in self.real.records()]

    def save(self,record):
        if not isinstance(record,Record):raise Fault('workspace_record_stale',409)
        with self.lock:
            current=self.real.read(record['userId']);old=record.original
            if (current is None or any(current.get(k)!=old.get(k) for k in BOUND)
                    or current.get('billingMaintenance')!=old.get('billingMaintenance')
                    or current.get('operation') is not None
                    or not eligible(self.real,current)):
                raise Fault('workspace_record_stale',409)
            op=record.get('operation')
            if op is not None and (op.get('kind')!='update' or op.get('activationStarted') is not False
                    or op.get('phase') not in {'issued','downloading','prepared','failed','deferred'}):
                raise Fault('billing_update_activation_unavailable',409)
            identity=record.get('maintenanceIdentity')
            for value in (identity,op):
                if value is not None and (value.get('generation')!=current.get('generation')
                        or value.get('vmId')!=(current.get('billingCompute') or {}).get('azureVmId')):
                    raise Fault('workspace_record_stale',409)
            if identity is not None and any(identity.get(k)!=current.get(k) for k in ('userId','workspaceId')):
                raise Fault('workspace_record_stale',409)
            if op is not None and not {'releasePointer','releaseTrust'} <= set(op):
                raise Fault('update_release_invalid')
            if any(record.get(k)!=old.get(k) for k in ('releaseTrust','releaseSequence','releaseSha256')):
                raise Fault('billing_update_activation_unavailable',409)
            journal={'schemaVersion':1,'binding':binding(current),'operation':deepcopy(op)}
            for key in ('maintenanceIdentity','lastUpdate'):
                if key in record:journal[key]=deepcopy(record[key])
            previous=current.get('billingMaintenance')
            if previous is not None and previous.get('binding')!=journal['binding']:
                current.setdefault('billingMaintenanceHistory',[]).append(deepcopy(previous))
            current['billingMaintenance']=journal
            self.real._write_record(current)


class PreparationUpdates(Updates):
    def available(self,user):
        try:identifier(user)
        except BillingStateError:raise Fault('maintenance_identity_invalid',403) from None
        record=self.c.read(user)
        if record is None or record.original.get('operation') is not None:
            raise Fault('workspace_operation_pending',409)
        return record

    def enroll(self,uid,*,lifetime=86400):
        with self.c.lock:
            self.available(uid)
            return super().enroll(uid,lifetime=lifetime)

    def issue(self,uid,release_id,digest,sequence,*,assignment=None):
        if assignment is None:raise Fault('update_release_invalid')
        with self.c.lock:
            self.available(uid)
            return super().issue(uid,release_id,digest,sequence,assignment=assignment)

    def machine(self,token):
        record=super().machine(token)
        self.available(record['userId'])
        return record

    def authorize(self,token):
        record=super().authorize(token)
        self.available(record['userId'])
        return record

    def report(self,ticket,body):
        if isinstance(body,dict) and body.get('phase') in {'applying','complete','rolled_back'}:
            raise Fault('billing_update_activation_unavailable',409)
        return super().report(ticket,body)


class PreparationBroker(ReleaseBroker):
    def __init__(self,store,configuration,*,storage):
        super().__init__(store,configuration,storage=storage)
        self.credit=BillingRelease(store.real,configuration,storage=storage)

    def checked(self,pointer,state=None):
        selected=self.credit._checked(pointer,state)
        return selected['checked'],selected['trust'],pointer['manifestBlob'],'keyrings/'+pointer['keyringBlobSha256']+'.json'

    def poll(self,identity,body):
        if not isinstance(body,dict) or set(body) not in (set(),{'ticket'}):
            raise Fault('request_invalid',400)
        with self.c.lock:
            record=self.c.updates.machine(identity)
            if not body and record.get('operation') is None:
                from cloud_release_contract import parse
                pointer=parse(self.storage.read('channels/sandbox.json'))
                manifest,trust,_,_=self.checked(pointer,record.get('releaseTrust'))
                if trust==(record.get('billingRelease') or {}).get('trust'):
                    return {'schemaVersion':1,'status':'current','releaseId':manifest['releaseId']}
            return super().poll(identity,body)


def preparation_services(control,configuration,*,storage,clock):
    store=PreparationStore(control)
    updates=PreparationUpdates(store,clock=clock);store.updates=updates
    return updates,PreparationBroker(store,configuration,storage=storage)
