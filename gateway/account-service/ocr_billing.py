"""Server-only OCR identity/accounting boundary; accepts metadata, never files."""
from dataclasses import dataclass, field
import hashlib
import hmac
import json
import re
from uuid import UUID

import psycopg
from psycopg.types.json import Jsonb
from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse

from account_deployment import AccountDeployment
from auth_provider import AuthFault
from account_gateway import AccountGateway, AccountFault
from credit_values import credit_units


FIELDS = {
    'identity': {'access_token'}, 'operator': {'access_token'}, 'admit': {'account_id'}, 'upload': {'account_id','id'},
    'reserve': {'account_id','id','payload_sha256','pages','locale'},
    'dispatch': {'account_id','id','attempt_id','uncertain'},
    'reject': {'account_id','id','attempt_id','provider_status','rejection_sha256'},
    'delivery': {'account_id','id','result_sha256','pages'},
    'capture': {'account_id','id','result_sha256'},
    'release': {'account_id','id','outcome','receipt_sha256'},
    'receipt': {'account_id','id'},
}
LOCALES = {'auto','en','he','fr','ar','ru','es','de','it','pt','uk','pl','nl','tr','el','hi','ja','ko','zh-Hans','zh-Hant'}


def identifier(value):
    if not isinstance(value,str) or str(UUID(value)) != value:
        raise ValueError('ocr_request_invalid')
    return value


def digest(value):
    if not isinstance(value,str) or not re.fullmatch(r'[a-f0-9]{64}',value):
        raise ValueError('ocr_request_invalid')
    return value


def unique_object(pairs):
    result = {}
    for key,value in pairs:
        if key in result: raise ValueError('ocr_request_invalid')
        result[key] = value
    return result


@dataclass(frozen=True)
class OcrServices:
    deployment_id: str
    credentials: tuple = field(repr=False)

    def authenticate(self, header):
        if not isinstance(header,str) or not re.fullmatch(r'Bearer [A-Za-z0-9_-]{43}',header): return None
        hashed = hashlib.sha256(header[7:].encode('ascii')).hexdigest()
        found = None
        for expected,service in self.credentials:
            if hmac.compare_digest(expected,hashed): found = service
        return found


def ocr_configuration(environment, deployment):
    raw = environment.get('EDITORLM_OCR_SERVICES')
    if raw is None: return None
    if not isinstance(deployment,AccountDeployment) or deployment.name != 'credits-new-azure':
        raise ValueError('ocr_configuration_invalid')
    try:
        values = json.loads(raw,object_pairs_hook=unique_object)
        if not isinstance(values,list) or not 1 <= len(values) <= 8: raise ValueError()
        credentials = []
        for item in values:
            if not isinstance(item,dict) or set(item) != {'service_id','token_sha256'}: raise ValueError()
            credentials.append((digest(item['token_sha256']),identifier(item['service_id'])))
        if len({entry[0] for entry in credentials}) != len(credentials): raise ValueError()
        return OcrServices(f'{deployment.name}:{deployment.project_ref}:{deployment.web_origin}',tuple(credentials))
    except (ValueError,TypeError,KeyError,AttributeError):
        raise ValueError('ocr_configuration_invalid') from None


