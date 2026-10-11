"""Read saved trial evidence through the existing offline operator tool."""
from contextlib import redirect_stdout
from copy import deepcopy
import io
import hashlib
import json
import unittest
from unittest.mock import patch
from uuid import uuid4

import test_workspace_trial_resource_runner as runners
import test_workspace_billing_runtime as runtime
from test_workspace_billing import USER
from workspace_billing import BillingStateError,BillingUnavailable
from workspace_closure_inspect import TrialRemovalInspection,main


class TrialInspectionTests(unittest.TestCase):
    def setUp(self):
        self.f=runners.TrialRunnerTests();self.f.setUp();self.addCleanup(self.f.doCleanups)
        self.config=runtime.RuntimeTests();self.config.setUp();self.addCleanup(self.config.doCleanups)
        record=self.f.c.read(USER)
        record.update(email='private-owner@example.invalid',key='s'*43,
            bridgeKeyHash=hashlib.sha256(('s'*43).encode()).hexdigest())
        self.f.c._write_record(record)
        self.f.begin()
        self.action=self.f.c.read(USER)['billingTrialRemoval']['id']
        with patch('requests.Session',side_effect=AssertionError('no provider client')):
            self.reader=TrialRemovalInspection(self.config.config,self.f.c.root)

    def inspect(self):return self.reader.inspect(USER,self.action)

    def files(self):return {str(path):path.read_bytes() for path in self.f.c.root.rglob('*') if path.is_file()}

    def test_unknown_provider_attempt_is_saved_evidence_without_reads_or_writes(self):
        self.f.pending=True;self.f.step()
        before=self.files()
        with patch('requests.Session',side_effect=AssertionError('no clients')):
            report=self.inspect()
        self.assertEqual(report['nextAction'],'inspect_provider_operation_without_resending')
        self.assertEqual(report['evidenceSource'],'saved_controller_journal')
        self.assertEqual(report['purpose'],'trial-resource-removal')
        self.assertEqual(report['steps'][0]['requestId'],self.f.deletes[0][2])
        self.assertIsNone(report['steps'][0]['providerOperationId'])
        self.assertEqual(self.files(),before)
        raw=json.dumps(report)
        record=self.f.c.read(USER)
        for private in (record['email'],record['key'],record['bridgeKeyHash']):
            self.assertNotIn(private,raw)

    def test_saved_non_dispatch_receipt_is_not_called_a_provider_attempt(self):
        self.f.client.claim.side_effect=BillingUnavailable('synthetic lost claim')
        self.f.client.unsent.side_effect=BillingUnavailable('synthetic lost non-dispatch receipt')
        with self.assertRaises(BillingUnavailable):self.f.step()
        report=self.inspect()
        self.assertEqual(report['nextAction'],'controller_resume_saved_non_dispatch_receipt')
        self.assertIsNotNone(report['pendingNonDispatchEvidence'])
        self.assertEqual(self.f.deletes,[])
        self.assertEqual(report['pendingNonDispatchEvidence']['requestId'],report['steps'][0]['requestId'])

    def test_completion_wait_and_recorded_completion_are_distinguished(self):
        self.f.client.complete.side_effect=BillingUnavailable('synthetic lost completion')
        for _ in range(22):
            try:self.f.step()
            except BillingUnavailable:break
        else:self.fail('completion was not reached')
        report=self.inspect()
        self.assertEqual(report['nextAction'],'controller_reconcile_completion_receipt')
        self.assertFalse(report['receiptRecorded'])
        self.f.client.complete.side_effect=None
        self.f.step()
        report=self.inspect()
        self.assertEqual(report['nextAction'],'no_resource_action')
        self.assertTrue(report['receiptRecorded'])

    def test_foreign_action_and_changed_fence_are_not_usable_reports(self):
        with self.assertRaises(BillingStateError):self.reader.inspect(USER,str(uuid4()))
        record=self.f.c.read(USER)
        record['operation']['planSha256']='e'*64
        self.f.c._write_record(record)
        with self.assertRaises(BillingStateError):self.inspect()

    def test_mixed_snapshot_is_rejected(self):
        original=self.reader.control.read(USER);changed=deepcopy(original);changed['status']='closed'
        with patch.object(self.reader.control,'read',side_effect=[original,original,changed]):
            with self.assertRaises(BillingStateError):self.inspect()

    def test_reader_has_no_persistence_or_provider_capability(self):
        before=self.files()
        with self.assertRaises(AttributeError):self.reader.control._write_record({})
        with self.assertRaises(ValueError):self.reader.runner.resources.submit(None,None,None)
        with self.assertRaises(ValueError):self.reader.runner.client.claim(None,None,None,None,None)
        self.assertEqual(self.files(),before)

    def test_cli_uses_the_existing_tool_and_redacts_errors(self):
        path=self.config.folder/'trial-inspection.json'
        path.write_text(json.dumps(self.config.config));path.chmod(0o600)
        args=['--configuration',str(path),'--state',str(self.f.c.root),'--account',USER,'--trial-removal',self.action]
        output=io.StringIO()
        with redirect_stdout(output):self.assertEqual(main(args),0)
        self.assertEqual(json.loads(output.getvalue())['actionId'],self.action)
        output=io.StringIO()
        with redirect_stdout(output):self.assertEqual(main(args[:-1]+['private-bad-id']),1)
        self.assertEqual(json.loads(output.getvalue()),{'error':'closure_inspection_unavailable'})
        missing=self.f.c.root/'not-created'
        with self.assertRaises(FileNotFoundError):TrialRemovalInspection(self.config.config,missing)
        self.assertFalse(missing.exists())


if __name__=='__main__':unittest.main()
