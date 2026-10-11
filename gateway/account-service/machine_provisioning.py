"""Provisioning HTTP gate. Disabled until explicitly wired with its SQL registry.

Unlike ordinary settlement, registration requires both an authenticated controller
and the owner's live user token. Account/controller IDs are never body fields.
"""
import hashlib
import json
import re

import psycopg
from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse

from machine_billing import identifier, unique_object
from machine_provisioning_auth import MachineProvisioningAuth, ProvisioningRejected, ProvisioningUnavailable
from machine_provisioning_proof import ProvisioningProof
from machine_closure_inventory import validate_inventory, inventory_proof_request, validate_inventory_receipt
from machine_closure_resources import validate_resources, resources_proof_request, validate_resources_receipt

OWNER_HEADER='x-editorlm-owner-authorization'


def configured_machine_provisioning(environment,store,controllers,provider,deployment):
    key_id=environment.get('EDITORLM_MACHINE_PROVISIONING_KEY_ID')
    key=environment.get('EDITORLM_MACHINE_PROVISIONING_SIGNING_KEY')
    if key_id is None and key is None:
        return None
    auth=MachineProvisioningAuth(controllers,provider,deployment)
    return MachineProvisioningService(store,auth,ProvisioningProof(deployment,key_id,key))


def validate_provisioning(action, payload):
    if not isinstance(payload,dict):
        raise ValueError('machine_provisioning_request_invalid')
    if action=='offer' and payload=={}:
        return ()
    if action=='closure-inventory':
        validate_inventory(payload)
        return ()
    if action=='closure-resources':
        validate_resources(payload)
        return ()
    fields={'operation_id','workspace_id','instance_id','assignment_id','resource','disk_gib','expected_revision'}
    if action!='bind' or set(payload) not in (fields,fields|{'retained_disk'},fields|{'replaces_trial_removal'}):
        raise ValueError('machine_provisioning_request_invalid')
    for key in ('operation_id','workspace_id','instance_id','assignment_id'):
        identifier(payload[key])
    if 'replaces_trial_removal' in payload:
        identifier(payload['replaces_trial_removal'])
        if payload['expected_revision'] == 0: raise ValueError('machine_provisioning_request_invalid')
    if (not isinstance(payload['resource'],str) or not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,79}',payload['resource'])
            or type(payload['disk_gib']) is not int or not 1<=payload['disk_gib']<=2147483647
            or type(payload['expected_revision']) is not int or not 0<=payload['expected_revision']<2147483647):
        raise ValueError('machine_provisioning_request_invalid')
    if 'retained_disk' in payload:
        from machine_disk_evidence import validate_disk_observation
        disk=payload['retained_disk']
        if (not isinstance(disk,dict) or set(disk)!={'disk_id','disk_unique_id','disk_gib'}
                or disk['disk_gib']!=payload['disk_gib'] or payload['expected_revision']==0):
            raise ValueError('machine_provisioning_request_invalid')
        validate_disk_observation(disk|dict(account_id=payload['workspace_id'],workspace_id=payload['workspace_id'],
            instance_id=payload['instance_id'],binding_revision=payload['expected_revision']))
    return tuple(payload[key] for key in ('operation_id','workspace_id','instance_id','assignment_id','resource','disk_gib','expected_revision'))