def validate_request(action, payload):
    if action not in FIELDS or not isinstance(payload,dict) or set(payload) != FIELDS[action]:
        raise ValueError('ocr_request_invalid')
    if action in ('identity','operator'):
        token = payload['access_token']
        if not isinstance(token,str) or not re.fullmatch(r'[^\s\x00-\x1f]{1,16384}',token): raise ValueError('ocr_request_invalid')
        return
    identifier(payload['account_id'])
    if 'id' in payload: identifier(payload['id'])
    if 'attempt_id' in payload: identifier(payload['attempt_id'])
    if 'pages' in payload and (type(payload['pages']) is not int or not 1 <= payload['pages'] <= 16):
        raise ValueError('ocr_request_invalid')
    for key in ('payload_sha256','result_sha256','rejection_sha256'):
        if key in payload: digest(payload[key])
    if action == 'reserve' and (not isinstance(payload['locale'],str) or payload['locale'] not in LOCALES):
        raise ValueError('ocr_request_invalid')
    if action == 'dispatch' and type(payload['uncertain']) is not bool: raise ValueError('ocr_request_invalid')
    if action == 'reject' and (type(payload['provider_status']) is not int or payload['provider_status'] != 429):
        raise ValueError('ocr_request_invalid')
    if action == 'release':
        if payload['outcome'] not in ('not_submitted','provider_failed','reconciled_failure'): raise ValueError('ocr_request_invalid')
        if payload['outcome'] == 'not_submitted':
            if payload['receipt_sha256'] is not None: raise ValueError('ocr_request_invalid')
        else: digest(payload['receipt_sha256'])


def checked_response(value, service, deployment, action, request):
    keys = {'schema_version','service_id','deployment_id','action','account_id','id','receipt'}
    if (not isinstance(value,dict) or set(value) != keys or type(value['schema_version']) is not int
            or value['schema_version'] != 1 or value['service_id'] != service or value['deployment_id'] != deployment
            or value['action'] != action or value['account_id'] != request['account_id'] or value['id'] != request.get('id')
            or not isinstance(value['receipt'],dict)):
        raise ValueError('ocr_response_invalid')
    receipt = value['receipt']
    if 'error' in receipt:
        if action == 'reserve' and receipt == {'error':'allowance_exhausted'}:
            return 402, {'error':'allowance_exhausted'}
        raise ValueError('ocr_response_invalid')
    if action in ('admit','upload'):
        if (set(receipt) != {'service_id','deployment_id','policy_revision','resource','region','consent_action_id','consent_source','consent_version'}
                or receipt['service_id'] != service or receipt['deployment_id'] != deployment
                or type(receipt['policy_revision']) is not int or receipt['policy_revision'] < 1
                or receipt['consent_source'] not in ('trial_activation','trial_transfer','account_consent')
                or receipt['consent_version'] != f"ocr-policy:{service}:{receipt['policy_revision']}"):
            raise ValueError('ocr_response_invalid')
        identifier(receipt['consent_action_id'])
        if (not isinstance(receipt['resource'],str) or not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,79}',receipt['resource'])
                or not isinstance(receipt['region'],str) or not re.fullmatch(r'[a-z][a-z0-9-]{0,63}',receipt['region'])):
            raise ValueError('ocr_response_invalid')
    elif action == 'reject':
        if (set(receipt) != {'attempt_id','rejected','provider_status','rejection_sha256'} or receipt['rejected'] is not True
                or type(receipt['provider_status']) is not int or receipt['provider_status'] != 429
                or any(receipt[key] != request[key] for key in ('attempt_id','rejection_sha256'))):
            raise ValueError('ocr_response_invalid')
    elif action == 'delivery':
        if (set(receipt) != {'recorded','pages','result_sha256'} or receipt['recorded'] is not True
                or type(receipt['pages']) is not int or receipt['pages'] != request['pages']
                or receipt['result_sha256'] != request['result_sha256']): raise ValueError('ocr_response_invalid')
    else:
        keys = {'balance_unit','units_per_credit','reservation_id','account_id','payload_sha256','pages','resource',
                'locale','consent_version','region','rate_revision','reserved_credit_units','charged_credit_units',
                'measured_pages','state','outcome','receipt_sha256'}
        if action == 'dispatch': keys.update({'dispatch_permitted','attempt_id','attempt_state'})
        if receipt.get('unmetered') is True: keys.add('unmetered')
        if (set(receipt) != keys or receipt['balance_unit'] != 'microcredits' or receipt['units_per_credit'] != '1000000'
                or receipt['reservation_id'] != request['id'] or receipt['account_id'] != request['account_id']
                or receipt['state'] not in ('reserved','dispatched','uncertain','settled','released')
                or type(receipt['pages']) is not int or not 1 <= receipt['pages'] <= 16
                or type(receipt['rate_revision']) is not int or receipt['rate_revision'] < 1
                or receipt['locale'] not in LOCALES): raise ValueError('ocr_response_invalid')
        digest(receipt['payload_sha256'])
        if (not isinstance(receipt['consent_version'],str)
                or not re.fullmatch('ocr-policy:'+re.escape(service)+r':[1-9][0-9]*',receipt['consent_version'])):
            raise ValueError('ocr_response_invalid')
        reserved = credit_units(receipt['reserved_credit_units'])
        if reserved == 0 and receipt.get('unmetered') is not True: raise ValueError('ocr_response_invalid')
        if receipt.get('unmetered') is True and reserved != 0: raise ValueError('ocr_response_invalid')
        if receipt['state'] in ('settled','released'):
            charged = credit_units(receipt['charged_credit_units'])
            measured = receipt['measured_pages']
            if type(measured) is not int or not 0 <= measured <= receipt['pages'] or charged > reserved:
                raise ValueError('ocr_response_invalid')
            if receipt['state'] == 'settled':
                if receipt['outcome'] != 'delivered' or measured < 1: raise ValueError('ocr_response_invalid')
                digest(receipt['receipt_sha256'])
            else:
                if measured != 0 or charged != 0 or receipt['outcome'] not in ('not_submitted','provider_failed','reconciled_failure'):
                    raise ValueError('ocr_response_invalid')
                if receipt['outcome'] == 'not_submitted':
                    if receipt['receipt_sha256'] is not None: raise ValueError('ocr_response_invalid')
                else: digest(receipt['receipt_sha256'])
        elif any(receipt[key] is not None for key in ('charged_credit_units','measured_pages','outcome','receipt_sha256')):
            raise ValueError('ocr_response_invalid')
        if action == 'reserve' and any(receipt[k] != request[k] for k in ('payload_sha256','pages','locale')):
            raise ValueError('ocr_response_invalid')
        if action == 'dispatch':
            if (receipt['attempt_id'] != request['attempt_id'] or receipt['attempt_state'] not in ('permitted','uncertain','rejected')
                    or type(receipt['dispatch_permitted']) is not bool
                    or (request['uncertain'] and receipt['attempt_state'] != 'uncertain')
                    or (receipt['dispatch_permitted'] and (request['uncertain'] or receipt['state'] != 'dispatched'
                        or receipt['attempt_state'] != 'permitted'))): raise ValueError('ocr_response_invalid')
        if action == 'capture' and (receipt['state'] != 'settled' or receipt['receipt_sha256'] != request['result_sha256']):
            raise ValueError('ocr_response_invalid')
        if action == 'release' and (receipt['state'] != 'released' or receipt['outcome'] != request['outcome']
                or receipt['receipt_sha256'] != request['receipt_sha256']): raise ValueError('ocr_response_invalid')
    return 200, value


