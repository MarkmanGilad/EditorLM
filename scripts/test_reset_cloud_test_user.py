import ast
import copy
import importlib.util
from pathlib import Path
import re
import tempfile
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location('cloud_reset', Path(__file__).with_name('reset-cloud-test-user.py'))
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
UID = '77000000-0000-4000-8000-000000000001'
ACTOR = '77000000-0000-4000-8000-000000000002'
WID = '77000000-0000-4000-8000-000000000003'
OWNER = '77000000-0000-4000-8000-000000000004'


def account():
    return dict(id=UID, authId=UID, email=r.EMAIL, status='active', everPaid=False,
                customer=None, admins=0, holds=0, incidents=0, pending=0, reserved=0,
                used=0, lastUsed=None, balance=100, licenses=1)


def receipt():
    plan = dict(account=UID, email=r.EMAIL, workspace=WID, coderUser=OWNER, template=WID,
                resources=[dict(id='reviewed-resource', instance='reviewed-instance', kind='vm')],
                balance=100, licenses=1, operator=ACTOR, resetContract=r.RESET_CONTRACT, previousAccounts=[])
    return dict(plan=plan, action=WID, review=r.fingerprint(plan), state='reviewed')


class FakeBackend:
    def __init__(self):
        self.actor = ACTOR
        self.active = True
        self.calls = []
        self.deleted_auth = False
        self.deleted_coder = False
        self.coder = Mock()
        self.row = account()
        self.plan = receipt()['plan']
        self.failure = None

    def service(self, action):
        self.calls.append(action)
        if action == 'is-active': return self.active
        self.active = action == 'start'

    def stable_fleet(self, target=None): self.calls.append('stable')
    def park(self, plan): self.calls.append('park-reviewed-test-vm')
    def require_delete_authority(self, plan): self.calls.append('authority-verified')
    def verify_coder(self, plan): self.calls.append('verify-coder')
    def verify_history(self, previous): self.calls.append('verify-history')
    def purge_history_data(self, previous): self.calls.append('purge-history-data')
    def inventory(self, uid):
        return {key: value for key, value in self.plan.items() if key not in ('balance', 'licenses', 'operator', 'resetContract', 'previousAccounts')}
    def sql(self, text):
        self.calls.append(text)
        if text == r.account_query(): return [self.row]
        return []
    def delete_resource(self, item):
        self.calls.append('delete-resource')
        if self.failure: raise r.Refused(self.failure)
    def auth(self, method, uid):
        self.calls.append('auth-' + method)
        if method == 'DELETE': self.deleted_auth = True; return 200, {}
        return (404, None) if self.deleted_auth else (200, dict(id=UID, email=r.EMAIL))
    def coder_status(self, method, route):
        if '/workspaces/' in route:
            return 200, dict(owner_id=OWNER, template_id=WID, latest_build=dict(status='deleted'))
        if method == 'DELETE': self.deleted_coder = True; return 200, None
        return (404, None) if self.deleted_coder else (200, dict(id=OWNER, email=r.EMAIL))


