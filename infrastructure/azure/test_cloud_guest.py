"""Actual signed preparation + controller lease/report protocol, no live providers."""
import json
import os
from pathlib import Path
from unittest.mock import Mock, patch
import unittest
from urllib.parse import urlsplit

import requests
import test_workspace_release_broker as fixtures
from test_workspace_control import USER, OTHER
from cloud_release_contract import ReleaseError
from cloud_release_guest import Api, ORIGIN, prepare_guest
from cloud_release_installer import save_json
from workspace_http import Fault


class GuestPreparationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls): fixtures.BrokerTests.setUpClass()

    def setUp(self):
        self.b = fixtures.BrokerTests(); self.b.setUp()
        self.f = self.b.fixture; self.c = self.b.c
        self.runtime = self.f.base / 'guest-maintenance'; self.runtime.mkdir(mode=0o700)
        self.config_path = self.runtime / 'configuration.json'
        self.config = {'schemaVersion': 1, 'identity': self.c.updates.enroll(USER), 'vmId': OTHER,
                      'generation': 1, 'trustAnchor': self.f.anchor['public'],
                      'node': fixtures.fixtures.NODE, 'base': fixtures.fixtures.BASE, 'channel': 'sandbox'}
        save_json(self.config_path, self.config)
        self.b.storage.read_link.side_effect = lambda name, seconds: (
            'https://steditorlmtestc05ec920.blob.core.windows.net/releases/' + name + '?sp=r&spr=https&sr=b&sig=fixture')
        self.objects = dict(self.b.objects)
        for c in self.f.manifest['components']:
            self.objects['artifacts/' + c['artifact']['sha256']] = (self.f.base / (c['id'] + '.archive')).read_bytes()
        self.http = Mock(); self.http.post.side_effect = self.post
        self.blobs = Mock(); self.blobs.get.side_effect = self.get
        self.api = Api(self.http)
        self.lose = None

    def tearDown(self): self.b.tearDown()

    def response(self, body, status=200):
        response = Mock(); response.status_code = status; response.headers = {}
        response.iter_content.return_value = [body]
        context = Mock(); context.__enter__ = Mock(return_value=response); context.__exit__ = Mock(return_value=False)
        return context

    def post(self, url, **options):
        self.assertTrue(url.startswith(ORIGIN + '/api/editorlm/workspace/'))
        self.assertFalse(options['allow_redirects'])
        self.assertEqual(options['timeout'], (5, 15))
        action = url.rsplit('/', 1)[1]; token = options['headers']['Authorization'][7:]; body = options['json']
        try:
            if action == 'update-check': result = self.b.broker.poll(token, body)
            elif action == 'update-delivery': result = self.b.broker.delivery(token)
            else: result = self.c.updates.report(token, body)
        except Fault as error:
            return self.response(json.dumps({'error': error.code}).encode(), error.status)
        if self.lose == (action, body.get('phase')):
            self.lose = None
            raise requests.Timeout('fixture private transport detail')
        return self.response(json.dumps(result).encode())

    def get(self, url, **options):
        self.assertFalse(options['allow_redirects'])
        self.assertNotIn('headers', options)  # Never forward the maintenance credential to storage.
        return self.response(self.objects[urlsplit(url).path.removeprefix('/releases/')])

    def run_prepare(self, **changes):
        options = dict(runtime=self.runtime, software_root=self.f.root, release_state=self.f.state,
                       api=self.api, blob_session=self.blobs, machine_id=lambda: OTHER)
        options.update(changes)
        return prepare_guest(self.config_path, **options)

    def test_slow_artifact_renews_through_actual_authenticated_broker(self):
        import time
        now=[time.time()];self.c.updates.clock=lambda:now[0]
        original=self.get
        def slow(url,**options):
            result=original(url,**options)
            if '/artifacts/' in url:now[0]+=310
            return result
        self.blobs.get.side_effect=slow
        result=self.run_prepare(clock=lambda:now[0])
        self.assertEqual(result['status'],'prepared')
        deliveries=[call for call in self.http.post.call_args_list if call.args[0].endswith('/update-delivery')]
        self.assertEqual(len(deliveries),2)
        self.assertEqual(deliveries[0].kwargs['headers'],deliveries[1].kwargs['headers'])
        self.assertFalse(self.c.read(USER)['operation']['activationStarted'])
        self.assertFalse(self.c.updates.blocks_editor(self.c.read(USER)))
        for path,data in self.f.personal.items():self.assertEqual(Path(path).read_bytes(),data)

    def test_signed_preparation_preserves_active_software_and_user_state(self):
        before = {str(p): p.read_bytes() for p in self.f.root.rglob('*') if p.is_file()}
        result = self.run_prepare()
        self.assertEqual(result['status'], 'prepared')
        self.assertEqual(self.c.read(USER)['operation']['phase'], 'prepared')
        self.assertFalse(self.c.read(USER)['operation']['activationStarted'])
        self.assertFalse(self.c.updates.blocks_editor(self.c.read(USER)))
        for name, raw in before.items(): self.assertEqual(Path(name).read_bytes(), raw)
        for name, raw in self.f.personal.items(): self.assertEqual(Path(name).read_bytes(), raw)
        self.assertFalse((self.f.state / 'watermark.json').exists())
        attempt = json.loads((self.runtime / 'attempt.json').read_bytes())
        self.assertNotIn('pendingReport', attempt)
        self.assertNotIn('sig=', json.dumps(attempt))
        self.assertNotIn(self.config['identity'], json.dumps(attempt))
        self.assertNotIn('ticket', result)
        if os.name != 'nt':
            self.assertEqual((self.runtime / 'attempt.json').stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.run_prepare(), result)
        self.assertEqual(self.c.read(USER)['operation']['reportNumber'], 2)

    def test_lost_initial_response_and_lost_report_acknowledgements_resume_idempotently(self):
        for loss in [('update-check', None), ('update-report', 'downloading'), ('update-report', 'prepared')]:
            self.lose = loss
            # Each fixture retry shares its actual controller state; progress is
            # deliberately not reset to hide an interrupted transition.
            if loss[1] == 'prepared':
                self.lose = loss
            with self.assertRaisesRegex(ReleaseError, 'maintenance_service_unavailable'):
                self.run_prepare()
        self.assertEqual(self.run_prepare()['status'], 'prepared')
        self.assertEqual(self.c.read(USER)['operation']['reportNumber'], 2)

    def test_replaced_machine_and_linked_configuration_fail_before_network(self):
        with self.assertRaisesRegex(ReleaseError, 'maintenance_machine_changed'):
            self.run_prepare(machine_id=lambda: USER)
        self.http.post.assert_not_called()
        other = self.runtime / 'real.json'; self.config_path.rename(other); self.config_path.symlink_to(other)
        with self.assertRaisesRegex(ReleaseError, 'linked_control_path'): self.run_prepare()
        self.http.post.assert_not_called()

    def test_tampered_archive_never_reports_prepared_or_changes_active_software(self):
        component = self.f.manifest['components'][0]
        self.objects['artifacts/' + component['artifact']['sha256']] += b'changed'
        with self.assertRaisesRegex(ReleaseError, 'release_download_oversize'): self.run_prepare()
        self.assertEqual(self.c.read(USER)['operation']['phase'], 'downloading')
        self.assertFalse((self.f.state / 'watermark.json').exists())
        self.assertFalse(list((self.f.root / '.release-cache').glob('*.part')))

    def test_redirect_and_oversized_api_response_are_rejected_without_secret_errors(self):
        self.http.post.side_effect = None
        self.http.post.return_value = self.response(b'', status=302)
        with self.assertRaisesRegex(ReleaseError, '^maintenance_request_rejected$'): self.run_prepare()
        self.http.post.return_value = self.response(b'x' * (128 * 1024 + 1))
        with self.assertRaisesRegex(ReleaseError, '^maintenance_response_invalid$'): self.run_prepare()
        self.blobs.get.assert_not_called()

    def test_unknown_pending_progress_is_not_overwritten_or_restarted(self):
        self.lose = ('update-report', 'downloading')
        with self.assertRaises(ReleaseError): self.run_prepare()
        record = self.c.read(USER); record['operation']['reportNumber'] += 2; self.c.save(record)
        before = (self.runtime / 'attempt.json').read_bytes()
        with self.assertRaisesRegex(ReleaseError, 'maintenance_progress_conflict'): self.run_prepare()
        self.assertEqual((self.runtime / 'attempt.json').read_bytes(), before)

    def test_personal_state_overlap_and_open_linux_credentials_are_rejected(self):
        with self.assertRaisesRegex(ReleaseError, 'maintenance_scope_invalid'):
            self.run_prepare(runtime=self.f.state)
        if os.name != 'nt':
            self.config_path.chmod(0o644)
            with self.assertRaisesRegex(ReleaseError, 'maintenance_state_permissions'): self.run_prepare()
            self.config_path.chmod(0o600); self.runtime.chmod(0o755)
            with self.assertRaisesRegex(ReleaseError, 'maintenance_state_permissions'): self.run_prepare()
            self.runtime.chmod(0o700)
        self.http.post.assert_not_called()

    def complete_attempt(self):
        self.run_prepare()
        path = self.runtime / 'attempt.json'
        attempt = json.loads(path.read_bytes())
        for phase in ['applying', 'complete']:
            body = {'phase': phase, 'reportNumber': attempt['reportNumber'] + 1,
                    'manifestSha256': attempt['manifestSha256']}
            attempt['pendingReport'] = body; save_json(path, attempt)
            self.c.updates.report(attempt['ticket'], body)
            if phase == 'applying':
                attempt.update(phase=phase, reportNumber=body['reportNumber'])
                attempt.pop('pendingReport'); save_json(path, attempt)
        # Deliberately model a lost final report ACK. ARM inspection is a
        # fixture here; the actual installed-state inspector has separate tests.
        self.c.azure.command = Mock(side_effect=self.b.inspection_response)
        return attempt

    def test_verified_completion_survives_lost_final_ack_and_check_response(self):
        attempt = self.complete_attempt()
        path = self.runtime / 'attempt.json'; pending = path.read_bytes()
        self.assertEqual(self.run_prepare(), {'status': 'verification_pending'})
        self.assertEqual(path.read_bytes(), pending)
        self.b.broker.reconcile(USER)
        self.lose = ('update-check', None)
        with self.assertRaisesRegex(ReleaseError, 'maintenance_service_unavailable'): self.run_prepare()
        self.assertEqual(path.read_bytes(), pending)
        self.assertEqual(self.run_prepare(), {'status': 'reconciled', 'phase': 'complete',
                                             'releaseId': attempt['releaseId']})
        self.assertEqual(json.loads(path.read_bytes()), {})
        receipt = (self.runtime / 'last-reconciled.json').read_text()
        self.assertNotIn(attempt['ticket'], receipt)
        self.assertNotIn(self.config['identity'], receipt)
        self.assertEqual(self.run_prepare(), {'status': 'current'})
        for name, raw in self.f.personal.items(): self.assertEqual(Path(name).read_bytes(), raw)

    def test_receipt_write_failure_retains_retryable_attempt(self):
        self.complete_attempt(); self.b.broker.reconcile(USER)
        path = self.runtime / 'attempt.json'; before = path.read_bytes()
        for failed_name in ['last-reconciled.json', 'attempt.json']:
            def fail_write(target, value):
                if target.name == failed_name:
                    raise OSError('fixture disk unavailable')
                save_json(target, value)
            with patch('cloud_release_guest.save_json', side_effect=fail_write):
                with self.assertRaises(OSError): self.run_prepare()
            self.assertEqual(path.read_bytes(), before)
        self.assertEqual(self.run_prepare()['status'], 'reconciled')

    def test_mismatched_or_unverified_completion_cannot_clear_attempt(self):
        attempt = self.complete_attempt(); self.b.broker.reconcile(USER)
        reply = self.b.broker.poll(self.config['identity'], {'ticket': attempt['ticket']})
        path = self.runtime / 'attempt.json'; before = path.read_bytes()
        original_api = self.api
        for key, value in [('vmId', USER), ('generation', 2), ('releaseId', 'different'),
                           ('manifestSha256', 'a' * 64), ('reportNumber', 99),
                           ('phase', 'deferred'), ('independentlyVerifiedAt', None)]:
            self.api = Mock(); self.api.call.return_value = {**reply, key: value}
            with self.subTest(key=key), self.assertRaises(ReleaseError): self.run_prepare()
            self.assertEqual(path.read_bytes(), before)
        self.api = original_api
        self.assertEqual(self.run_prepare()['status'], 'reconciled')


if __name__ == '__main__': unittest.main()