class OcrBillingService:
    def __init__(self, store, provider, services, *, gateway=None):
        if store.ledger_unit != 'microcredits' or not isinstance(services,OcrServices): raise ValueError('ocr_configuration_invalid')
        if gateway is not None and (not isinstance(gateway,AccountGateway) or gateway.ledger_unit!='microcredits'
                or gateway.origin!='https://'+services.deployment_id.split(':')[1]+'.supabase.co/rest/v1'):
            raise ValueError('ocr_configuration_invalid')
        self.store,self.provider,self.services = store,provider,services
        self.gateway=gateway

    def execute(self, service, action, payload):
        validate_request(action,payload)
        if service not in {value[1] for value in self.services.credentials}: return 403, {'error':'ocr_request_not_allowed'}
        try:
            with self.store.transaction() as tx:
                bucket = hashlib.sha256(('ocr-billing:'+service).encode('ascii')).hexdigest()
                if not tx.allow(bucket,600,60): return 429, {'error':'ocr_billing_unavailable'}
            # The separate rate-count commit survives any denied SQL operation.
            if action in ('identity','operator'):
                if action=='operator' and self.gateway is None:return 403, {'error':'ocr_operator_required'}
                user = self.provider.verified_user(payload['access_token'])
                if not isinstance(user,dict) or not user.get('email_confirmed_at') or not isinstance(user.get('email'),str):
                    raise ValueError('ocr_identity_invalid')
                actor=identifier(user['id'])
                if action=='operator':
                    # Reuse the existing SQL administrator/active-account/MFA
                    # gate with this same verified token, never decoded claims.
                    if self.gateway.admin_context(payload['access_token']) is not False:
                        return 403, {'error':'ocr_operator_required'}
                    return 200, dict(schema_version=1,action='operator',service_id=service,
                                     deployment_id=self.services.deployment_id,operator_id=actor,mfa_verified=True)
                return 200, {'account_id':actor}
            with self.store.transaction() as tx:
                value = tx.connection.execute('select editorlm_web.ocr_credit_operation(%s,%s,%s,%s)',
                    (service,self.services.deployment_id,action,Jsonb(payload))).fetchone()[0]
                return checked_response(value,service,self.services.deployment_id,action,payload)
        except AccountFault as error:
            if error.code in {'admin_required','admin_mfa_required'}:return 403, {'error':'ocr_operator_required'}
            return 503, {'error':'ocr_billing_unavailable'}
        except AuthFault as error:
            if error.code == 'authentication_rejected': return 401, {'error':'ocr_authentication_required'}
            return 503, {'error':'ocr_billing_unavailable'}
        except psycopg.Error as error:
            code = error.diag.message_primary
            if code in {'account_inactive','account_unverified','entitlement_required','allowance_exhausted'}:
                return 402, {'error':code if code=='allowance_exhausted' else 'entitlement_required'}
            if code in {'ocr_consent_required','ocr_consent_changed'}: return 403, {'error':'ocr_consent_required'}
            if code in {'ocr_request_invalid','invalid_ocr_reservation','invalid_ocr_settlement'}: return 400, {'error':'ocr_request_invalid'}
            if code in {'ocr_service_not_allowed','ocr_reservation_missing','ocr_reservation_conflict','ocr_dispatch_conflict','ocr_attempt_conflict',
                        'ocr_delivery_required','ocr_delivery_invalid','ocr_delivery_conflict','ocr_delivery_already_recorded','ocr_settlement_conflict'}:
                return 403, {'error':'ocr_request_not_allowed'}
            return 503, {'error':'ocr_billing_unavailable'}


