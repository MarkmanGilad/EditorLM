"""Synthetic operator-recovery acceptance; no provider, source or network IO."""
import hashlib
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from threading import Event, Thread
from unittest.mock import patch

from azure_ocr_test import Provider, Policy, uid
from provider_accounting import ProviderAccounting
from reconciliation import Reconciliation
from service import Service, Fault
import journal_lock


class Funding(Policy):
    def __init__(self):
        super().__init__();self.release_receipts={}

    def dispatch(self,owner,id,attempt_id,uncertain=False):
        if uncertain and (self.attempts.get(attempt_id)!=id or self.states[id] not in ('dispatched','uncertain')):
            raise Fault('azure_ocr_request_invalid',403)
        return super().dispatch(owner,id,attempt_id,uncertain)

    def release(self,owner,id,outcome,sha):
        if id in self.deliveries:raise Fault('azure_ocr_request_invalid',403)
        if id in self.release_receipts:
            if self.release_receipts[id]!=(outcome,sha):raise Fault('azure_ocr_request_invalid',403)
            return dict(state='released')
        expected={'not_submitted':'reserved','provider_failed':'dispatched','reconciled_failure':'uncertain'}
        if self.states[id]!=expected[outcome] or (sha is None)!=(outcome=='not_submitted'):
            raise Fault('azure_ocr_request_invalid',403)
        self.release_receipts[id]=(outcome,sha)
        super().release(owner,id,outcome,sha)
        return dict(state='released')


