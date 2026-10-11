"""Authenticated local operator confirmation tests, with synthetic MFA only."""
import hashlib
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from azure_ocr_test import Provider, uid
from ocr_reconciliation_test import Funding
from operator_actions import OperatorActions
from service import Service, Fault


class OperatorActionTests(unittest.TestCase):
    def setUp(self):
        self.directory=tempfile.TemporaryDirectory();self.addCleanup(self.directory.cleanup)
        self.path=Path(self.directory.name)/'journal.sqlite'
        self.provider,self.policy=Provider(),Funding();self.now=[1000];self.actor=uid();self.job=uid()
        self.policy.authenticate_operator=Mock(return_value=self.actor)
        self.service=Service(self.path,self.provider,self.policy,clock=lambda:self.now[0])
        self.actions=OperatorActions(self.service,confirmation_seconds=60)
        self.provider.error=TimeoutError()
        with self.assertRaises(Fault):
            self.service.submit(self.policy.owner,self.job,b'x',hashlib.sha256(b'x').hexdigest(),1,'application/pdf')
        self.provider.error=None

    def preview(self, **changes):
        return self.actions.preview('private-operator-token',**(dict(job_id=self.job,decision='not_accepted',provider_id=None,
                                        evidence_sha256=hashlib.sha256(uid().encode()).hexdigest(),evidence_verified=True) | changes))

    def apply(self, preview, **changes):
        return self.actions.apply('private-operator-token',**(dict(preview_id=preview['id'],confirmed_digest=preview['digest']) | changes))

    def test_mfa_is_checked_at_preview_apply_and_replay_and_tokens_are_not_stored(self):
        preview=self.preview()
        self.assertFalse(self.policy.released)
        self.assertEqual(preview['proposal']['operator_id'],self.actor)
        self.assertEqual(preview['proposal']['owner'],self.policy.owner)
        result=self.apply(preview)
        self.assertEqual(result,dict(receipt_id=preview['id'],job_id=self.job,status='failed'))
        self.assertEqual(self.apply(preview),result)
        self.assertEqual(self.policy.authenticate_operator.call_count,3)
        self.assertEqual(self.provider.calls,1)
        self.assertNotIn(b'private-operator-token',self.path.read_bytes())
        self.policy.authenticate_operator.side_effect=Fault('azure_ocr_operator_required',403)
        with self.assertRaises(Fault):self.apply(preview)

    def test_changed_digest_other_operator_and_unverified_evidence_cannot_confirm(self):
        with self.assertRaisesRegex(ValueError,'proposal_invalid'):self.preview(evidence_verified=False)
        preview=self.preview()
        with self.assertRaisesRegex(ValueError,'confirmation_invalid'):self.apply(preview,confirmed_digest='0'*64)
        self.policy.authenticate_operator.return_value=uid()
        with self.assertRaisesRegex(ValueError,'confirmation_invalid'):self.apply(preview)
        self.assertFalse(self.policy.released)

    def test_expired_unconfirmed_preview_cannot_start_an_action(self):
        preview=self.preview();self.now[0]=preview['expires']
        with self.assertRaisesRegex(ValueError,'confirmation_expired'):self.apply(preview)
        self.assertFalse(self.policy.released)
        with self.service.db() as db:self.assertEqual(db.execute('SELECT count(*) FROM reconciliation_receipts').fetchone()[0],0)

    def test_confirmed_lost_release_reply_resumes_after_expiry_with_fresh_mfa(self):
        preview=self.preview();original=self.policy.release
        def lost(*args):original(*args);raise Fault('azure_ocr_unavailable',503)
        with patch.object(self.policy,'release',lost):
            with self.assertRaises(Fault):self.apply(preview)
        self.now[0]+=1000
        self.service=Service(self.path,self.provider,self.policy,clock=lambda:self.now[0])
        self.actions=OperatorActions(self.service,confirmation_seconds=60)
        self.policy.authenticate_operator.side_effect=Fault('azure_ocr_operator_required',403)
        with self.assertRaises(Fault):self.apply(preview)
        self.policy.authenticate_operator.side_effect=None
        self.assertEqual(self.apply(preview)['status'],'failed')
        self.assertEqual(len(self.policy.release_receipts),1)
        self.assertEqual(self.provider.calls,1)

    def test_preview_binding_is_immutable_and_stale_job_cannot_be_cancelled(self):
        preview=self.preview()
        with self.assertRaisesRegex(sqlite3.IntegrityError,'preview_immutable'):
            with self.service.db() as db:db.execute("UPDATE operator_previews SET proposal='{}'")
        with self.assertRaisesRegex(sqlite3.IntegrityError,'preview_immutable'):
            with self.service.db() as db:db.execute('DELETE FROM operator_previews')
        row=self.service.owned(self.policy.owner,self.job)
        self.service.transition(row,('submission_unknown',),state='running',provider_id=uid(),failure=None)
        with self.assertRaisesRegex(ValueError,'reconciliation_conflict'):self.apply(preview)
        self.assertFalse(self.policy.released)

    def test_explicit_confirmation_lifetime_is_required_and_denied_mfa_creates_nothing(self):
        for invalid in (0,901,True,1.5):
            with self.assertRaises(ValueError):OperatorActions(self.service,confirmation_seconds=invalid)
        self.policy.authenticate_operator.side_effect=Fault('azure_ocr_operator_required',403)
        with self.assertRaises(Fault):self.preview()
        with self.service.db() as db:self.assertEqual(db.execute('SELECT count(*) FROM operator_previews').fetchone()[0],0)


if __name__=='__main__':unittest.main()
