"""Dedicated transcription data plane for OpenAI and Azure AI Speech.

Both providers answer synchronously and offer no result ID, so a delivered result is
kept ENCRYPTED in this journal until the workspace acknowledges durable storage, and
never longer than RESULT_RETENTION_SECONDS. That is the single, owner-gated exception
to "no content in the gateway". Audio is never stored. Policy is injected and must be
authoritative and idempotent; there is no permissive default.
"""
import hashlib
import json
import re
import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager

PROVIDERS = ('openai', 'azure')
MEDIA = ('audio/ogg', 'audio/mpeg', 'audio/wav', 'audio/flac')
LANGUAGES = (None, 'he', 'en', 'ar', 'ru', 'fr', 'es', 'de')
# OpenAI accepts up to 25 MB per request; Azure fast transcription far more. EditorLM
# pieces stay much smaller: about 20 seconds for OpenAI, at most one hour for Azure.
MAX_INPUT = {'openai': 25 * 1024 * 1024, 'azure': 48 * 1024 * 1024}
MAX_DURATION_MS = {'openai': 30 * 60_000, 'azure': 60 * 60_000}
MAX_RESULT = 8 * 1024 * 1024
RESULT_RETENTION_SECONDS = 72 * 3600
# Expired results are deleted on this schedule even when no request arrives.
PURGE_INTERVAL_SECONDS = 15 * 60
ACTIVE = ('reserving', 'submitting')
STALE_RESERVATION_SECONDS = 2 * 60
STALE_SUBMISSION_SECONDS = 20 * 60


class Fault(Exception):
    def __init__(self, code, status=400, retry_after=0):
        super().__init__(code)
        self.code, self.status = code, status
        self.retry_after = retry_after


def identifier(value):
    try:
        if str(uuid.UUID(value)) != value: raise ValueError()
    except (ValueError, TypeError, AttributeError): raise Fault('transcription_request_invalid') from None
    return value


def validated_result(value):
    """The shared result shape: {"phrases": [{"text", "startMs"?, "endMs"?, "speaker"?}]}."""
    if not isinstance(value, dict) or set(value) != {'phrases'} or not isinstance(value['phrases'], list) or len(value['phrases']) > 100000:
        raise Fault('transcription_response_invalid', 502)
    phrases = []
    for phrase in value['phrases']:
        if not isinstance(phrase, dict) or not set(phrase) <= {'text', 'startMs', 'endMs', 'speaker'} or not isinstance(phrase.get('text'), str):
            raise Fault('transcription_response_invalid', 502)
        clean = dict(text=phrase['text'])
        if 'startMs' in phrase or 'endMs' in phrase:
            start, end = phrase.get('startMs'), phrase.get('endMs')
            if type(start) is not int or type(end) is not int or not 0 <= start < end:
                raise Fault('transcription_response_invalid', 502)
            clean.update(startMs=start, endMs=end)
        if 'speaker' in phrase:
            if not isinstance(phrase['speaker'], str) or len(phrase['speaker']) > 64: raise Fault('transcription_response_invalid', 502)
            clean['speaker'] = phrase['speaker']
        phrases.append(clean)
    return dict(phrases=phrases)


