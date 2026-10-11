from contextlib import redirect_stdout
from copy import deepcopy
import io
import json
from pathlib import Path
import unittest
from unittest.mock import patch

import test_workspace_closure_runner as runners
import test_workspace_billing_runtime as runtime
from test_workspace_billing import USER
from workspace_billing import BillingStateError,BillingUnavailable
from workspace_closure_inspect import ClosureInspection,main


class ClosureInspectionTests(unittest.TestCase):
    def setUp(self):
        self.f=runners.ClosureRunnerTests();self.f.setUp();self.addCleanup(self.f.doCleanups)
        self.config=runtime.RuntimeTests();self.config.setUp();self.addCleanup(self.config.doCleanups)
        self.f.pending_delete=True
        with self.assertRaises(BillingUnavailable):self.f.step()
        self.reader=ClosureInspection(self.config.config,self.f.c.root)

    def inspect(self):return self.reader.inspect(USER,self.f.f.inventory_id)

    def files(self):return {str(path):path.read_bytes() for path in self.f.c.root.rglob('*') if path.is_file()}

    def test_unknown_delete_report_is_saved_evidence_without_reads_or_writes_to_providers(self):
        before=self.files()
        with patch.object(self.f.c.azure,'delete_billing_resource',side_effect=AssertionError('no writes')):
            value=self.inspect()
        self.assertEqual(value['evidenceSource'],'saved_controller_journal')
        self.assertEqual(value['nextAction'],'inspect_provider_operation_without_resending')
        self.assertEqual(value['steps'][0]['requestId'],self.f.deletes[0][2])
        self.assertFalse(value['receiptRecorded']);self.assertEqual(self.files(),before)
        self.assertNotIn('owner@example.invalid',json.dumps(value));self.assertNotIn(self.f.f.token,json.dumps(value))

    def test_read_only_journal_cannot_be_used_as_a_writer(self):
        with self.assertRaises(BillingStateError):self.reader.preparation._write(self.f.progress,{},None)
        with self.assertRaises(BillingStateError):self.reader.preparation.inventory._write(self.f.progress,{},None)

    def test_proven_failure_and_saved_receipt_produce_different_next_actions(self):
        self.f.failed_delete_log();self.f.step()
        self.assertEqual(self.inspect()['nextAction'],'owner_continue_after_recorded_terminal_failure')
        self.f.pending_delete=False
        with patch.object(self.f.runner,'_finish',side_effect=OSError('synthetic local completion failure')):
            with self.assertRaises(OSError):self.f.complete()
        self.assertEqual(self.inspect()['nextAction'],'restart_controller_to_finish_local_acknowledgement')
        self.f.runner.recover_recorded()
        self.assertEqual(self.inspect()['nextAction'],'no_resource_action')

    def test_concurrent_change_is_not_reported_as_one_consistent_state(self):
        first=self.reader.control.read(USER);changed=deepcopy(first);changed['status']='closed'
        with patch.object(self.reader.control,'read',side_effect=[first,changed]):
            with self.assertRaises(BillingStateError):self.inspect()

    def test_missing_directory_is_never_created(self):
        missing=self.f.c.root/'not-created'
        with self.assertRaises(FileNotFoundError):ClosureInspection(self.config.config,missing)
        self.assertFalse(missing.exists())

    def test_cli_prints_a_compact_report_or_generic_error_without_private_details(self):
        config_path=self.config.folder/'inspection.json'
        config_path.write_text(json.dumps(self.config.config));config_path.chmod(0o600)
        args=['--configuration',str(config_path),'--state',str(self.f.c.root),'--account',USER,'--inventory',self.f.f.inventory_id]
        output=io.StringIO()
        with redirect_stdout(output):self.assertEqual(main(args),0)
        self.assertEqual(json.loads(output.getvalue())['accountId'],USER)
        output=io.StringIO()
        with redirect_stdout(output):self.assertEqual(main(args[:-1]+['private-malformed-value']),1)
        self.assertEqual(json.loads(output.getvalue()),{'error':'closure_inspection_unavailable'})

    def test_coder_report_distinguishes_local_request_and_acknowledged_provider_build(self):
        self.f.failed_delete_log();self.f.step();self.f.pending_delete=False
        self.f.fail_coder_build();self.f.step()
        report=self.inspect();coder=report['steps'][-1]
        self.assertEqual(report['nextAction'],'owner_continue_after_recorded_terminal_failure')
        self.assertEqual(coder['providerOperationId'],self.f.obs.workspace['latest_build']['id'])
        self.assertNotEqual(coder['providerOperationId'],coder['requestId'])


if __name__=='__main__':unittest.main()
