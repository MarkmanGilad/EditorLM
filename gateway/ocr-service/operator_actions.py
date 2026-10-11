"""MFA-authenticated preview/confirmation facade for the existing admin host.

This is a metadata-only capability, not a new login UI or public WSGI route.
Tokens live only in the current call; immutable preview data binds confirmation.
"""
import hashlib
import json
import uuid

from provider_accounting import canonical_id, evidence_hash
from reconciliation import Reconciliation


def initialize(db):
    db.execute('''CREATE TABLE operator_previews (
        id TEXT PRIMARY KEY, operator_id TEXT NOT NULL, proposal TEXT NOT NULL,
        digest TEXT NOT NULL, created REAL NOT NULL, expires REAL NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('preview','applying','applied')),
        confirmed REAL, result TEXT,
        CHECK((state='preview' AND confirmed IS NULL AND result IS NULL)
          OR (state='applying' AND confirmed IS NOT NULL AND result IS NULL)
          OR (state='applied' AND confirmed IS NOT NULL AND result IS NOT NULL)))''')
    db.execute('''CREATE TRIGGER operator_preview_binding BEFORE UPDATE ON operator_previews
        WHEN NEW.id!=OLD.id OR NEW.operator_id!=OLD.operator_id OR NEW.proposal!=OLD.proposal
          OR NEW.digest!=OLD.digest OR NEW.created!=OLD.created OR NEW.expires!=OLD.expires
          OR (OLD.confirmed IS NOT NULL AND NEW.confirmed IS NOT OLD.confirmed)
          OR OLD.state='applied' OR (OLD.state='applying' AND NEW.state!='applied')
        BEGIN SELECT RAISE(ABORT,'ocr_operator_preview_immutable'); END''')
    db.execute('''CREATE TRIGGER operator_preview_no_delete BEFORE DELETE ON operator_previews
        BEGIN SELECT RAISE(ABORT,'ocr_operator_preview_immutable'); END''')


def validate_schema(db):
    if {row['name'] for row in db.execute('PRAGMA table_info(operator_previews)')} != {
            'id','operator_id','proposal','digest','created','expires','state','confirmed','result'}:
        raise ValueError('ocr_journal_contract_mismatch')


class OperatorActions:
    def __init__(self, service, *, confirmation_seconds):
        if type(confirmation_seconds) is not int or not 1<=confirmation_seconds<=900:
            raise ValueError('ocr_operator_configuration_invalid')
        self.service,self.confirmation_seconds=service,confirmation_seconds

    def actor(self, access_token):
        # A successful earlier check or an action receipt is never an identity
        # grant. Every read/preview/apply rechecks the current administrator MFA.
        return canonical_id(self.service.policy.authenticate_operator(access_token))

    def lookup(self, access_token, *, job_id):
        self.actor(access_token);canonical_id(job_id)
        with self.service.db() as db:
            row=db.execute('SELECT id,owner,state,attempt_id,sha,pages,provider_id FROM jobs WHERE id=?',(job_id,)).fetchone()
        if row is None:raise ValueError('ocr_operator_job_missing')
        return dict(row)

    def receipt(self, access_token, *, preview_id):
        actor=self.actor(access_token);canonical_id(preview_id)
        with self.service.db() as db:
            row=db.execute('SELECT * FROM operator_previews WHERE id=? AND operator_id=?',(preview_id,actor)).fetchone()
        if row is None:raise ValueError('ocr_operator_confirmation_invalid')
        return dict(id=row['id'],digest=row['digest'],expires=row['expires'],proposal=json.loads(row['proposal']),
                    state=row['state'],result=json.loads(row['result']) if row['result'] is not None else None)

    def preview(self, access_token, *, job_id, decision, provider_id, evidence_sha256, evidence_verified):
        actor=self.actor(access_token)
        canonical_id(job_id);evidence_hash(evidence_sha256)
        if provider_id is not None:canonical_id(provider_id)
        if (evidence_verified is not True or decision not in ('operation_found','not_accepted','provider_failed')
                or (decision=='not_accepted')!=(provider_id is None)):
            raise ValueError('ocr_operator_proposal_invalid')
        now=self.service.clock();preview_id=str(uuid.uuid4())
        with self.service.db() as db:
            row=db.execute('SELECT * FROM jobs WHERE id=?',(job_id,)).fetchone()
            if (row is None or row['attempt_id'] is None or row['receipt'] is not None
                    or row['provider_id'] is not None or row['state'] not in ('submission_unknown','authorizing')
                    or (row['state']=='authorizing' and decision!='not_accepted')):
                raise ValueError('ocr_operator_proposal_conflict')
            if db.execute("SELECT count(*) FROM operator_previews WHERE operator_id=? AND state='preview' AND expires>?",
                          (actor,now)).fetchone()[0]>=50:
                raise ValueError('ocr_operator_preview_limit')
            proposal=dict(receipt_id=preview_id,owner=row['owner'],job_id=job_id,attempt_id=row['attempt_id'],
                          payload_sha256=row['sha'],pages=row['pages'],operator_id=actor,
                          evidence_sha256=evidence_sha256,decision=decision,provider_id=provider_id)
            raw=json.dumps(proposal,sort_keys=True,separators=(',',':'))
            scope=db.execute('SELECT binding FROM journal_scope WHERE id=1').fetchone()[0]
            digest=hashlib.sha256((scope+'\n'+raw).encode()).hexdigest()
            expires=now+self.confirmation_seconds
            db.execute('''INSERT INTO operator_previews(id,operator_id,proposal,digest,created,expires,state)
                VALUES(?,?,?,?,?,?,'preview')''',(preview_id,actor,raw,digest,now,expires))
        return dict(id=preview_id,digest=digest,expires=expires,proposal=proposal)

    def apply(self, access_token, *, preview_id, confirmed_digest):
        actor=self.actor(access_token)
        canonical_id(preview_id);evidence_hash(confirmed_digest)
        with self.service.db() as db:
            entry=db.execute('SELECT * FROM operator_previews WHERE id=? AND operator_id=?',(preview_id,actor)).fetchone()
            if entry is None or entry['digest']!=confirmed_digest:raise ValueError('ocr_operator_confirmation_invalid')
            if entry['state']=='applied':return json.loads(entry['result'])
            if entry['state']=='preview':
                if self.service.clock()>=entry['expires']:raise ValueError('ocr_operator_confirmation_expired')
                db.execute("UPDATE operator_previews SET state='applying',confirmed=? WHERE id=?",(self.service.clock(),preview_id))
            proposal=json.loads(entry['proposal'])
        # Confirmation was durably accepted before side effects. A lost reply
        # may recover this same decision after preview expiry; it cannot change
        # the already approved proposal or skip the fresh MFA check above.
        recovery=Reconciliation(self.service)
        record=recovery.decide(**proposal)
        outcome='operation_found'
        if proposal['decision']!='operation_found':
            outcome=recovery.resume(proposal['owner'],proposal['job_id'])['status']
        result=dict(receipt_id=record['id'],job_id=proposal['job_id'],status=outcome)
        with self.service.db() as db:
            current=db.execute('SELECT state,result FROM operator_previews WHERE id=?',(preview_id,)).fetchone()
            if current['state']=='applied':
                if json.loads(current['result'])!=result:raise ValueError('ocr_operator_result_conflict')
            else:
                db.execute("UPDATE operator_previews SET state='applied',result=? WHERE id=? AND state='applying'",
                           (json.dumps(result,sort_keys=True,separators=(',',':')),preview_id))
        return result
