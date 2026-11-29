"""Transcription over the existing shared token ledger (legacy cloud route).

Charging is cumulative per recording version: the ledger rounds the recording's total
charged duration once and charges the difference, so splitting, retries and resumes can
never add tokens. Prices are per provider and NOT approved: a provider without an
owner-approved rate is refused, so nothing is billed or sent until activation.
"""
import http.client
import json
from contextvars import ContextVar
from service import Fault, PROVIDERS, identifier

# Proposal in the plan (about one cent per minute); requires owner approval before use.
PROPOSED_TOKENS_PER_MINUTE = {'openai': 170, 'azure': None}


class TokenAuthority:
    def __init__(self, identity, worker_key, account_host, connection=http.client.HTTPSConnection):
        if not isinstance(worker_key, str) or not worker_key or any(c.isspace() for c in worker_key):
            raise ValueError('transcription server credential required')
        self.identity, self.worker_key, self.account_host, self.connection = identity, worker_key, account_host, connection

    def authenticate(self, token):
        return self.identity.authenticate(token)

    def call(self, host, path, token, body=None, *, worker=False):
        c = self.connection(host, timeout=20)
        try:
            headers = {'Authorization': 'Bearer '+token, 'Content-Type': 'application/json'}
            if host == self.identity.host: headers['apikey'] = self.worker_key if worker else self.identity.key
            c.request('POST' if body is not None else 'GET', path, body=json.dumps(body) if body is not None else None, headers=headers)
            r = c.getresponse(); raw = r.read(32769)
            if len(raw) > 32768: raise ValueError()
            if r.status == 429: raise Fault('transcription_unavailable', 429, 2)
            if r.status != 200: raise Fault('transcription_unavailable', 503)
            return json.loads(raw)
        except Fault: raise
        except Exception: raise Fault('transcription_unavailable', 503) from None
        finally: c.close()

    def status(self, token):
        return self.call(self.identity.host, '/rest/v1/rpc/get_transcription_token_status', token, {})

    def approval(self, token):
        # Recorded by the account activation form for the published consent version.
        return self.call(self.account_host, '/api/cloud/transcription-approval', token)

    def action(self, owner, job, action, recording=None, provider=None, duration_ms=None):
        value = self.call(self.identity.host, '/rest/v1/rpc/transcription_token_request', self.worker_key,
                          dict(p_account_id=owner, p_request_id=job, p_action=action, p_recording_id=recording,
                               p_provider=provider, p_duration_ms=duration_ms), worker=True)
        if not isinstance(value, dict): raise Fault('transcription_unavailable', 503)
        error = value.get('error')
        if error in ('allowance_exhausted', 'entitlement_required', 'account_inactive'): raise Fault('transcription_allowance_required', 403)
        if error == 'rate_limited': raise Fault('transcription_unavailable', 429, 2)
        if error: raise Fault('transcription_unavailable', 503)
        return value


class TokenPolicy:
    def __init__(self, authority, consent_version, tokens_per_minute):
        if not isinstance(consent_version, str) or not consent_version: raise ValueError('consent version required')
        if not set(tokens_per_minute) <= set(PROVIDERS): raise ValueError('unknown provider rate')
        self.authority, self.consent_version, self.rates = authority, consent_version, dict(tokens_per_minute)
        self.session = ContextVar('transcription_session', default=None)

    def authenticate(self, token):
        owner = identifier(self.authority.authenticate(token))
        self.session.set((owner, token))
        return owner

    def token(self, owner):
        session = self.session.get()
        if not session or session[0] != owner: raise Fault('transcription_authentication_required', 401)
        return session[1]

    def status(self, owner):
        token = self.token(owner)
        value = self.authority.status(token)
        if not isinstance(value, dict) or value.get('allowed') is not True: raise Fault('transcription_allowance_required', 403)
        approval = self.authority.approval(token)
        consented = (isinstance(approval, dict) and approval.get('approved') is True
                     and approval.get('consentVersion') == self.consent_version and isinstance(approval.get('providers'), list))
        return dict(consentVersion=self.consent_version, remainingTokens=value.get('remainingTokens'),
                    providers={p: dict(enabled=self.rates.get(p) is not None,
                                       consented=consented and p in approval['providers'],
                                       tokensPerMinute=self.rates.get(p)) for p in PROVIDERS})

    def admit(self, owner, provider):
        state = self.status(owner)['providers'].get(provider)
        if not state or not state['enabled']: raise Fault('transcription_provider_unavailable', 403)
        if not state['consented']: raise Fault('transcription_consent_required', 403)
        # Balance is checked atomically at reservation.

    def reserve(self, owner, job, recording, provider, duration_ms, sha=None, language=None):
        self.admit(owner, provider)
        result = self.authority.action(owner, job, 'reserve', recording, provider, duration_ms)
        if result.get('state') not in ('reserved', 'dispatched', 'completed', 'reconciliation_pending'):
            raise Fault('transcription_unavailable', 503)

    def before_submit(self, owner, job):
        if self.authority.action(owner, job, 'dispatch').get('dispatched') is not True:
            raise Fault('transcription_allowance_required', 403)

    def capture(self, owner, job, recording, provider, duration_ms, receipt=None):
        result = self.authority.action(owner, job, 'capture', recording, provider, duration_ms)
        if type(result.get('chargedTokens')) is not int or result['chargedTokens'] < 0: raise Fault('transcription_unavailable', 503)

    def release(self, owner, job, outcome=None, failure=None):
        self.authority.action(owner, job, 'release')
