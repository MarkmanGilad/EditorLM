"""WSGI data plane; deploy only with an authoritative account/billing policy.

The policy verifies the bearer token, and reserves/captures/releases credits by
opaque job ID. No token-to-credit conversion or permissive fallback lives here.
It receives metadata only; documents are passed exclusively to Azure.
"""
import io
import json
import re
from http import HTTPStatus
from service import Service, Fault, MAX_INPUT, identifier


def validate_payload(data, media, expected):
    # A caller-controlled page header cannot determine the billable page count.
    try:
        if media == 'application/pdf':
            from pypdf import PdfReader
            reader = PdfReader(io.BytesIO(data), strict=True)
            if reader.is_encrypted or len(reader.pages) != expected: raise ValueError()
        elif media == 'image/tiff':
            from PIL import Image
            with Image.open(io.BytesIO(data)) as image:
                if image.format != 'TIFF' or image.n_frames != expected: raise ValueError()
                for number in range(expected):
                    image.seek(number)
                    if not (50<=image.width<=10000 and 50<=image.height<=10000): raise ValueError()
        else: raise ValueError()
    except Exception:
        raise Fault('azure_ocr_request_invalid') from None


class Application:
    def __init__(self, database, provider, policy):
        if policy is None: raise ValueError('An authoritative OCR admission and settlement policy is required')
        self.policy = policy
        self.service = Service(database, provider, policy)

    def __call__(self, env, start_response):
        status = 200
        extra_headers=[]
        try:
            match = re.fullmatch(r'/v1/jobs/([a-f0-9-]{36})(/ack|/admission)?', env.get('PATH_INFO',''))
            method = env.get('REQUEST_METHOD')
            trial_path = env.get('PATH_INFO') in ('/v1/trial/status','/v1/trial/consent') and hasattr(self.policy,'consent')
            if (not match and not trial_path) or env.get('QUERY_STRING') or method not in ('PUT','GET','POST'):
                raise Fault('azure_ocr_request_invalid',404)
            auth = env.get('HTTP_AUTHORIZATION','')
            if not re.fullmatch(r'Bearer [^\s\x00-\x1f]{1,16384}', auth):
                raise Fault('azure_ocr_authentication_required',401)
            # Authentication must be provider-verified, never decoded JWT claims.
            owner = identifier(self.policy.authenticate(auth[7:]))
            job, ack = match.groups() if match else (None,None)
            if env.get('HTTP_TRANSFER_ENCODING'): raise Fault('azure_ocr_request_invalid')
            if trial_path:
                if env['PATH_INFO']=='/v1/trial/status' and method=='GET':
                    result=self.policy.status(owner)
                elif env['PATH_INFO']=='/v1/trial/consent' and method=='POST':
                    if env.get('CONTENT_TYPE')!='application/json': raise Fault('azure_ocr_request_invalid')
                    size=int(env.get('CONTENT_LENGTH','0'))
                    if not 0<size<=256: raise Fault('azure_ocr_request_invalid')
                    raw=env['wsgi.input'].read(size)
                    if len(raw)!=size: raise Fault('azure_ocr_request_invalid')
                    value=json.loads(raw)
                    if not isinstance(value,dict) or set(value)!={'version'}: raise Fault('azure_ocr_request_invalid')
                    result=self.policy.consent(owner,value['version'])
                else: raise Fault('azure_ocr_request_invalid',405)
            elif method == 'POST' and ack == '/admission':
                self.policy.admit(owner)
                result = dict(status='admitted')
            elif method == 'GET' and not ack:
                result = self.service.poll(owner,job)
            else:
                bound = 1024 if ack else MAX_INPUT
                try: size = int(env.get('CONTENT_LENGTH',''))
                except (ValueError,TypeError): raise Fault('azure_ocr_request_invalid') from None
                if not 0 < size <= bound: raise Fault('azure_ocr_request_invalid',413)
                if method == 'PUT' and not ack: self.policy.admit(owner)
                data = env['wsgi.input'].read(size)
                if len(data) != size: raise Fault('azure_ocr_request_invalid')
                if method == 'POST' and ack == '/ack':
                    if env.get('CONTENT_TYPE') != 'application/json': raise Fault('azure_ocr_request_invalid')
                    value = json.loads(data)
                    if not isinstance(value,dict) or set(value) != {'resultSha256'}: raise Fault('azure_ocr_request_invalid')
                    result = self.service.acknowledge(owner,job,value['resultSha256'])
                elif method == 'PUT' and not ack:
                    try: pages = int(env.get('HTTP_X_OCR_PAGES',''))
                    except ValueError: raise Fault('azure_ocr_request_invalid') from None
                    if not 1 <= pages <= 16: raise Fault('azure_ocr_request_invalid')
                    media = env.get('CONTENT_TYPE')
                    validate_payload(data,media,pages)
                    result = self.service.submit(owner,job,data,env.get('HTTP_X_CONTENT_SHA256'),pages,media,env.get('HTTP_X_OCR_LOCALE'))
                else: raise Fault('azure_ocr_request_invalid',405)
        except Fault as error:
            status,result = error.status,dict(code=error.code)
            if error.retry_after: extra_headers.append(('Retry-After',str(error.retry_after)))
        except (ValueError,TypeError,KeyError,UnicodeError):
            status,result = 400,dict(code='azure_ocr_request_invalid')
        except Exception:
            # Neither provider messages nor private bytes may enter access logs.
            status,result = 503,dict(code='azure_ocr_unavailable')
        body = json.dumps(result,ensure_ascii=False,separators=(',',':')).encode()
        start_response(f'{status} {HTTPStatus(status).phrase}', [
            ('Content-Type','application/json'),('Content-Length',str(len(body))),
            ('Cache-Control','no-store'),('X-Content-Type-Options','nosniff')]+extra_headers)
        return [body]
