"""Production credit policy. Account tokens authorize identity and status only."""
from contextvars import ContextVar
from hashlib import sha256
from http.client import HTTPSConnection
import json
import re

import psycopg
from psycopg.types.json import Jsonb
from service import Fault, identifier


class CreditPolicy:
    def __init__(self, project_ref, public_key, connect, *, https=HTTPSConnection):
        if not re.fullmatch(r'[a-z]{20}', project_ref) or not re.fullmatch(r'sb_publishable_[A-Za-z0-9_-]+', public_key):
            raise ValueError('invalid transcription account deployment')
        self.host, self.key = project_ref + '.supabase.co', public_key
        self.connect, self.https = connect, https
        self.session = ContextVar('credit_transcription_session')

    def request(self, token, path, method):
        connection = self.https(self.host, timeout=12)
        try:
            connection.request(method, path, body=b'{}' if method=='POST' else None,
                               headers={'Authorization':'Bearer '+token,'apikey':self.key,'Content-Type':'application/json'})
            response = connection.getresponse()
            if response.status in (401,403): raise Fault('transcription_authentication_required',401)
            if response.status != 200: raise Fault('transcription_unavailable',503)
            raw = response.read(32769)
            if len(raw)>32768: raise ValueError()
            return json.loads(raw)
        except Fault: raise
        except (OSError, ValueError): raise Fault('transcription_unavailable',503) from None
        finally: connection.close()

    def authenticate(self, token):
        user = self.request(token, '/auth/v1/user', 'GET')
        if not isinstance(user,dict) or not user.get('email_confirmed_at'):
            raise Fault('transcription_authentication_required',401)
        owner = identifier(user['id'])
        self.session.set((owner,token))
        return owner

    def status(self, owner):
        session = self.session.get(None)
        if not session or session[0]!=owner: raise Fault('transcription_authentication_required',401)
        data = self.request(session[1],'/rest/v1/rpc/get_editorlm_transcription_status','POST')
        if data.get('balanceUnit')!='microcredits' or set(data.get('providers',{}))!={'openai','azure'}:
            raise Fault('transcription_unavailable',503)
        return data

    def provider_session_token(self):
        session = self.session.get(None)
        if session is None: raise Fault('transcription_authentication_required',401)
        return session[1]

    def admit(self, owner, provider):
        info = self.status(owner)['providers'][provider]
        if info.get('enabled') is not True or info.get('microcreditsPerMinute') != '1000000':
            raise Fault('transcription_provider_unavailable',403)
        if info.get('consented') is not True: raise Fault('transcription_consent_required',403)
        return {'balanceUnit':'microcredits'}

    def action(self, owner, job, name, payload):
        if self.session.get((None,None))[0]!=owner: raise Fault('transcription_authentication_required',401)
        try:
            with self.connect() as db:
                value = db.execute('select editorlm_web.transcription_worker(%s,%s,%s,%s)',
                                   (owner,job,name,Jsonb(payload))).fetchone()[0]
        except psycopg.Error as error:
            message = error.diag.message_primary
            if message in ('transcription_consent_required','transcription_provider_unavailable'):
                raise Fault(message,403) from None
            if message in ('account_inactive','entitlement_required','transcription_funding_expired'):
                raise Fault('transcription_allowance_required',403) from None
            raise Fault('transcription_unavailable',503) from None
        if value.get('error') in ('allowance_exhausted','entitlement_required'):
            raise Fault('transcription_allowance_required',403)
        return value

    def reserve(self, owner, job, recording, provider, duration_ms, sha, language):
        result = self.action(owner,job,'reserve',dict(recording=recording,provider=provider,duration=duration_ms,
                                                     sha=sha,language=language or 'auto'))
        if result.get('state') not in ('reserved','dispatched'): raise Fault('transcription_unavailable',503)

    def before_submit(self, owner, job):
        result = self.action(owner,job,'dispatch',{})
        # A worker that crashed after SQL dispatch but before the journal update can
        # recover this same hold. The journal atomically elects the sending request.
        if result.get('state')!='dispatched': raise Fault('transcription_unavailable',503)

    def capture(self, owner, job, recording, provider, duration_ms, receipt):
        result = self.action(owner,job,'delivered',dict(duration=duration_ms,receipt=receipt))
        if result.get('state')!='settled' or result.get('receipt_sha256')!=receipt:
            raise Fault('transcription_unavailable',503)

    def release(self, owner, job, outcome, failure):
        receipt = sha256((job+'|'+failure).encode()).hexdigest() if failure else None
        result = self.action(owner,job,outcome,dict(duration=0,receipt=receipt))
        if result.get('state') not in ('released','absent'): raise Fault('transcription_unavailable',503)
