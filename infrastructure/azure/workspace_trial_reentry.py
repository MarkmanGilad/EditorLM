"""Local link from a completed trial deletion to one fresh environment.

This is not entitlement or deletion authority. SQL independently requires the
same completed removal when owner-authenticated registration replaces a binding.
"""
from workspace_billing import BillingStateError, identifier
from workspace_closure_inventory import digest


def context(record, controller):
    value = record.get('billingTrialReturn')
    if value is None: return None
    def require(condition):
        if not condition: raise BillingStateError('trial_reentry_record_invalid')
    require(isinstance(value, dict) and set(value) == {'actionId','controllerId','binding','coderOwnerId'}
            and value['controllerId'] == controller)
    identifier(value['actionId']); identifier(value['coderOwnerId'])
    history = record.get('billingTrialRemovalHistory')
    require(isinstance(history, list))
    matches = [row for row in history if isinstance(row, dict) and row.get('id') == value['actionId']]
    require(len(matches) == 1)
    journal = matches[0]; plan = journal.get('plan')
    require(journal.get('recorded') is True and journal.get('aborted') is False
        and isinstance(plan, dict) and journal.get('planSha256') == digest(plan)
        and plan.get('purpose') == 'trial-resource-removal' and plan.get('controllerId') == controller
        and plan.get('accountId') == record.get('userId') and plan.get('binding') == value['binding']
        and isinstance(journal.get('completion'), str) and len(journal['completion']) == 64
        and isinstance(journal.get('steps'), list) and bool(journal['steps'])
        and all(row.get('state') == 'done' for row in journal['steps'])
        and plan['context']['coderOwnerId'] == value['coderOwnerId'])
    binding = value['binding']
    require(isinstance(binding, dict) and set(binding) == {'account_id','workspace_id','instance_id','binding_revision'}
        and binding['account_id'] == record['userId'] and type(binding['binding_revision']) is int
        and 1 <= binding['binding_revision'] < 2147483647)
    for key in ('account_id','workspace_id','instance_id'): identifier(binding[key])
    require(record.get('coderOwnerId') == value['coderOwnerId']
        and record.get('workspaceId') != binding['workspace_id']
        and (record.get('billingCompute') or {}).get('instanceId') != binding['instance_id'])
    return value


def initial_revision(record, controller):
    value = context(record, controller)
    return value['binding']['binding_revision'] if value is not None else 0
