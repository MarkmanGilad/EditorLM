"""Local operator accounting for provider expenditure, never customer credits.

Only opaque IDs, counts, fixed states and evidence hashes are retained. Invoice
amounts are explicit attestations, not estimates from a public/customer price.
This capability is intentionally absent from the public WSGI application.
"""
import re
import uuid


def canonical_id(value):
    try:
        if type(value) is not str or str(uuid.UUID(value)) != value: raise ValueError()
    except (TypeError, ValueError, AttributeError):
        raise ValueError('ocr_provider_accounting_invalid') from None
    return value


def evidence_hash(value):
    if type(value) is not str or not re.fullmatch('[a-f0-9]{64}', value):
        raise ValueError('ocr_provider_accounting_invalid')
    return value


def initialize(db):
    # Called only when the entire service journal is fresh. Never retrofit an
    # existing journal whose attempt history cannot be reconstructed reliably.
    db.execute('''CREATE TABLE provider_operations (
        attempt_id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id),
        state TEXT NOT NULL CHECK(state IN ('uncertain','accepted','rejected','succeeded','failed','not_accepted')),
        provider_id TEXT UNIQUE, submitted_pages INTEGER NOT NULL CHECK(submitted_pages BETWEEN 1 AND 16),
        evidence_sha TEXT, created REAL NOT NULL, updated REAL NOT NULL,
        CHECK(state IN ('uncertain','rejected','not_accepted') OR provider_id IS NOT NULL))''')
    db.execute('''CREATE TABLE provider_cost_receipts (
        id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL REFERENCES provider_operations(attempt_id),
        currency TEXT NOT NULL, amount_micros INTEGER NOT NULL CHECK(amount_micros>=0),
        billed_pages INTEGER NOT NULL CHECK(billed_pages BETWEEN 0 AND 16),
        evidence_sha TEXT NOT NULL UNIQUE, operator_id TEXT NOT NULL, recorded REAL NOT NULL,
        supersedes TEXT UNIQUE REFERENCES provider_cost_receipts(id))''')
    db.execute('CREATE UNIQUE INDEX provider_cost_initial ON provider_cost_receipts(attempt_id) WHERE supersedes IS NULL')
    db.execute('CREATE INDEX provider_cost_attempt ON provider_cost_receipts(attempt_id)')
    for action in ('UPDATE','DELETE'):
        db.execute('CREATE TRIGGER provider_cost_no_'+action.lower()+' BEFORE '+action+''' ON provider_cost_receipts
            BEGIN SELECT RAISE(ABORT,'ocr_provider_receipt_immutable'); END''')


def validate_schema(db):
    columns={
        'provider_operations': {'attempt_id','job_id','state','provider_id','submitted_pages','evidence_sha','created','updated'},
        'provider_cost_receipts': {'id','attempt_id','currency','amount_micros','billed_pages','evidence_sha','operator_id','recorded','supersedes'},
        'journal_scope': {'id','version','binding'},
    }
    for table,expected in columns.items():
        if {row['name'] for row in db.execute('PRAGMA table_info('+table+')')} != expected:
            raise ValueError('ocr_journal_contract_mismatch')


def record_transition(db, row, values, now):
    """Commit operational evidence in the very same transaction as job state."""
    state = values.get('state')
    # The immutable operator decision already recorded the provider finding;
    # completing its financial release must not invent another provider result.
    if state=='failed' and row['state']=='reconciling':return
    if state == 'submitting':
        db.execute('''INSERT INTO provider_operations(attempt_id,job_id,state,submitted_pages,created,updated)
            VALUES(?,?,'uncertain',?,?,?)''', (row['attempt_id'],row['id'],row['pages'],now,now))
        return
    target = {'running':'accepted', 'rejected':'rejected', 'delivering':'succeeded', 'failed':'failed'}.get(state)
    if target is None or row['attempt_id'] is None: return
    operation = db.execute('SELECT * FROM provider_operations WHERE attempt_id=? AND job_id=?',
                           (row['attempt_id'],row['id'])).fetchone()
    # A funding denial before submitting never incurred a provider attempt.
    if operation is None:
        if state == 'failed' and row['state'] == 'authorizing': return
        raise ValueError('ocr_provider_operation_missing')
    provider_id = values.get('provider_id', row['provider_id'])
    proof = values.get('receipt') or values.get('rejection_sha') or values.get('failure_sha')
    db.execute('''UPDATE provider_operations SET state=?,provider_id=?,evidence_sha=?,updated=?
                  WHERE attempt_id=?''', (target,provider_id,proof,now,row['attempt_id']))


