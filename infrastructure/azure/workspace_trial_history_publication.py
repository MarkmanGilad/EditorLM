"""Publish immutable history observations through the existing signed boundary.

A guest seal alone is not a fresh observation. Check the current closed cycle
and physical resources; persist the exact request before sending. No user files
or names are read, and a stopped VM is never started to gather this evidence.
"""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from workspace_billing import BillingUnavailable, identifier, integer
from workspace_closure_inventory import digest
from workspace_rebuild import disk_binding
from workspace_registration import registration_state
from workspace_trial_history_control import checked_stop, continuity
from workspace_trial_resource_client import sha, stamp


def require(value):
    if not value:raise BillingUnavailable('trial_history_publication_unavailable')


def scope(record,controller):
    registered=registration_state(record,controller)
    value=registered['current']
    require(value is not None and registered['pending'] is None
        and value['instance_id']==record['billingCompute']['instanceId'])
    return {key:value[key] for key in ('account_id','workspace_id','instance_id')}|{'binding_revision':value['revision']}


def facts(record):
    billing=record.get('billing') or {};compute=record['billingCompute']
    require(billing.get('phase')=='closed' and not any(billing.get(k) for k in ('current','pending','queue')))
    disk=disk_binding(record,restore=True);value=record.get('billingTrialHistoryStop')
    flags=dict(project_created=False,source_added=False,complete_history=False)
    if value is not None:
        value=checked_stop(value)
        if value['diskBinding']==disk and value['receipt'] is not None:
            proof=value['receipt'];identity=value['binding']
            flags.update(project_created=proof['projectCreated'],source_added=proof['sourceAdded'])
            flags['complete_history']=(proof['completeHistory'] and continuity(record)==proof
                and identity['cycleId']==billing.get('cycle_id')
                and identity['instanceId']==compute.get('instanceId')
                and identity['vmId']==compute.get('azureVmId') and identity['generation']==record.get('generation'))
    previous=record.get('billingTrialHistoryDelivery')
    if previous is not None:
        # Even an unacknowledged request is locally known evidence. Losing its
        # response or later changing the source cannot erase activity/a gap.
        old=checked_delivery(previous)['request']
        flags['project_created']=flags['project_created'] or old['project_created']
        flags['source_added']=flags['source_added'] or old['source_added']
        flags['complete_history']=flags['complete_history'] and old['complete_history']
    source=dict(diskBinding=disk,stop=value,cycleId=billing.get('cycle_id'),
        instanceId=compute['instanceId'],vmId=compute.get('azureVmId'),generation=record.get('generation'),
        lastStop=record.get('billingIdleLast'),facts=flags)
    return digest(source),flags


