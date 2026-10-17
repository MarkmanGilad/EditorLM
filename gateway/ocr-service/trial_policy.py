"""Explicit operator-funded trial: durable account allowances (1,000 pages by default).

No money/credit ledger or automatic grants. Configured accounts must authenticate
with the existing authority and explicitly accept this trial before source upload.
"""
from contextvars import ContextVar
import http.client
import json
import re
import sqlite3
import time
from urllib.parse import urlsplit
from service import Fault, identifier

CONSENT_VERSION = 'ocr-trial-2026-10-10'
LIMIT = 1000


class AccountAuthority:
    def __init__(self, origin, publishable_key, connection=http.client.HTTPSConnection):
        u = urlsplit(origin)
        if (u.scheme != 'https' or not re.fullmatch(r'[a-z0-9]+\.supabase\.co', u.hostname or '')
                or u.path not in ('', '/') or u.query or u.fragment or u.username or u.password
                or u.port not in (None, 443) or not publishable_key):
            raise ValueError('invalid trial account authority')
        self.host, self.key, self.connection = u.hostname, publishable_key, connection

    def call(self, token, path, method='GET'):
        c = self.connection(self.host, timeout=15)
        try:
            c.request(method, path, body='{}' if method == 'POST' else None,
                      headers={'Authorization': 'Bearer '+token, 'apikey': self.key,
                               'Content-Type': 'application/json'})
            r = c.getresponse(); raw = r.read(131073)
            if r.status in (401, 403): raise Fault('azure_ocr_authentication_required', 401)
            if r.status != 200 or len(raw) > 131072: raise Fault('azure_ocr_unavailable', 503)
            return json.loads(raw)
        except Fault: raise
        except Exception: raise Fault('azure_ocr_unavailable', 503) from None
        finally: c.close()

    def authenticate(self, token):
        user = self.call(token, '/auth/v1/user')
        if not isinstance(user, dict) or not user.get('email_confirmed_at'):
            raise Fault('azure_ocr_authentication_required', 401)
        return identifier(user.get('id'))

    def authorize(self, token):
        decision = self.call(token, '/rest/v1/rpc/authorize_capability_transport_request', 'POST')
        if decision != 'allowed':
            raise Fault('azure_ocr_allowance_required', 403)