class GuardTests(unittest.TestCase):
    def test_ready_operator_record_is_read_without_rewriting_lifecycle(self):
        row=dict(userId=ACTOR,status='ready',bootstrapped=True)
        self.assertTrue(r.stable_record(row,UID))
        self.assertNotIn('lifecycle',row)
        for change in (dict(status='pending'),dict(bootstrapped=False),dict(lifecycle='starting')):
            self.assertFalse(r.stable_record({**row,**change},UID))
    def test_all_approved_test_accounts_reset_repeat_trial_protection(self):
        self.assertEqual(r.APPROVED_EMAILS, frozenset({
            'markman.gilad@gmail.com', 'markman@mt-law.co.il', 'gilad.markman@weizmann.ac.il',
            'gal@markman.co.il', 'mazor@mt-law.co.il', 'hadad@mt-law.co.il',
            'morancohen1590@gmail.com', 'tomer1972@gmail.com', 'nivh@taniv.com',
            'orly@markman.co.il',
        }))
        for email in r.APPROVED_EMAILS:
            with self.subTest(email=email), patch.object(r, 'EMAIL', email):
                sql = r.finalize_sql(UID, ACTOR)
                self.assertIn('delete from editorlm_private.trial_redemptions', sql)
                r.validate_account({**account(), 'email': email})
        self.assertNotIn('gilad@markman.co.il', r.APPROVED_EMAILS)
        self.assertNotIn('yoav@markman.co.il', r.APPROVED_EMAILS)

    def test_new_reset_targets_remain_unused_until_apply(self):
        with patch.object(r, 'EMAIL', 'gal@markman.co.il'):
            r.validate_account({**account(), 'email': 'gal@markman.co.il'})
            for change in ({'used': 1}, {'lastUsed': '2026-10-21T14:00:00Z'}):
                with self.assertRaisesRegex(r.Refused, 'account_no_longer_unused'):
                    r.validate_account({**account(), 'email': 'gal@markman.co.il', **change})
            sql = r.guarded_sql(UID, ACTOR)
            self.assertNotIn('a.last_request_at', sql)
            self.assertIn('used_tokens<>0', sql)
            self.assertIn("state='completed'", sql)
            self.assertIn("kind::text in ('embedding_usage','machine_usage','ocr_usage')", sql)

    def test_operator_entrypoints_share_exact_approved_emails(self):
        scripts = Path(__file__).parent
        control = ast.parse((scripts / 'cloud-test-reset-control.py').read_text())
        server = next(ast.literal_eval(node.value) for node in control.body
                      if isinstance(node, ast.Assign)
                      and any(isinstance(target, ast.Name) and target.id == 'EMAILS'
                              for target in node.targets))
        launcher = (scripts / 'Reset-Cloud-Test-User.ps1').read_text()
        allowed = re.search(r'\[ValidateSet\((.*?)\)\]', launcher, re.S)
        self.assertIsNotNone(allowed)
        self.assertEqual(server, r.APPROVED_EMAILS)
        self.assertEqual(set(re.findall(r"'([^']+)'", allowed.group(1))), r.APPROVED_EMAILS)

    def test_only_ordinary_oidc_members_are_resettable(self):
        self.assertTrue(r.ordinary_coder(dict(login_type='oidc', roles=[])))
        self.assertTrue(r.ordinary_coder(dict(login_type='oidc', roles=[dict(name='member')])))
        for change in (dict(login_type='password'), dict(is_service_account=True),
                       dict(roles=[dict(name='owner')]), dict(roles=[dict(name='custom-admin')])):
            self.assertFalse(r.ordinary_coder({**dict(login_type='oidc', roles=[]), **change}))

    def test_only_reviewed_test_identity_can_pass_account_guard(self):
        r.validate_account(account())
        for changes in [dict(email='gilad@markman.co.il'), dict(authId=ACTOR), dict(status='suspended'),
                        dict(everPaid=True), dict(customer='paid-customer'), dict(admins=1),
                        dict(holds=1), dict(incidents=1), dict(pending=1), dict(reserved=1)]:
            with self.subTest(changes=changes), self.assertRaises(r.Refused):
                r.validate_account({**account(), **changes})

    def test_invalid_identity_and_scope_never_form_mutation_sql_or_resource(self):
        for value in ['not-a-uuid', "'; delete from auth.users; --", None]:
            with self.subTest(value=value), self.assertRaises(r.Refused): r.guarded_sql(value, ACTOR)
        with self.assertRaises(r.Refused):
            r.resource_path(r.SCOPE.replace('rg-editorlm-cloud-pilot', 'another-group') + '/providers/Microsoft.Compute/disks/test',
                            'Microsoft.Compute/disks', 'test')
        expected = r.SCOPE + '/providers/Microsoft.Compute/disks/test'
        self.assertEqual(r.resource_path(expected.upper(), 'Microsoft.Compute/disks', 'test'), expected)

    def test_sql_preserves_customer_account_and_financial_audit_history(self):
        sql = r.close_sql(UID, ACTOR, WID) + r.finalize_sql(UID, ACTOR)
        self.assertIn('request_editorlm_account_closure', sql)
        self.assertIn('editorlm_plan_assignments set revoked_at', sql)
        self.assertIn("delete from editorlm_private.trial_redemptions where account_id='" + UID, sql)
        for table in ('auth.users', 'public.editorlm_accounts', 'public.credit_ledger',
                      'public.embedding_requests', 'public.editorlm_admin_audit'):
            self.assertNotIn('delete from ' + table, sql)
        self.assertIn("a.status='deleted' and a.auth_user_id is null", sql)
        self.assertIn('insert into public.editorlm_admin_audit', sql)

    def test_final_purge_removes_account_history_and_checks_unknown_references(self):
        sql = r.purge_account_sql(UID, ACTOR, [OWNER])
        for table in ('public.editorlm_accounts', 'public.credit_ledger', 'public.embedding_requests',
                      'public.editorlm_admin_audit', 'editorlm_private.trial_redemptions', 'editorlm_office.records'):
            self.assertIn('delete from ' + table, sql)
        self.assertIn('test_reset_account_reference_remains', sql)
        self.assertIn('test_reset_cross_account_reference', sql)
        self.assertNotIn('delete from auth.users', sql)
        self.assertNotIn('disable trigger', sql.lower())
        for previous in ([ACTOR], [UID], [OWNER, OWNER], ['invalid']):
            with self.assertRaises(r.Refused): r.purge_account_sql(UID, ACTOR, previous)

    def test_fingerprint_changes_for_another_disk_or_account(self):
        original = receipt()['plan']
        for change in (dict(account=ACTOR), dict(resources=[]), dict(balance=99)):
            self.assertNotEqual(r.fingerprint(original), r.fingerprint({**original, **change}))


