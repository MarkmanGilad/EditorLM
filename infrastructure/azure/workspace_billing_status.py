"""Owner-only current compute/price evidence, without wake or ledger writes.

This is a projection, never permission to stop. A workload blocker requires a
separately fresh guest observation; absence of one is explicitly unknown.
"""
from copy import deepcopy

from workspace_billing import BillingStateError, HOUR_US, identifier, integer
from workspace_billing_funding import decision
from workspace_billing_funding_control import funding_grant
from workspace_billing_identity import identity_target


def require(value):
    if not value: raise BillingStateError('workspace_billing_status_invalid')


def empty(user, now):
    return dict(schemaVersion=1, userId=identifier(user), observedAtUs=str(integer(now)),
        power='unknown', operation='none', funding='unknown', fundingReason=None,
        hourlyCreditUnits=None, rateRevision=None, rateAppliesUntilUs=None,
        chargeMode='unknown', stopBlocker='unknown', workloadObservedAtUs=None)


def project(record, proof, state, now, deployment):
    """Inputs come from the existing meter validator and physical observer."""
    user=identifier(record['userId']); result=empty(user,now)
    require(proof['target']=='dedicated-test' and proof['account_id']==user
        and proof['workspace_id']==record['workspaceId']
        and proof['instance_id']==record['billingCompute']['instanceId'])
    require(proof['power'] in {'running','deallocated','absent','unknown'})
    result['power']=proof['power']
    operation=record.get('operation') or {}
    if operation:
        result['operation']={
            'billing-idle':'stopping', 'billing-archive':'archiving', 'billing-closure':'closing',
            'billing-disk-grow':'changing', 'billing-compute-change':'changing',
            'billing-restore':'restoring', 'billing-identity':'starting', 'billing-power':'starting',
            'billing-disk':'starting', 'billing-bootstrap':'starting', 'billing-software':'starting',
            'billing-activation':'starting'}.get(operation.get('kind'),'unknown')
    if proof['power'] in {'deallocated','absent'}:
        return result|dict(funding='inactive',chargeMode='inactive',stopBlocker='not-running')
    if proof['power']!='running': return result
    if operation or proof.get('infrastructure_terminal') is not True:
        result['stopBlocker']='operation'
    else:
        from workspace_idle_observation import read as read_observation
        workload=read_observation(record,now)
        result.update(stopBlocker=workload['blocker'],workloadObservedAtUs=workload['observedAtUs'])
    if state is None or state['phase']!='running' or integer(now)<integer(state['last_observed_us']):
        return result
    current=state['current']
    if current is not None and current['start'] is not None:
        start=integer(current['start']); end=start+HOUR_US
        if start<=now<end and end==state['coverage_end']:
            receipt=current['receipt']
            result.update(hourlyCreditUnits=receipt['reserved_credit_units'],rateRevision=receipt['rate_revision'],
                rateAppliesUntilUs=str(end),chargeMode='reserved')
    covered=state.get('coverage_end')
    if covered is not None and now>=integer(covered):
        # The approved gap/finalization interval is borne by the operator.
        # Do not label an expired historical rate as the current charge.
        result['chargeMode']='operator-covered'
    try:
        candidate=funding_grant(record,deployment,now,1)
        result['funding']=decision(candidate,now)
        result['fundingReason']=candidate['reason']
    except (BillingStateError,ValueError,KeyError,TypeError):
        pass  # A price receipt alone does not prove delivered editor admission.
    return result


def read_status(entry, token):
    user,email=entry.c.verify.identity(token)
    power=entry.p.power
    with entry.c.lock:
        before=deepcopy(entry.c.read(identifier(user)))
        now=integer(power.meter.clock())
        result=empty(user,now)
        if before is None:
            return result|dict(power='not-created',funding='inactive',chargeMode='inactive',stopBlocker='not-running')
        require(isinstance(before,dict) and before.get('userId')==user and before.get('email')==email)
        compute=before.get('billingCompute')
        # The observer can capture a first physical identity during ordinary
        # provisioning. A status read must not invoke that write path.
        if not isinstance(compute,dict) or compute.get('azureVmId') is None:
            return result|dict(operation='starting' if before.get('operation') else 'unknown')
        record,proof,_,state=power.meter._load(user)
        require(record==before and entry.c.read(user)==before)
        identity=identity_target(entry.c.configuration)
        deployment='credits-new-azure:'+identity.project_ref+':'+identity.account_origin
        return project(record,proof,state,integer(power.meter.clock()),deployment)
