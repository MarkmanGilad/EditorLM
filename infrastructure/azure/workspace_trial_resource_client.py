"""Exact-scope trial journal client; a receipt is never physical completion."""
from datetime import datetime
import re
import time

from workspace_billing import identifier, BillingUnavailable
from workspace_billing_client import MachineBillingClient

SCOPE = {'account_id','workspace_id','instance_id','binding_revision'}


def require(value):
    if not value: raise BillingUnavailable('trial_resource_response_invalid')


def stamp(value):
    require(isinstance(value,str) and len(value)<=40)
    try: require(datetime.fromisoformat(value.replace('Z','+00:00')).tzinfo is not None)
    except (ValueError,TypeError): raise BillingUnavailable('trial_resource_response_invalid') from None


def sha(value):
    require(isinstance(value,str) and re.fullmatch('[a-f0-9]{64}',value))


class TrialResourceClient:
    def __init__(self, client, controller, *, monotonic=time.monotonic):
        require(isinstance(client,MachineBillingClient))
        self.client, self.controller, self.monotonic = client, identifier(controller), monotonic

    def _call(self, scope, operation, fields):
        require(isinstance(scope,dict) and set(scope)==SCOPE)
        for key in ('account_id','workspace_id','instance_id'): identifier(scope[key])
        require(type(scope['binding_revision']) is int and 1<=scope['binding_revision']<=2147483647)
        payload=scope|dict(operation=operation)|fields
        value=self.client._call('trial-resources',payload)
        expected=scope|dict(operation=operation,controller_id=self.controller)
        require(isinstance(value,dict) and set(value)==set(expected)|{'result'}
            and all(type(value[k]) is type(v) and value[k]==v for k,v in expected.items())
            and isinstance(value['result'],dict))
        return value['result']

    def status(self, scope):
        result=self._call(scope,'status',{})
        if result.get('state')=='protected':
            require(set(result)=={'state','blockers'} and isinstance(result['blockers'],list)
                and all(isinstance(x,str) for x in result['blockers']))
            return result
        require(set(result)=={'state','case_id','mode','policy_revision','trial_end','delete_not_before'}
            and result['state'] in {'waiting','notice_pending','ready_for_resource_verification','deletion_pending','cancelled','deleted'}
            and result['mode'] in {'standard','empty'} and type(result['policy_revision']) is int and result['policy_revision']>=1)
        identifier(result['case_id']); stamp(result['trial_end']); stamp(result['delete_not_before'])
        return result

    def inventory(self, scope, inventory_id, resources, evidence_sha256, observed_at):
        identifier(inventory_id); sha(evidence_sha256); stamp(observed_at)
        result=self._call(scope,'inventory',dict(inventory_id=inventory_id,resources=resources,
            evidence_sha256=evidence_sha256,observed_at=observed_at))
        require(set(result)=={'id','manifest_sha256','expires_at'} and result['id']==inventory_id)
        sha(result['manifest_sha256']); stamp(result['expires_at'])
        return result

    def history(self, scope, history_id, project_created, source_added, complete_history, evidence_sha256, observed_at):
        identifier(history_id); sha(evidence_sha256); stamp(observed_at)
        require(all(type(value) is bool for value in (project_created,source_added,complete_history)))
        fields=dict(history_id=history_id,project_created=project_created,source_added=source_added,
                    complete_history=complete_history,evidence_sha256=evidence_sha256,observed_at=observed_at)
        result=self._call(scope,'history',fields)
        require(set(result)==set(fields)|{'recorded'} and result['recorded'] is True
            and all(type(result[k]) is type(v) and result[k]==v for k,v in fields.items()))
        return result

    def begin(self, scope, case_id, action_id, inventory_id, plan_sha256):
        for value in (case_id,action_id,inventory_id): identifier(value)
        sha(plan_sha256)
        fields=dict(case_id=case_id,action_id=action_id,inventory_id=inventory_id,plan_sha256=plan_sha256)
        result=self._call(scope,'begin',fields)
        require(set(result)==set(fields)|{'started_at','completed'} and all(result[k]==v for k,v in fields.items())
            and type(result['completed']) is bool)
        stamp(result['started_at'])
        return result

    def claim(self, scope, action_id, request_id, resource_id, plan_sha256):
        identifier(action_id); identifier(request_id); sha(plan_sha256)
        require(isinstance(resource_id,str) and 1<=len(resource_id)<=2048 and not any(ord(c)<32 or ord(c)==127 for c in resource_id))
        started=self.monotonic()
        fields=dict(action_id=action_id,request_id=request_id,resource_id=resource_id)
        result=self._call(scope,'claim',fields)
        require(type(result.get('send_allowed')) is bool)
        if not result['send_allowed']:
            require((set(result)=={'send_allowed','request_id'} and result['request_id']==request_id)
                or (set(result)=={'send_allowed','state'} and result['state'] in {'protected','complete'}))
            return result
        require(set(result)==set(fields)|{'send_allowed','plan_sha256','valid_for_seconds'}
            and all(result[k]==v for k,v in fields.items()) and result['plan_sha256']==plan_sha256
            and type(result['valid_for_seconds']) is int and 1<=result['valid_for_seconds']<=30)
        require(0<=self.monotonic()-started<result['valid_for_seconds'])
        return result

    def cancel(self, scope, action_id):
        result=self._call(scope,'cancel',dict(action_id=identifier(action_id)))
        require(set(result)=={'cancelled'} and type(result['cancelled']) is bool)
        return result

    def abort(self, scope, case_id, action_id, inventory_id, plan_sha256):
        for value in (case_id,action_id,inventory_id): identifier(value)
        sha(plan_sha256)
        fields=dict(case_id=case_id,action_id=action_id,inventory_id=inventory_id,plan_sha256=plan_sha256)
        result=self._call(scope,'abort',fields)
        require(set(result)==set(fields)|{'aborted'} and type(result['aborted']) is bool
            and all(result[k]==value for k,value in fields.items()))
        return result

    def unsent(self, scope, action_id, request_id, resource_id, plan_sha256, evidence_sha256):
        identifier(action_id); identifier(request_id); sha(plan_sha256); sha(evidence_sha256)
        fields=dict(action_id=action_id,request_id=request_id,resource_id=resource_id,
                    plan_sha256=plan_sha256,evidence_sha256=evidence_sha256)
        result=self._call(scope,'unsent',fields)
        require(set(result)==set(fields)|{'recorded'} and result['recorded'] is True
                and all(result[k]==value for k,value in fields.items()))
        return result

    def complete(self, scope, action_id, case_id, plan_sha256, results, evidence_sha256):
        identifier(action_id); identifier(case_id); sha(plan_sha256); sha(evidence_sha256)
        result=self._call(scope,'finish',dict(action_id=action_id,plan_sha256=plan_sha256,
            results=results,evidence_sha256=evidence_sha256))
        require(set(result)=={'recorded','action_id','case_id'} and result['recorded'] is True
            and result['action_id']==action_id and result['case_id']==case_id)
        return result
