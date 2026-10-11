"""Evidence-bound local operator decisions; never a public OCR endpoint.

Operator authentication and verified provider evidence belong to the protected
caller. A timeout, missing expense or expired URL alone is not such evidence.
No method here reads source bytes or submits a new recognition operation.
"""
import hashlib
import json

import journal_lock
from provider_accounting import canonical_id, evidence_hash


def initialize(db):
    db.execute('''CREATE TABLE reconciliation_receipts (
        id TEXT PRIMARY KEY, job_id TEXT NOT NULL UNIQUE REFERENCES jobs(id),
        attempt_id TEXT NOT NULL UNIQUE, request TEXT NOT NULL,
        evidence_sha TEXT NOT NULL UNIQUE, proof_sha TEXT NOT NULL, created REAL NOT NULL)''')
    for action in ('UPDATE','DELETE'):
        db.execute('CREATE TRIGGER reconciliation_no_'+action.lower()+' BEFORE '+action+''' ON reconciliation_receipts
            BEGIN SELECT RAISE(ABORT,'ocr_reconciliation_immutable'); END''')


def validate_schema(db):
    if {row['name'] for row in db.execute('PRAGMA table_info(reconciliation_receipts)')} != {
            'id','job_id','attempt_id','request','evidence_sha','proof_sha','created'}:
        raise ValueError('ocr_journal_contract_mismatch')


