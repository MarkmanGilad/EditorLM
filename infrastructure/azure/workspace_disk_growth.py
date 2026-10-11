"""Stopped, owner-authorized expansion of the same pinned Azure data disk."""
from copy import deepcopy
from uuid import uuid4

from workspace_billing import BillingDenied, BillingUnavailable, BillingConflict, BillingStateError, identifier
from workspace_registration import check_intent, check_receipt, registration_state, registered_binding
from workspace_filesystem_growth_control import growth_request
from workspace_billing_storage import observed_us, MAX_POLICY_AGE_US

DISK_UPDATE_API='?api-version=2023-10-02'
MAX_ATTEMPTS=8
RETRY_DELAY_US=60_000_000


def require(value):
    if not value:raise BillingStateError('workspace_disk_growth_invalid')


def context(record,controller):
    value=growth_request(record,'00000000-0000-0000-0000-000000000000')
    return dict(compute=deepcopy(record['billingCompute']),generation=record['generation'],
        diskBinding=value['diskBinding'],registration=registration_state(record,controller),
        growth=deepcopy(record.get('billingDiskGrowth')))


def checked_operation(record,controller):
    value=record.get('operation')
    require(isinstance(value,dict) and set(value)=={'kind','id','before','targetGiB','intent','receipt','phase','responseCode',
            'requestId','attempts','attemptAtUs'}
        and value['kind']=='billing-disk-grow' and value['phase'] in {'prepared','bound','submitted','accepted','rejected'})
    identifier(value['id'])
    identifier(value['requestId'])
    require(type(value['attemptAtUs']) is int and 0<=value['attemptAtUs']<2**63
        and isinstance(value['attempts'],list) and len(value['attempts'])<MAX_ATTEMPTS)
    seen=set();previous_at=-1
    for attempt in value['attempts']:
        require(isinstance(attempt,dict) and set(attempt)=={'requestId','responseCode','attemptAtUs'}
            and type(attempt['responseCode']) is int and 400<=attempt['responseCode']<500
            and attempt['responseCode'] not in (408,409,429)
            and type(attempt['attemptAtUs']) is int and previous_at<attempt['attemptAtUs']<=value['attemptAtUs']-RETRY_DELAY_US)
        identifier(attempt['requestId']);require(attempt['requestId'] not in seen)
        seen.add(attempt['requestId']);previous_at=attempt['attemptAtUs']
    require(value['requestId'] not in seen and (value['attempts'][0]['requestId'] if value['attempts'] else value['requestId'])==value['id'])
    require(value['before']==context(record,controller) and type(value['targetGiB']) is int
        and record['billingCompute']['diskGiB']<value['targetGiB']<=2147483647)
    billing=record.get('billing') or {}
    require(billing.get('phase')=='closed' and not any(billing.get(k) for k in ('current','pending','queue')))
    previous=value['before']['registration']
    require(previous['current'] is not None and previous['pending'] is None)
    intent=value['intent'];check_intent(intent,record['workspaceId'])
    require('retained_disk' not in intent and intent['operation_id']==value['id']
        and intent['instance_id']==record['billingCompute']['instanceId']
        and (intent['resource']==record['billingCompute']['resource'] or record.get('lifecycle')=='archived')
        and intent['disk_gib']==value['targetGiB']
        and intent['expected_revision']==previous['current']['revision'])
    receipt=value['receipt']
    if value['phase']=='prepared':require(receipt is None and value['responseCode'] is None and not value['attempts'])
    else:
        check_receipt(receipt,record,controller)
        require(all(receipt[k]==v for k,v in intent.items()))
        code=value['responseCode']
        if value['phase'] in {'bound','submitted'}:require(code is None)
        elif value['phase']=='accepted':require(type(code) is int and code in (200,202))
        else:require(type(code) is int and 400<=code<500 and code not in (408,409,429))
    return deepcopy(value)


