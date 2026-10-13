"""Dedicated OCR data plane. SQLite contains metadata only, never documents.

Policy is injected: authorize/reserve/settle must be authoritative and idempotent.
No public or operator-funded default is allowed when that binding is absent.
"""
import hashlib
import json
import re
import sqlite3
import time
import uuid
from contextlib import contextmanager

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
        # This is a new service's job journal, not a migration of user records.
        with self.db() as db:
            db.execute('''CREATE TABLE IF NOT EXISTS jobs (
                id TEXT PRIMARY KEY, owner TEXT NOT NULL, sha TEXT NOT NULL, pages INTEGER NOT NULL,
                media TEXT NOT NULL, locale TEXT, state TEXT NOT NULL, provider_id TEXT, receipt TEXT,
                created REAL NOT NULL, updated REAL NOT NULL, failure TEXT)''')

    @contextmanager
    def db(self):
        db = sqlite3.connect(self.database, timeout=10)
        db.row_factory = sqlite3.Row
        try:
            db.execute('BEGIN IMMEDIATE')
            yield db
            db.commit()
        except Exception:
            db.rollback()
            raise
        finally: db.close()

    def owned(self, owner, job):
        identifier(job)
        with self.db() as db:
            row = db.execute('SELECT * FROM jobs WHERE id=? AND owner=?', (job, owner)).fetchone()
        if not row: raise Fault('azure_ocr_request_not_found', 404)
        return dict(row)

    def update(self, job, **values):
        if not set(values) <= {'state','provider_id','receipt','failure'}: raise ValueError('invalid field')
        values['updated'] = self.clock()
        with self.db() as db:
            db.execute('UPDATE jobs SET '+','.join(k+'=?' for k in values)+' WHERE id=?', (*values.values(),job))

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
            # A quota denial happened before the provider POST. Recheck the
            # current allowance under the same job identity after an operator
            # grant; never revive a provider failure or an uncertain submission.
            retry_denied = bool(old and old['state'] == 'failed'
                                and old['failure'] == 'azure_ocr_allowance_required'
                                and old['provider_id'] is None and old['receipt'] is None)
            if old and not retry_denied:
                is_new = False
            else:
                active = db.execute("SELECT COUNT(*) FROM jobs WHERE state IN ('reserving','submitting','running','submission_unknown')").fetchone()[0]
                per_owner = db.execute("SELECT COUNT(*) FROM jobs WHERE owner=? AND state IN ('reserving','submitting','running','submission_unknown')",(owner,)).fetchone()[0]
                if active >= self.concurrency or per_owner >= 2: raise Fault('azure_ocr_unavailable',429)
                now = self.clock()
                if retry_denied:
                    db.execute("UPDATE jobs SET state='reserving',failure=NULL,updated=? WHERE id=?", (now,job))
                else:
                    db.execute('INSERT INTO jobs(id,owner,sha,pages,media,locale,state,created,updated) VALUES(?,?,?,?,?,?,?,?,?)',
                               (job,owner,sha,pages,media,locale,'reserving',now,now))
                is_new = True
        if not is_new:
            old = self.owned(owner,job)
            if old['state'] == 'reserving':
                # Reserve is an idempotent metadata operation, safe to retry.
                pass
            else: return self.poll(owner,job)
        # Receipt/consent/price is pinned by the policy to this job. Retry never
        # creates a new reservation; policy enforces ownership and current access.
        try:
            self.policy.reserve(owner,job,pages)
        except Fault as error:
            if 400 <= error.status < 500 and error.status != 429:
                self.update(job,state='failed',failure=error.code)
                self.policy.release(owner,job)
            raise
        with self.db() as db:
            claimed = db.execute("UPDATE jobs SET state='submitting',updated=? WHERE id=? AND state='reserving'", (self.clock(),job)).rowcount
        if not claimed: return self.poll(owner,job)
        if hasattr(self.policy, 'before_submit'):
            try:
                self.policy.before_submit(owner,job)
            except Fault as error:
                # No provider call has happened. A lost billing reply can be
                # retried under the same idempotent reservation/dispatch ID.
                if 400 <= error.status < 500 and error.status != 429:
                    self.update(job,state='failed',failure=error.code)
                    self.policy.release(owner,job)
                else:
                    self.update(job,state='reserving')
                raise
        try:
            result_id = self.provider.submit(data,media,locale)
            identifier(result_id)
        except Fault as error:
            # A definitive rate limit is safe to retry; a connection failure or
            # 5xx does not prove Azure declined the POST. Never blind-resubmit.
            if error.status == 429:
                self.update(job,state='reserving')
                raise
            self.update(job,state='submission_unknown',failure='azure_ocr_submission_unknown')
            raise Fault('azure_ocr_submission_unknown',409) from None
        except Exception:
            self.update(job,state='submission_unknown',failure='azure_ocr_submission_unknown')
            raise Fault('azure_ocr_submission_unknown',409) from None
        self.update(job,state='running',provider_id=result_id)
        return dict(status='running')

    def poll(self, owner, job):
        row = self.owned(owner,job)
        state = row['state']
        if state == 'acknowledged': return dict(status='acknowledged')
        if state in ('submitting','submission_unknown'):
            # A concurrent POST may still be in flight. After its bounded window,
            # a crash requires reconciliation rather than another provider call.
            if state == 'submitting' and self.clock()-row['updated'] < 120: return dict(status='running')
            raise Fault('azure_ocr_submission_unknown',409)
        if state == 'reserving': return dict(status='running')
        if state == 'failed':
            self.policy.release(owner,job)
            raise Fault(row['failure'] or 'azure_ocr_provider_failed',422)
        try: result = self.provider.poll(row['provider_id'])
        except Fault as error:
            if error.status == 404:
                self.update(job,state='failed',failure='azure_ocr_result_expired')
                self.policy.release(owner,job)
                raise Fault('azure_ocr_result_expired',410) from None
            raise
        if result.get('status') in ('running','notStarted'): return dict(status='running')
        analysis = result.get('analyzeResult',{})
        if (result.get('status') != 'succeeded' or analysis.get('modelId') != 'prebuilt-read'
                or analysis.get('apiVersion') != '2024-11-30' or not isinstance(analysis.get('pages'),list)
                or len(analysis['pages']) != row['pages']
                or [p.get('pageNumber') for p in analysis['pages']] != list(range(1,row['pages']+1))):
            self.update(job,state='failed',failure='azure_ocr_provider_failed')
            self.policy.release(owner,job)
            raise Fault('azure_ocr_provider_failed',422)
        raw = json.dumps(result,ensure_ascii=False,separators=(',',':'))
        if len(raw.encode()) > MAX_RESULT: raise Fault('azure_ocr_response_invalid',502)
        receipt = hashlib.sha256(raw.encode()).hexdigest()
        with self.db() as db:
            # A slow poll must never resurrect a concurrently acknowledged job.
            db.execute("UPDATE jobs SET state='delivered',receipt=?,updated=? WHERE id=? AND state IN ('running','delivered')",
                       (receipt,self.clock(),job))
        return dict(status='succeeded',resultJson=raw,resultSha256=receipt)

    def acknowledge(self, owner, job, receipt):
        row = self.owned(owner,job)
        if not re.fullmatch('[a-f0-9]{64}',str(receipt)) or receipt != row['receipt']:
            raise Fault('azure_ocr_request_invalid',409)
        if row['state'] not in ('delivered','acknowledged'): raise Fault('azure_ocr_request_invalid',409)
        # Idempotent settlement precedes journal completion. A crash between the
        # two repeats settlement with the same job ID, never charges twice.
        self.policy.capture(owner,job,row['pages'])
        self.update(job,state='acknowledged')
        # Result was durably saved by the workspace. Early provider deletion is
        # best effort and cannot turn a settled result into a retry of OCR.
        try: self.provider.delete(row['provider_id'])
        except Exception: pass
        return dict(status='acknowledged')
