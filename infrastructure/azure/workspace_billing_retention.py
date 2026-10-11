"""Validate the historical, owner-bound policy returned by the account service."""
from copy import deepcopy
from datetime import datetime, timezone

from workspace_billing import BillingStateError, identifier, integer

FIELDS = {'archive_after_hours','trial_retention_days','trial_first_notice_days',
          'trial_final_notice_days','empty_trial_retention_days','empty_trial_notice_days'}


def require(condition):
    if not condition: raise BillingStateError('billing_retention_policy_invalid')


def checked_policy(value, interval, controller):
    require(isinstance(value,dict) and set(value)=={'controller_id','account_id','workspace_id','instance_id',
        'since_us','revision','effective_at','definition'})
    identity = interval['binding']
    require(identifier(value['controller_id'])==identifier(controller)
        and value['account_id']==identity['accountId'] and value['workspace_id']==identity['workspaceId']
        and value['instance_id']==identity['instanceId'] and value['since_us']==str(integer(interval['sinceUs']))
        and type(value['revision']) is int and 1<=value['revision']<=2147483647)
    try:
        require(isinstance(value['effective_at'],str) and len(value['effective_at'])<=40)
        effective = datetime.fromisoformat(value['effective_at'].replace('Z','+00:00'))
        require(effective.tzinfo is not None)
        elapsed = effective.astimezone(timezone.utc)-datetime(1970,1,1,tzinfo=timezone.utc)
        effective_us = (elapsed.days*86400+elapsed.seconds)*1000000+elapsed.microseconds
        require(0<=effective_us<=interval['sinceUs'])
    except (ValueError,OverflowError,TypeError): raise BillingStateError('billing_retention_policy_invalid') from None
    definition = value['definition']
    require(isinstance(definition,dict) and set(definition)==FIELDS
        and all(type(definition[k]) is int and 1<=definition[k]<=999999 for k in FIELDS)
        and definition['archive_after_hours']<=876000 and definition['trial_retention_days']<=36500
        and definition['trial_retention_days']>definition['trial_first_notice_days']>definition['trial_final_notice_days']
        and definition['empty_trial_notice_days']<definition['empty_trial_retention_days']<=definition['trial_retention_days'])
    return deepcopy(value)
