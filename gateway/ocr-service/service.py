"""Dedicated OCR data plane. SQLite contains metadata only, never documents.

Policy is injected: authorize/reserve/settle must be authoritative and idempotent.
No public or operator-funded default is allowed when that binding is absent.
"""
import hashlib
import json
import math
import re
import sqlite3
import time
import uuid
from contextlib import contextmanager
import provider_accounting
import journal_lock
import reconciliation
import operator_actions

MAX_INPUT = 32 * 1024 * 1024
MAX_RESULT = 128 * 1024 * 1024


class Fault(Exception):
    def __init__(self, code, status=400, retry_after=0):
        super().__init__(code)
        self.code, self.status = code, status
        self.retry_after = retry_after


def identifier(value):
    try:
        if str(uuid.UUID(value)) != value: raise ValueError()
    except (ValueError, TypeError, AttributeError): raise Fault('azure_ocr_request_invalid') from None
    return value


class Service:
    def __init__(self, database, provider, policy, *, clock=time.time, concurrency=4):
        self.database, self.provider, self.policy, self.clock = str(database), provider, policy, clock
        if type(concurrency) is not int or not 1 <= concurrency <= 64: raise ValueError('invalid concurrency')
        self.concurrency = concurrency
        try:
            scope = dict(service_id=identifier(policy.service_id), deployment_id=policy.deployment_id, provider_host=provider.host)
            if (type(scope['deployment_id']) is not str or not re.fullmatch(
                    r'credits-new-azure:[a-z]{20}:https://[a-z0-9-]+\.editorlm\.com', scope['deployment_id'])
                    or type(scope['provider_host']) is not str or not re.fullmatch(
                    r'[a-z0-9-]+\.cognitiveservices\.azure\.com', scope['provider_host'])):
                raise ValueError()
        except (AttributeError, ValueError, TypeError, Fault):
            raise ValueError('ocr_journal_scope_invalid') from None
        binding=json.dumps(scope,sort_keys=True,separators=(',',':'))
        # This is a new service's job journal, not a migration of user records.
        with self.db() as db:
            tables={row['name'] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
            fresh=not tables
            if tables and tables != {'jobs','journal_scope','provider_operations','provider_cost_receipts','reconciliation_receipts','operator_previews'}:
                raise ValueError('ocr_journal_contract_mismatch')
            db.execute('''CREATE TABLE IF NOT EXISTS jobs (
                id TEXT PRIMARY KEY, owner TEXT NOT NULL, sha TEXT NOT NULL, pages INTEGER NOT NULL,
                media TEXT NOT NULL, locale TEXT, state TEXT NOT NULL, provider_id TEXT, receipt TEXT,
                created REAL NOT NULL, updated REAL NOT NULL, failure TEXT,
                attempt_id TEXT, rejection_sha TEXT, retry_at REAL NOT NULL DEFAULT 0,
                failure_outcome TEXT, failure_sha TEXT)''')
            expected={'id','owner','sha','pages','media','locale','state','provider_id','receipt','created','updated',
                      'failure','attempt_id','rejection_sha','retry_at','failure_outcome','failure_sha'}
            if {row['name'] for row in db.execute('PRAGMA table_info(jobs)')} != expected:
                raise ValueError('ocr_journal_contract_mismatch')
            if fresh:
                db.execute('CREATE TABLE journal_scope(id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, binding TEXT NOT NULL)')
                db.execute('INSERT INTO journal_scope VALUES(1,4,?)',(binding,))
                provider_accounting.initialize(db)
                reconciliation.initialize(db)
                operator_actions.initialize(db)
            else:
                scopes=db.execute('SELECT id,version,binding FROM journal_scope').fetchall()
                if len(scopes)!=1 or tuple(scopes[0])!=(1,4,binding):
                    raise ValueError('ocr_journal_scope_mismatch')
            provider_accounting.validate_schema(db)
            reconciliation.validate_schema(db)
            operator_actions.validate_schema(db)

    @contextmanager
    def db(self):
        db = sqlite3.connect(self.database, timeout=10)
        db.row_factory = sqlite3.Row
        try:
            db.execute('PRAGMA foreign_keys=ON')
            db.execute('PRAGMA synchronous=FULL')
            db.execute('BEGIN IMMEDIATE')
            yield db
            db.commit()
        except Exception:
            db.rollback()
            raise
        finally: db.close()

    def owned(self, owner, job):
        identifier(owner);identifier(job)
        with self.db() as db:
            row = db.execute('SELECT * FROM jobs WHERE id=? AND owner=?', (job, owner)).fetchone()
        if not row: raise Fault('azure_ocr_request_not_found', 404)
        return dict(row)

    def transition(self, row, states, **values):
        with self.db() as db:
            return self.transition_in(db,row,states,**values)

    def transition_in(self, db, row, states, **values):
        # Also used by a protected reconciliation transaction so its receipt
        # and the resulting job/attempt state either all commit or all roll back.
        if not set(values) <= {'state','provider_id','receipt','failure','attempt_id','rejection_sha','retry_at','failure_outcome','failure_sha'}:
            raise ValueError('invalid field')
        values['updated'] = self.clock()
        current=db.execute('SELECT * FROM jobs WHERE id=? AND owner=?',(row['id'],row['owner'])).fetchone()
        if current is None: return False
        changed=bool(db.execute('UPDATE jobs SET '+','.join(k+'=?' for k in values)
            +' WHERE id=? AND owner=? AND attempt_id IS ? AND state IN ('+','.join('?' for _ in states)+')',
            (*values.values(),row['id'],row['owner'],row['attempt_id'],*states)).rowcount)
        if changed: provider_accounting.record_transition(db,dict(current),values,values['updated'])
        return changed

    def proof(self, row, reason, status=None):
        # No provider message, document, token or recognized text is journaled.
        raw=json.dumps(dict(job=row['id'],attempt=row['attempt_id'],provider_id=row['provider_id'],
                            reason=reason,status=status),sort_keys=True,separators=(',',':')).encode()
        return hashlib.sha256(raw).hexdigest()

    def mark_uncertain(self, row, states):
        changed=self.transition(row,states,state='submission_unknown',failure='azure_ocr_submission_unknown')
        if changed:
            try:self.policy.dispatch(row['owner'],row['id'],row['attempt_id'],uncertain=True)
            except Exception:pass  # Durable local state retries this metadata operation on polling.

    def resume_rejection(self, row):
        self.policy.reject(row['owner'],row['id'],row['attempt_id'],429,row['rejection_sha'])
        wait=max(0,math.ceil(row['retry_at']-self.clock()))
        if wait:raise Fault('azure_ocr_unavailable',429,wait)
        self.transition(row,('rejected',),state='reserving',attempt_id=None,rejection_sha=None,retry_at=0,failure=None)

    def failed(self, row, code, outcome, status=None):
        current=self.owned(row['owner'],row['id'])
        if current['state']=='acknowledged':return dict(status='acknowledged')
        row=current
        if row['receipt'] is not None:
            # Result attestation may already have committed, even if its reply
            # was lost. Never release that hold because a later poll failed.
            raise Fault(code,410 if code=='azure_ocr_result_expired' else 502)
        if self.policy.receipt(row['owner'],row['id'])['state']=='uncertain':
            outcome='reconciled_failure'
        self.transition(row,('running',),state='failed',failure=code,failure_outcome=outcome,
                        failure_sha=self.proof(row,code,status))
        return self.poll(row['owner'],row['id'])

    def submit(self, owner, job, data, sha, pages, media, locale=None):
        identifier(owner); identifier(job)
        if (not isinstance(data, bytes) or not 0 < len(data) <= MAX_INPUT
                or type(pages) is not int or not 1 <= pages <= 16
                or media not in ('application/pdf','image/tiff')
                or locale not in (None,'en','he','fr','ar','ru','es','de','it','pt','uk','pl','nl','tr','el','hi','ja','ko','zh-Hans','zh-Hant')
                or hashlib.sha256(data).hexdigest() != sha):
            raise Fault('azure_ocr_request_invalid')
        with self.db() as db:
            old = db.execute('SELECT * FROM jobs WHERE id=?', (job,)).fetchone()
            if old:
                if any(old[k] != v for k,v in dict(owner=owner,sha=sha,pages=pages,media=media,locale=locale).items()):
                    raise Fault('azure_ocr_request_invalid',409)
            # A denied first reservation has no provider attempt. An explicit
            # resubmission of the same input can ask for funding again. Polls,
            # dispatch failures and any evidence of provider work stay terminal.
            retry = (old is not None and old['state'] == 'failed'
                     and old['failure'] in ('azure_ocr_allowance_required', 'azure_ocr_consent_required')
                     and old['retry_at'] == 0
                     and all(old[k] is None for k in ('attempt_id', 'provider_id', 'receipt',
                                                      'rejection_sha', 'failure_outcome', 'failure_sha'))
                     and not db.execute('SELECT 1 FROM provider_operations WHERE job_id=? LIMIT 1', (job,)).fetchone())
            if old is None or retry:
                active = db.execute("SELECT COUNT(*) FROM jobs WHERE state IN ('reserving','authorizing','submitting','rejected','running','submission_unknown','reconciling')").fetchone()[0]
                per_owner = db.execute("SELECT COUNT(*) FROM jobs WHERE owner=? AND state IN ('reserving','authorizing','submitting','rejected','running','submission_unknown','reconciling')",(owner,)).fetchone()[0]
                if active >= self.concurrency or per_owner >= 2: raise Fault('azure_ocr_unavailable',429)
                if retry:
                    self.transition_in(db, old, ('failed',), state='reserving', failure=None)
                else:
                    now = self.clock()
                    db.execute('INSERT INTO jobs(id,owner,sha,pages,media,locale,state,created,updated) VALUES(?,?,?,?,?,?,?,?,?)',
                               (job,owner,sha,pages,media,locale,'reserving',now,now))
        # Only admitted journal entries get persistent lock files. Invalid or
        # over-capacity UUIDs must not grow the lock directory without a job.
        try:
            with journal_lock.job(self.database,job):
                return self._run_submission(owner,job,data,sha,pages,media,locale)
        except journal_lock.Busy:raise Fault('azure_ocr_unavailable',503,1) from None

    def _run_submission(self, owner, job, data, sha, pages, media, locale):
        row=self.owned(owner,job)
        if row['state']=='rejected':
            self.resume_rejection(row);row=self.owned(owner,job)
        if row['state']=='reserving':
            # Only metadata is retried. Persist attempt identity before asking
            # for the one-use permission that could authorize provider spend.
            try: funding=self.policy.reserve(owner,job,sha,pages,locale or 'auto')
            except Fault as error:
                if error.code in ('azure_ocr_allowance_required','azure_ocr_consent_required'):
                    self.transition(row,('reserving',),state='failed',failure=error.code)
                raise
            if funding['state']!='reserved':
                self.mark_uncertain(row,('reserving',))
                return self.poll(owner,job)
            if not self.transition(row,('reserving',),state='authorizing',attempt_id=str(uuid.uuid4())):
                return self.poll(owner,job)
            row=self.owned(owner,job)
        elif row['state']=='authorizing' and self.clock()-row['updated']>=120:
            # A stalled authorization may be queried with its original ID.
            # A previously committed permit returns false, never another send.
            pass
        else:return self.poll(owner,job)
        try: permit=self.policy.dispatch(owner,job,row['attempt_id'])
        except Fault as error:
            if error.code in ('azure_ocr_allowance_required','azure_ocr_consent_required'):
                self.transition(row,('authorizing',),state='failed',failure=error.code,failure_outcome='not_submitted',failure_sha=None)
                return self.poll(owner,job)
            raise
        if permit['dispatch_permitted'] is not True:
            self.mark_uncertain(row,('authorizing',));return self.poll(owner,job)
        if not self.transition(row,('authorizing',),state='submitting'):return self.poll(owner,job)
        row=self.owned(owner,job)
        try:
            result_id = self.provider.submit(data,media,locale)
            identifier(result_id)
        except Fault as error:
            # A definitive rate limit is safe to retry; a connection failure or
            # 5xx does not prove Azure declined the POST. Never blind-resubmit.
            if error.status == 429:
                delay=min(3600,max(5,error.retry_after if type(error.retry_after) is int else 5))
                if self.transition(row,('submitting',),state='rejected',rejection_sha=self.proof(row,'provider_rate_limit',429),
                                   retry_at=self.clock()+delay):
                    self.resume_rejection(self.owned(owner,job))
                raise
            self.mark_uncertain(row,('submitting',))
            raise Fault('azure_ocr_submission_unknown',409) from None
        except Exception:
            self.mark_uncertain(row,('submitting',))
            raise Fault('azure_ocr_submission_unknown',409) from None
        self.transition(row,('submitting','submission_unknown'),state='running',provider_id=result_id,failure=None)
        return dict(status='running')

    def poll(self, owner, job):
        row = self.owned(owner,job)
        state = row['state']
        if state == 'acknowledged': return dict(status='acknowledged')
        if state in ('submitting','submission_unknown'):
            # A concurrent POST may still be in flight. After its bounded window,
            # a crash requires reconciliation rather than another provider call.
            if state == 'submitting' and self.clock()-row['updated'] < 120: return dict(status='running')
            self.mark_uncertain(row,(state,))
            raise Fault('azure_ocr_submission_unknown',409)
        if state in ('reserving','authorizing'): return dict(status='running')
        if state=='reconciling':
            reconciliation.Reconciliation(self).resume(owner,job)
            raise Fault(row['failure'] or 'azure_ocr_provider_failed',422)
        if state=='rejected':
            try:self.resume_rejection(row)
            except Fault as error:
                if error.status!=429:raise
            return dict(status='running')
        if state == 'failed':
            if row['failure_outcome']:
                self.policy.release(owner,job,row['failure_outcome'],row['failure_sha'])
            raise Fault(row['failure'] or 'azure_ocr_provider_failed',422)
        try: result = self.provider.poll(row['provider_id'])
        except Fault as error:
            if error.status == 404:
                return self.failed(row,'azure_ocr_result_expired','provider_failed',404)
            raise
        if result.get('status') in ('running','notStarted'): return dict(status='running')
        analysis = result.get('analyzeResult',{})
        if (result.get('status') != 'succeeded' or analysis.get('modelId') != 'prebuilt-read'
                or analysis.get('apiVersion') != '2024-11-30' or not isinstance(analysis.get('pages'),list)
                or len(analysis['pages']) != row['pages']
                or [p.get('pageNumber') for p in analysis['pages']] != list(range(1,row['pages']+1))):
            return self.failed(row,'azure_ocr_provider_failed','provider_failed')
        try:
            # Object-key ordering can change between provider polls without
            # changing the result. Attest one deterministic JSON representation.
            raw = json.dumps(result,ensure_ascii=False,sort_keys=True,allow_nan=False,separators=(',',':'))
        except (ValueError,TypeError):
            return self.failed(row,'azure_ocr_provider_failed','provider_failed')
        if len(raw.encode()) > MAX_RESULT: raise Fault('azure_ocr_response_invalid',502)
        receipt = hashlib.sha256(raw.encode()).hexdigest()
        current=self.owned(owner,job)
        if current['state']=='acknowledged':return dict(status='acknowledged')
        if current['receipt'] is not None and current['receipt']!=receipt:raise Fault('azure_ocr_response_invalid',502)
        if current['state']=='running':
            self.transition(current,('running',),state='delivering',receipt=receipt)
        current=self.owned(owner,job)
        if current['receipt']!=receipt or current['state'] not in ('delivering','delivered'):
            return self.poll(owner,job)
        # Journal the exact digest before attesting delivery. If the account
        # reply is lost, repeat that attestation rather than discard the hold.
        self.policy.delivery(owner,job,receipt,row['pages'])
        self.transition(current,('delivering',),state='delivered')
        if self.owned(owner,job)['state']=='acknowledged':return dict(status='acknowledged')
        return dict(status='succeeded',resultJson=raw,resultSha256=receipt)

    def acknowledge(self, owner, job, receipt):
        row = self.owned(owner,job)
        if not re.fullmatch('[a-f0-9]{64}',str(receipt)) or receipt != row['receipt']:
            raise Fault('azure_ocr_request_invalid',409)
        if row['state'] not in ('delivered','acknowledged'): raise Fault('azure_ocr_request_invalid',409)
        # Idempotent settlement precedes journal completion. A crash between the
        # two repeats settlement with the same job ID, never charges twice.
        self.policy.capture(owner,job,receipt)
        self.transition(row,('delivered',),state='acknowledged')
        # Result was durably saved by the workspace. Early provider deletion is
        # best effort and cannot turn a settled result into a retry of OCR.
        try: self.provider.delete(row['provider_id'])
        except Exception: pass
        return dict(status='acknowledged')
