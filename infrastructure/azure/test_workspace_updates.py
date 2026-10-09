import unittest
from workspace_http import Fault
import test_workspace_rebuild as rebuild_tests
from test_workspace_control import USER, OTHER


class UpdateLeaseTests(unittest.TestCase):
    tearDown = rebuild_tests.RebuildTests.tearDown

    def setUp(self):
        rebuild_tests.RebuildTests.setUp(self)
        self.r['lifecycle'] = 'active'; self.c.save(self.r)
        self.vm['properties']['instanceView']['statuses'][0]['code'] = 'PowerState/running'
        self.c.configuration['updateTestUsers'] = [USER]
        self.ticket = self.c.updates.issue(USER, 'sandbox-1', 'a'*64, 1)

    def report(self, number, phase):
        return self.c.updates.report(self.ticket, {'reportNumber': number, 'phase': phase, 'manifestSha256': 'a'*64})

    def test_reports_cannot_claim_success_without_ordered_activation(self):
        with self.assertRaises(Fault): self.report(1, 'complete')
        self.report(1, 'downloading'); self.report(2, 'prepared'); self.report(3, 'applying')
        self.assertEqual(self.c.read(USER)['releaseSequence'], 1)
        result = self.report(4, 'complete')
        self.assertFalse(result['independentlyVerified'])
        self.assertEqual(self.report(4, 'complete'), result)
        with self.assertRaises(Fault): self.report(4, 'failed')
        with self.assertRaises(Fault): self.c.updates.reconcile(USER, verify_receipt=lambda r, o: False)
        self.assertIsNotNone(self.c.read(USER)['operation'])

    def test_deleted_machine_ticket_cannot_report_for_replacement(self):
        r = self.c.read(USER); r['generation'] += 1; self.c.save(r)
        with self.assertRaises(Fault): self.report(1, 'downloading')

    def test_same_generation_wrong_actual_vm_is_rejected(self):
        self.vm['properties']['vmId'] = USER
        with self.assertRaises(Fault): self.report(1, 'downloading')

    def test_expired_operation_stays_fenced_instead_of_claiming_success(self):
        r = self.c.read(USER); r['operation']['expiresAt'] = 0; self.c.save(r)
        with self.assertRaises(Fault): self.report(1, 'downloading')
        self.assertIsNotNone(self.c.read(USER)['operation'])
        self.assertFalse(self.c.rebuild.archive(USER))

    def test_invalid_report_types_do_not_change_the_operation(self):
        before = self.c.read(USER)
        for field, value in [('phase', []), ('manifestSha256', {}), ('reportNumber', True)]:
            body = {'reportNumber': 1, 'phase': 'downloading', 'manifestSha256': 'a'*64, field: value}
            with self.assertRaises(Fault): self.c.updates.report(self.ticket, body)
        self.assertEqual(self.c.read(USER), before)

    def test_software_rollback_does_not_reset_release_watermark(self):
        for n, phase in enumerate(['downloading', 'prepared', 'applying', 'rolled_back'], 1): self.report(n, phase)
        self.c.updates.reconcile(USER, verify_receipt=lambda r, o: True)
        r = self.c.read(USER)
        self.assertIsNone(r['operation']); self.assertEqual(r['releaseSequence'], 1)
        with self.assertRaises(Fault): self.c.updates.issue(USER, 'different', 'b'*64, 1)

    def test_unfinished_update_never_reconciles_even_with_truthy_verifier(self):
        from unittest.mock import Mock
        verifier = Mock(return_value=True)
        with self.assertRaises(Fault): self.c.updates.reconcile(USER, verify_receipt=verifier)
        self.report(1, 'downloading'); self.report(2, 'prepared'); self.report(3, 'applying')
        with self.assertRaises(Fault): self.c.updates.reconcile(USER, verify_receipt=verifier)
        verifier.assert_not_called()
        self.assertIsNotNone(self.c.read(USER)['operation'])

    def test_missing_record_and_machine_replacement_during_verification(self):
        with self.assertRaises(Fault): self.c.updates.reconcile(OTHER, verify_receipt=lambda r, o: True)
        for n, phase in enumerate(['downloading', 'prepared', 'applying', 'complete'], 1): self.report(n, phase)
        def verify(record, operation):
            self.vm['properties']['vmId'] = USER
            return True
        with self.assertRaises(Fault): self.c.updates.reconcile(USER, verify_receipt=verify)
        self.assertIsNotNone(self.c.read(USER)['operation'])

    def test_background_download_keeps_editor_open_then_activation_fences_until_verified(self):
        host = 'editorlm--integration-workspace--office-test.test-workspaces.editorlm.com'
        r = self.c.read(USER); r.update(status='ready', url='https://' + host + '/'); self.c.save(r)
        self.assertTrue(self.c.admit_editor(host))
        for n, phase in enumerate(['downloading', 'prepared'], 1):
            self.report(n, phase)
            self.assertTrue(self.c.admit_editor(host))
        for n, phase in enumerate(['applying', 'complete'], 3):
            self.report(n, phase)
            self.assertFalse(self.c.admit_editor(host))
        self.assertFalse(self.c.admit_editor(host))
        with self.assertRaises(Fault): self.c.updates.reconcile(USER, verify_receipt=lambda r, o: False)
        self.assertFalse(self.c.admit_editor(host))
        self.c.updates.reconcile(USER, verify_receipt=lambda r, o: True)
        self.assertTrue(self.c.admit_editor(host))

    def test_failed_download_preserves_editor_but_failed_activation_does_not_reopen_it(self):
        host = 'editorlm--integration-workspace--office-test.test-workspaces.editorlm.com'
        r = self.c.read(USER); r.update(status='ready', url='https://' + host + '/'); self.c.save(r)
        self.report(1, 'failed')
        self.assertTrue(self.c.admit_editor(host))
        self.assertIsNotNone(self.c.read(USER)['operation'])
        self.c.updates.reconcile(USER, verify_receipt=lambda r, o: True)
        self.ticket = self.c.updates.issue(USER, 'sandbox-1', 'a'*64, 1)
        for n, phase in enumerate(['downloading', 'prepared', 'applying', 'failed'], 1): self.report(n, phase)
        self.assertTrue(self.c.read(USER)['operation']['activationStarted'])
        self.assertFalse(self.c.admit_editor(host))

    def test_unknown_or_wrong_generation_operation_cannot_use_background_exception(self):
        host = 'editorlm--integration-workspace--office-test.test-workspaces.editorlm.com'
        r = self.c.read(USER); r.update(status='ready', url='https://' + host + '/')
        import copy
        for changes in [{'activationStarted': None}, {'activationStarted': True},
                        {'generation': 2}, {'kind': 'archive'}, {'phase': 'unknown'}]:
            changed = copy.deepcopy(r); changed['operation'].update(changes); self.c.save(changed)
            self.assertFalse(self.c.admit_editor(host))

    def test_healthy_editor_login_during_download_never_provisions_and_stale_health_stays_pending(self):
        from unittest.mock import Mock
        from test_workspace_control import EMAIL, TOKEN
        host = 'editorlm--integration-workspace--office-test.test-workspaces.editorlm.com'
        r = self.c.read(USER); r.update(status='ready', url='https://' + host + '/'); self.c.save(r)
        self.c.verify.identity.return_value = (USER, EMAIL)
        self.c.executor.shutdown(); self.c.executor = Mock()
        self.c.verified_workspace.return_value = {'latest_build': {'id': OTHER}}
        self.c.coder.call.return_value = [{'agents': [{'status': 'connected',
            'apps': [{'slug': 'editorlm', 'health': 'healthy'}]}]}]
        self.assertEqual(self.c.prepare(TOKEN)['url'], r['url'])
        self.c.coder.call.return_value = []
        self.assertEqual(self.c.prepare(TOKEN)['status'], 'pending')
        self.assertIsNotNone(self.c.read(USER)['operation'])
        self.c.executor.submit.assert_not_called()

    def test_admission_is_read_only_for_ready_sleeping_archived_and_unmanaged_apps(self):
        host = 'editorlm--integration-workspace--office-test.test-workspaces.editorlm.com'
        r = self.c.read(USER); r.update(status='ready', url='https://' + host + '/', operation=None); self.c.save(r)
        self.c.azure.vm.reset_mock()
        self.assertTrue(self.c.admit_editor(host))
        for state in ['holding', 'stopping', 'sleeping', 'archiving', 'archived', 'restoring', 'unknown']:
            r['lifecycle'] = state; self.c.save(r)
            self.assertFalse(self.c.admit_editor(host))
            self.assertEqual(self.c.read(USER), r)
        self.assertTrue(self.c.admit_editor('editorlm--test-workspace--gilad-test.test-workspaces.editorlm.com'))
        self.c.azure.vm.assert_not_called()
        for wrong in ['', 'owner.workspaces.editorlm.com', host + ':443', host + '/other']:
            with self.assertRaises(Fault): self.c.admit_editor(wrong)


if __name__ == '__main__': unittest.main()
