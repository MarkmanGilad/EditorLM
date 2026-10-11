"""Controller-only signed trial resource journal. Never calls Azure or Coder."""
import hashlib
import json
import re

import psycopg
from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse

from account_gateway import timestamp
from machine_billing import MachineControllers, identifier, unique_object
from machine_provisioning_proof import ProvisioningProof

SCOPE = {'account_id', 'workspace_id', 'instance_id', 'binding_revision', 'operation'}
FIELDS = {
    'status': set(),
    'history': {'history_id', 'project_created', 'source_added', 'complete_history', 'observed_at', 'evidence_sha256'},
    'inventory': {'inventory_id', 'resources', 'evidence_sha256', 'observed_at'},
    'begin': {'case_id', 'action_id', 'inventory_id', 'plan_sha256'},
    'abort': {'case_id', 'action_id', 'inventory_id', 'plan_sha256'},
    'claim': {'action_id', 'request_id', 'resource_id'},
    'unsent': {'action_id', 'request_id', 'resource_id', 'plan_sha256', 'evidence_sha256'},
    'cancel': {'action_id'},
    'finish': {'action_id', 'plan_sha256', 'results', 'evidence_sha256'},
}


def validate(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get('operation'), str):
        raise ValueError('trial_resource_request_invalid')
    operation = payload['operation']
    if operation not in FIELDS or set(payload) != SCOPE | FIELDS[operation]:
        raise ValueError('trial_resource_request_invalid')
    for key in ('account_id', 'workspace_id', 'instance_id', 'inventory_id', 'case_id', 'action_id', 'request_id', 'history_id'):
        if key in payload: identifier(payload[key])
    if type(payload['binding_revision']) is not int or not 1 <= payload['binding_revision'] <= 2147483647:
        raise ValueError('trial_resource_request_invalid')
    for key in ('plan_sha256', 'evidence_sha256'):
        if key in payload and (not isinstance(payload[key], str) or not re.fullmatch('[a-f0-9]{64}', payload[key])):
            raise ValueError('trial_resource_request_invalid')
    if operation in {'claim','unsent'} and (not isinstance(payload['resource_id'], str) or not 1 <= len(payload['resource_id']) <= 2048
            or any(ord(char) < 32 or ord(char) == 127 for char in payload['resource_id'])):
        raise ValueError('trial_resource_request_invalid')
    if operation == 'history' and any(type(payload[key]) is not bool for key in ('project_created','source_added','complete_history')):
        raise ValueError('trial_resource_request_invalid')
    if operation in {'inventory','history'}:
        if not isinstance(payload['observed_at'], str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z', payload['observed_at']):
            raise ValueError('trial_resource_request_invalid')
        timestamp(payload['observed_at'])
    request = {key: value for key, value in payload.items() if key != 'account_id'}
    document = None
    key = 'resources' if operation == 'inventory' else 'results' if operation == 'finish' else None
    if key:
        rows = request.pop(key)
        if not isinstance(rows, list) or not 1 <= len(rows) <= 32:
            raise ValueError('trial_resource_request_invalid')
        seen = set()
        for row in rows:
            if (not isinstance(row, dict) or set(row) != ({'id', 'kind'} if key == 'resources' else {'id', 'kind', 'state'})
                    or row.get('kind') not in {'workspace', 'vm', 'os_disk', 'network', 'documents_disk'}
                    or not isinstance(row.get('id'), str) or not 1 <= len(row['id']) <= 2048
                    or any(ord(char) < 32 or ord(char) == 127 for char in row['id'])
                    or row['id'].casefold() in seen or key == 'results' and row.get('state') != 'deleted'):
                raise ValueError('trial_resource_request_invalid')
            seen.add(row['id'].casefold())
        document = json.dumps(rows, sort_keys=True, separators=(',', ':'), ensure_ascii=True)
        if len(document.encode()) > 32768: raise ValueError('trial_resource_request_invalid')
        request['document_sha256'] = hashlib.sha256(document.encode()).hexdigest()
    return request, document


def response(value, controller, payload):
    expected = {key: payload[key] for key in SCOPE} | {'controller_id': controller}
    if (not isinstance(value, dict) or set(value) != set(expected) | {'result'}
            or any(type(value[key]) is not type(item) or value[key] != item for key, item in expected.items())
            or not isinstance(value['result'], dict)):
        raise ValueError('trial_resource_response_invalid')
    result, operation = value['result'], payload['operation']
    if operation == 'claim':
        if type(result.get('send_allowed')) is not bool: raise ValueError('trial_resource_response_invalid')
        if result['send_allowed']:
            if (set(result) != {'send_allowed', 'action_id', 'request_id', 'resource_id', 'plan_sha256', 'valid_for_seconds'}
                    or any(result[key] != payload[key] for key in ('action_id', 'request_id', 'resource_id'))
                    or type(result['valid_for_seconds']) is not int or not 1 <= result['valid_for_seconds'] <= 30
                    or not isinstance(result['plan_sha256'], str) or not re.fullmatch('[a-f0-9]{64}', result['plan_sha256'])):
                raise ValueError('trial_resource_response_invalid')
        elif set(result) not in ({'send_allowed', 'request_id'}, {'send_allowed', 'state'}):
            raise ValueError('trial_resource_response_invalid')
        elif ('request_id' in result and result['request_id'] != payload['request_id']
                or 'state' in result and result['state'] not in {'protected','complete'}):
            raise ValueError('trial_resource_response_invalid')
    elif operation in {'unsent','history'}:
        if (set(result) != FIELDS[operation] | {'recorded'} or result['recorded'] is not True
                or any(type(result[key]) is not type(payload[key]) or result[key] != payload[key] for key in FIELDS[operation])):
            raise ValueError('trial_resource_response_invalid')
    elif operation == 'abort':
        if (set(result) != {'aborted','action_id','case_id','inventory_id','plan_sha256'}
                or type(result['aborted']) is not bool
                or any(result[key] != payload[key] for key in ('action_id','case_id','inventory_id','plan_sha256'))):
            raise ValueError('trial_resource_response_invalid')
    elif operation == 'cancel':
        if set(result) != {'cancelled'} or type(result['cancelled']) is not bool: raise ValueError('trial_resource_response_invalid')
    elif operation == 'finish':
        if set(result) != {'recorded', 'action_id', 'case_id'} or result['recorded'] is not True or result['action_id'] != payload['action_id']:
            raise ValueError('trial_resource_response_invalid')
        identifier(result['case_id'])
    elif operation == 'inventory':
        if set(result) != {'id', 'manifest_sha256', 'expires_at'} or result['id'] != payload['inventory_id']:
            raise ValueError('trial_resource_response_invalid')
        if not isinstance(result['manifest_sha256'], str) or not re.fullmatch('[a-f0-9]{64}', result['manifest_sha256']):
            raise ValueError('trial_resource_response_invalid')
        timestamp(result['expires_at'])
    elif operation == 'begin':
        if (set(result) != {'action_id','case_id','inventory_id','plan_sha256','started_at','completed'}
                or any(result[key] != payload[key] for key in ('action_id','case_id','inventory_id','plan_sha256'))
                or type(result['completed']) is not bool):
            raise ValueError('trial_resource_response_invalid')
        timestamp(result['started_at'])
    else:
        if result.get('state') == 'protected':
            if set(result) != {'state', 'blockers'} or not isinstance(result['blockers'], list) or not all(isinstance(x,str) for x in result['blockers']):
                raise ValueError('trial_resource_response_invalid')
        else:
            if (set(result) != {'state', 'case_id', 'mode', 'policy_revision', 'trial_end', 'delete_not_before'}
                    or result['state'] not in {'waiting','notice_pending','ready_for_resource_verification','deletion_pending','cancelled','deleted'}
                    or result['mode'] not in {'standard','empty'} or type(result['policy_revision']) is not int or result['policy_revision'] < 1):
                raise ValueError('trial_resource_response_invalid')
            identifier(result['case_id']); timestamp(result['trial_end']); timestamp(result['delete_not_before'])
    return value


class TrialResourceService:
    def __init__(self, store, controllers, proof):
        if (store.ledger_unit != 'microcredits' or not isinstance(controllers, MachineControllers)
                or not isinstance(proof, ProvisioningProof)):
            raise ValueError('trial_resource_configuration_invalid')
        self.store, self.controllers, self.proof = store, controllers, proof

    def execute(self, controller, payload):
        request, document = validate(payload)
        with self.store.transaction() as tx:
            bucket = hashlib.sha256(('trial-resource:' + controller).encode()).hexdigest()
            if not tx.allow(bucket, 300, 60): return 429, {'error': 'trial_resource_unavailable'}
        # This is an automated controller action, never an owner provisioning
        # proof. SQL additionally binds the account to this exact controller,
        # workspace, VM instance and registration revision before any effect.
        proof = self.proof._signed_request(controller, payload['account_id'], 'trial-resource', request)
        try:
            with self.store.transaction() as tx:
                value = tx.connection.execute('select editorlm_web.trial_resource_operation(%s,%s,%s)',
                                              (*proof, document)).fetchone()[0]
                value = response(value, controller, payload)
            return 200, value  # A permission is visible only after commit.
        except psycopg.Error as error:
            if error.diag.message_primary in {'trial_resource_scope_invalid', 'machine_provisioning_proof_invalid'}:
                return 403, {'error': 'trial_resource_not_allowed'}
            if error.diag.message_primary in {'trial_removal_conflict', 'trial_removal_aborted', 'trial_removal_not_ready', 'trial_removal_inventory_invalid',
                                              'trial_removal_resource_invalid', 'trial_removal_completion_invalid'}:
                return 409, {'error': 'trial_resource_conflict'}
            return 503, {'error': 'trial_resource_unavailable'}


def register_trial_resources(app, service):
    if service is None: return

    @app.post('/internal/cloud-billing/trial-resources')
    async def operate(request: Request):
        if (request.query_params or any(key in request.headers for key in ('origin','cookie','x-editorlm-owner-authorization'))
                or len(request.headers.getlist('authorization')) != 1):
            return JSONResponse({'error':'trial_resource_not_allowed'},403)
        controller = service.controllers.authenticate(request.headers.get('authorization'))
        if controller is None: return JSONResponse({'error':'trial_resource_not_allowed'},403)
        if request.headers.get('content-type','').split(';')[0] != 'application/json':
            return JSONResponse({'error':'trial_resource_request_invalid'},400)
        body = await request.body()
        if len(body) > 49152: return JSONResponse({'error':'trial_resource_request_invalid'},413)
        try:
            payload = json.loads(body, object_pairs_hook=unique_object)
            validate(payload)
        except Exception:
            return JSONResponse({'error':'trial_resource_request_invalid'},400)
        try:
            status, result = await run_in_threadpool(service.execute, controller, payload)
            return JSONResponse(result,status)
        except Exception:
            return JSONResponse({'error':'trial_resource_unavailable'},503)
