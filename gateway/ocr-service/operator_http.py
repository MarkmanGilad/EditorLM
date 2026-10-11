"""Optional server-to-server metadata surface for the existing admin website."""
import json
import re
from http import HTTPStatus

from service import Fault

FIELDS={
    'lookup':{'job_id'},
    'preview':{'job_id','decision','provider_id','evidence_sha256','evidence_verified'},
    'apply':{'preview_id','confirmed_digest'},
    'receipt':{'preview_id'},
}


def unique_object(pairs):
    result={}
    for key,value in pairs:
        if key in result:raise ValueError()
        result[key]=value
    return result


class OperatorApplication:
    def __init__(self, actions):self.actions=actions

    def __call__(self, env, start_response):
        status=200
        try:
            path=env.get('PATH_INFO','')
            action=path.removeprefix('/internal/ocr-operator/')
            if (path!='/internal/ocr-operator/'+action or action not in FIELDS or env.get('REQUEST_METHOD')!='POST'):
                raise Fault('azure_ocr_request_invalid',404)
            if (env.get('QUERY_STRING') or any(key in env for key in ('HTTP_ORIGIN','HTTP_COOKIE','HTTP_TRANSFER_ENCODING'))):
                raise Fault('azure_ocr_request_invalid',403)
            auth=env.get('HTTP_AUTHORIZATION','')
            if not re.fullmatch(r'Bearer [^\s\x00-\x1f,]{1,16384}',auth):raise Fault('azure_ocr_authentication_required',401)
            token=auth[7:]
            actor=self.actions.actor(token)
            if env.get('CONTENT_TYPE')!='application/json':raise Fault('azure_ocr_request_invalid',400)
            raw_size=env.get('CONTENT_LENGTH','')
            if not re.fullmatch('[0-9]{1,5}',raw_size):raise Fault('azure_ocr_request_invalid',400)
            size=int(raw_size)
            if not 0<size<=4096:raise Fault('azure_ocr_request_invalid',413)
            raw=env['wsgi.input'].read(size)
            if len(raw)!=size:raise ValueError()
            payload=json.loads(raw,object_pairs_hook=unique_object)
            if not isinstance(payload,dict) or set(payload)!=FIELDS[action]:raise ValueError()
            result=getattr(self.actions,action)(token,**payload)
            policy=self.actions.service.policy
            result=dict(schema_version=1,service_id=policy.service_id,deployment_id=policy.deployment_id,
                        operator_id=actor,action=action,result=result)
        except Fault as error:
            status,result=error.status,{'code':error.code}
        except (ValueError,TypeError,KeyError,UnicodeError):
            status,result=409,{'code':'azure_ocr_operator_request_invalid'}
        except Exception:
            status,result=503,{'code':'azure_ocr_unavailable'}
        body=json.dumps(result,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode()
        start_response(f'{status} {HTTPStatus(status).phrase}',[('Content-Type','application/json'),
                       ('Content-Length',str(len(body))),('Cache-Control','no-store'),('X-Content-Type-Options','nosniff')])
        return [body]
