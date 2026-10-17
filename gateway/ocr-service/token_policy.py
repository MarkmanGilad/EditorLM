"""OCR uses the existing account token ledger: 50 tokens per delivered page.

Only metadata reaches the account services. The server credential never leaves
this process. Historical trial jobs retain their original, uncharged contract.
"""
import http.client
import json
from pathlib import Path
import sqlite3
from contextvars import ContextVar
from contextlib import closing
from service import Fault, identifier

PRICE_VERSION = 'ocr-tokens-50-2026-10-11'
TOKENS_PER_PAGE = 50


class TokenAuthority:
    def __init__(self, identity, worker_key, connection=http.client.HTTPSConnection):
        if not isinstance(worker_key, str) or not worker_key or any(c.isspace() for c in worker_key):
            raise ValueError('OCR server credential required')
        self.identity, self.worker_key, self.connection = identity, worker_key, connection

    def call(self, host, path, token, body=None, *, worker=False):
        c = self.connection(host, timeout=20)
        try:
            headers = {'Authorization': 'Bearer '+token, 'Content-Type': 'application/json'}
            if host == self.identity.host:
                headers['apikey'] = self.worker_key if worker else self.identity.key
            c.request('POST' if body is not None else 'GET', path,
                      body=json.dumps(body) if body is not None else None, headers=headers)
            r = c.getresponse(); raw = r.read(32769)
            if len(raw) > 32768: raise ValueError()
            value = json.loads(raw)
            if r.status == 429: raise Fault('azure_ocr_unavailable', 429, 2)
            if r.status != 200: raise Fault('azure_ocr_unavailable', 503)
            return value
        except Fault: raise
        except Exception: raise Fault('azure_ocr_unavailable', 503) from None
        finally: c.close()

    def status(self, token):
        return self.call(self.identity.host, '/rest/v1/rpc/get_ocr_token_status', token, {})

    def approved(self, token):
        value = self.call('app.editorlm.com', '/api/cloud/ocr-approval', token)
        return (isinstance(value, dict) and value.get('approved') is True
                and value.get('priceVersion') == PRICE_VERSION and value.get('tokensPerPage') == TOKENS_PER_PAGE)

    def action(self, owner, job, action, pages=None):
        value = self.call(self.identity.host, '/rest/v1/rpc/ocr_token_request', self.worker_key,
                          dict(p_account_id=owner, p_request_id=job, p_action=action, p_pages=pages), worker=True)
        if not isinstance(value, dict): raise Fault('azure_ocr_unavailable', 503)
        error = value.get('error')
        if error in ('allowance_exhausted', 'entitlement_required', 'account_inactive'):
            raise Fault('azure_ocr_allowance_required', 403)
        if error == 'rate_limited': raise Fault('azure_ocr_unavailable', 429, 2)
        if error: raise Fault('azure_ocr_unavailable', 503)
        return value


class TokenPolicy:
    def __init__(self, authority, ledger, historical_trial):
        self.authority, self.ledger, self.historical_trial = authority, ledger, historical_trial
        self.session = ContextVar('ocr_token_session', default=None)

    def authenticate(self, token):
        owner = identifier(self.authority.authenticate(token))
        self.session.set((owner, token))
        return owner  # No manual account enrollment list.

    def token(self, owner):
        session = self.session.get()
        if not session or session[0] != owner: raise Fault('azure_ocr_authentication_required', 401)
        return session[1]

    def status(self, owner):
        token = self.token(owner)
        value = self.ledger.status(token)
        if not isinstance(value, dict) or value.get('allowed') is not True:
            raise Fault('azure_ocr_allowance_required', 403)
        remaining = value.get('remainingTokens')
        if type(remaining) is not int or remaining < 0: raise Fault('azure_ocr_unavailable', 503)
        return dict(consentVersion=PRICE_VERSION, consented=self.ledger.approved(token),
                    tokensPerPage=TOKENS_PER_PAGE, remainingTokens=remaining,
                    remaining=remaining//TOKENS_PER_PAGE, region='northeurope')

    def consent(self, owner, version):
        # Approval is recorded only by the account activation form, never by a
        # client claiming that an obsolete free-trial dialog was accepted.
        status = self.status(owner)
        if version != PRICE_VERSION or not status['consented']:
            raise Fault('azure_ocr_consent_required', 403)
        return status

    def admit(self, owner):
        status = self.status(owner)
        if not status['consented']: raise Fault('azure_ocr_consent_required', 403)
        # Balance is checked atomically at reservation, allowing saved jobs to
        # finish after spending the last available tokens.

    def historical(self, owner, job):
        with closing(sqlite3.connect(Path(self.historical_trial.database).as_uri()+'?mode=ro', uri=True)) as db:
            row = db.execute('SELECT owner FROM trial_pages WHERE job=?', (identifier(job),)).fetchone()
        if row and row[0] != owner: raise Fault('azure_ocr_request_invalid', 409)
        return bool(row)

    def reserve(self, owner, job, pages):
        if type(pages) is not int or not 1 <= pages <= 16: raise Fault('azure_ocr_request_invalid')
        if self.historical(owner, job):
            # Existing trial work is never retroactively billed. Do not revive
            # released trial reservations under a new charging contract.
            with self.historical_trial.db() as db:
                row = db.execute('SELECT pages,state FROM trial_pages WHERE job=?', (job,)).fetchone()
            if row['pages'] != pages or row['state'] == 'released': raise Fault('azure_ocr_request_invalid', 409)
            return
        self.admit(owner)
        result = self.ledger.action(owner, job, 'reserve', pages)
        if result.get('state') not in ('reserved', 'dispatched', 'completed', 'reconciliation_pending'):
            raise Fault('azure_ocr_unavailable', 503)

    def before_submit(self, owner, job):
        if self.historical(owner, job): return self.historical_trial.before_submit(owner, job)
        if self.ledger.action(owner, job, 'dispatch').get('dispatched') is not True:
            raise Fault('azure_ocr_allowance_required', 403)

    def capture(self, owner, job, pages):
        if self.historical(owner, job): return self.historical_trial.capture(owner, job, pages)
        result = self.ledger.action(owner, job, 'capture', pages)
        if result.get('chargedTokens') != pages*TOKENS_PER_PAGE: raise Fault('azure_ocr_unavailable', 503)

    def release(self, owner, job):
        if self.historical(owner, job): return self.historical_trial.release(owner, job)
        self.ledger.action(owner, job, 'release')