class TrialPolicy:
    def __init__(self, database, accounts, authority, *, enabled=False, account_limits=None, historical_only=False):
        if not enabled or (not accounts and not historical_only) or len(accounts) != len(set(accounts)):
            raise ValueError('explicit trial activation and account list required')
        self.accounts = frozenset(identifier(a) for a in accounts)
        if account_limits is None:
            account_limits = {}
        if (not isinstance(account_limits, dict)
                or any(owner not in self.accounts or type(limit) is not int or limit < 1
                       for owner, limit in account_limits.items())):
            raise ValueError('invalid explicit account page limits')
        self.account_limits = dict(account_limits)
        self.database, self.authority = str(database), authority
        self.session = ContextVar('ocr_trial_session', default=None)
        with self.db() as db:
            db.execute('CREATE TABLE IF NOT EXISTS trial_consent (owner TEXT PRIMARY KEY, version TEXT NOT NULL, accepted REAL NOT NULL)')
            db.execute('CREATE TABLE IF NOT EXISTS trial_pages (job TEXT PRIMARY KEY, owner TEXT NOT NULL, pages INTEGER NOT NULL CHECK(pages BETWEEN 1 AND 16), state TEXT NOT NULL, attempted INTEGER NOT NULL DEFAULT 0, updated REAL NOT NULL)')

    def db(self):
        db = sqlite3.connect(self.database, timeout=15)
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA synchronous=FULL')
        db.execute('BEGIN IMMEDIATE')
        # sqlite connection context commits/rolls back; explicit wrapper closes it.
        return _Transaction(db)

    def authenticate(self, token):
        owner = self.authority.authenticate(token)
        if owner not in self.accounts: raise Fault('azure_ocr_allowance_required', 403)
        self.session.set((owner, token))
        return owner

    def authorize(self, owner):
        session = self.session.get()
        if owner not in self.accounts or not session or session[0] != owner:
            raise Fault('azure_ocr_authentication_required', 401)
        self.authority.authorize(session[1])

    def status(self, owner):
        if owner not in self.accounts: raise Fault('azure_ocr_allowance_required', 403)
        with self.db() as db:
            consent = db.execute('SELECT version FROM trial_consent WHERE owner=?', (owner,)).fetchone()
            used = db.execute("SELECT COALESCE(SUM(pages),0) FROM trial_pages WHERE owner=? AND (attempted=1 OR state!='released')", (owner,)).fetchone()[0]
        return dict(consentVersion=CONSENT_VERSION, consented=bool(consent and consent['version']==CONSENT_VERSION),
                    limit=self.account_limits.get(owner, LIMIT), used=used,
                    remaining=max(0,self.account_limits.get(owner, LIMIT)-used), region='northeurope')

    def consent(self, owner, version):
        self.authorize(owner)
        if version != CONSENT_VERSION: raise Fault('azure_ocr_request_invalid', 409)
        with self.db() as db:
            db.execute('INSERT INTO trial_consent VALUES(?,?,?) ON CONFLICT(owner) DO UPDATE SET version=excluded.version,accepted=excluded.accepted', (owner, version, time.time()))
        return self.status(owner)

    def admit(self, owner):
        self.authorize(owner)
        if not self.status(owner)['consented']: raise Fault('azure_ocr_consent_required', 403)
        # Exhaustion is checked atomically in reserve. Existing jobs must still
        # be able to resume/settle when the last pages have been reserved.

    def reserve(self, owner, job, pages):
        self.admit(owner); identifier(job)
        if type(pages) is not int or not 1 <= pages <= 16: raise Fault('azure_ocr_request_invalid')
        with self.db() as db:
            old = db.execute('SELECT * FROM trial_pages WHERE job=?', (job,)).fetchone()
            if old:
                if old['owner'] != owner or old['pages'] != pages or old['state']=='released':
                    raise Fault('azure_ocr_request_invalid',409)
                return
            used = db.execute("SELECT COALESCE(SUM(pages),0) FROM trial_pages WHERE owner=? AND (attempted=1 OR state!='released')", (owner,)).fetchone()[0]
            if used+pages > self.account_limits.get(owner, LIMIT): raise Fault('azure_ocr_allowance_required',403)
            db.execute('INSERT INTO trial_pages VALUES(?,?,?,?,0,?)', (job,owner,pages,'reserved',time.time()))

    def before_submit(self, owner, job):
        with self.db() as db:
            row = db.execute('SELECT * FROM trial_pages WHERE job=? AND owner=?',(job,owner)).fetchone()
            if not row or row['state'] != 'reserved': raise Fault('azure_ocr_request_invalid',409)
            # Count uncertain/failed provider work conservatively for this finite
            # funded trial. A retry under the same job ID never counts twice.
            db.execute('UPDATE trial_pages SET attempted=1,updated=? WHERE job=?',(time.time(),job))

    def capture(self, owner, job, pages):
        with self.db() as db:
            row = db.execute('SELECT * FROM trial_pages WHERE job=? AND owner=?',(job,owner)).fetchone()
            if not row or row['pages'] != pages or not row['attempted'] or row['state'] not in ('reserved','completed'):
                raise Fault('azure_ocr_request_invalid',409)
            db.execute("UPDATE trial_pages SET state='completed',updated=? WHERE job=?",(time.time(),job))

    def release(self, owner, job):
        with self.db() as db:
            # A post-submit failure can cost the provider; never refill its
            # allowance automatically. Pre-submit refusals release the reservation.
            db.execute("UPDATE trial_pages SET state='released',updated=? WHERE owner=? AND job=? AND state='reserved'",(time.time(),owner,job))


class _Transaction:
    def __init__(self, db): self.db=db
    def __enter__(self): return self.db
    def __exit__(self, kind, value, traceback):
        try:
            if kind is None: self.db.commit()
            else: self.db.rollback()
        finally: self.db.close()
