"""Scoped controller-to-account boundary. No browser session or provider key."""
from dataclasses import dataclass, field
import hashlib
import hmac
import json
import re
from uuid import UUID

import psycopg
from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse

from account_deployment import AccountDeployment


def identifier(value):
    if not isinstance(value, str) or str(UUID(value)) != value:
        raise ValueError('machine_request_invalid')
    return value


@dataclass(frozen=True)
class MachineControllers:
    credentials: tuple = field(repr=False)

    def authenticate(self, header):
        if not isinstance(header, str) or not re.fullmatch(r'Bearer [A-Za-z0-9_-]{43}', header):
            return None
        digest = hashlib.sha256(header[7:].encode('ascii')).hexdigest()
        controller = None
        for expected, identity in self.credentials:
            if hmac.compare_digest(expected, digest):
                controller = identity
        return controller


def machine_configuration(environment, deployment):
    raw = environment.get('EDITORLM_MACHINE_CONTROLLERS')
    if raw is None:
        return None
    if not isinstance(deployment, AccountDeployment) or deployment.name != 'credits-new-azure':
        raise ValueError('machine_configuration_invalid')
    try:
        values = json.loads(raw)
        if not isinstance(values, list) or not 1 <= len(values) <= 8:
            raise ValueError()
        credentials = []
        for item in values:
            if (not isinstance(item, dict) or set(item) != {'controller_id','token_sha256'}
                    or not isinstance(item['token_sha256'], str) or not re.fullmatch(r'[a-f0-9]{64}', item['token_sha256'])):
                raise ValueError()
            credentials.append((item['token_sha256'], identifier(item['controller_id'])))
        if len({value[0] for value in credentials}) != len(credentials):
            raise ValueError()
        return MachineControllers(tuple(credentials))
    except (ValueError, TypeError, KeyError, AttributeError):
        raise ValueError('machine_configuration_invalid') from None


def validate_request(action, payload):
    if not isinstance(payload, dict):
        raise ValueError('machine_request_invalid')
    if action == 'availability':
        if payload: raise ValueError('machine_request_invalid')
        return ()
    if action == 'observe-resources':
        from resource_observations import arguments
        return arguments(payload)
    if action == 'observe-disk':
        from machine_disk_evidence import validate_disk_observation
        return validate_disk_observation(payload)
    if action in {'idle-policy','grace-policy','credit-warning-policy'}:
        if set(payload) != {'account_id','workspace_id','instance_id'}:
            raise ValueError('machine_request_invalid')
        return tuple(identifier(payload[key]) for key in ('account_id','workspace_id','instance_id'))
    if action == 'storage-policy':
        if set(payload) != {'account_id','workspace_id','instance_id','binding_revision'}:
            raise ValueError('machine_request_invalid')
        for key in ('account_id','workspace_id','instance_id'): identifier(payload[key])
        if type(payload['binding_revision']) is not int or not 1<=payload['binding_revision']<=2147483647:
            raise ValueError('machine_request_invalid')
        return tuple(payload[key] for key in ('account_id','workspace_id','instance_id','binding_revision'))
    if action == 'retention-policy':
        if set(payload) != {'account_id','workspace_id','instance_id','since_us'}:
            raise ValueError('machine_request_invalid')
        for key in ('account_id','workspace_id','instance_id'): identifier(payload[key])
        value = payload['since_us']
        if not isinstance(value,str) or not re.fullmatch('0|[1-9][0-9]{0,17}',value) or int(value)>253402300799999999:
            raise ValueError('machine_request_invalid')
        return payload['account_id'],payload['workspace_id'],payload['instance_id'],int(value)
    if action == 'reserve':
        fields = {'id','account_id','workspace_id','instance_id','cycle_id','hour_number','resource'}
        if set(payload) != fields:
            raise ValueError('machine_request_invalid')
        for key in ('id','account_id','workspace_id','instance_id','cycle_id'):
            identifier(payload[key])
        if (type(payload['hour_number']) is not int or not 0 <= payload['hour_number'] < 2147483647
                or not isinstance(payload['resource'], str) or not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,79}',payload['resource'])):
            raise ValueError('machine_request_invalid')
        return tuple(payload[key] for key in ('id','account_id','workspace_id','instance_id','cycle_id','hour_number','resource'))
    if action == 'admit':
        if set(payload) != {'account_id','id'}:
            raise ValueError('machine_request_invalid')
        return identifier(payload['account_id']), identifier(payload['id'])
    if action == 'finish':
        if set(payload) != {'account_id','id','microseconds','release'}:
            raise ValueError('machine_request_invalid')
        identifier(payload['account_id'])
        identifier(payload['id'])
        measured = payload['microseconds']
        if (not isinstance(measured, str) or not re.fullmatch(r'0|[1-9][0-9]{0,9}',measured)
                or int(measured) > 3600000000 or type(payload['release']) is not bool
                or payload['release'] and measured != '0'):
            raise ValueError('machine_request_invalid')
        return payload['account_id'],payload['id'],int(measured),payload['release']
    raise ValueError('machine_request_invalid')