class ReconciliationTests(unittest.TestCase):
    def setUp(self):
        self.directory=tempfile.TemporaryDirectory();self.addCleanup(self.directory.cleanup)
        self.path=Path(self.directory.name)/'journal.sqlite'
        self.provider,self.policy=Provider(),Funding();self.now=[1000]
        self.service=self.reopen();self.recovery=Reconciliation(self.service)
        self.data=b'synthetic-input-never-retained';self.sha=hashlib.sha256(self.data).hexdigest()
        self.job=uid()

    def reopen(self):return Service(self.path,self.provider,self.policy,clock=lambda:self.now[0])

    def submit(self):return self.service.submit(self.policy.owner,self.job,self.data,self.sha,1,'application/pdf')

    def unknown(self):
        self.provider.error=TimeoutError()
        with self.assertRaisesRegex(Fault,'submission_unknown'):self.submit()
        self.provider.error=None

    def decision(self, kind='not_accepted', **changes):
        row=self.service.owned(self.policy.owner,self.job)
        return dict(receipt_id=uid(),owner=self.policy.owner,job_id=self.job,attempt_id=row['attempt_id'],
                    payload_sha256=self.sha,pages=1,operator_id=uid(),evidence_sha256=hashlib.sha256(uid().encode()).hexdigest(),
                    decision=kind,provider_id=None if kind=='not_accepted' else uid()) | changes

    def test_found_operation_resumes_existing_result_and_charges_only_after_ack(self):
        self.unknown();proposal=self.decision('operation_found')
        record=self.recovery.decide(**proposal)
        self.assertEqual(self.recovery.decide(**proposal),record)
        self.service=self.reopen()
        row=self.service.owned(self.policy.owner,self.job)
        self.assertEqual((row['state'],row['provider_id']),('running',proposal['provider_id']))
        response=self.service.poll(self.policy.owner,self.job)
        self.assertEqual(response['status'],'succeeded');self.assertFalse(self.policy.captured)
        self.service.acknowledge(self.policy.owner,self.job,response['resultSha256'])
        self.assertEqual(self.policy.captured,{self.job:1});self.assertFalse(self.policy.released)
        self.assertEqual(self.provider.calls,1)
        self.assertEqual(self.recovery.decide(**proposal),record)
        self.assertNotIn(self.data,self.path.read_bytes())

    def test_confirmed_failure_releases_once_after_two_lost_metadata_replies(self):
        original_dispatch=self.policy.dispatch
        def uncertain_offline(*args,**kwargs):
            if kwargs.get('uncertain'):raise Fault('azure_ocr_unavailable',503)
            return original_dispatch(*args,**kwargs)
        with patch.object(self.policy,'dispatch',uncertain_offline):self.unknown()
        self.assertEqual(self.policy.states[self.job],'dispatched')
        record=self.recovery.decide(**self.decision('provider_failed'))
        self.assertFalse(self.policy.released)
        def lost_uncertainty(*args,**kwargs):
            original_dispatch(*args,**kwargs);raise Fault('azure_ocr_unavailable',503)
        with patch.object(self.policy,'dispatch',lost_uncertainty):
            with self.assertRaises(Fault):self.recovery.resume(self.policy.owner,self.job)
        self.assertEqual(self.policy.states[self.job],'uncertain')
        original_release=self.policy.release
        def lost_release(*args):
            original_release(*args);raise Fault('azure_ocr_unavailable',503)
        with patch.object(self.policy,'release',lost_release):
            with self.assertRaises(Fault):self.recovery.resume(self.policy.owner,self.job)
        self.assertEqual(self.service.owned(self.policy.owner,self.job)['state'],'reconciling')
        restarted=Reconciliation(self.reopen())
        self.assertEqual(restarted.resume(self.policy.owner,self.job),dict(status='failed',receipt_id=record['id']))
        self.assertEqual(restarted.resume(self.policy.owner,self.job),dict(status='failed',receipt_id=record['id']))
        self.assertEqual(self.policy.release_receipts,{self.job:('reconciled_failure',record['proof_sha'])})
        self.assertFalse(self.policy.captured);self.assertEqual(self.provider.calls,1)
        self.assertEqual(ProviderAccounting(self.service).operations()[0]['state'],'failed')

    def test_unaccepted_attempt_does_not_infer_zero_supplier_cost_or_resubmit(self):
        self.unknown();record=self.recovery.decide(**self.decision())
        with self.assertRaisesRegex(Fault,'provider_failed'):self.service.poll(self.policy.owner,self.job)
        self.assertEqual(self.policy.release_receipts[self.job],('reconciled_failure',record['proof_sha']))
        operation=ProviderAccounting(self.service).operations()[0]
        self.assertEqual(operation['state'],'not_accepted');self.assertIsNone(operation['amount_micros'])
        self.assertIsNone(operation['provider_id'])
        with self.assertRaises(Fault):self.submit()
        self.assertEqual(self.provider.calls,1)

    def test_stalled_authorization_without_post_can_cancel_a_reserved_hold(self):
        with patch.object(self.policy,'dispatch',side_effect=Fault('azure_ocr_unavailable',503)):
            with self.assertRaises(Fault):self.submit()
        self.assertEqual(self.policy.states[self.job],'reserved')
        self.recovery.decide(**self.decision())
        self.recovery.resume(self.policy.owner,self.job)
        self.assertEqual(self.policy.release_receipts[self.job],('not_submitted',None))
        self.assertEqual(self.provider.calls,0)
        self.assertEqual(ProviderAccounting(self.service).operations(),[])

    def test_late_financial_dispatch_before_release_keeps_recovery_safe(self):
        with patch.object(self.policy,'dispatch',side_effect=Fault('azure_ocr_unavailable',503)):
            with self.assertRaises(Fault):self.submit()
        proposal=self.decision();self.recovery.decide(**proposal)
        original_release=self.policy.release
        def race(owner,job,outcome,sha):
            if self.policy.states[job]=='reserved':
                self.policy.dispatch(owner,job,proposal['attempt_id'])
            return original_release(owner,job,outcome,sha)
        with patch.object(self.policy,'release',race):
            with self.assertRaises(Fault):self.recovery.resume(self.policy.owner,self.job)
        self.assertFalse(self.policy.released)
        self.recovery.resume(self.policy.owner,self.job)
        self.assertEqual(self.policy.release_receipts[self.job][0],'reconciled_failure')
        self.assertEqual(self.provider.calls,0)

    def test_wrong_scope_attempt_payload_and_page_evidence_cannot_change_unknown_job(self):
        self.unknown()
        for changes in ({'owner':uid()},{'job_id':uid()},{'attempt_id':uid()},
                        {'payload_sha256':'a'*64},{'pages':2}):
            with self.assertRaisesRegex(ValueError,'reconciliation_conflict'):
                self.recovery.decide(**self.decision(**changes))
        self.assertEqual(self.service.owned(self.policy.owner,self.job)['state'],'submission_unknown')
        self.assertFalse(self.policy.released)

    def test_receipt_conflicts_and_database_failure_preserve_atomic_state_and_evidence(self):
        self.unknown();proposal=self.decision('operation_found')
        with self.service.db() as db:
            db.execute("CREATE TRIGGER reject_resolution BEFORE UPDATE ON provider_operations BEGIN SELECT RAISE(ABORT,'synthetic failure'); END")
        with self.assertRaises(sqlite3.IntegrityError):self.recovery.decide(**proposal)
        with self.service.db() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM reconciliation_receipts').fetchone()[0],0)
            db.execute('DROP TRIGGER reject_resolution')
        self.assertEqual(self.service.owned(self.policy.owner,self.job)['state'],'submission_unknown')
        self.recovery.decide(**proposal)
        for changes in ({'provider_id':uid()},{'operator_id':uid()},{'evidence_sha256':'a'*64}):
            with self.assertRaisesRegex(ValueError,'reconciliation_conflict'):
                self.recovery.decide(**(proposal | changes))
        for statement in ('DELETE FROM reconciliation_receipts','UPDATE reconciliation_receipts SET proof_sha=\'x\''):
            with self.assertRaisesRegex(sqlite3.IntegrityError,'reconciliation_immutable'):
                with self.service.db() as db:db.execute(statement)

    def test_found_operation_cannot_alias_another_job_and_attested_result_cannot_be_cancelled(self):
        self.submit();existing=self.service.owned(self.policy.owner,self.job)['provider_id']
        first_job=self.job;self.job=uid();self.unknown()
        with self.assertRaisesRegex(ValueError,'reconciliation_conflict'):
            self.recovery.decide(**self.decision('operation_found',provider_id=existing))
        self.job=first_job;self.service.poll(self.policy.owner,self.job)
        with self.assertRaisesRegex(ValueError,'reconciliation_conflict'):self.recovery.decide(**self.decision())
        self.assertFalse(self.policy.released)

    def test_account_delivery_attestation_blocks_release_even_when_local_state_is_uncertain(self):
        self.unknown();self.policy.deliveries[self.job]=('a'*64,1)
        self.recovery.decide(**self.decision())
        with self.assertRaises(Fault):self.recovery.resume(self.policy.owner,self.job)
        self.assertEqual(self.service.owned(self.policy.owner,self.job)['state'],'reconciling')
        self.assertFalse(self.policy.released)

    def test_live_submit_holds_process_lock_and_late_success_cannot_be_cancelled(self):
        entered,finish=Event(),Event();failures=[];operation=uid()
        def slow(*_):
            entered.set()
            if not finish.wait(5):raise AssertionError('test timeout')
            return operation
        def run():
            try:self.submit()
            except Exception as error:failures.append(error)
        with patch.object(self.provider,'submit',slow):
            thread=Thread(target=run);thread.start()
            try:
                self.assertTrue(entered.wait(3));self.now[0]+=120
                with self.assertRaisesRegex(Fault,'submission_unknown'):self.service.poll(self.policy.owner,self.job)
                proposal=self.decision()
                with self.assertRaisesRegex(Fault,'unavailable'):self.recovery.decide(**proposal)
            finally:finish.set();thread.join(5)
        self.assertFalse(thread.is_alive());self.assertEqual(failures,[])
        self.assertEqual(self.service.owned(self.policy.owner,self.job)['provider_id'],operation)
        with self.assertRaisesRegex(ValueError,'reconciliation_conflict'):self.recovery.decide(**proposal)
        self.assertFalse(self.policy.released)

    def test_lock_blocks_another_process_and_os_releases_it_after_exit(self):
        child="""import sys
from journal_lock import job, Busy
try:
    with job(sys.argv[1],sys.argv[2]): pass
except Busy: sys.exit(7)
"""
        command=[sys.executable,'-c',child,str(self.path),self.job]
        with journal_lock.job(self.path,self.job):
            blocked=subprocess.run(command,cwd=Path(__file__).resolve().parents[1]/'gateway/ocr-service',capture_output=True,timeout=5)
        self.assertEqual(blocked.returncode,7,blocked.stderr)
        available=subprocess.run(command,cwd=Path(__file__).resolve().parents[1]/'gateway/ocr-service',capture_output=True,timeout=5)
        self.assertEqual(available.returncode,0,available.stderr)
        crash="""import os, sys
from journal_lock import job
with job(sys.argv[1],sys.argv[2]): os._exit(0)
"""
        exited=subprocess.run([sys.executable,'-c',crash,str(self.path),self.job],
                              cwd=Path(__file__).resolve().parents[1]/'gateway/ocr-service',capture_output=True,timeout=5)
        self.assertEqual(exited.returncode,0,exited.stderr)
        with journal_lock.job(self.path,self.job):pass

    def test_invalid_or_over_capacity_requests_do_not_create_untracked_lock_files(self):
        with self.assertRaises(Fault):
            self.service.submit(self.policy.owner,self.job,self.data,'0'*64,1,'application/pdf')
        locks=self.path.with_name(self.path.name+'.locks')
        self.assertFalse(locks.exists())
        self.submit();self.job=uid();self.submit()
        self.assertEqual(len(list(locks.iterdir())),2)
        self.job=uid()
        with self.assertRaises(Fault):self.submit()
        self.assertEqual(len(list(locks.iterdir())),2)


if __name__=='__main__':unittest.main()
