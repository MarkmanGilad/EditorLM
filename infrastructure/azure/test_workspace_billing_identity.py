from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from workspace_billing_identity import identity_target, LEGACY_PROJECT
from workspace_control import Control, Fault, Verify, AUTH, BILLING
import test_workspace_control as legacy_tests


def configuration():
    return {**legacy_tests.configuration(), 'allowedEmails': ['new@example.com'], 'deploymentTarget': 'dedicated-test',
            'billingControllerId': legacy_tests.OTHER,
            'accountDeployment': {'name': 'credits-new-azure', 'projectRef': 'a' * 20,
                                  'origin': 'https://test-account.editorlm.com', 'ledgerUnit': 'microcredits'}}


def snapshot(status='active'):
    # Identity admits an active account, not machine use. Zero balance and no
    # plan do not bypass or replace the separate reservation/admission RPCs.
    return {'balance_unit': 'microcredits', 'units_per_credit': '1000000',
            'overview': {'status': status, 'available_credit_units': '0'}, 'plan_active': False}


def closing_snapshot(inventory_id=legacy_tests.OTHER):
    return {'balance_unit': 'microcredits', 'units_per_credit': '1000000', 'state': 'closing',
            'action_id': legacy_tests.USER, 'inventory_id': inventory_id, 'scope': 'retain_documents',
            'confirmed_credit_units': '400000000', 'confirmed_at': '2026-10-10T10:00:00+00:00',
            'blockers': ['resource_confirmation_pending']}