class MachineBillingService:
    def __init__(self, store, controllers):
        if store.ledger_unit != 'microcredits' or not isinstance(controllers, MachineControllers):
            raise ValueError('machine_configuration_invalid')
        self.store, self.controllers = store, controllers

    def execute(self, controller, action, payload):
        values = validate_request(action, payload)
        sql = {'reserve':'select editorlm_web.reserve_machine_credit_hour(%s,%s,%s,%s,%s,%s,%s,%s)',
               'availability':'select editorlm_web.machine_cloud_availability(%s)',
               'finish':'select editorlm_web.finish_machine_credit_hour(%s,%s,%s,%s,%s)',
               'admit':'select editorlm_web.admit_machine_start(%s,%s,%s)',
               'retention-policy':'select editorlm_web.machine_cloud_retention_policy(%s,%s,%s,%s,%s)',
               'idle-policy':'select editorlm_web.machine_idle_policy(%s,%s,%s,%s)',
               'grace-policy':'select editorlm_web.machine_grace_policy(%s,%s,%s,%s)',
               'credit-warning-policy':'select editorlm_web.machine_credit_warning_policy(%s,%s,%s,%s)',
               'storage-policy':'select editorlm_web.machine_storage_policy(%s,%s,%s,%s,%s)',
               'observe-disk':'select editorlm_web.record_machine_disk_observation(%s,%s,%s,%s,%s,%s,%s,%s)',
               'observe-resources':'select editorlm_web.record_resource_cost_sample(%s,%s)'}[action]
        try:
            with self.store.transaction() as tx:
                prefix = 'resource-cost-observations:' if action == 'observe-resources' else 'machine-billing:'
                bucket = hashlib.sha256((prefix+controller).encode('ascii')).hexdigest()
                if not tx.allow(bucket, 600, 60):
                    return 429, {'error':'machine_billing_unavailable'}
            # A denied financial operation must not roll back its rate count.
            with self.store.transaction() as tx:
                result = tx.connection.execute(sql,(controller,*values)).fetchone()[0]
                if not isinstance(result, dict):
                    raise ValueError('machine_response_invalid')
                if action in {'reserve','admit','storage-policy','observe-disk'} and set(result)=={'error'} and result['error'] in {'allowance_exhausted','entitlement_required','machine_access_disabled'}:
                    return 402, {'error':result['error']}
                if 'error' in result:
                    raise ValueError('machine_response_invalid')
                if action == 'availability':
                    from account_gateway import timestamp
                    if (set(result) != {'controller_id','enabled','revision','observed_at'}
                            or result['controller_id'] != controller or type(result['enabled']) is not bool
                            or type(result['revision']) is not int or not 1<=result['revision']<=2147483647):
                        raise ValueError('machine_response_invalid')
                    timestamp(result['observed_at'])
                elif action == 'observe-resources':
                    from resource_observations import receipt
                    receipt(result, controller, payload)
                elif action == 'observe-disk':
                    from machine_disk_evidence import validate_disk_receipt
                    validate_disk_receipt(result, controller, payload)
                elif action == 'storage-policy':
                    from account_gateway import timestamp
                    if (set(result) != set(payload)|{'controller_id','assignment_id','plan_id','plan_revision',
                            'quota_gib','registered_disk_gib','observed_at','warnings'}
                            or result['controller_id'] != controller
                            or any(type(result[k]) is not type(payload[k]) or result[k] != payload[k] for k in payload)
                            or any(type(result[k]) is not int or not 1<=result[k]<=2147483647
                                for k in ('plan_revision','quota_gib','registered_disk_gib'))):
                        raise ValueError('machine_response_invalid')
                    identifier(result['assignment_id']); identifier(result['plan_id']); timestamp(result['observed_at'])
                    from storage_warning_policy import warning_values
                    warning_values(result['warnings'])
                elif action == 'retention-policy':
                    from cloud_retention_policy import definition
                    from account_gateway import timestamp
                    if (set(result) != {'controller_id','account_id','workspace_id','instance_id','since_us','revision','effective_at','definition'}
                            or result['controller_id'] != controller or any(result[k] != payload[k] for k in payload)
                            or type(result['revision']) is not int or not 1<=result['revision']<=2147483647):
                        raise ValueError('machine_response_invalid')
                    definition(result['definition']);timestamp(result['effective_at'])
                elif action in {'idle-policy','grace-policy','credit-warning-policy'}:
                    if action == 'idle-policy':
                        from idle_policy import definition
                    elif action == 'grace-policy':
                        from grace_policy import definition
                    else:
                        from credit_warning_policy import definition
                    from account_gateway import timestamp
                    from datetime import datetime
                    if (set(result) != set(payload)|{'controller_id','observed_at','revision','effective_at','definition'}
                            or result['controller_id'] != controller or any(result[k] != payload[k] for k in payload)
                            or type(result['revision']) is not int or not 1<=result['revision']<=2147483647):
                        raise ValueError('machine_response_invalid')
                    definition(result['definition']);timestamp(result['effective_at']);timestamp(result['observed_at'])
                    if datetime.fromisoformat(result['effective_at'].replace('Z','+00:00')) > datetime.fromisoformat(result['observed_at'].replace('Z','+00:00')):
                        raise ValueError('machine_response_invalid')
                elif action == 'admit':
                    if result.get('admitted') is not True or any(result.get(key) != payload[key] for key in ('id','account_id')):
                        raise ValueError('machine_response_invalid')
                elif result.get('state') not in {'reserved','settled','released'} or result.get('balance_unit') != 'microcredits':
                    raise ValueError('machine_response_invalid')
                return 200, result
        except psycopg.Error as error:
            code = error.diag.message_primary
            if code in {'machine_binding_invalid','machine_reservation_conflict','machine_settlement_conflict','machine_disk_observation_conflict'}:
                return 403, {'error':'machine_request_not_allowed'}
            if action in {'reserve','admit','storage-policy'} and code in {'account_inactive','account_unverified'}:
                return 402, {'error':'entitlement_required'}
            return 503, {'error':'machine_billing_unavailable'}


