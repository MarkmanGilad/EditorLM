"""Owner-visible storage expansion projection. No provider actions or writes."""
from copy import deepcopy

from workspace_billing import BillingDenied, BillingStateError, identifier
from workspace_disk_growth import checked_operation
from workspace_filesystem_growth_control import checked_state, growth_request
from workspace_registration import infrastructure


def require(value):
    if not value: raise BillingStateError('workspace_storage_status_invalid')


def project(record, offer, user, controller, configuration=None):
    identifier(user); identifier(controller)
    require(isinstance(offer,dict) and set(offer)=={'account_id','assignment_id','plan_id','plan_revision','resource','disk_gib'}
        and offer['account_id']==user and infrastructure(offer)
        and type(offer['plan_revision']) is int and 1<=offer['plan_revision']<=2147483647)
    for key in ('assignment_id','plan_id'):identifier(offer[key])
    result=dict(schemaVersion=1,userId=user,state='not-created',quotaGiB=offer['disk_gib'],expansionGiB=None)
    if record is None:return result
    require(isinstance(record,dict) and record.get('userId')==user)
    compute=record.get('billingCompute')
    if not compute or record.get('diskUniqueId') is None:return result
    # Validate the same retained-disk identity used by the completion gate.
    growth_request(record,'00000000-0000-0000-0000-000000000000')
    capacity=compute.get('diskGiB')
    require(type(capacity) is int and 1<=capacity<=2147483647)
    if (record.get('operation') or {}).get('kind')=='billing-compute-change':
        from workspace_compute_change import checked_operation as checked_change
        require(isinstance(configuration,dict) and configuration.get('billingControllerId')==controller)
        operation=checked_change(record,configuration)
        if operation['disk'] is not None:
            review=any(operation[k]['phase']=='rejected' for k in ('disk','vm'))
            return result|dict(state='review' if review else 'expanding',expansionGiB=operation['target']['diskGiB'])
    if (record.get('operation') or {}).get('kind')=='billing-disk-grow':
        operation=checked_operation(record,controller)
        return result|dict(state='review' if operation['phase']=='rejected' else 'expanding',expansionGiB=operation['targetGiB'])
    growth=checked_state(record)
    if growth is not None and growth['receipt'] is None:
        return result|dict(state='finishing',expansionGiB=growth['targetGiB'])
    if result['quotaGiB']>capacity:return result|dict(state='restart-required')
    if growth is not None:
        return result|dict(state='applied',expansionGiB=growth['targetGiB'])
    return result|dict(state='not-required')


def read_status(entry, token):
    user,email=entry.c.verify.identity(token)
    with entry.c.lock:
        before=deepcopy(entry.c.read(user))
        require(before is None or isinstance(before,dict) and before.get('userId')==user and before.get('email')==email)
    try:offer=entry.p.client.provisioning_offer(token)
    except BillingDenied:
        return dict(schemaVersion=1,userId=user,state='unavailable',quotaGiB=None,expansionGiB=None)
    with entry.c.lock:
        # Never splice a new entitlement observation onto a concurrently
        # changed disk/operation. A later read can take a consistent snapshot.
        require(entry.c.read(user)==before)
        return project(before,offer,user,entry.p.power.observer.controller,entry.c.configuration)
