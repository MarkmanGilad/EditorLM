"""Configuration and redacted CLI tests; no connections or provider requests."""
from contextlib import redirect_stdout
import io
import json
import unittest
from unittest.mock import Mock, patch

from trial_retention_main import configured_worker, main


ENV = {
    'EDITORLM_ACCOUNT_DEPLOYMENT': 'credits-new-azure',
    'SUPABASE_URL': 'https://' + 'a' * 20 + '.supabase.co',
    'EDITORLM_ACCOUNT_ORIGIN': 'https://billing-test.editorlm.com',
    'EDITORLM_PAYMENT_ENVIRONMENT': 'sandbox',
    'EDITORLM_TRIAL_NOTICE_DATABASE_URL': 'synthetic-dsn-never-connected',
    'EDITORLM_TRIAL_NOTICE_RESEND_KEY': 're_synthetic_only_key',
    'EDITORLM_TRIAL_NOTICE_FROM': 'alerts@example.invalid',
    'EDITORLM_TRIAL_NOTICE_REPLY_TO': 'reply@example.invalid',
}


class TrialMainTests(unittest.TestCase):
    def test_configuration_needs_no_paddle_key_or_operator_recipient(self):
        with patch('trial_retention_main.TrialRetentionStore') as factory:
            factory.side_effect = lambda dsn, config: Mock(target=config.target)
            worker = configured_worker(ENV)
            worker.store.verify_authority.assert_called_once_with()
            self.assertEqual(worker.configuration.recipient, ENV['EDITORLM_TRIAL_NOTICE_FROM'])
            self.assertNotIn('EDITORLM_PADDLE_CONFIGURATION', ENV)

    def test_wrong_deployment_missing_credentials_or_borrowed_settings_fail(self):
        for key in ('EDITORLM_ACCOUNT_DEPLOYMENT', 'SUPABASE_URL', 'EDITORLM_TRIAL_NOTICE_RESEND_KEY',
                    'EDITORLM_TRIAL_NOTICE_FROM', 'EDITORLM_TRIAL_NOTICE_REPLY_TO'):
            with patch('trial_retention_main.TrialRetentionStore') as factory:
                with self.assertRaises(ValueError): configured_worker(ENV | {key: ''})
                factory.assert_not_called()

    def test_unresolved_previous_mail_is_attention_even_with_no_new_job(self):
        for unresolved, expected in ((0, 0), (1, 1)):
            worker = Mock()
            worker.run_monitored.return_value = {'status': 'healthy' if not unresolved else 'attention',
                'notices': {}, 'unresolved': unresolved, 'pending': 0}
            output = io.StringIO()
            with patch('trial_retention_main.sys.argv', ['trial_retention_main.py']), \
                    patch('trial_retention_main.job_environment', return_value=ENV), \
                    patch('trial_retention_main.configured_worker', return_value=worker), redirect_stdout(output):
                self.assertEqual(main(), expected)
            self.assertEqual(json.loads(output.getvalue())['status'], 'healthy' if not unresolved else 'attention')
            worker.run_monitored.assert_called_once_with()
            worker.run_once.assert_not_called()

    def test_logs_never_include_configuration_or_exception_and_arguments_are_rejected(self):
        for args in (['trial_retention_main.py'], ['trial_retention_main.py', 'anything']):
            output = io.StringIO()
            with patch('trial_retention_main.sys.argv', args), \
                    patch('trial_retention_main.job_environment', side_effect=ValueError('secret@example.invalid dsn-secret')), \
                    redirect_stdout(output):
                self.assertEqual(main(), 1)
            self.assertEqual(json.loads(output.getvalue()), {'status': 'unavailable'})


if __name__ == '__main__': unittest.main()