def unique_object(pairs):
    result = {}
    for key,value in pairs:
        if key in result:
            raise ValueError('machine_request_invalid')
        result[key] = value
    return result


def register_machine_billing(app, service):
    if service is None:
        return

    async def handle(request, action):
        if (request.query_params or 'origin' in request.headers or 'cookie' in request.headers
                or len(request.headers.getlist('authorization')) != 1):
            return JSONResponse({'error':'machine_request_not_allowed'},403)
        controller = service.controllers.authenticate(request.headers.get('authorization'))
        if controller is None:
            return JSONResponse({'error':'machine_request_not_allowed'},403)
        if request.headers.get('content-type','').split(';')[0] != 'application/json':
            return JSONResponse({'error':'machine_request_invalid'},400)
        body = await request.body()
        if len(body)>4096:
            return JSONResponse({'error':'machine_request_invalid'},413)
        try:
            payload = json.loads(body, object_pairs_hook=unique_object)
            validate_request(action,payload)
        except (ValueError, TypeError, KeyError, AttributeError, UnicodeError):
            return JSONResponse({'error':'machine_request_invalid'},400)
        try:
            status, result = await run_in_threadpool(service.execute,controller,action,payload)
        except Exception:
            return JSONResponse({'error':'machine_billing_unavailable'},503)
        return JSONResponse(result,status)

    @app.post('/internal/cloud-billing/availability')
    async def availability(request: Request):
        return await handle(request,'availability')

    @app.post('/internal/cloud-billing/reserve')
    async def reserve(request: Request):
        return await handle(request,'reserve')

    @app.post('/internal/cloud-billing/finish')
    async def finish(request: Request):
        return await handle(request,'finish')

    @app.post('/internal/cloud-billing/admit')
    async def admit(request: Request):
        return await handle(request,'admit')

    @app.post('/internal/cloud-billing/retention-policy')
    async def retention_policy(request: Request):
        return await handle(request,'retention-policy')

    @app.post('/internal/cloud-billing/grace-policy')
    async def grace_policy(request: Request):
        return await handle(request,'grace-policy')

    @app.post('/internal/cloud-billing/credit-warning-policy')
    async def credit_warning_policy(request: Request):
        return await handle(request,'credit-warning-policy')

    @app.post('/internal/cloud-billing/idle-policy')
    async def idle_policy(request: Request):
        return await handle(request,'idle-policy')

    @app.post('/internal/cloud-billing/storage-policy')
    async def storage_policy(request: Request):
        return await handle(request,'storage-policy')

    @app.post('/internal/cloud-billing/observe-disk')
    async def observe_disk(request: Request):
        return await handle(request,'observe-disk')

    @app.post('/internal/cloud-billing/observe-resources')
    async def observe_resources(request: Request):
        return await handle(request,'observe-resources')