class ProviderAccounting:
    """Protected local operator capability; no credentials or outbound IO.

    Construction requires the already scope-validated service. Recording a
    provider invoice never settles, releases, retries or admits customer work.
    A correction supplies the exact receipt it supersedes; history is immutable.
    """
    def __init__(self, service):
        self.service = service

    def record_cost(self, *, receipt_id, attempt_id, currency, amount_micros,
                    billed_pages, evidence_sha256, operator_id, supersedes=None):
        canonical_id(receipt_id); canonical_id(attempt_id); canonical_id(operator_id)
        evidence_hash(evidence_sha256)
        if supersedes is not None: canonical_id(supersedes)
        if (type(currency) is not str or not re.fullmatch('[A-Z]{3}', currency)
                or type(amount_micros) is not int or not 0 <= amount_micros <= 9223372036854775807
                or type(billed_pages) is not int or not 0 <= billed_pages <= 16):
            raise ValueError('ocr_provider_accounting_invalid')
        data = dict(id=receipt_id, attempt_id=attempt_id, currency=currency, amount_micros=amount_micros,
                    billed_pages=billed_pages,evidence_sha=evidence_sha256,operator_id=operator_id,supersedes=supersedes)
        with self.service.db() as db:
            operation=db.execute('SELECT * FROM provider_operations WHERE attempt_id=?',(attempt_id,)).fetchone()
            if operation is None or billed_pages > operation['submitted_pages']:
                raise ValueError('ocr_provider_accounting_invalid')
            existing=db.execute('SELECT * FROM provider_cost_receipts WHERE id=?',(receipt_id,)).fetchone()
            if existing:
                if any(existing[k] != v for k,v in data.items()):
                    raise ValueError('ocr_provider_receipt_conflict')
                return dict(existing)
            current=db.execute('''SELECT r.* FROM provider_cost_receipts r
                WHERE r.attempt_id=? AND NOT EXISTS(SELECT 1 FROM provider_cost_receipts n WHERE n.supersedes=r.id)''',
                (attempt_id,)).fetchone()
            if ((current is None and supersedes is not None)
                    or (current is not None and (supersedes != current['id'] or currency != current['currency']))
                    or db.execute('SELECT 1 FROM provider_cost_receipts WHERE evidence_sha=?',(evidence_sha256,)).fetchone()):
                raise ValueError('ocr_provider_receipt_conflict')
            data['recorded']=self.service.clock()
            db.execute('INSERT INTO provider_cost_receipts('+','.join(data)+') VALUES('+','.join('?' for _ in data)+')',
                       tuple(data.values()))
            return data

    def operations(self, *, after=None, limit=100):
        """Bounded keyset view; null cost means unknown, never zero expense."""
        if after is not None: canonical_id(after)
        if type(limit) is not int or not 1 <= limit <= 500: raise ValueError('ocr_provider_accounting_invalid')
        with self.service.db() as db:
            rows=db.execute('''SELECT o.*,j.owner,r.id AS cost_receipt_id,r.currency,r.amount_micros,r.billed_pages
                FROM provider_operations o JOIN jobs j ON j.id=o.job_id
                LEFT JOIN provider_cost_receipts r ON r.attempt_id=o.attempt_id
                  AND NOT EXISTS(SELECT 1 FROM provider_cost_receipts n WHERE n.supersedes=r.id)
                WHERE (? IS NULL OR o.attempt_id>?) ORDER BY o.attempt_id LIMIT ?''',(after,after,limit)).fetchall()
        return [dict(row) for row in rows]

    def totals(self):
        """Return separate currency totals and unknown counts, never convert."""
        with self.service.db() as db:
            unknown=db.execute('''SELECT count(*) FROM provider_operations o
                WHERE NOT EXISTS(SELECT 1 FROM provider_cost_receipts r WHERE r.attempt_id=o.attempt_id)''').fetchone()[0]
            costs=db.execute('''SELECT r.currency,r.amount_micros FROM provider_cost_receipts r
                WHERE NOT EXISTS(SELECT 1 FROM provider_cost_receipts n WHERE n.supersedes=r.id)''')
            totals={}
            # Python integer addition avoids SQLite SUM's signed-64 overflow.
            for row in costs: totals[row['currency']]=totals.get(row['currency'],0)+row['amount_micros']
        return dict(unknown_attempts=unknown,amount_micros_by_currency={k:str(v) for k,v in sorted(totals.items())})
