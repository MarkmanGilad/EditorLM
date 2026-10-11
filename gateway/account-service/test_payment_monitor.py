"""Independent monitor orchestration and startup with synthetic mail only."""
from contextlib import redirect_stdout
import io
import json
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import httpx

from payment_monitor import MonitorStore, PaymentMonitor
from payment_monitor_main import configured_monitor, main
from payment_notice import NoticeSender
from payment_store import PaymentStoreFault
from test_payment_notice import configuration, NOTICE, MAIL_ID


class MonitorTests(unittest.TestCase):
    def setUp(self):
        self.config = configuration()
        self.requests = []
        def respond(request):
            self.requests.append(request)
            return httpx.Response(200, json={'id': MAIL_ID})
        self.sender = NoticeSender(self.config, transport=httpx.MockTransport(respond))
        self.addCleanup(self.sender.close)
        self.store = Mock(target=self.config.target)
        self.job = {'token': 'eb000000-0000-4000-8000-000000000003', 'valid_for_seconds': 110, 'notice': NOTICE}

    def test_lost_claim_and_result_reply_cannot_start_an_unjournaled_or_second_send(self):
        self.store.call.side_effect = PaymentStoreFault()
        self.assertEqual(PaymentMonitor(self.store, self.sender).send_one(), 'uncertain')
        self.assertEqual(self.requests, [])
        self.store.call.side_effect = [self.job, PaymentStoreFault()]
        self.assertEqual(PaymentMonitor(self.store, self.sender).send_one(), 'uncertain')
        self.assertEqual(len(self.requests), 1)
        self.assertEqual(self.store.call.call_args.args[0], 'finish_notice')

    def test_stalled_claim_and_changed_route_do_not_send(self):
        self.store.call.return_value = self.job
        self.assertEqual(PaymentMonitor(self.store, self.sender, monotonic=iter([0, 111]).__next__).send_one(), 'expired')
        self.store.call.return_value = {'blocked': True}
        self.assertEqual(PaymentMonitor(self.store, self.sender).send_one(), 'blocked')
        self.assertEqual(self.requests, [])

    def test_monitor_refreshes_independently_and_has_no_payment_actions(self):
        health = {'healthy': False, 'conditions': 1, 'failed_notices': 0}
        self.store.call.side_effect = [{'recorded': True}, health, self.job, {'outcome': 'accepted'}, None, health, {'recorded': True}]
        result = PaymentMonitor(self.store, self.sender).run_once()
        self.assertEqual(result, {'health': health, 'notices': {'accepted': 1}})
        self.assertEqual([call.args[0] for call in self.store.call.call_args_list],
                         ['heartbeat', 'refresh', 'claim_notice', 'finish_notice', 'claim_notice', 'refresh', 'heartbeat'])
        self.assertEqual(self.store.call.call_args.args[-2:], (True, False))
        self.assertEqual(MonitorStore.actions, {'contract', 'refresh', 'claim_notice', 'finish_notice', 'heartbeat'})

    def test_failure_before_final_refresh_cannot_publish_healthy_completion(self):
        self.store.call.side_effect = [{'recorded': True}, PaymentStoreFault()]
        with self.assertRaises(PaymentStoreFault):
            PaymentMonitor(self.store, self.sender).run_once()
        self.assertEqual([call.args[0] for call in self.store.call.call_args_list], ['heartbeat', 'refresh'])

    def test_healthy_and_unknown_runs_report_distinct_status_and_new_run_ids(self):
        monitor = PaymentMonitor(self.store, self.sender)
        health = {'healthy': True, 'conditions': 0, 'failed_notices': 0}
        with patch.object(monitor, 'send_one', side_effect=['idle', 'unknown', 'idle']):
            for expected in (True, False):
                self.store.call.side_effect = [{'recorded': True}, health, health, {'recorded': True}]
                monitor.run_once()
                self.assertEqual(self.store.call.call_args.args[-2:], (True, expected))
        starts = [c.args[1] for c in self.store.call.call_args_list if c.args[0] == 'heartbeat' and not c.args[2]]
        self.assertEqual(len(set(starts)), 2)

    def test_lost_completion_receipt_is_unavailable_not_success(self):
        health = {'healthy': True}
        for reply in ({'recorded': False}, PaymentStoreFault()):
            with patch.object(PaymentMonitor, 'send_one', return_value='idle'):
                self.store.call.side_effect = [{'recorded': True}, health, health, reply]
                with self.assertRaises(PaymentStoreFault):
                    PaymentMonitor(self.store, self.sender).run_once()

    def environment(self):
        return {'EDITORLM_ACCOUNT_DEPLOYMENT': 'credits-new-azure', 'SUPABASE_URL': self.config.deployment.supabase_origin,
            'EDITORLM_ACCOUNT_ORIGIN': self.config.deployment.web_origin, 'EDITORLM_PAYMENT_ENVIRONMENT': 'sandbox',
            'EDITORLM_MONITOR_DATABASE_URL': 'host=db.' + self.config.deployment.project_ref
                + '.supabase.co dbname=postgres user=synthetic_monitor password=synthetic_only sslmode=verify-full',
            'EDITORLM_ALERT_RESEND_KEY': self.config.api_key, 'EDITORLM_ALERT_FROM': self.config.sender,
            'EDITORLM_ALERT_RECIPIENT': self.config.recipient, 'EDITORLM_ALERT_REPLY_TO': self.config.reply_to}

    def test_startup_checks_separate_database_authority_before_creating_mail_transport(self):
        order = []
        def check(_):
            order.append('database')
        def sender(config):
            self.assertEqual(order, ['database'])
            return self.sender
        with patch.object(MonitorStore, 'verify_authority', check), patch('payment_monitor_main.NoticeSender', side_effect=sender):
            monitor = configured_monitor(self.environment())
        self.assertEqual(monitor.store.role, 'editorlm_payment_monitor')
        for change in ({'EDITORLM_PAYMENT_ENVIRONMENT': 'test'}, {'EDITORLM_ALERT_RECIPIENT': ''},
                       {'EDITORLM_MONITOR_DATABASE_URL': ''}, {'EDITORLM_ACCOUNT_DEPLOYMENT': 'legacy'}):
            with self.subTest(change=change), patch('payment_monitor_main.NoticeSender') as factory, self.assertRaises(ValueError):
                configured_monitor(self.environment() | change)
            factory.assert_not_called()

    def test_cli_reports_health_failure_even_when_mail_was_accepted_and_closes_transport(self):
        monitor = SimpleNamespace(run_once=Mock(return_value={'health': {'healthy': False, 'conditions': 1,
            'failed_notices': 0}, 'notices': {'accepted': 1}}), sender=SimpleNamespace(close=Mock()))
        output = io.StringIO()
        with patch('payment_monitor_main.configured_monitor', return_value=monitor), patch('sys.argv', ['monitor']), redirect_stdout(output):
            self.assertEqual(main(), 1)
        self.assertEqual(json.loads(output.getvalue())['status'], 'attention')
        monitor.sender.close.assert_called_once_with()

    def test_cli_never_prints_secrets_or_ignores_delivery_uncertainty(self):
        for result in (RuntimeError('synthetic private key'), {'health': {'healthy': True, 'conditions': 0,
                            'failed_notices': 0}, 'notices': {'unknown': 1}}):
            run = Mock(side_effect=result) if isinstance(result, Exception) else Mock(return_value=result)
            monitor = SimpleNamespace(run_once=run, sender=SimpleNamespace(close=Mock()))
            output = io.StringIO()
            with patch('payment_monitor_main.configured_monitor', return_value=monitor), patch('sys.argv', ['monitor']), redirect_stdout(output):
                self.assertEqual(main(), 1)
            self.assertNotIn('private', output.getvalue())
            monitor.sender.close.assert_called_once_with()


if __name__ == '__main__':
    unittest.main()