def allowed_capacities(record,controller):
    if (record.get('operation') or {}).get('kind')!='billing-disk-grow':return {record['billingCompute']['diskGiB']}
    operation=checked_operation(record,controller)
    if operation['phase'] in {'submitted','accepted'}:
        return {record['billingCompute']['diskGiB'],operation['targetGiB']}
    return {record['billingCompute']['diskGiB']}


class DiskGrowth:
    def __init__(self,power):
        self.p=power;self.c=power.c;self.controller=power.observer.controller

    def _save(self,record,value,expected,**kwargs):
        record['operation']=deepcopy(value)
        self.c.save_billing_disk_growth(record,expected,**kwargs)

    def prepare(self,user,owner_token):
        """Return None when the ordinary launch needs no disk expansion."""
        record=self.c.read(user)
        if record.get('diskContract')!=1 or not (record.get('billingCompute') or {}).get('azureVmId'):return None
        proof=self.p.observer(record)
        if proof['power']=='running':return None
        billing=record.get('billing') or {}
        if (proof['power'] not in {'deallocated','absent'} or not proof['operation_terminal']
                or billing.get('phase')!='closed' or any(billing.get(k) for k in ('current','pending','queue'))):return None
        current=registered_binding(record,proof,self.controller)
        if current is None:return None
        try:offer=self.p.client.provisioning_offer(owner_token)
        except BillingDenied:return {'action':'denied'}
        except BillingUnavailable:return {'action':'wait'}
        # Reuse the offer validation used for fresh machines, including the
        # administrator-selected tier mapping, before constructing any intent.
        from workspace_billing_observer import new_compute_intent
        selected=new_compute_intent(record,offer,self.c.configuration)
        if selected['diskGiB']<=record['billingCompute']['diskGiB']:return None
        if (selected['resource']!=record['billingCompute']['resource']
                and not (proof['power']=='absent' and record.get('lifecycle')=='archived')):
            return {'action':'configure','reason':'machine_tier','offer':deepcopy(offer)}
        from workspace_disk_observation import physical_disk
        physical_disk(record,proof)
        identifier(record['billingCompute']['azureVmId'])
        operation_id=str(uuid4())
        intent=dict(operation_id=operation_id,workspace_id=record['workspaceId'],
            instance_id=record['billingCompute']['instanceId'],assignment_id=offer['assignment_id'],
            resource=selected['resource'],disk_gib=selected['diskGiB'],expected_revision=current['revision'])
        operation=dict(kind='billing-disk-grow',id=operation_id,before=context(record,self.controller),
            targetGiB=selected['diskGiB'],intent=intent,receipt=None,phase='prepared',responseCode=None,
            requestId=operation_id,attempts=[],attemptAtUs=self.p.meter.clock())
        self._save(record,operation,None)
        return self.advance(user,owner_token)

    def _proof(self,record,operation):
        proof=self.p.observer(record)
        if proof['power'] not in {'deallocated','absent'} or proof['infrastructure_terminal'] is not True:return None
        if operation['intent']['resource']!=operation['before']['compute']['resource']:
            require(proof['power']=='absent' and record.get('lifecycle')=='archived')
        disk=proof.get('physical_disk');binding=operation['before']['diskBinding']
        if disk is None:return None
        require(isinstance(disk,dict) and set(disk)=={'disk_id','disk_unique_id','disk_gib'}
            and disk['disk_id']==binding['diskId'] and disk['disk_unique_id']==binding['diskUniqueId']
            and type(disk['disk_gib']) is int and disk['disk_gib'] in allowed_capacities(record,self.controller))
        return proof

    def advance(self,user,owner_token=None):
        record=self.c.read(user);operation=checked_operation(record,self.controller)
        proof=self._proof(record,operation)
        if proof is None:return {'action':'wait'}
        if operation['phase'] in {'submitted','accepted'}:
            if proof['physical_disk']['disk_gib']==operation['targetGiB']:
                self._save(record,None,operation,proof=proof)
                return {'action':'grown'}
            # An unchanged disk and even a lost HTTP reply do not prove that
            # Azure rejected the PATCH. Only observe; never dispatch again.
            return {'action':'reconcile'}
        if operation['phase']=='rejected':
            if len(operation['attempts'])+1>=MAX_ATTEMPTS:
                return {'action':'reconcile','reason':'disk_growth_attempt_limit'}
            now=self.p.meter.clock()
            if owner_token is None or now<operation['attemptAtUs']+RETRY_DELAY_US:
                return {'action':'reconcile','reason':'disk_growth_rejected'}
            # Only an authenticated owner continuation can retry a definitive
            # HTTP rejection. Background observation and ambiguous outcomes
            # never create another attempt or another signed binding.
            try:offer=self.p.client.provisioning_offer(owner_token)
            except BillingDenied:return {'action':'denied'}
            except BillingUnavailable:return {'action':'wait'}
            require(isinstance(offer,dict) and offer.get('account_id')==user
                and offer.get('assignment_id')==operation['intent']['assignment_id']
                and offer.get('resource')==operation['intent']['resource']
                and type(offer.get('disk_gib')) is int)
            if offer['disk_gib']<operation['targetGiB']:return {'action':'denied'}
            prior={k:operation[k] for k in ('requestId','responseCode','attemptAtUs')}
            retried=dict(operation,phase='bound',responseCode=None,requestId=str(uuid4()),
                attempts=operation['attempts']+[prior],attemptAtUs=now)
            self._save(record,retried,operation);operation=retried
        if operation['phase']=='prepared':
            if owner_token is None:return {'action':'wait'}
            try:receipt=self.p.client.bind_workspace(owner_token,deepcopy(operation['intent']))
            except BillingDenied:return {'action':'denied'}
            except BillingConflict:return {'action':'reconcile'}
            except BillingUnavailable:return {'action':'wait'}
            check_receipt(receipt,record,self.controller)
            require(all(receipt.get(k)==v for k,v in operation['intent'].items()))
            bound=dict(operation,phase='bound',receipt=deepcopy(receipt))
            self._save(record,bound,operation);operation=bound
        try:
            policy=self.p.client.storage_policy(self.controller,user,record['workspaceId'],
                record['billingCompute']['instanceId'],operation['receipt']['revision'])
        except BillingDenied:return {'action':'denied'}
        except BillingUnavailable:return {'action':'wait'}
        now=self.p.meter.clock();at=observed_us(policy['observed_at'])
        require(all(policy.get(k)==operation['receipt'][k] for k in
            ('controller_id','account_id','workspace_id','instance_id','assignment_id'))
            and type(policy.get('binding_revision')) is int and policy['binding_revision']==operation['receipt']['revision']
            and type(policy.get('registered_disk_gib')) is int and policy['registered_disk_gib']==operation['targetGiB']
            and type(policy.get('quota_gib')) is int and at<=now<at+MAX_POLICY_AGE_US)
        if policy['quota_gib']<operation['targetGiB']:return {'action':'denied'}
        record=self.c.read(user)
        require(record.get('operation')==operation)
        if self._proof(record,operation) is None:return {'action':'wait'}
        sent_at=self.p.meter.clock()
        if sent_at<operation['attemptAtUs']:return {'action':'wait'}
        submitted=dict(operation,phase='submitted',attemptAtUs=sent_at)
        self._save(record,submitted,operation)
        try:
            status,_,_=self.c.azure.grow_billing_disk(operation['before']['diskBinding']['diskId'],
                operation['targetGiB'],operation['requestId'])
        except Exception:return {'action':'reconcile'}
        if type(status) is not int:return {'action':'reconcile'}
        if status in (200,202):phase='accepted'
        elif 400<=status<500 and status not in (408,409,429):phase='rejected'
        else:return {'action':'reconcile'}
        record=self.c.read(user)
        self._save(record,dict(submitted,phase=phase,responseCode=status),submitted)
        return self.advance(user)