def timestamp(now):
    integer(now)
    return (datetime.fromtimestamp(now//1_000_000,timezone.utc)+timedelta(microseconds=now%1_000_000)).strftime('%Y-%m-%dT%H:%M:%S.%fZ')


def checked_delivery(value):
    require(isinstance(value,dict) and set(value)=={'schemaVersion','scope','sourceSha256','caseId',
        'observedAtUs','request','recorded'} and type(value['schemaVersion']) is int and value['schemaVersion']==1
        and type(value['recorded']) is bool)
    identifier(value['caseId']);sha(value['sourceSha256']);integer(value['observedAtUs'])
    bound=value['scope'];require(isinstance(bound,dict) and set(bound)=={'account_id','workspace_id','instance_id','binding_revision'}
        and type(bound['binding_revision']) is int and 1<=bound['binding_revision']<=2147483647)
    for key in ('account_id','workspace_id','instance_id'):identifier(bound[key])
    request=value['request'];require(isinstance(request,dict) and set(request)=={'history_id','project_created',
        'source_added','complete_history','evidence_sha256','observed_at'}
        and all(type(request[k]) is bool for k in ('project_created','source_added','complete_history')))
    identifier(request['history_id']);sha(request['evidence_sha256']);stamp(request['observed_at'])
    require(request['observed_at']==timestamp(value['observedAtUs']))
    return deepcopy(value)


class HistoryPublication:
    def __init__(self,runner):
        self.runner=runner;self.c=runner.c;self.client=runner.client

    def _observe(self,user,record,plan):
        inventory=self.runner.inventory
        if plan is None:
            observed=inventory.collect(user)
            require(observed['evidence']['power'] in {'deallocated','absent'}
                and observed['binding_revision']==self.runner._binding(record)['binding_revision'])
            return observed['evidence_sha256']
        # The ordinary inventory requires no operation. During partial removal
        # reuse its complete collection reader and the existing pinned observer.
        before=inventory._associated(inventory._collection(),plan['context'])
        allowed={row['id'].casefold() for row in plan['resources'] if row['kind']!='workspace'}
        require(set(before)<=allowed)
        vm=next((r for r in plan['resources'] if r['kind']=='vm'),None)
        proofs=[]
        if vm is not None:
            proof=self.runner.resources.observe(plan,vm)
            require(proof['state'] in {'present','deleted'});proofs.append(proof)
        if vm is None or proofs[0]['state']=='deleted':
            disk=next(r for r in plan['resources'] if r['kind']=='documents_disk')
            proof=self.runner.resources.observe(plan,disk)
            require(proof['state'] in {'present','deleted'});proofs.append(proof)
        # A present VM observer verifies deallocation and all attached physical
        # identities. Once absent, the data disk must be detached or absent too.
        after=inventory._associated(inventory._collection(),plan['context'])
        require(before==after and set(after)<=allowed)
        return digest(dict(resources=after,proofs=proofs))

    def publish(self,user,status,*,force=False,plan=None):
        if status.get('state') not in {'waiting','notice_pending','ready_for_resource_verification','deletion_pending'}:
            return False
        case=identifier(status['case_id'])
        with self.c.lock:
            record=self.c.read(user);self.runner._closed(record)
            if plan is None:
                require(record.get('operation') is None and record.get('lifecycle') in {'sleeping','archived'}
                    and record.get('bootstrapped') is False)
            else:require(self.runner._fence(user,record['billingTrialRemoval'])==record
                and record['billingTrialRemoval']['plan']==plan and plan['caseId']==case)
            bound=self.runner._binding(record);source,flags=facts(record)
            now=integer(self.runner.power.meter.clock());previous=record.get('billingTrialHistoryDelivery')
            if previous is not None:checked_delivery(previous)
            require(now>=record['billing']['last_observed_us']
                and (previous is None or now>=previous['observedAtUs']))
            same=previous is not None and previous['scope']==bound and previous['sourceSha256']==source
            age=now-previous['observedAtUs'] if previous is not None else None
            if (same and previous['recorded'] and previous['caseId']==case and age>=0
                    and (not force or age<=30_000_000)):return False
            reuse=same and not previous['recorded'] and 0<=age<=60_000_000
            if reuse:
                saved=deepcopy(previous) # Exact retry never refreshes observed_at.
            else:
                physical=self._observe(user,record,plan)
                require(self.c.read(user)==record)
                request=dict(history_id=str(uuid4()),**flags,observed_at=timestamp(now),
                    evidence_sha256=digest(dict(sourceSha256=source,physicalSha256=physical,observedAtUs=now)))
                saved=dict(schemaVersion=1,scope=bound,sourceSha256=source,caseId=case,
                    observedAtUs=now,request=request,recorded=False)
                self.c.save_billing_trial_history_delivery(record,saved)
                record=self.c.read(user)
            result=self.client.history(bound,**saved['request'])
            expected=saved['request']|{'recorded':True}
            require(isinstance(result,dict) and result==expected
                and all(type(result[k]) is type(v) for k,v in expected.items()))
            saved['recorded']=True
            self.c.save_billing_trial_history_delivery(record,saved)
            return True
