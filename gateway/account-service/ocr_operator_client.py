"""Approved new-environment OCR metadata transport, never document upload.

The destination is server configuration, frozen for this client. No redirects,
proxy environment, retry, URL form field or legacy destination is supported.
"""
import json
import re
import httpx

from account_deployment import account_origin
from ocr_admin_views import identifier, digest, checked_job, checked_preview, DECISIONS


class OcrOperatorFault(Exception):
    pass


def unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result: raise ValueError()
        result[key] = value
    return result


class OcrOperatorClient:
    def __init__(self, deployment, origin, service_id, *, transport=None):
        identifier(service_id)
        if deployment.name != 'credits-new-azure' or account_origin(origin) != origin:
            raise ValueError('ocr_operator_configuration_invalid')
        if origin in {deployment.web_origin, 'https://skills.editorlm.com', 'https://ocr.editorlm.com'}:
            raise ValueError('ocr_operator_configuration_invalid')
        self.deployment = deployment
        self.deployment_id = f'credits-new-azure:{deployment.project_ref}:{deployment.web_origin}'
        self.origin, self.service_id = origin, service_id
        self.http = httpx.Client(transport=transport, trust_env=False, follow_redirects=False, timeout=25)

    def close(self): self.http.close()

    def call(self, action, context, payload):
        try:
            expected = {'lookup': {'job_id'}, 'preview': {'job_id','decision','provider_id','evidence_sha256','evidence_verified'},
                'apply': {'preview_id','confirmed_digest'}, 'receipt': {'preview_id'}}[action]
            if type(payload) is not dict or set(payload) != expected: raise ValueError()
            for key in ('job_id','preview_id','provider_id'):
                if payload.get(key) is not None: identifier(payload[key])
            for key in ('confirmed_digest','evidence_sha256'):
                if key in payload: digest(payload[key])
            if action == 'preview' and (payload['decision'] not in DECISIONS or payload['evidence_verified'] is not True
                    or (payload['decision'] == 'not_accepted') != (payload['provider_id'] is None)): raise ValueError()
            identifier(context.user_id)
            if not isinstance(context.access_token,str) or not re.fullmatch(r'[^\s\x00-\x1f,]{1,16384}',context.access_token): raise ValueError()
            with self.http.stream('POST',self.origin+'/internal/ocr-operator/'+action,json=payload,
                    headers={'Authorization':'Bearer '+context.access_token,'Accept':'application/json'}) as response:
                if response.status_code != 200 or response.headers.get('content-type','').split(';')[0] != 'application/json': raise ValueError()
                raw = b''
                for chunk in response.iter_bytes():
                    raw += chunk
                    if len(raw)>16384: raise ValueError()
            envelope = json.loads(raw,object_pairs_hook=unique)
            if (type(envelope) is not dict or set(envelope) != {'schema_version','service_id','deployment_id','operator_id','action','result'}
                    or type(envelope['schema_version']) is not int or envelope['schema_version'] != 1
                    or envelope['service_id'] != self.service_id or envelope['deployment_id'] != self.deployment_id
                    or envelope['operator_id'] != context.user_id or envelope['action'] != action): raise ValueError()
            result = envelope['result']
            if action == 'lookup':
                checked_job(result)
                if result['id'] != payload['job_id']: raise ValueError()
            elif action in ('preview','receipt'):
                checked_preview(result,context.user_id)
                if action == 'receipt' and result['id'] != payload['preview_id']: raise ValueError()
                if action == 'preview' and any(result['proposal'][key] != payload[key]
                        for key in ('job_id','decision','provider_id','evidence_sha256')): raise ValueError()
            else:
                if (type(result) is not dict or set(result) != {'receipt_id','job_id','status'}
                        or result['receipt_id'] != payload['preview_id'] or result['status'] not in ('operation_found','failed')): raise ValueError()
                identifier(result['job_id'])
            return result
        except Exception:
            raise OcrOperatorFault('ocr_operator_result_unconfirmed') from None


def configured_operator(environment, deployment, services):
    origin = environment.get('EDITORLM_OCR_OPERATOR_ORIGIN')
    service_id = environment.get('EDITORLM_OCR_OPERATOR_SERVICE_ID')
    if origin is None and service_id is None: return None
    if services is None or service_id not in {item[1] for item in services.credentials}:
        raise ValueError('ocr_operator_configuration_invalid')
    return OcrOperatorClient(deployment,origin,service_id)