def register_ocr_billing(app, service):
    if service is None: return

    @app.post('/internal/ocr-billing/{action}')
    async def handle(action: str, request: Request):
        if action not in FIELDS: return JSONResponse({'error':'ocr_request_invalid'},404)
        if (request.query_params or 'origin' in request.headers or 'cookie' in request.headers
                or len(request.headers.getlist('authorization')) != 1):
            return JSONResponse({'error':'ocr_request_not_allowed'},403)
        identity = service.services.authenticate(request.headers.get('authorization'))
        if identity is None: return JSONResponse({'error':'ocr_request_not_allowed'},403)
        if request.headers.get('content-type','').split(';')[0] != 'application/json':
            return JSONResponse({'error':'ocr_request_invalid'},400)
        limit = 20000 if action in ('identity','operator') else 4096
        body = bytearray()
        try:
            async for part in request.stream():
                if len(body)+len(part)>limit: return JSONResponse({'error':'ocr_request_invalid'},413)
                body.extend(part)
            payload = json.loads(body,object_pairs_hook=unique_object)
            validate_request(action,payload)
        except (ValueError,TypeError,KeyError,AttributeError,UnicodeError):
            return JSONResponse({'error':'ocr_request_invalid'},400)
        try:
            status,value = await run_in_threadpool(service.execute,identity,action,payload)
            return JSONResponse(value,status,headers={'Cache-Control':'no-store'})
        except Exception:
            return JSONResponse({'error':'ocr_billing_unavailable'},503)