class Reconciliation:
    def __init__(self, service):
        self.service=service

    def decide(self, *, receipt_id, owner, job_id, attempt_id, payload_sha256, pages,
               operator_id, evidence_sha256, decision, provider_id=None):
        """Record a verified finding against the exact outstanding attempt.

        operation_found binds an independently verified existing operation;
        not_accepted attests that no operation was accepted for this attempt;
        provider_failed attests a definitive failure of the bound operation.
        Decisions are immutable; errors require investigation, not overwrite.
        """
        from service import Fault
        for value in (receipt_id,owner,job_id,attempt_id,operator_id):canonical_id(value)
        evidence_hash(payload_sha256);evidence_hash(evidence_sha256)
        if provider_id is not None:canonical_id(provider_id)
        if (type(pages) is not int or not 1<=pages<=16
                or decision not in ('operation_found','not_accepted','provider_failed')
                or (decision=='not_accepted') != (provider_id is None)):
            raise ValueError('ocr_reconciliation_invalid')
        data=dict(receipt_id=receipt_id,owner=owner,job_id=job_id,attempt_id=attempt_id,
                  payload_sha256=payload_sha256,pages=pages,operator_id=operator_id,
                  evidence_sha256=evidence_sha256,decision=decision,provider_id=provider_id)
        raw=json.dumps(data,sort_keys=True,separators=(',',':'))
        try:
            with journal_lock.job(self.service.database,job_id),self.service.db() as db:
                existing=db.execute('SELECT * FROM reconciliation_receipts WHERE id=?',(receipt_id,)).fetchone()
                if existing:
                    if existing['request']!=raw:raise ValueError('ocr_reconciliation_conflict')
                    return dict(existing)
                row=db.execute('SELECT * FROM jobs WHERE id=? AND owner=?',(job_id,owner)).fetchone()
                if (row is None or row['state'] not in ('submission_unknown','authorizing') or row['receipt'] is not None
                        or row['attempt_id']!=attempt_id or row['sha']!=payload_sha256 or row['pages']!=pages
                        or row['provider_id'] is not None):
                    raise ValueError('ocr_reconciliation_conflict')
                operation=db.execute('SELECT * FROM provider_operations WHERE attempt_id=? AND job_id=?',
                                     (attempt_id,job_id)).fetchone()
                if ((row['state']=='authorizing' and (operation is not None or decision!='not_accepted'))
                        or (operation is None and decision!='not_accepted')
                        or (operation is not None and operation['state']!='uncertain')):
                    raise ValueError('ocr_reconciliation_conflict')
                if (db.execute('SELECT 1 FROM reconciliation_receipts WHERE job_id=? OR attempt_id=? OR evidence_sha=?',
                               (job_id,attempt_id,evidence_sha256)).fetchone()
                        or (provider_id is not None and db.execute('SELECT 1 FROM provider_operations WHERE provider_id=?',
                                                                  (provider_id,)).fetchone())):
                    raise ValueError('ocr_reconciliation_conflict')
                scope=db.execute('SELECT binding FROM journal_scope WHERE id=1').fetchone()[0]
                proof=hashlib.sha256((scope+'\n'+raw).encode()).hexdigest()
                record=dict(id=receipt_id,job_id=job_id,attempt_id=attempt_id,request=raw,
                            evidence_sha=evidence_sha256,proof_sha=proof,created=self.service.clock())
                db.execute('INSERT INTO reconciliation_receipts('+','.join(record)+') VALUES('+','.join('?' for _ in record)+')',
                           tuple(record.values()))
                if decision=='operation_found':
                    changed=self.service.transition_in(db,dict(row),('submission_unknown',),
                                                       state='running',provider_id=provider_id,failure=None)
                else:
                    changed=self.service.transition_in(db,dict(row),('submission_unknown','authorizing'),state='reconciling',
                                                       provider_id=provider_id,failure='azure_ocr_provider_failed')
                    if operation is not None:
                        db.execute('''UPDATE provider_operations SET state=?,provider_id=?,evidence_sha=?,updated=?
                            WHERE attempt_id=?''',('not_accepted' if decision=='not_accepted' else 'failed',
                                provider_id,proof,self.service.clock(),attempt_id))
                if not changed:raise ValueError('ocr_reconciliation_conflict')
                return record
        except journal_lock.Busy:raise Fault('azure_ocr_unavailable',503,1) from None

    def resume(self, owner, job_id):
        """Retry only the recorded metadata resolution, including lost replies."""
        from service import Fault
        canonical_id(owner);canonical_id(job_id)
        try:
            with journal_lock.job(self.service.database,job_id):
                row=self.service.owned(owner,job_id)
                with self.service.db() as db:
                    record=db.execute('SELECT * FROM reconciliation_receipts WHERE job_id=?',(job_id,)).fetchone()
                    operation=db.execute('SELECT 1 FROM provider_operations WHERE attempt_id=?',(row['attempt_id'],)).fetchone()
                if record is None:raise ValueError('ocr_reconciliation_missing')
                if record['attempt_id']!=row['attempt_id']:raise ValueError('ocr_reconciliation_conflict')
                if row['state']=='failed':
                    if row['failure_outcome'] is None:raise ValueError('ocr_reconciliation_conflict')
                    self.service.policy.release(owner,job_id,row['failure_outcome'],row['failure_sha'])
                    return dict(status='failed',receipt_id=record['id'])
                if row['state']!='reconciling':raise ValueError('ocr_reconciliation_conflict')
                funding=self.service.policy.receipt(owner,job_id)
                state=funding['state']
                if state=='reserved' and operation is None and row['failure_outcome'] in (None,'not_submitted'):
                    outcome,proof='not_submitted',None
                elif state in ('dispatched','uncertain'):
                    outcome,proof='reconciled_failure',record['proof_sha']
                elif state=='released' and row['failure_outcome'] is not None:
                    outcome,proof=row['failure_outcome'],row['failure_sha']
                else:raise Fault('azure_ocr_submission_unknown',409)
                if not self.service.transition(row,('reconciling',),failure_outcome=outcome,failure_sha=proof):
                    raise ValueError('ocr_reconciliation_conflict')
                if state=='dispatched':
                    self.service.policy.dispatch(owner,job_id,row['attempt_id'],uncertain=True)
                # The financial wrapper verifies owner/service and refuses
                # release after delivery attestation. Its exact replay is safe.
                self.service.policy.release(owner,job_id,outcome,proof)
                if not self.service.transition(row,('reconciling',),state='failed'):
                    raise ValueError('ocr_reconciliation_conflict')
                return dict(status='failed',receipt_id=record['id'])
        except journal_lock.Busy:raise Fault('azure_ocr_unavailable',503,1) from None