class ResetTests(unittest.TestCase):
    def run_reset(self, backend, value):
        with tempfile.TemporaryDirectory() as folder, patch.object(r, 'RECORDS', Path(folder)):
            r.reset(backend, value, lambda state: backend.calls.append('persist:' + state['state']))

    def test_success_closes_license_after_cloud_removal_and_auth_before_trial_cleanup(self):
        backend, value = FakeBackend(), receipt()
        self.run_reset(backend, value)
        self.assertEqual(value['state'], 'complete')
        self.assertTrue(backend.active)
        self.assertTrue(backend.deleted_coder)
        self.assertLess(backend.calls.index('delete-resource'), backend.calls.index(r.close_sql(UID, ACTOR, WID)))
        self.assertLess(backend.calls.index('auth-DELETE'), backend.calls.index(r.finalize_sql(UID, ACTOR)))
        self.assertEqual(backend.calls[-1], 'start')
        self.assertLess(backend.calls.index(r.freeze_sql(UID, ACTOR)), backend.calls.index('park-reviewed-test-vm'))
        self.assertLess(backend.calls.index('persist:cloud-cleaned'), backend.calls.index(r.purge_account_sql(UID, ACTOR)))

    def test_old_partial_receipt_cannot_silently_authorize_broader_deletion(self):
        backend, value = FakeBackend(), receipt()
        del value['plan']['resetContract']
        with self.assertRaisesRegex(r.Refused, 'full_reset_requires_new_preview'):
            self.run_reset(backend, value)
        self.assertEqual(backend.calls, [])

    def test_lost_purge_response_retries_without_reclosing_missing_account(self):
        backend, value = FakeBackend(), receipt()
        value['state'] = 'cloud-cleaned'
        backend.row = None
        self.run_reset(backend, value)
        self.assertEqual(value['state'], 'complete')
        self.assertIn(r.purge_account_sql(UID, ACTOR), backend.calls)
        self.assertNotIn('stop', backend.calls)
        self.assertNotIn(r.freeze_sql(UID, ACTOR), backend.calls)

    def test_purge_failure_keeps_checkpoint_and_restores_controller(self):
        backend, value = FakeBackend(), receipt()
        original_sql = backend.sql
        def sql(text):
            if text == r.purge_account_sql(UID, ACTOR):
                raise r.Refused('purge_result_unknown')
            return original_sql(text)
        backend.sql = sql
        with self.assertRaisesRegex(r.Refused, 'purge_result_unknown'):
            self.run_reset(backend, value)
        self.assertEqual(value['state'], 'cloud-cleaned')
        self.assertTrue(backend.active)
        self.assertEqual(backend.calls[-1], 'start')

    def test_complete_receipt_does_not_repeat_purge_after_proofs_are_forgotten(self):
        backend, value = FakeBackend(), receipt()
        value['state'] = 'complete'
        backend.purge_history_data = Mock(side_effect=AssertionError('Proofs already removed'))
        self.run_reset(backend, value)
        self.assertEqual(backend.calls, ['is-active'])

    def test_account_without_environment_does_not_call_coder_delete(self):
        backend, value = FakeBackend(), receipt()
        value['plan'].update(workspace=None, coderUser=None, template=None, resources=[])
        backend.plan = value['plan']
        backend.coder_status = Mock(side_effect=AssertionError('No Coder resource belongs to this plan'))
        self.run_reset(backend, value)
        self.assertEqual(value['state'], 'complete')
        self.assertFalse(backend.deleted_coder)

    def test_disk_permission_failure_keeps_login_and_restores_other_entry_service(self):
        backend, value = FakeBackend(), receipt()
        backend.failure = 'resource_delete_denied_or_failed'
        with self.assertRaises(r.Refused): self.run_reset(backend, value)
        self.assertEqual(value['state'], 'blocked')
        self.assertFalse(backend.deleted_auth)
        self.assertTrue(backend.active)
        self.assertNotIn(r.finalize_sql(UID, ACTOR), backend.calls)

    def test_missing_disk_authority_refuses_before_suspension_or_controller_stop(self):
        backend, value = FakeBackend(), receipt()
        backend.require_delete_authority = Mock(side_effect=r.Refused('disk_delete_authority_missing_no_reset'))
        with self.assertRaises(r.Refused): self.run_reset(backend, value)
        self.assertNotIn('stop', backend.calls)
        self.assertNotIn('delete-resource', backend.calls)
        self.assertTrue(backend.active)

    def test_disk_permission_wildcard_exclusions_do_not_authorize_deletion(self):
        backend = r.Backend.__new__(r.Backend)
        backend.azure_token = Mock(return_value='fixture')
        backend.azure = Mock(return_value=(200,dict(properties=dict(uniqueId='original'))))
        backend.http = Mock(return_value=(200, {'value':[{'actions':['Microsoft.Compute/*'],
                                                       'notActions':['Microsoft.Compute/disks/delete']}]}))
        plan = receipt()['plan'];plan['resources'] = [dict(id='reviewed-disk', instance='original',kind='disk')]
        with self.assertRaises(r.Refused): backend.require_delete_authority(plan)

    def test_absent_reviewed_disk_needs_no_second_delete_authority_request(self):
        backend=r.Backend.__new__(r.Backend);backend.azure_token=Mock(return_value='fixture')
        backend.azure=Mock(return_value=(404,None));backend.http=Mock()
        backend.require_delete_authority(dict(resources=[dict(id='reviewed-disk',kind='disk',instance='original')]))
        backend.http.assert_not_called()

    def test_partial_reset_resumes_same_reviewed_ids_not_a_new_email_registration(self):
        backend, value = FakeBackend(), receipt()
        value['state'] = 'blocked'
        value['deletedResources'] = ['reviewed-resource']
        backend.row['id'] = ACTOR  # A new same-email account must never be discovered on resume.
        self.run_reset(backend, value)
        self.assertNotIn(r.account_query(), backend.calls)
        self.assertEqual(value['plan']['account'], UID)
        self.assertEqual(value['deletedResources'], ['reviewed-resource'])

    def test_changed_review_stops_before_any_delete_and_restores_service(self):
        backend, value = FakeBackend(), receipt()
        backend.plan = {**backend.plan, 'workspace': ACTOR}
        with self.assertRaises(r.Refused): self.run_reset(backend, value)
        self.assertNotIn('delete-resource', backend.calls)
        self.assertTrue(backend.active)

    def test_raced_provision_blocks_reset_after_maintenance_stop(self):
        backend, value = FakeBackend(), receipt()
        backend.stable_fleet = Mock(side_effect=[None, r.Refused('fleet_operation_in_progress_no_reset')])
        with self.assertRaises(r.Refused): self.run_reset(backend, value)
        self.assertNotIn('delete-resource', backend.calls)
        self.assertTrue(backend.active)


