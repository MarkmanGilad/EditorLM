"""WSGI transcription data plane; deploy only with an authoritative account/billing policy.

Routes: POST /v1/transcriptions/{job}/admission, PUT /v1/transcriptions/{job},
GET /v1/transcriptions/{job}, POST /v1/transcriptions/{job}/ack, GET /v1/status.
Audio bytes reach only the selected provider; access logs never see bodies or messages.
"""
import json
import re
from http import HTTPStatus
from duration import measured_duration
from service import Service, Fault, MAX_INPUT, MAX_DURATION_MS, PROVIDERS, identifier


class Application:
    def __init__(self, database, providers, policy, cipher, *, measure=None):
        if policy is None: raise ValueError('An authoritative transcription admission and settlement policy is required')
        self.policy = policy
        self.measure = measure
        self.service = Service(database, providers, policy, cipher)
        # The 72-hour deletion promise must hold even when the service sees no traffic.
        self.stop_purge = self.service.schedule_purge()

    def body(self, env, bound):
        try: size = int(env.get('CONTENT_LENGTH', ''))
        except (ValueError, TypeError): raise Fault('transcription_request_invalid') from None
        if not 0 < size <= bound: raise Fault('transcription_request_invalid', 413)
        data = env['wsgi.input'].read(size)
        if len(data) != size: raise Fault('transcription_request_invalid')
        return data

    def __call__(self, env, start_response):
        status, extra = 200, []
        try:
            path, method = env.get('PATH_INFO', ''), env.get('REQUEST_METHOD')
            match = re.fullmatch(r'/v1/transcriptions/([a-f0-9-]{36})(/ack|/admission)?', path)
            if (not match and path != '/v1/status') or env.get('QUERY_STRING') or method not in ('PUT', 'GET', 'POST'):
                raise Fault('transcription_request_invalid', 404)
            if env.get('HTTP_TRANSFER_ENCODING'): raise Fault('transcription_request_invalid')
            auth = env.get('HTTP_AUTHORIZATION', '')
            if not re.fullmatch(r'Bearer [^\s\x00-\x1f]{1,16384}', auth): raise Fault('transcription_authentication_required', 401)
            owner = identifier(self.policy.authenticate(auth[7:]))
            if path == '/v1/status':
                if method != 'GET': raise Fault('transcription_request_invalid', 405)
                result = self.policy.status(owner)
            else:
                job, suffix = match.groups()
                provider = env.get('HTTP_X_TRANSCRIPTION_PROVIDER')
                if method == 'POST' and suffix == '/admission':
                    if provider not in PROVIDERS: raise Fault('transcription_request_invalid')
                    admission = self.policy.admit(owner, provider)
                    result = dict(status='admitted')
                    if admission is not None:
                        result['balanceUnit'] = admission['balanceUnit']
                elif method == 'GET' and not suffix:
                    result = self.service.poll(owner, job)
                elif method == 'POST' and suffix == '/ack':
                    if env.get('CONTENT_TYPE') != 'application/json': raise Fault('transcription_request_invalid')
                    value = json.loads(self.body(env, 1024))
                    if not isinstance(value, dict) or set(value) != {'resultSha256'}: raise Fault('transcription_request_invalid')
                    result = self.service.acknowledge(owner, job, value['resultSha256'])
                elif method == 'PUT' and not suffix:
                    if provider not in PROVIDERS: raise Fault('transcription_request_invalid')
                    # Consent and entitlement for THIS provider are checked before reading audio.
                    self.policy.admit(owner, provider)
                    try: duration = int(env.get('HTTP_X_AUDIO_DURATION_MS', ''))
                    except ValueError: raise Fault('transcription_request_invalid') from None
                    if not 0 < duration <= MAX_DURATION_MS[provider]: raise Fault('transcription_request_invalid')
                    data = self.body(env, MAX_INPUT[provider])
                    media = env.get('CONTENT_TYPE')
                    duration = (self.measure or measured_duration)(data, media, provider)
                    result = self.service.submit(owner, job, identifier(env.get('HTTP_X_RECORDING_ID', '')), provider, data,
                                                 env.get('HTTP_X_CONTENT_SHA256'), duration, media,
                                                 env.get('HTTP_X_TRANSCRIPTION_LANGUAGE') or None)
                else: raise Fault('transcription_request_invalid', 405)
        except Fault as error:
            status, result = error.status, dict(code=error.code)
            if error.retry_after: extra.append(('Retry-After', str(error.retry_after)))
        except (ValueError, TypeError, KeyError, UnicodeError):
            status, result = 400, dict(code='transcription_request_invalid')
        except Exception:
            # Neither provider messages nor private bytes may enter access logs.
            status, result = 503, dict(code='transcription_unavailable')
        body = json.dumps(result, ensure_ascii=False, separators=(',', ':')).encode()
        start_response(f'{status} {HTTPStatus(status).phrase}', [
            ('Content-Type', 'application/json'), ('Content-Length', str(len(body))),
            ('Cache-Control', 'no-store'), ('X-Content-Type-Options', 'nosniff')] + extra)
        return [body]
