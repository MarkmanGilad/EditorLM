"""Durable owner-authenticated billing registration before machine admission.

No Azure mutation occurs here. The trusted observer must verify the owner,
target, stopped state and actual/planned instance. For replacement it also
attests that the previously registered incarnation is absent. User access tokens
are used only for the outbound call and never written to controller records.
"""
from copy import deepcopy
import re
from uuid import uuid4

from workspace_billing import BillingUnavailable, BillingDenied, BillingConflict, BillingStateError, identifier

INTENT_FIELDS={'operation_id','workspace_id','instance_id','assignment_id','resource','disk_gib','expected_revision'}
RECEIPT_FIELDS=INTENT_FIELDS|{'account_id','controller_id','target','revision'}
DISK_FIELDS={'disk_id','disk_unique_id','disk_gib'}


def infrastructure(value):
    return (isinstance(value.get('resource'),str) and re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,79}',value['resource'])
            and type(value.get('disk_gib')) is int and 1<=value['disk_gib']<=2147483647)


def check_intent(value, workspace):
    if (not isinstance(value,dict) or set(value) not in (INTENT_FIELDS,INTENT_FIELDS|{'retained_disk'},INTENT_FIELDS|{'replaces_trial_removal'}) or value.get('workspace_id')!=workspace
            or not infrastructure(value) or type(value.get('expected_revision')) is not int
            or not 0<=value['expected_revision']<2147483647):
        raise BillingStateError('machine_registration_record_invalid')
    for field in ('operation_id','workspace_id','instance_id','assignment_id'):
        identifier(value[field])
    if 'replaces_trial_removal' in value:
        identifier(value['replaces_trial_removal'])
        if value['expected_revision'] == 0: raise BillingStateError('machine_registration_record_invalid')
    if 'retained_disk' in value:
        disk=value['retained_disk']
        if (not isinstance(disk,dict) or set(disk)!=DISK_FIELDS
                or type(disk['disk_gib']) is not int or disk['disk_gib']!=value['disk_gib']
                or not isinstance(disk['disk_id'],str) or not disk['disk_id'].endswith(
                    '/providers/Microsoft.Compute/disks/editorlm-ws-'+workspace[:8]+'-data')):
            raise BillingStateError('machine_registration_record_invalid')
        identifier(disk['disk_unique_id'])


def check_receipt(value, record, controller):
    if (not isinstance(value,dict) or set(value) not in (RECEIPT_FIELDS,RECEIPT_FIELDS|{'retained_disk'},RECEIPT_FIELDS|{'replaces_trial_removal'}) or value.get('target')!='dedicated-test'
            or value.get('account_id')!=record['userId'] or value.get('controller_id')!=controller
            or type(value.get('revision')) is not int):
        raise BillingStateError('machine_registration_record_invalid')
    check_intent({key:value[key] for key in set(value)-{'account_id','controller_id','target','revision'}},record['workspaceId'])
    if value['revision']!=value['expected_revision']+1:
        raise BillingStateError('machine_registration_record_invalid')


def registration_state(record, controller):
    from workspace_trial_reentry import context, initial_revision
    identifier(controller)
    identifier(record.get('userId')); identifier(record.get('workspaceId'))
    state=deepcopy(record.get('billingRegistration'))
    if state is None:
        return {'schemaVersion':1,'current':None,'pending':None}
    if (not isinstance(state,dict) or set(state)!={'schemaVersion','current','pending'}
            or type(state['schemaVersion']) is not int or state['schemaVersion']!=1):
        raise BillingStateError('machine_registration_record_invalid')
    if state['current'] is not None:
        check_receipt(state['current'],record,controller)
    if state['pending'] is not None:
        check_intent(state['pending'],record['workspaceId'])
        if state['pending']['expected_revision']!=(state['current']['revision'] if state['current'] else initial_revision(record,controller)):
            raise BillingStateError('machine_registration_record_invalid')
        returned = context(record,controller) if state['current'] is None else None
        expected = returned['actionId'] if returned is not None else None
        if state['pending'].get('replaces_trial_removal') != expected:
            raise BillingStateError('machine_registration_record_invalid')
    return state


def registered_binding(record, proof, controller):
    state=registration_state(record,controller)
    current=state['current']
    if (state['pending'] is not None or current is None or not isinstance(proof,dict) or not infrastructure(proof)
            or any(current[key]!=proof.get(key) for key in ('account_id','workspace_id','instance_id','resource','disk_gib','target'))):
        return None
    return deepcopy(current)