class BillingIdentityTests(unittest.TestCase):
    def test_receipt_identity_allows_only_verified_closing_or_deleted_owner_without_delete_authority(self):
        for state in ('closing','deleted'):
            http=self.provider(snapshot(state))
            self.assertEqual(Verify(configuration(),http).closure_receipt_identity(legacy_tests.TOKEN),
                {'userId':legacy_tests.USER,'email':'new@example.com','accountState':state})
            self.assertEqual(http.call.call_count,2)
        for state in ('active','suspended',None,'unknown'):
            http=self.provider(snapshot(state))
            with self.assertRaises(Fault):Verify(configuration(),http).closure_receipt_identity(legacy_tests.TOKEN)
        http=Mock()
        with self.assertRaises(Fault):Verify(legacy_tests.configuration(),http).closure_receipt_identity(legacy_tests.TOKEN)
        http.call.assert_not_called()

    def provider(self, account=None):
        http = Mock()
        http.call.side_effect = [(200, {}, {'id': legacy_tests.USER, 'email': 'New@example.com',
                                           'email_confirmed_at': '2026-10-09'}),
                                 (200, {}, snapshot() if account is None else account)]
        return http

    def test_missing_list_denies_direct_credit_workspace_request(self):
        config = configuration()
        del config['allowedEmails']
        http = self.provider()
        with self.assertRaises(Fault) as result:
            Verify(config, http).identity(legacy_tests.TOKEN)
        self.assertEqual(result.exception.status, 403)

    def test_explicit_test_allowlist_rejects_before_credit_rpc(self):
        http = self.provider()
        config = configuration()
        config['allowedEmails'] = ['another@example.com']
        with self.assertRaisesRegex(Fault, 'cloud_access_unavailable'):
            Verify(config, http).identity(legacy_tests.TOKEN)
        self.assertEqual(http.call.call_count, 1)

    def test_verified_account_uses_only_explicit_new_auth_and_credit_rpc(self):
        config = configuration()
        http = self.provider()
        verifier = Verify(config, http)
        config['accountDeployment']['projectRef'] = LEGACY_PROJECT
        self.assertEqual(verifier.identity(legacy_tests.TOKEN), (legacy_tests.USER, 'new@example.com'))
        calls = http.call.call_args_list
        self.assertEqual([(call.args[0], call.args[1]) for call in calls], [
            ('GET', 'https://' + 'a' * 20 + '.supabase.co/auth/v1/user'),
            ('POST', 'https://' + 'a' * 20 + '.supabase.co/rest/v1/rpc/get_current_editorlm_credit_billing')])
        self.assertEqual(calls[1].kwargs['body'], {})
        self.assertTrue(all(call.kwargs['headers']['Authorization'] == 'Bearer ' + legacy_tests.TOKEN for call in calls))
        self.assertNotIn(AUTH, [call.args[1] for call in calls])
        self.assertNotIn(BILLING, [call.args[1] for call in calls])

    def test_missing_mixed_or_legacy_target_rejected_before_opening_http(self):
        changes = [None, {}, {'name': 'legacy'}, {'projectRef': LEGACY_PROJECT}, {'projectRef': 'A' * 20},
                   {'projectRef': 'a' * 20 + '.evil'}, {'ledgerUnit': 'tokens'}, {'ledgerUnit': None},
                   {'origin': 'https://app.editorlm.com'}, {'origin': 'https://cloud.editorlm.com'},
                   {'origin': 'https://test-cloud.editorlm.com'}, {'origin': 'https://x.test-workspaces.editorlm.com'},
                   {'origin': 'https://test-account.editorlm.com/other'}, {'origin': 'http://test-account.editorlm.com'},
                   {'origin': 'https://test-account.editorlm.com@evil.example'},
                   {'origin': 'https://test-account.editorlm.com:443'}, {'origin': ['bad']},
                   {'authUrl': AUTH}]
        with patch('workspace_control.Http') as factory:
            for change in changes:
                config = configuration()
                if change is None:
                    config.pop('accountDeployment')
                elif not change:
                    config['accountDeployment'] = change
                else:
                    config['accountDeployment'].update(change)
                with self.subTest(change=change), self.assertRaises(ValueError):
                    Verify(config)
            for change in ({'deploymentTarget': 'production'}, {'deploymentTarget': None},
                           {'publishableKey': None}, {'publishableKey': 'private-key'}):
                with self.subTest(change=change), self.assertRaises(ValueError):
                    Verify({**configuration(), **change})
            factory.assert_not_called()

    def test_valid_target_is_shared_with_metering_origin_without_network(self):
        target = identity_target(configuration())
        self.assertEqual(target.account_origin, 'https://test-account.editorlm.com')
        self.assertEqual(target.project_ref, 'a' * 20)

    def test_token_units_missing_contract_or_wrong_precision_never_admit_or_fallback(self):
        data = snapshot()
        invalid = [None, [], 'active', {'overview': {'status': 'active'}},
                   {**data, 'balance_unit': 'tokens'}, {**data, 'balance_unit': 'credits'},
                   {**data, 'units_per_credit': 1000000}, {**data, 'units_per_credit': '1'}]
        for body in invalid:
            http = self.provider()
            responses = list(http.call.side_effect)
            responses[1] = (200, {}, body)
            http.call.side_effect = responses
            with self.subTest(body=body), self.assertRaises(Fault) as error:
                Verify(configuration(), http).identity(legacy_tests.TOKEN)
            self.assertEqual(error.exception.code, 'provider_response_invalid')
            self.assertEqual(http.call.call_count, 2)

    def test_inactive_and_malformed_accounts_never_admit(self):
        for body in [snapshot('suspended'), snapshot('closing'), snapshot('deleted'),
                     {**snapshot(), 'overview': None}, {**snapshot(), 'overview': []}]:
            http = self.provider(body)
            with self.subTest(body=body), self.assertRaises(Fault) as error:
                Verify(configuration(), http).identity(legacy_tests.TOKEN)
            self.assertEqual(error.exception.code, 'cloud_access_unavailable')
            self.assertEqual(http.call.call_count, 2)

    def test_unverified_identity_and_bad_status_do_not_reach_account(self):
        for response in [(200, {}, {'id': legacy_tests.USER, 'email': 'x@example.com'}),
                         (True, {}, {}), ('200', {}, {}), (None, {}, {})]:
            http = Mock(); http.call.return_value = response
            with self.subTest(response=response), self.assertRaises(Fault):
                Verify(configuration(), http).identity(legacy_tests.TOKEN)
            self.assertEqual(http.call.call_count, 1)

    def test_account_outage_retains_temporary_failure_without_old_target_retry(self):
        for status in [429, 503, True, '200', None]:
            http = self.provider()
            responses = list(http.call.side_effect)
            responses[1] = (status, {}, {})
            http.call.side_effect = responses
            with self.subTest(status=status), self.assertRaises(Fault) as error:
                Verify(configuration(), http).identity(legacy_tests.TOKEN)
            self.assertEqual(error.exception.status, 503)
            self.assertEqual(http.call.call_count, 2)

    def test_legacy_runtime_cannot_silently_ignore_billing_configuration(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / 'not-created'
            for config in [configuration(), {**legacy_tests.configuration(), 'billingControllerId': legacy_tests.OTHER},
                           {**legacy_tests.configuration(), 'accountDeployment': None}]:
                with self.subTest(config=config), self.assertRaisesRegex(ValueError, 'workspace_billing_runtime_not_ready'):
                    Control(config, root, verifier=Mock(), azure=Mock(), coder=Mock())
                self.assertFalse(root.exists())

    def test_closing_identity_is_scoped_to_the_approved_inventory_on_the_fixed_target(self):
        http = self.provider(snapshot('closing'))
        http.call.side_effect = list(http.call.side_effect) + [(200, {}, closing_snapshot())]
        self.assertEqual(Verify(configuration(), http).closure_identity(legacy_tests.TOKEN, legacy_tests.OTHER),
                         (legacy_tests.USER, 'new@example.com'))
        call = http.call.call_args_list[-1]
        self.assertEqual(call.args, ('POST', 'https://' + 'a' * 20 +
                                    '.supabase.co/rest/v1/rpc/get_current_editorlm_credit_closure'))
        self.assertEqual(call.kwargs['body'], {})
        self.assertEqual(call.kwargs['headers']['Authorization'], 'Bearer ' + legacy_tests.TOKEN)

    def test_execution_authority_requires_current_closing_consent_and_preserves_blockers(self):
        http=self.provider(snapshot('closing'))
        closure=closing_snapshot()|{'blockers':['resource_confirmation_pending','unsettled_work']}
        http.call.side_effect=list(http.call.side_effect)+[(200,{},closure)]
        result=Verify(configuration(),http).closure_authority(legacy_tests.TOKEN,legacy_tests.OTHER)
        self.assertEqual(result,{'userId':legacy_tests.USER,'email':'new@example.com','closure':closure})
        self.assertNotIn(legacy_tests.TOKEN,str(result))
        for state in ('active','suspended','deleted'):
            http=self.provider(snapshot(state))
            with self.subTest(state=state),self.assertRaises(Fault):
                Verify(configuration(),http).closure_authority(legacy_tests.TOKEN,legacy_tests.OTHER)
            self.assertEqual(http.call.call_count,2)

    def test_closure_identity_does_not_relax_normal_access_or_nonclosing_states(self):
        for state in ('closing', 'suspended', 'deleted'):
            http = self.provider(snapshot(state))
            with self.subTest(state=state), self.assertRaises(Fault):
                Verify(configuration(), http).identity(legacy_tests.TOKEN)
            self.assertEqual(http.call.call_count, 2)
        for state in ('suspended', 'deleted'):
            http = self.provider(snapshot(state))
            with self.subTest(state=state), self.assertRaises(Fault):
                Verify(configuration(), http).closure_identity(legacy_tests.TOKEN, legacy_tests.OTHER)
            self.assertEqual(http.call.call_count, 2)
        http = self.provider()
        Verify(configuration(), http).closure_identity(legacy_tests.TOKEN, legacy_tests.OTHER)
        self.assertEqual(http.call.call_count, 2)

    def test_closure_identity_rejects_another_inventory_and_malformed_approval(self):
        changes = [{'inventory_id': legacy_tests.USER}, {'inventory_id': None}, {'state': 'closed'},
                   {'state': 'confirmation_required'}, {'balance_unit': 'tokens'}, {'units_per_credit': 1000000},
                   {'action_id': None}, {'action_id': 'bad'}, {'scope': 'all'}, {'confirmed_credit_units': 1},
                   {'confirmed_credit_units': '9223372036854775808'}, {'confirmed_credit_units': '-1'},
                   {'confirmed_at': None}, {'confirmed_at': '2026-10-10'}, {'blockers': [None]},
                   {'blockers': ['new_unknown_blocker']}, {'blockers': ['legal_hold', 'legal_hold']},
                   {'unexpected': True}]
        for change in changes:
            http = self.provider(snapshot('closing'))
            http.call.side_effect = list(http.call.side_effect) + [(200, {}, closing_snapshot() | change)]
            with self.subTest(change=change), self.assertRaises(Fault):
                Verify(configuration(), http).closure_identity(legacy_tests.TOKEN, legacy_tests.OTHER)
            self.assertEqual(http.call.call_count, 3)

    def test_closure_provider_outage_never_admits_or_retries_another_origin(self):
        for status in (408, 429, 503, True, '200', None, 401, 403):
            http = self.provider(snapshot('closing'))
            http.call.side_effect = list(http.call.side_effect) + [(status, {}, closing_snapshot())]
            with self.subTest(status=status), self.assertRaises(Fault):
                Verify(configuration(), http).closure_identity(legacy_tests.TOKEN, legacy_tests.OTHER)
            self.assertEqual(http.call.call_count, 3)

    def test_closure_rejects_legacy_target_or_invalid_id_before_network(self):
        for config, inventory_id in [(legacy_tests.configuration(), legacy_tests.OTHER),
                                      (configuration(), 'bad'), (configuration(), None)]:
            http = Mock()
            with self.subTest(inventory_id=inventory_id), self.assertRaises(Fault):
                Verify(config, http).closure_identity(legacy_tests.TOKEN, inventory_id)
            http.call.assert_not_called()


if __name__ == '__main__':
    unittest.main()
