"""Worker startup isolation and secret-safe CLI output, without external I/O."""
from contextlib import redirect_stdout
import io
import json
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import httpx

from account_deployment import LEGACY_PROJECT
from paddle_api import PaddleAPI
from payment_store import PaymentStore
from payment_worker_main import configured_worker, main
from test_account_deployment import TARGET
from test_paddle_api import KEY


class WorkerStartupTests(unittest.TestCase):
    def setUp(self):
        self.environment = {
            'EDITORLM_ACCOUNT_DEPLOYMENT': 'credits-new-azure', 'SUPABASE_URL': TARGET.supabase_origin,
            'EDITORLM_ACCOUNT_ORIGIN': TARGET.web_origin,
            'EDITORLM_PADDLE_CONFIGURATION': json.dumps({'environment': 'sandbox', 'api_key': KEY}),
            'EDITORLM_PAYMENT_DATABASE_URL': 'host=db.' + TARGET.project_ref
                + '.supabase.co dbname=postgres user=synthetic_payment password=synthetic_only sslmode=verify-full',
        }

    def test_worker_needs_no_website_credentials_and_verifies_database_before_api_creation(self):
        order = []
        def verified(_):
            order.append('database')
        def create_api(configuration):
            self.assertEqual(order, ['database'])
            order.append('api')
            return PaddleAPI(configuration, transport=httpx.MockTransport(lambda _: self.fail('unexpected provider request')))
        with patch.object(PaymentStore, 'verify_authority', verified), patch('payment_worker_main.PaddleAPI', side_effect=create_api):
            worker = configured_worker(self.environment)
        self.addCleanup(worker.api.close)
        self.assertEqual(order, ['database', 'api'])
        self.assertEqual(worker.store.target, worker.api.configuration.target)
        self.assertIsNone(worker.api.configuration.client_token)

    def test_wrong_deployment_database_or_paddle_environment_fails_before_network(self):
        base_dsn = self.environment['EDITORLM_PAYMENT_DATABASE_URL']
        variants = [
            {'EDITORLM_ACCOUNT_DEPLOYMENT': 'legacy'},
            {'SUPABASE_URL': 'https://' + LEGACY_PROJECT + '.supabase.co'},
            {'EDITORLM_PAYMENT_DATABASE_URL': ''},
            {'EDITORLM_PAYMENT_DATABASE_URL': base_dsn.replace('verify-full', 'require')},
            {'EDITORLM_PAYMENT_DATABASE_URL': base_dsn.replace(TARGET.project_ref, 'z' * 20)},
            {'EDITORLM_PADDLE_CONFIGURATION': json.dumps({'environment': 'live', 'api_key': KEY})},
            {'EDITORLM_ACCOUNT_ORIGIN': 'http://localhost'},
        ]
        with patch.object(PaymentStore, 'verify_authority') as database, patch('payment_worker_main.PaddleAPI') as api:
            for changes in variants:
                with self.subTest(changes=list(changes)), self.assertRaises(ValueError):
                    configured_worker(self.environment | changes)
            database.assert_not_called()
            api.assert_not_called()

    def test_missing_provider_configuration_and_excess_database_authority_cannot_start(self):
        with patch('payment_worker_main.PaddleAPI') as api:
            environment = dict(self.environment)
            del environment['EDITORLM_PADDLE_CONFIGURATION']
            with self.assertRaises(ValueError):
                configured_worker(environment)
            with patch.object(PaymentStore, 'verify_authority', side_effect=ValueError('payment_worker_authority_invalid')):
                with self.assertRaises(ValueError):
                    configured_worker(self.environment)
            api.assert_not_called()

    def test_batch_result_is_aggregate_and_client_always_closes(self):
        worker = SimpleNamespace(run_once=Mock(return_value={'settled': 1, 'retry': 1}), api=SimpleNamespace(close=Mock()))
        output = io.StringIO()
        with patch('payment_worker_main.configured_worker', return_value=worker), patch('sys.argv', ['worker']), redirect_stdout(output):
            self.assertEqual(main(), 0)
        self.assertEqual(json.loads(output.getvalue()), {'status': 'completed', 'events': {'settled': 1, 'retry': 1}})
        worker.api.close.assert_called_once_with()

    def test_runtime_error_and_cleanup_failure_never_print_secrets(self):
        worker = SimpleNamespace(run_once=Mock(side_effect=RuntimeError('synthetic secret provider response')),
                                 api=SimpleNamespace(close=Mock(side_effect=RuntimeError('synthetic password'))))
        output = io.StringIO()
        with patch('payment_worker_main.configured_worker', return_value=worker), patch('sys.argv', ['worker']), redirect_stdout(output):
            self.assertEqual(main(), 1)
        self.assertEqual(output.getvalue(), '{"status": "unavailable"}\n')
        worker.api.close.assert_called_once_with()

    def test_unexpected_command_arguments_cannot_start_or_expose_input(self):
        output = io.StringIO()
        with patch('payment_worker_main.configured_worker') as factory, patch('sys.argv', ['worker', 'synthetic secret']), redirect_stdout(output):
            self.assertEqual(main(), 1)
        factory.assert_not_called()
        self.assertEqual(output.getvalue(), '{"status": "unavailable"}\n')


if __name__ == '__main__':
    unittest.main()