class ResourceTests(unittest.TestCase):
    def test_park_never_stops_replaced_or_retagged_machine(self):
        item=dict(id='reviewed-vm',instance='original',kind='vm',owner=UID,workspace=WID)
        for value in [dict(properties=dict(vmId='replacement'),tags=dict(ownerId=UID,workspaceId=WID)),
                      dict(properties=dict(vmId='original'),tags=dict(ownerId=ACTOR,workspaceId=WID))]:
            backend=self.backend(200,value)
            with self.subTest(value=value), self.assertRaises(r.Refused): backend.park(dict(account=UID,resources=[item]))
            self.assertEqual(backend.azure.call_count,1)

    def backend(self, status, value):
        backend = r.Backend.__new__(r.Backend)
        backend.azure = Mock(return_value=(status, value))
        return backend

    def item(self, kind='disk'):
        return dict(id=r.SCOPE + '/providers/Microsoft.Compute/disks/editorlm-ws-test-data', instance='original', kind=kind)

    def test_absent_resource_is_idempotent_and_does_not_issue_delete(self):
        backend = self.backend(404, None)
        backend.delete_resource(self.item())
        self.assertEqual(backend.azure.call_count, 1)

    def test_replaced_disk_and_reattached_disk_are_never_deleted(self):
        for value in [dict(properties=dict(uniqueId='replacement')),
                      dict(properties=dict(uniqueId='original'), managedBy='another-vm'),
                      dict(properties=dict(uniqueId='original'), managedByExtended=['another-vm'])]:
            backend = self.backend(200, value)
            with self.subTest(value=value), self.assertRaises(r.Refused): backend.delete_resource(self.item())
            self.assertEqual(backend.azure.call_count, 1)

    def test_deleted_resource_requires_positive_not_found_proof(self):
        backend = self.backend(200, dict(properties=dict(uniqueId='original')))
        backend.azure.side_effect = [(200, dict(properties=dict(uniqueId='original'))), (202, None), (404, None)]
        backend.delete_resource(self.item())
        self.assertEqual([call.args[0] for call in backend.azure.call_args_list], ['GET', 'DELETE', 'GET'])

    def test_delete_denial_does_not_poll_or_hide_failure(self):
        backend = self.backend(200, dict(properties=dict(uniqueId='original')))
        backend.azure.side_effect = [(200, dict(properties=dict(uniqueId='original'))), (403, {})]
        with self.assertRaises(r.Refused): backend.delete_resource(self.item())
        self.assertEqual(backend.azure.call_count, 2)


if __name__ == '__main__': unittest.main()
