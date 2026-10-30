"""Select a durable warm claim only after the normal first-hour reservation.

No provider mutation occurs here. A missing/disabled/mismatched pool keeps the
normal cold path. Once claimed, errors retain that exact claim for recovery.
"""
from workspace_billing import BillingDenied, BillingUnavailable
from workspace_billing_idle_policy import IdlePolicies
from workspace_warm_pool_assignment import prepare, reserved, require
from workspace_warm_pool_contract import current_intent


def select(power,user):
    runtime=getattr(power.c,'warm_pool',None)
    if runtime is None:return None
    catalog=runtime.pool.catalog
    with power.c.lock:
        record=power.c.read(user);compute=record['billingCompute']
        require(record.get('operation') is None)
        if compute['azureVmId'] is not None or 'warmBinding' in compute:return None
        state=catalog.read()
        claimed=[s for s in state['slots'] if s['claim'] and s['claim']['instanceId']==compute['instanceId']]
        selected=catalog.selected
        if not claimed and (not selected['enabled'] or user not in selected['allowedUsers']
                or power.meter.clock()>=selected['expiresAtUs']
                or compute['resource']!=selected['resource']
                or compute['vmSize']!=catalog.configuration['billingMachineSizes'][selected['resource']]):return None
        pointer=catalog.configuration.get('warmPoolRelease')
        if not claimed and pointer is not None and (record.get('billingRelease') or {}).get('pointer')!=pointer:return None
        if not claimed:
            now=power.meter.clock()
            ready=[s for s in state['slots'] if s['phase']=='ready' and s['intent']['expiresAtUs']>now
                   and current_intent(catalog.configuration,s['intent'])]
            if not any(0<=now-s['observation']['observedAtUs']<=30_000_000 for s in ready):
                # Guest/ARM verification can outlive the 30-second claim proof.
                # Release the entry lock so the existing pool worker can publish
                # its refresh, instead of immediately creating a second VM.
                # Never claim stale evidence or wait indefinitely for a dead pool.
                if any(30_000_000<now-s['observation']['observedAtUs']<120_000_000 for s in ready):
                    return {'action':'wait'}
                return None
        intent=reserved(record)
        try:
            IdlePolicies(power.c,power.client).read(user,require_fresh=True)
            admitted=power.client.admit(user,intent['id'])
            if (not isinstance(admitted,dict) or type(admitted.get('hour_number')) is not int
                    or admitted!=dict(intent,admitted=True) or admitted.get('admitted') is not True):
                raise BillingUnavailable('billing_admission_invalid')
        except BillingDenied:return {'action':'denied'}
        except BillingUnavailable:return {'action':'wait'}
        # Re-read after policy persistence, before claiming. The catalog and
        # journal share this lock, and the runtime owns the controller lease.
        record=power.c.read(user)
        require(reserved(record)==intent and record.get('operation') is None)
        slot=catalog.claim(user,record['workspaceId'],compute['instanceId'],intent['cycle_id'],power.meter.clock())
        # The account round trip may age the selected proof past the claim
        # boundary. Re-evaluate on the next entry pass, with the same bounded
        # refresh check, rather than turning this race into a cold allocation.
        if slot is None:return {'action':'wait'}
        record['operation']=prepare(power.c.configuration,record,slot)
        power.c.save_billing_warm(record,None)
        return {'action':'wait'}