class Service:
    def __init__(self, database, providers, policy, cipher, *, clock=time.time, concurrency=8):
        if policy is None or cipher is None: raise ValueError('policy and cipher are required')
        if not set(providers) <= set(PROVIDERS): raise ValueError('unknown provider adapter')
        if type(concurrency) is not int or not 1 <= concurrency <= 64: raise ValueError('invalid concurrency')
        self.database, self.providers, self.policy, self.cipher, self.clock = str(database), dict(providers), policy, cipher, clock
        self.concurrency = concurrency
        with self.db() as db:
            db.execute('''CREATE TABLE IF NOT EXISTS jobs (
                id TEXT PRIMARY KEY, owner TEXT NOT NULL, recording TEXT NOT NULL, provider TEXT NOT NULL,
                sha TEXT NOT NULL, duration_ms INTEGER NOT NULL, media TEXT NOT NULL, language TEXT,
                state TEXT NOT NULL, receipt TEXT, result BLOB, expires REAL, provider_calls INTEGER NOT NULL DEFAULT 0,
                created REAL NOT NULL, updated REAL NOT NULL, failure TEXT)''')

    @contextmanager
    def db(self):
        db = sqlite3.connect(self.database, timeout=10)
        db.row_factory = sqlite3.Row
        try:
            db.execute('PRAGMA secure_delete=ON')
            db.execute('BEGIN IMMEDIATE')
            yield db
            db.commit()
        except Exception:
            db.rollback()
            raise
        finally: db.close()

    def purge(self):
        """Deletes retained results past their deadline. The job and its hold remain for a resubmission."""
        with self.db() as db:
            db.execute("UPDATE jobs SET result=NULL,receipt=NULL,state='expired',updated=? WHERE state='delivered' AND expires<=?",
                       (self.clock(), self.clock()))

    def schedule_purge(self, interval=PURGE_INTERVAL_SECONDS):
        """Runs purge() now and then every interval on a daemon thread; returns a function that stops it."""
        stopped = threading.Event()
        def loop():
            while True:
                try: self.purge()
                except Exception: pass  # the next run retries; nothing private is logged
                if stopped.wait(interval): return
        thread = threading.Thread(target=loop, name='transcription-purge', daemon=True)
        thread.start()
        def stop():
            stopped.set(); thread.join(5)
        return stop

    def owned(self, owner, job):
        identifier(job)
        with self.db() as db:
            row = db.execute('SELECT * FROM jobs WHERE id=? AND owner=?', (job, owner)).fetchone()
        if not row: raise Fault('transcription_request_not_found', 404)
        return dict(row)

    def update(self, job, **values):
        if not set(values) <= {'state', 'receipt', 'result', 'expires', 'failure'}: raise ValueError('invalid field')
        values['updated'] = self.clock()
        with self.db() as db:
            db.execute('UPDATE jobs SET '+','.join(k+'=?' for k in values)+' WHERE id=?', (*values.values(), job))

    def submit(self, owner, job, recording, provider, data, sha, duration_ms, media, language=None):
        identifier(owner); identifier(job); identifier(recording)
        if (provider not in PROVIDERS or provider not in self.providers or not isinstance(data, bytes)
                or not 0 < len(data) <= MAX_INPUT[provider] or type(duration_ms) is not int
                or not 1 <= duration_ms <= MAX_DURATION_MS[provider] or media not in MEDIA or language not in LANGUAGES
                or hashlib.sha256(data).hexdigest() != sha):
            raise Fault('transcription_request_invalid')
        self.purge()
        fields = dict(owner=owner, recording=recording, provider=provider, sha=sha, duration_ms=duration_ms, media=media, language=language)
        with self.db() as db:
            old = db.execute('SELECT * FROM jobs WHERE id=?', (job,)).fetchone()
            if old and any(old[k] != v for k, v in fields.items()): raise Fault('transcription_request_invalid', 409)
            denied = bool(old and old['state'] == 'failed' and old['failure'] == 'transcription_allowance_required')
            # Lost provider answers and results that expired before acknowledgement are sent
            # again under the SAME reservation: EditorLM bears that provider cost, never the user.
            stale = bool(old and old['state'] == 'submitting' and self.clock() - old['updated'] > STALE_SUBMISSION_SECONDS)
            repeat = bool(old and (old['state'] in ('submission_unknown', 'expired') or stale))
            reclaim = bool(old and old['state'] == 'reserving' and self.clock() - old['updated'] > STALE_RESERVATION_SECONDS)
            if old and old['state'] == 'reserving' and not reclaim:
                return dict(status='running')
            if old and not (denied or repeat or reclaim):
                state = old['state']
            else:
                active = db.execute('SELECT COUNT(*) FROM jobs WHERE state IN (?,?) AND id<>?', (*ACTIVE, job)).fetchone()[0]
                per_owner = db.execute('SELECT COUNT(*) FROM jobs WHERE owner=? AND state IN (?,?) AND id<>?', (owner, *ACTIVE, job)).fetchone()[0]
                if active >= self.concurrency or per_owner >= 3: raise Fault('transcription_unavailable', 429, 2)
                now = self.clock()
                if old:
                    state = 'submitting' if repeat else 'reserving'
                    db.execute('UPDATE jobs SET state=?,failure=NULL,updated=? WHERE id=?', (state, now, job))
                else:
                    state = 'reserving'
                    db.execute('INSERT INTO jobs(id,owner,recording,provider,sha,duration_ms,media,language,state,created,updated) '
                               'VALUES(?,?,?,?,?,?,?,?,?,?,?)', (job, owner, recording, provider, sha, duration_ms, media, language, state, now, now))
        if state in ('delivered', 'acknowledged', 'failed'): return self.poll(owner, job)
        if state == 'submitting' and not repeat:
            # Another request is calling the provider for this job right now.
            return dict(status='running')
        if state == 'reserving':
            try:
                self.policy.reserve(owner, job, recording, provider, duration_ms, sha, language)
                self.policy.before_submit(owner, job)
            except Fault as error:
                if 400 <= error.status < 500 and error.status != 429:
                    self.update(job, state='failed', failure=error.code)
                    self.policy.release(owner, job, 'not_submitted', None)
                raise
            with self.db() as db:
                claimed = db.execute("UPDATE jobs SET state='submitting',updated=? WHERE id=? AND state='reserving'", (self.clock(), job)).rowcount
            if not claimed: return self.poll(owner, job)
        with self.db() as db:
            db.execute('UPDATE jobs SET provider_calls=provider_calls+1 WHERE id=?', (job,))
        try:
            result = validated_result(self.providers[provider].transcribe(data, media, language))
        except Fault as error:
            if error.status == 429:
                self.update(job, state='submission_unknown')
                raise
            if error.status == 400:
                # The provider definitively rejected the audio; nothing was transcribed.
                self.update(job, state='failed', failure=error.code)
                self.policy.release(owner, job, 'provider_failed', error.code)
                raise
            self.update(job, state='submission_unknown', failure='transcription_submission_unknown')
            raise Fault('transcription_submission_unknown', 503, 5) from None
        except Exception:
            self.update(job, state='submission_unknown', failure='transcription_submission_unknown')
            raise Fault('transcription_submission_unknown', 503, 5) from None
        raw = json.dumps(result, ensure_ascii=False, separators=(',', ':')).encode()
        if len(raw) > MAX_RESULT: raise Fault('transcription_response_invalid', 502)
        receipt = hashlib.sha256(raw).hexdigest()
        self.update(job, state='delivered', receipt=receipt, result=self.cipher.encrypt(raw, job.encode()),
                    expires=self.clock() + RESULT_RETENTION_SECONDS - PURGE_INTERVAL_SECONDS, failure=None)
        return dict(status='succeeded', result=result, resultSha256=receipt)

    def poll(self, owner, job):
        self.purge()
        row = self.owned(owner, job)
        state = row['state']
        if state == 'acknowledged': return dict(status='acknowledged')
        if ((state == 'submitting' and self.clock() - row['updated'] > STALE_SUBMISSION_SECONDS)
                or (state == 'reserving' and self.clock() - row['updated'] > STALE_RESERVATION_SECONDS)):
            # The process calling the provider ended; the client resubmits under the same job.
            raise Fault('transcription_submission_unknown', 503, 5)
        if state in ('reserving', 'submitting'): return dict(status='running')
        if state == 'expired': raise Fault('transcription_result_expired', 410)
        if state == 'submission_unknown': raise Fault('transcription_submission_unknown', 503, 5)
        if state == 'failed':
            outcome = 'provider_failed' if row['provider_calls'] else 'not_submitted'
            self.policy.release(owner, job, outcome, row['failure'] if row['provider_calls'] else None)
            raise Fault(row['failure'] or 'transcription_provider_failed', 422)
        raw = self.cipher.decrypt(row['result'], job.encode())
        if hashlib.sha256(raw).hexdigest() != row['receipt']: raise Fault('transcription_unavailable', 503)
        return dict(status='succeeded', result=json.loads(raw), resultSha256=row['receipt'])

    def acknowledge(self, owner, job, receipt):
        row = self.owned(owner, job)
        if not re.fullmatch('[a-f0-9]{64}', str(receipt)): raise Fault('transcription_request_invalid', 409)
        if row['state'] == 'acknowledged':
            if receipt != row['receipt']: raise Fault('transcription_request_invalid', 409)
            # Settlement is idempotent; repeating it never charges twice.
            self.policy.capture(owner, job, row['recording'], row['provider'], row['duration_ms'], receipt)
            return dict(status='acknowledged')
        if row['state'] != 'delivered' or receipt != row['receipt']: raise Fault('transcription_request_invalid', 409)
        self.policy.capture(owner, job, row['recording'], row['provider'], row['duration_ms'], receipt)
        # The workspace saved the result durably: delete the retained copy at once.
        with self.db() as db:
            db.execute("UPDATE jobs SET state='acknowledged',result=NULL,expires=NULL,updated=? WHERE id=?", (self.clock(), job))
        return dict(status='acknowledged')