class MachineProvisioningService:
    def __init__(self, store, auth, proof):
        if (store.ledger_unit!='microcredits' or not isinstance(auth,MachineProvisioningAuth)
                or not isinstance(proof,ProvisioningProof) or proof.audience!=auth.audience):
            raise ValueError('machine_provisioning_configuration_invalid')
        self.store, self.auth, self.proof = store, auth, proof

    def execute(self, controller_header, owner_header, action, payload):
        validate_provisioning(action,payload)
        controller=self.auth.controllers.authenticate(controller_header)
        if controller is None:
            return 403,{'error':'machine_provisioning_not_allowed'}
        with self.store.transaction() as tx:
            bucket=hashlib.sha256(('machine-provisioning:'+controller).encode('ascii')).hexdigest()
            if not tx.allow(bucket,60,60):
                return 429,{'error':'machine_provisioning_unavailable'}
        # Provider verification must precede any registry query or mutation.
        try:
            identity=self.auth.authenticate(controller_header,owner_header)
        except ProvisioningRejected:
            return 403,{'error':'machine_provisioning_not_allowed'}
        except ProvisioningUnavailable:
            return 503,{'error':'machine_provisioning_unavailable'}
        proof_payload,manifest=inventory_proof_request(identity,payload) if action=='closure-inventory' else (payload,None)
        if action=='closure-resources':proof_payload,manifest=resources_proof_request(payload)
        signed=self.proof.sign(identity,action,proof_payload)
        try:
            with self.store.transaction() as tx:
                if action=='offer':
                    result=tx.connection.execute('select editorlm_web.machine_provisioning_offer(%s,%s)',signed).fetchone()[0]
                elif action=='closure-inventory':
                    result=tx.connection.execute('select editorlm_web.record_credit_closure_inventory(%s,%s,%s)',(*signed,manifest)).fetchone()[0]
                    return 200,validate_inventory_receipt(result,identity,payload)
                elif action=='closure-resources':
                    result=tx.connection.execute('select editorlm_web.record_credit_closure_resources(%s,%s,%s)',(*signed,manifest)).fetchone()[0]
                    return 200,validate_resources_receipt(result,identity,payload)
                else:
                    result=tx.connection.execute('select editorlm_web.bind_machine_workspace(%s,%s)',signed).fetchone()[0]
                if not isinstance(result,dict):
                    raise ValueError('machine_provisioning_response_invalid')
                if set(result)=={'error'} and result['error'] in {'entitlement_required','machine_access_disabled'}:
                    return 402,result
                if 'error' in result or result.get('account_id')!=identity.account_id:
                    raise ValueError('machine_provisioning_response_invalid')
                if action=='offer':
                    if (set(result)!={'account_id','assignment_id','plan_id','plan_revision','resource','disk_gib'}
                            or type(result['plan_revision']) is not int or not 1<=result['plan_revision']<=2147483647
                            or type(result['disk_gib']) is not int or not 1<=result['disk_gib']<=2147483647
                            or not isinstance(result['resource'],str) or not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,79}',result['resource'])):
                        raise ValueError('machine_provisioning_response_invalid')
                    identifier(result['assignment_id']); identifier(result['plan_id'])
                if action=='bind' and (result.get('controller_id')!=identity.controller_id
                        or set(result)!=set(payload)|{'account_id','controller_id','target','revision'}
                        or any(type(result.get(key)) is not type(value) or result[key]!=value for key,value in payload.items())
                        or type(result.get('revision')) is not int or result['revision']!=payload['expected_revision']+1
                        or result.get('target')!='dedicated-test'):
                    raise ValueError('machine_provisioning_response_invalid')
                return 200,result
        except psycopg.Error as error:
            if error.diag.message_primary=='machine_provisioning_proof_invalid':
                return 503,{'error':'machine_provisioning_unavailable'}
            if error.diag.message_primary in {'machine_binding_invalid','machine_binding_conflict',
                    'closure_inventory_invalid','closure_inventory_mismatch','closure_inventory_conflict',
                    'closure_resource_receipt_invalid','closure_resource_receipt_conflict','closure_not_pending',
                    'closure_inventory_changed','closure_unsettled_work','closure_legal_hold'}:
                return 409,{'error':'machine_provisioning_conflict'}
            if error.diag.message_primary in {'account_inactive','account_unverified','credit_rate_unavailable'}:
                return 402,{'error':'entitlement_required'}
            return 503,{'error':'machine_provisioning_unavailable'}


def register_machine_provisioning(app, service):
    if service is None:
        return
    from trial_resource_routes import TrialResourceService, register_trial_resources
    register_trial_resources(app,TrialResourceService(service.store,service.auth.controllers,service.proof))

    async def handle(request,action):
        if (request.query_params or 'origin' in request.headers or 'cookie' in request.headers
                or len(request.headers.getlist('authorization'))!=1 or len(request.headers.getlist(OWNER_HEADER))!=1
                or service.auth.controllers.authenticate(request.headers.get('authorization')) is None):
            return JSONResponse({'error':'machine_provisioning_not_allowed'},403)
        if request.headers.get('content-type','').split(';')[0]!='application/json':
            return JSONResponse({'error':'machine_provisioning_request_invalid'},400)
        limit=49152 if action in {'closure-inventory','closure-resources'} else 4096
        body=bytearray()
        async for chunk in request.stream():
            if len(body)+len(chunk)>limit:
                return JSONResponse({'error':'machine_provisioning_request_invalid'},413)
            body.extend(chunk)
        try:
            payload=json.loads(body,object_pairs_hook=unique_object)
            validate_provisioning(action,payload)
        except (ValueError,TypeError,KeyError,AttributeError,UnicodeError):
            return JSONResponse({'error':'machine_provisioning_request_invalid'},400)
        try:
            status,result=await run_in_threadpool(service.execute,request.headers['authorization'],request.headers[OWNER_HEADER],action,payload)
        except Exception:
            return JSONResponse({'error':'machine_provisioning_unavailable'},503)
        return JSONResponse(result,status)

    @app.post('/internal/cloud-provisioning/offer')
    async def offer(request: Request):
        return await handle(request,'offer')

    @app.post('/internal/cloud-provisioning/bind')
    async def bind(request: Request):
        return await handle(request,'bind')

    @app.post('/internal/cloud-provisioning/closure-inventory')
    async def closure_inventory(request: Request):
        return await handle(request,'closure-inventory')

    @app.post('/internal/cloud-provisioning/closure-resources')
    async def closure_resources(request: Request):
        return await handle(request,'closure-resources')
