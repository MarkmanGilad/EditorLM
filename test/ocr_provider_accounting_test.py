"""Provider expense journal acceptance with synthetic data and zero network."""
import hashlib
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from azure_ocr_test import Provider, Policy, uid
from provider_accounting import ProviderAccounting
from service import Service, Fault


class ProviderAccountingTests(unittest.TestCase):
    def setUp(self):
        self.directory=tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path=Path(self.directory.name)/'journal.sqlite'
        self.provider,self.policy=Provider(),Policy()
        self.now=[1000]
        self.service=self.reopen()
        self.accounting=ProviderAccounting(self.service)
        self.data=b'synthetic-provider-input-not-for-journal'
        self.sha=hashlib.sha256(self.data).hexdigest()

    def reopen(self):
        return Service(self.path,self.provider,self.policy,clock=lambda:self.now[0])

    def submit(self, job=None):
        job=job or uid()
        self.service.submit(self.policy.owner,job,self.data,self.sha,1,'application/pdf')
        return job

    def cost(self, attempt, **changes):
        return dict(receipt_id=uid(),attempt_id=attempt,currency='USD',amount_micros=1500,
                    billed_pages=1,evidence_sha256=hashlib.sha256(uid().encode()).hexdigest(),
                    operator_id=uid()) | changes

    def test_provider_attempt_is_durable_before_post_and_state_write_is_atomic(self):
        original=self.provider.submit
        def inspect(*args):
            rows=ProviderAccounting(self.reopen()).operations()
            self.assertEqual(len(rows),1)
            self.assertEqual(rows[0]['state'],'uncertain')
            self.assertIsNone(rows[0]['amount_micros'])
            self.assertEqual(rows[0]['submitted_pages'],1)
            return original(*args)
        with patch.object(self.provider,'submit',inspect): job=self.submit()
        self.assertEqual(self.accounting.operations()[0]['state'],'accepted')
        self.assertEqual(self.accounting.operations()[0]['provider_id'],self.service.owned(self.policy.owner,job)['provider_id'])
        with self.service.db() as db:
            db.execute("CREATE TRIGGER reject_operation BEFORE INSERT ON provider_operations BEGIN SELECT RAISE(ABORT,'synthetic failure'); END")
        second=uid()
        with self.assertRaises(sqlite3.IntegrityError):self.submit(second)
        self.assertEqual(self.provider.calls,1)
        self.assertEqual(self.service.owned(self.policy.owner,second)['state'],'authorizing')
        self.assertEqual(len(self.accounting.operations()),1)
        self.now[0]+=120
        with self.assertRaisesRegex(Fault,'submission_unknown'):self.submit(second)
        self.assertEqual(self.provider.calls,1)

    def test_rejected_attempt_survives_retry_and_customer_capture_does_not_set_provider_cost(self):
        job=uid();self.provider.error=Fault('azure_ocr_unavailable',429,20)
        with self.assertRaises(Fault):self.submit(job)
        old=self.service.owned(self.policy.owner,job)
        self.assertEqual(self.accounting.operations()[0]['state'],'rejected')
        self.assertEqual(self.accounting.operations()[0]['evidence_sha'],old['rejection_sha'])
        self.now[0]+=20;self.provider.error=None;self.service=self.reopen()
        self.submit(job)
        response=self.service.poll(self.policy.owner,job)
        self.service.acknowledge(self.policy.owner,job,response['resultSha256'])
        rows=self.accounting.operations()
        self.assertEqual({row['state'] for row in rows},{'rejected','succeeded'})
        self.assertEqual({row['job_id'] for row in rows},{job})
        self.assertEqual(self.accounting.totals(),dict(unknown_attempts=2,amount_micros_by_currency={}))
        self.assertEqual(self.policy.captured,{job:1})
        self.assertNotIn(self.data,self.path.read_bytes())
        self.assertNotIn(b'Synthetic evidence',self.path.read_bytes())

    def test_unknown_expense_is_not_zero_and_invoice_does_not_resolve_unknown_submission(self):
        self.provider.error=TimeoutError();job=uid()
        with self.assertRaises(Fault):self.submit(job)
        row=self.accounting.operations()[0]
        self.assertEqual(row['state'],'uncertain');self.assertIsNone(row['amount_micros'])
        self.accounting.record_cost(**self.cost(row['attempt_id']))
        self.service=self.reopen()
        with self.assertRaisesRegex(Fault,'submission_unknown'):self.submit(job)
        self.assertEqual(self.provider.calls,1)
        self.assertEqual(self.policy.states[job],'uncertain')
        self.assertFalse(self.policy.captured);self.assertFalse(self.policy.released)
        self.assertEqual(self.accounting.totals(),dict(unknown_attempts=0,amount_micros_by_currency={'USD':'1500'}))

    def test_failed_customer_work_retains_provider_expense(self):
        job=self.submit();self.provider.value={'status':'failed'}
        with self.assertRaisesRegex(Fault,'provider_failed'):self.service.poll(self.policy.owner,job)
        row=self.accounting.operations()[0]
        self.assertEqual(row['state'],'failed');self.assertEqual(len(row['evidence_sha']),64)
        self.accounting.record_cost(**self.cost(row['attempt_id']))
        self.assertEqual(self.policy.released,{job});self.assertFalse(self.policy.captured)
        self.assertEqual(self.accounting.totals()['amount_micros_by_currency'],{'USD':'1500'})

    def test_cost_receipts_are_idempotent_and_corrections_preserve_history(self):
        self.submit();attempt=self.accounting.operations()[0]['attempt_id'];original=self.cost(attempt)
        first=self.accounting.record_cost(**original)
        self.assertEqual(self.accounting.record_cost(**original),first)
        with self.assertRaisesRegex(ValueError,'receipt_conflict'):
            self.accounting.record_cost(**(original | {'amount_micros':0}))
        correction=self.cost(attempt,supersedes=original['receipt_id'],amount_micros=0,billed_pages=0)
        self.accounting.record_cost(**correction)
        self.assertEqual(self.accounting.record_cost(**original),first)
        self.assertEqual(self.accounting.operations()[0]['cost_receipt_id'],correction['receipt_id'])
        self.assertEqual(self.accounting.totals(),dict(unknown_attempts=0,amount_micros_by_currency={'USD':'0'}))
        with self.service.db() as db:self.assertEqual(db.execute('SELECT count(*) FROM provider_cost_receipts').fetchone()[0],2)
        for statement in ('UPDATE provider_cost_receipts SET amount_micros=999','DELETE FROM provider_cost_receipts'):
            with self.assertRaisesRegex(sqlite3.IntegrityError,'receipt_immutable'):
                with self.service.db() as db:db.execute(statement)
        with self.assertRaisesRegex(ValueError,'receipt_conflict'):
            self.accounting.record_cost(**self.cost(attempt,supersedes=original['receipt_id']))
        with self.assertRaisesRegex(ValueError,'receipt_conflict'):
            self.accounting.record_cost(**self.cost(attempt,supersedes=correction['receipt_id'],currency='EUR'))

    def test_racing_corrections_and_failed_insert_keep_one_current_receipt(self):
        self.submit();attempt=self.accounting.operations()[0]['attempt_id']
        first=self.accounting.record_cost(**self.cost(attempt))
        proposals=[self.cost(attempt,supersedes=first['id'],amount_micros=amount) for amount in (1000,2000)]
        def record(item):
            try:return self.accounting.record_cost(**item)
            except ValueError as error:return str(error)
        with ThreadPoolExecutor(max_workers=2) as executor: results=list(executor.map(record,proposals))
        accepted=[result for result in results if isinstance(result,dict)]
        self.assertEqual(len(accepted),1);self.assertIn('ocr_provider_receipt_conflict',results)
        before=self.accounting.totals()
        with self.service.db() as db:
            db.execute("CREATE TRIGGER reject_cost BEFORE INSERT ON provider_cost_receipts BEGIN SELECT RAISE(ABORT,'synthetic failure'); END")
        with self.assertRaises(sqlite3.IntegrityError):
            self.accounting.record_cost(**self.cost(attempt,supersedes=accepted[0]['id'],amount_micros=0))
        self.assertEqual(self.accounting.totals(),before)

    def test_cross_attempt_evidence_duplicates_and_invalid_amounts_are_rejected(self):
        first=self.submit();second=self.submit()
        attempts={row['job_id']:row['attempt_id'] for row in self.accounting.operations()}
        receipt=self.cost(attempts[first]);self.accounting.record_cost(**receipt)
        for changes in ({'evidence_sha256':receipt['evidence_sha256']},{'supersedes':receipt['receipt_id']}):
            with self.assertRaisesRegex(ValueError,'receipt_conflict'):
                self.accounting.record_cost(**self.cost(attempts[second],**changes))
        for changes in ({'amount_micros':True},{'amount_micros':1.5},{'amount_micros':-1},
                        {'amount_micros':2**63},{'billed_pages':2},{'currency':'usd'},
                        {'operator_id':'private name'},{'evidence_sha256':'private invoice text'}):
            with self.assertRaisesRegex(ValueError,'accounting_invalid'):
                self.accounting.record_cost(**self.cost(attempts[second],**changes))
        self.assertEqual(self.accounting.totals()['unknown_attempts'],1)

    def test_currency_totals_do_not_convert_or_overflow_and_pagination_is_bounded(self):
        for currency in ('USD','USD','EUR'):
            job=self.submit();self.service.poll(self.policy.owner,job)
            attempt=self.service.owned(self.policy.owner,job)['attempt_id']
            self.accounting.record_cost(**self.cost(attempt,currency=currency,amount_micros=2**63-1))
        self.assertEqual(self.accounting.totals()['amount_micros_by_currency'],
                         {'USD':str(2*(2**63-1)),'EUR':str(2**63-1)})
        first=self.accounting.operations(limit=1)
        rest=self.accounting.operations(after=first[0]['attempt_id'],limit=2)
        self.assertEqual(len({row['attempt_id'] for row in first+rest}),3)
        for invalid in (0,501,True):
            with self.assertRaises(ValueError):self.accounting.operations(limit=invalid)

    def test_journal_cannot_be_reopened_under_another_service_deployment_or_provider(self):
        self.submit();before=self.path.read_bytes()
        for obj,field,value in ((self.policy,'service_id',uid()),
                (self.policy,'deployment_id','credits-new-azure:abcdefghijklmnopqrst:https://other-account.editorlm.com'),
                (self.provider,'host','other.cognitiveservices.azure.com')):
            with patch.object(obj,field,value):
                with self.assertRaisesRegex(ValueError,'scope_mismatch'):self.reopen()
            self.assertEqual(self.path.read_bytes(),before)
        self.reopen()


if __name__=='__main__':unittest.main()