class MachineRegistration:
    def __init__(self, control, client, observer):
        if control.configuration.get('deploymentTarget')!='dedicated-test':
            raise BillingStateError('billing_target_invalid')
        self.controller=identifier(control.configuration.get('billingControllerId'))
        self.control,self.client,self.observer=control,client,observer

    def _save(self, record, state):
        record['billingRegistration']=deepcopy(state)
        self.control.save_billing_fields(record,{'billingRegistration'})

    def register(self, user, owner_token):
        with self.control.lock:
            record=self.control.read(identifier(user))
            if not isinstance(record,dict) or record.get('userId')!=user:
                raise BillingStateError('billing_owner_invalid')
            state=registration_state(record,self.controller)
            proof=self.observer(record)
            if (not isinstance(proof,dict) or proof.get('target')!='dedicated-test'
                    or proof.get('account_id')!=user or proof.get('workspace_id')!=record['workspaceId']
                    or not infrastructure(proof) or type(proof.get('operation_terminal')) is not bool
                    or proof.get('power') not in {'running','deallocated','absent','unknown'}):
                raise BillingStateError('billing_observation_invalid')
            identifier(proof.get('instance_id'))
            if proof['power'] not in {'deallocated','absent'} or not proof['operation_terminal']:
                return {'action':'wait'}
            current=state['current']
            if current and current['instance_id']!=proof['instance_id']:
                if (proof.get('previous_instance_id')!=current['instance_id'] or proof.get('previous_instance_absent') is not True):
                    return {'action':'verify'}
            if state['pending'] is None and registered_binding(record,proof,self.controller) is not None:
                return {'action':'bound','binding':deepcopy(current)}
            billing=record.get('billing')
            if billing is not None and (not isinstance(billing,dict) or billing.get('phase')!='closed'
                    or any(billing.get(key) for key in ('current','pending','queue'))):
                return {'action':'wait'}
            if state['pending'] is None:
                try:
                    offer=self.client.provisioning_offer(owner_token)
                except BillingDenied:
                    return {'action':'denied'}
                except BillingUnavailable:
                    return {'action':'wait'}
                if (not isinstance(offer,dict) or set(offer)!={'account_id','assignment_id','plan_id','plan_revision','resource','disk_gib'}
                        or offer['account_id']!=user or not infrastructure(offer)
                        or type(offer['plan_revision']) is not int or not 1<=offer['plan_revision']<=2147483647):
                    return {'action':'wait'}
                try:
                    identifier(offer['assignment_id']); identifier(offer['plan_id'])
                except BillingStateError:
                    return {'action':'wait'}
                retained=None
                if offer['disk_gib']<proof['disk_gib'] and current is not None:
                    from workspace_disk_observation import physical_disk
                    retained=physical_disk(record,proof)
                if offer['resource']!=proof['resource'] or offer['disk_gib']!=proof['disk_gib'] and retained is None:
                    return {'action':'configure','offer':deepcopy(offer)}
                state['pending']={key:proof[key] for key in ('workspace_id','instance_id','resource','disk_gib')}
                state['pending'].update(operation_id=str(uuid4()),assignment_id=offer['assignment_id'],
                    expected_revision=current['revision'] if current else self._initial_revision(record))
                if current is None:
                    from workspace_trial_reentry import context
                    returned = context(record,self.controller)
                    if returned is not None: state['pending']['replaces_trial_removal'] = returned['actionId']
                if retained is not None:state['pending']['retained_disk']=retained
                self._save(record,state)
            intent=state['pending']
            if any(intent[key]!=proof[key] for key in ('workspace_id','instance_id','resource','disk_gib')):
                return {'action':'verify'}
            if 'retained_disk' in intent:
                from workspace_disk_observation import physical_disk
                if physical_disk(record,proof)!=intent['retained_disk']:return {'action':'verify'}
            try:
                receipt=self.client.bind_workspace(owner_token,deepcopy(intent))
            except BillingDenied:
                return {'action':'denied'}
            except BillingConflict:
                return {'action':'reconcile'}
            except BillingUnavailable:
                return {'action':'wait'}
            try:
                check_receipt(receipt,record,self.controller)
                if any(receipt.get(key)!=value for key,value in intent.items()):
                    raise BillingStateError('machine_registration_response_invalid')
            except BillingStateError:
                return {'action':'wait'}
            state['current']=deepcopy(receipt)
            state['pending']=None
            self._save(record,state)
            return {'action':'bound','binding':deepcopy(receipt)}

    def _initial_revision(self, record):
        from workspace_trial_reentry import initial_revision
        return initial_revision(record,self.controller)
