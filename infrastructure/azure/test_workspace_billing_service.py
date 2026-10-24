"""Loopback-only service lifecycle tests; cloud clients are synthetic."""
from contextlib import redirect_stdout
import hashlib
import http.client
import io
import json
import threading
import unittest
from unittest.mock import Mock, patch

import test_workspace_billing_runtime as runtime_tests
from workspace_billing_service import BillingServer, main, preflight, serve
from workspace_control import Fault


class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.fixture = runtime_tests.RuntimeTests()
        self.addCleanup(self.fixture.doCleanups); self.fixture.setUp()
        self.control = self.fixture.make()
        self.stop = threading.Event(); self.listening = threading.Event()
        self.errors = []; self.worker = None; self.server = None

    def start(self):
        case = self
        class TestServer(BillingServer):
            def serve_forever(self, **kwargs):
                case.listening.set()
                return super().serve_forever(**kwargs)
        def factory(address, control):
            self.server = TestServer(address, control)
            return self.server
        def run():
            try: serve(self.control, self.stop, address=('127.0.0.1', 0), server_factory=factory)
            except BaseException as error: self.errors.append(error)
        self.worker = threading.Thread(target=run)
        self.worker.start(); self.addCleanup(self.finish)
        self.assertTrue(self.listening.wait(3))

    def finish(self):
        self.stop.set(); self.worker.join(5)
        self.assertFalse(self.worker.is_alive()); self.assertEqual(self.errors, [])

    def request(self, method, path, body=None, headers=None):
        client = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=3)
        try:
            client.request(method, path, body=None if body is None else json.dumps(body),
                headers={'Authorization': 'Bearer ' + 't' * 43, 'Content-Type': 'application/json', **(headers or {})})
            response = client.getresponse()
            return response.status, response.read()
        finally: client.close()

    def test_reuses_authenticated_http_contract_and_closes_all_threads(self):
        entry = self.enterContext(patch.object(self.control.billing_entry, 'prepare', return_value={'status': 'pending'}))
        self.start()
        self.assertEqual(self.request('POST', '/api/editorlm/workspace', {})[0], 200)
        entry.assert_called_once_with('t' * 43)
        self.assertEqual(self.request('POST', '/api/editorlm/workspace', {}, {'Origin': 'https://example.com'})[0], 403)
        self.assertEqual(self.request('POST', '/api/editorlm/workspace', {'userId': 'another'})[0], 400)
        self.assertEqual(self.request('GET', '/unrecognized')[0], 404)
        self.assertEqual(entry.call_count, 1)
        self.finish()
        self.assertEqual(self.server.fileno(), -1)
        self.assertFalse(self.control.lifecycle_manager.thread.is_alive())
        self.assertEqual(self.control._http_active, 0)

    def test_update_routes_require_separately_enrolled_machine_credentials(self):
        self.start()
        for suffix,body in (('update-check',{}),('update-delivery',{}),
                            ('update-report',{'reportNumber':1,'phase':'downloading','manifestSha256':'a'*64})):
            with self.subTest(route=suffix):
                status,raw=self.request('POST','/api/editorlm/workspace/'+suffix,body)
                self.assertEqual(status,403)
                self.assertNotIn(b't'*43,raw)
        self.fixture.storage.read.assert_not_called()
        self.fixture.storage.read_link.assert_not_called()
        self.assertEqual(self.fixture.azure.mock_calls,[])
        self.assertEqual(self.control.records(),[])
        self.finish()
        self.assertEqual(self.control._http_active,0)

    def test_storage_status_is_owner_bound_empty_body_read_without_wake_or_closure(self):
        self.start()
        with patch.object(self.control.billing_entry,'storage_status',return_value={'state':'not-required'}) as read, \
                patch.object(self.control.billing_entry,'prepare',side_effect=AssertionError('must not wake')):
            route='/api/editorlm/workspace/storage-status'
            self.assertEqual(self.request('POST',route,{})[0],200)
            read.assert_called_once_with('t'*43)
            for body in ({'userId':'another'},{'targetGiB':48},{'state':'applied'}):
                self.assertEqual(self.request('POST',route,body)[0],400)
            for headers in ({'Origin':'https://other.invalid'},{'Cookie':'session=forged'}):
                self.assertEqual(self.request('POST',route,{},headers)[0],403)
            self.assertEqual(read.call_count,1)
        self.assertEqual(self.control._requests,0)
        from workspace_billing import BillingStateError
        with patch.object(self.control.billing_entry,'storage_status',side_effect=BillingStateError('private record')):
            code,body=self.request('POST','/api/editorlm/workspace/storage-status',{})
        self.assertEqual(code,503);self.assertNotIn(b'private record',body)
        self.assertEqual(self.control._requests,0)

    def test_billing_status_route_requires_owner_token_empty_body_and_never_wakes(self):
        self.start()
        route='/api/editorlm/workspace/billing-status'
        with patch.object(self.control.billing_entry,'billing_status',return_value={'power':'unknown'}) as read, \
                patch.object(self.control.billing_entry,'prepare',side_effect=AssertionError('must not wake')):
            self.assertEqual(self.request('POST',route,{})[0],200)
            read.assert_called_once_with('t'*43)
            self.assertEqual(self.request('POST',route,{'userId':'another'})[0],400)
            for headers in ({'Origin':'https://other.invalid'},{'Cookie':'session=forged'}):
                self.assertEqual(self.request('POST',route,{},headers)[0],403)
            self.assertEqual(read.call_count,1)
        self.assertEqual(self.control._requests,0)

    def test_owner_stop_is_bearer_only_empty_body_and_does_not_accept_stop_authority_from_browser(self):
        self.start();route='/api/editorlm/workspace/owner-stop'
        with patch.object(self.control.billing_entry,'owner_stop',return_value={'action':'accepted'}) as stop, \
                patch.object(self.control.billing_entry,'prepare',side_effect=AssertionError('must not wake')):
            self.assertEqual(self.request('POST',route,{})[0],200)
            stop.assert_called_once_with('t'*43)
            for body in ({'userId':'another'},{'force':True},{'reason':'owner'},{'ownerStop':{}}):
                self.assertEqual(self.request('POST',route,body)[0],400)
            for headers in ({'Origin':'https://other.invalid'},{'Cookie':'session=forged'}):
                self.assertEqual(self.request('POST',route,{},headers)[0],403)
            self.assertEqual(stop.call_count,1)
        self.assertEqual(self.control._requests,0)
        from workspace_billing import BillingStateError
        with patch.object(self.control.billing_entry,'owner_stop',side_effect=BillingStateError('private binding')):
            code,body=self.request('POST',route,{})
            self.assertEqual(code,503);self.assertNotIn(b'private binding',body)

    def test_inventory_route_accepts_only_operation_id_and_uses_runtime_delivery(self):
        from uuid import uuid4
        operation = str(uuid4())
        self.start()
        with patch.object(self.control.billing_closure_delivery, 'prepare', return_value={'id': operation}) as deliver:
            route = '/api/editorlm/workspace/closure-inventory'
            self.assertEqual(self.request('POST', route, {'inventory_id': operation})[0], 200)
            deliver.assert_called_once_with('t' * 43, operation)
            for extra in ({'account_id': operation}, {'resources': []}, {'observed_at': 'now'}):
                self.assertEqual(self.request('POST', route, {'inventory_id': operation} | extra)[0], 400)
            for headers in ({'Origin': 'https://example.invalid'}, {'Cookie': 'session=fake'}):
                self.assertEqual(self.request('POST', route, {'inventory_id': operation}, headers)[0], 403)
            self.assertEqual(deliver.call_count, 1)
            self.assertEqual(self.control._requests, 0)
        self.finish()

    def test_unprovisioned_inventory_over_http_recovers_after_closing_with_real_collector_and_client(self):
        self._empty_inventory_over_http(False)

    def test_execution_route_accepts_only_inventory_and_maps_failures(self):
        from uuid import uuid4
        from workspace_billing import BillingConflict,BillingDenied,BillingUnavailable
        operation=str(uuid4());route='/api/editorlm/workspace/closure-execute'
        self.start()
        with patch.object(self.control.billing_closure_runner,'step',return_value={'state':'pending'}) as run:
            status,body=self.request('POST',route,{'inventory_id':operation})
            self.assertEqual(status,200);self.assertEqual(json.loads(body),{'state':'pending'})
            run.assert_called_once_with('t'*43,operation)
            for extra in ({'scope':'delete_documents'},{'account_id':operation},{'resources':[]}):
                self.assertEqual(self.request('POST',route,{'inventory_id':operation}|extra)[0],400)
            for headers in ({'Origin':'https://example.invalid'},{'Cookie':'session=fake'}):
                self.assertEqual(self.request('POST',route,{'inventory_id':operation},headers)[0],403)
            self.assertEqual(run.call_count,1)
            for error,status in ((BillingConflict('test'),409),(BillingDenied('test'),403),(BillingUnavailable('test'),503)):
                run.side_effect=error
                self.assertEqual(self.request('POST',route,{'inventory_id':operation})[0],status)
                self.assertEqual(self.control._requests,0)
        self.finish()

    def test_initial_entry_inventory_over_http_recovers_after_closing_with_real_collector_and_client(self):
        self._empty_inventory_over_http(True)

    def _empty_inventory_over_http(self, initial_entry):
        from copy import deepcopy
        from datetime import datetime, timedelta
        from uuid import uuid4
        from test_workspace_closure_unprovisioned import UnprovisionedTests, EMAIL
        from test_workspace_billing_identity import snapshot, closing_snapshot
        from workspace_control import Verify
        from workspace_billing_client import MachineBillingClient
        evidence = UnprovisionedTests()
        evidence.setUp(); self.addCleanup(evidence.doCleanups)
        self.control.coder = evidence.c.coder
        self.control.azure.list_billing_resources = evidence.azure
        owner = runtime_tests.USER
        if initial_entry:
            self.control.billing_entry.request(owner, EMAIL)
        original_record = self.control.read(owner)
        operation = str(uuid4())
        state = {'value': 'active'}
        identity_http = Mock()
        def identity(method, url, **kwargs):
            self.assertEqual(kwargs['headers']['Authorization'], 'Bearer ' + 't' * 43)
            self.assertTrue(url.startswith('https://' + 'a' * 20 + '.supabase.co/'))
            if url.endswith('/auth/v1/user'):
                return 200, {}, {'id': owner, 'email': EMAIL, 'email_confirmed_at': '2026-10-10'}
            if url.endswith('/get_current_editorlm_credit_billing'):
                return 200, {}, snapshot(state['value'])
            self.assertTrue(url.endswith('/get_current_editorlm_credit_closure'))
            return 200, {}, closing_snapshot(operation)
        identity_http.call.side_effect = identity
        self.control.verify = Verify(self.fixture.config, identity_http)
        outbound = Mock(); sent = []
        def account(method, url, **kwargs):
            self.assertEqual((method, url), ('POST', 'https://test-account.editorlm.com/internal/cloud-provisioning/closure-inventory'))
            self.assertEqual(kwargs['headers']['X-EditorLM-Owner-Authorization'], 'Bearer ' + 't' * 43)
            self.assertEqual(kwargs['headers']['Authorization'], 'Bearer ' + 'c' * 43)
            payload = kwargs['body']; sent.append(deepcopy(payload))
            self.assertEqual((payload['workspace_id'], payload['binding_revision'], payload['resources']), (None, 0, []))
            if len(sent) == 1: raise Fault('synthetic_lost_reply')
            receipt = {'account_id': owner, 'controller_id': runtime_tests.CONTROLLER, 'workspace_id': None,
                       'binding_revision': 0, 'id': operation, 'manifest_sha256': 'a' * 64,
                       'expires_at': (datetime.fromisoformat(payload['observed_at'].replace('Z', '+00:00')) + timedelta(minutes=10)).isoformat()}
            return 200, {'content-type': 'application/json'}, receipt
        outbound.call.side_effect = account
        self.control.billing_closure_delivery.client = MachineBillingClient('https://test-account.editorlm.com',
            'c' * 43, target='dedicated-test', http=outbound)
        self.start()
        route = '/api/editorlm/workspace/closure-inventory'
        self.assertEqual(self.request('POST', route, {'inventory_id': operation})[0], 503)
        state['value'] = 'closing'
        evidence.c.coder.call.reset_mock()
        response = self.request('POST', route, {'inventory_id': operation})
        self.assertEqual(response[0], 200)
        self.assertEqual(json.loads(response[1])['id'], operation)
        self.assertEqual(sent[0], sent[1]); evidence.c.coder.call.assert_not_called()
        replay = self.request('POST', route, {'inventory_id': operation})
        self.assertEqual(replay[0], response[0])
        self.assertEqual(json.loads(replay[1]), json.loads(response[1]))
        self.assertEqual(len(sent), 2)
        self.assertEqual(self.control.read(owner), original_record)
        with self.assertRaises(Fault): self.control.verify.identity('t' * 43)
        # Continue through the actual runtime, provider absence reader and
        # authenticated completion client. A lost account reply is replayed.
        completed=[]
        def completion(method,url,**kwargs):
            self.assertEqual((method,url),('POST','https://test-account.editorlm.com/internal/cloud-provisioning/closure-resources'))
            self.assertEqual(kwargs['headers']['X-EditorLM-Owner-Authorization'],'Bearer '+'t'*43)
            payload=kwargs['body'];completed.append(deepcopy(payload))
            self.assertEqual(payload['inventory_id'],operation);self.assertEqual(payload['results'],[])
            if len(completed)==1:raise Fault('synthetic_completion_reply_lost')
            return 200,{'content-type':'application/json'},dict(recorded=True,account_id=owner,
                controller_id=runtime_tests.CONTROLLER,action_id=payload['action_id'],inventory_id=operation)
        outbound.call.side_effect=completion
        self.control.billing_closure_execution.client=self.control.billing_closure_delivery.client
        execution='/api/editorlm/workspace/closure-execute'
        self.assertEqual(self.request('POST',execution,{'inventory_id':operation})[0],503)
        response=self.request('POST',execution,{'inventory_id':operation})
        self.assertEqual(response[0],200);self.assertTrue(json.loads(response[1])['recorded'])
        self.assertEqual(completed[0],completed[1]);self.assertEqual(len(completed),2)
        self.assertEqual(self.control.read(owner)['lifecycle'],'closed')
        self.assertFalse(self.control.read(owner)['computeReserved'])
        self.assertEqual(self.request('POST',execution,{'inventory_id':operation})[0],200)
        self.assertEqual(len(completed),2)
        self.finish()

    def test_drain_rejects_new_entry_but_keeps_guest_download_and_callback_reachable(self):
        self.start()
        active = threading.Event(); release = threading.Event()
        self.addCleanup(release.set)
        def work():
            active.set()
            if not release.wait(5): raise AssertionError('worker timed out')
        future = self.control.executor.submit(work); self.assertTrue(active.wait(3))
        self.stop.set(); self.assertTrue(self.control.lifecycle_manager.quiescing.wait(3))
        with patch.object(self.control, 'asset', return_value=b'synthetic-overlay') as asset, \
                patch.object(self.control.lifecycle_manager, 'confirm', return_value={'decision': 'commit'}) as confirm:
            self.assertEqual(self.request('POST', '/api/editorlm/workspace', {})[0], 503)
            self.assertEqual(self.request('GET', '/api/editorlm/workspace/assets'), (200, b'synthetic-overlay'))
            self.assertEqual(self.request('POST', '/api/editorlm/workspace/idle-ready', {'state': 'held'})[0], 200)
            asset.assert_called_once_with('t' * 43); confirm.assert_called_once_with('t' * 43, 'held')
        self.assertFalse(self.control.lifecycle_manager.shutdown.is_set())
        release.set(); self.finish(); future.result(1)

    def test_inflight_callback_finishes_before_resources_are_closed(self):
        active = threading.Event(); release = threading.Event()
        self.start(); self.addCleanup(release.set)
        def confirm(*_):
            active.set()
            if not release.wait(5): raise AssertionError('callback timed out')
            self.assertFalse(self.control._closed)
            return {'decision': 'cancel'}
        response = []; errors = []
        def call():
            try: response.append(self.request('POST', '/api/editorlm/workspace/idle-ready', {'state': 'busy'}))
            except BaseException as error: errors.append(error)
        with patch.object(self.control.lifecycle_manager, 'confirm', side_effect=confirm):
            caller = threading.Thread(target=call); caller.start()
            self.assertTrue(active.wait(3)); self.stop.set()
            self.assertTrue(self.control.lifecycle_manager.shutdown.wait(3))
            self.assertTrue(self.worker.is_alive()); self.assertFalse(self.control._closed)
            release.set(); caller.join(3); self.assertFalse(caller.is_alive())
            self.finish()
        self.assertEqual(errors, []); self.assertEqual(response[0][0], 200)

    def test_bind_failure_releases_controller_and_no_scheduler_started(self):
        with self.assertRaises(OSError):
            serve(self.control, self.stop, server_factory=Mock(side_effect=OSError('synthetic bind failure')))
        self.assertTrue(self.control._closed); self.assertIsNone(self.control.lifecycle_manager.thread)
        self.fixture.make()

    def test_listener_failure_stops_scheduler_and_is_reported(self):
        server = Mock(); server.serve_forever.side_effect = RuntimeError('synthetic listener failure')
        with self.assertRaisesRegex(Fault, 'listener_failed'):
            serve(self.control, self.stop, server_factory=Mock(return_value=server))
        self.assertTrue(self.control._closed); server.server_close.assert_called_once()
        self.assertFalse(self.control.lifecycle_manager.thread.is_alive())

    def test_scheduler_thread_start_failure_releases_server_and_controller(self):
        server = Mock()
        with patch('workspace_billing_lifecycle.threading.Thread.start', side_effect=RuntimeError('synthetic thread exhaustion')):
            with self.assertRaisesRegex(RuntimeError, 'synthetic thread exhaustion'):
                serve(self.control, self.stop, server_factory=Mock(return_value=server))
        self.assertTrue(self.control._closed); self.assertIsNone(self.control.lifecycle_manager.thread)
        server.server_close.assert_called_once(); server.serve_forever.assert_not_called()
        self.fixture.make()

    def test_unexpected_listener_return_is_not_a_successful_service_exit(self):
        server = Mock()
        with self.assertRaisesRegex(Fault, 'listener_failed'):
            serve(self.control, self.stop, server_factory=Mock(return_value=server))
        self.assertTrue(self.control._closed); server.server_close.assert_called_once()

    def test_non_loopback_listener_is_rejected(self):
        with self.assertRaises(ValueError): BillingServer(('0.0.0.0', 0), self.control)

    def files(self):
        f = self.fixture
        assets = f.folder / 'assets'; assets.mkdir()
        data = b'synthetic archive'
        (assets / 'workspace-overlay.tar.gz').write_bytes(data)
        (assets / 'install-workspace-overlay.sh').write_text('python3 - "$ARCHIVE"\n'
            '/opt/editorlm/code-server/lib/node /opt/editorlm/provision/cloud-folder-picker.cjs /opt/editorlm/code-server/lib/vscode /opt/editorlm\n'
            '# Coder is fixed\n')
        f.config['overlayHash'] = hashlib.sha256(data).hexdigest()
        node = f.folder / 'node'; node.write_bytes(b'synthetic executable'); node.chmod(0o700)
        config = f.folder / 'controller.json'; config.write_text(json.dumps(f.config)); config.chmod(0o600)
        credentials = f.folder / 'credentials.json'
        credentials.write_text(json.dumps({'billingToken': 'b' * 43, 'coderToken': 'c' * 43})); credentials.chmod(0o600)
        return ['--configuration', str(config), '--credentials', str(credentials), '--state', str(f.folder / 'unused-state')]

    def test_check_validates_files_without_clients_state_or_listener(self):
        args = self.files()
        output = io.StringIO()
        with patch('workspace_billing_service.BillingControl') as controller, redirect_stdout(output):
            self.assertEqual(main([*args, '--check']), 0)
            controller.assert_not_called()
        self.assertFalse((self.fixture.folder / 'unused-state').exists())
        self.assertIn('No service started', output.getvalue())
        self.assertNotIn('b' * 43, output.getvalue())

    def test_complete_current_overlay_crosses_all_admission_paths_with_bounded_size(self):
        from pathlib import Path
        import subprocess
        import sys
        import time
        from workspace_bootstrap import initial_script, MAX_OVERLAY_BYTES
        from workspace_billing_package import build
        self.files()
        source = Path(__file__).parent
        assets = self.fixture.folder / 'assets'
        overlay = assets / 'workspace-overlay.tar.gz'
        overlay.unlink()  # This test's synthetic archive only.
        subprocess.run([sys.executable, str(source / 'build-workspace-overlay.py'),
                        '--output', str(overlay)], check=True, capture_output=True)
        (assets / 'install-workspace-overlay.sh').write_bytes((source / 'install-workspace-overlay.sh').read_bytes())
        data = overlay.read_bytes()
        self.assertLessEqual(len(data), MAX_OVERLAY_BYTES)
        self.fixture.config['overlayHash'] = hashlib.sha256(data).hexdigest()
        self.control.configuration.update(self.fixture.config)
        nonce = 'n' * 43
        def asset():
            grant = self.control.download_root / (hashlib.sha256(nonce.encode()).hexdigest() + '.json')
            grant.write_text(json.dumps({'expiresAt': time.time() + 60}))
            return self.control.asset(nonce)
        def bootstrap():
            return initial_script(assets, self.fixture.config['overlayHash'], nonce,
                                  control_origin='https://test-cloud.editorlm.com')
        preflight(self.fixture.config)
        self.assertIn(self.fixture.config['overlayHash'], bootstrap())
        self.assertEqual(asset(), data)
        receipt = build(source, overlay, self.fixture.folder / 'complete-controller.tar.gz')
        self.assertEqual(receipt['overlaySha256'], self.fixture.config['overlayHash'])
        # Even a matching hash must not authorize an oversized archive.
        overlay.write_bytes(b'x' * (MAX_OVERLAY_BYTES + 1))
        self.fixture.config['overlayHash'] = hashlib.sha256(overlay.read_bytes()).hexdigest()
        self.control.configuration.update(self.fixture.config)
        with self.assertRaises(ValueError): preflight(self.fixture.config)
        with self.assertRaises(ValueError): bootstrap()
        with self.assertRaises(Fault): asset()
        rejected = self.fixture.folder / 'rejected-controller.tar.gz'
        with self.assertRaises(ValueError): build(source, overlay, rejected)
        self.assertFalse(rejected.exists())

    def test_preflight_failure_is_sanitized_and_does_not_construct_clients(self):
        args = self.files()
        overlay = self.fixture.folder / 'assets/workspace-overlay.tar.gz'; overlay.write_bytes(b'corrupt')
        with self.assertRaises(ValueError): preflight(self.fixture.config)
        output = io.StringIO()
        with patch('workspace_billing_service.BillingControl') as controller, redirect_stdout(output):
            self.assertEqual(main([*args, '--check']), 1); controller.assert_not_called()
        self.assertNotIn('b' * 43, output.getvalue()); self.assertNotIn('corrupt', output.getvalue())


if __name__ == '__main__': unittest.main()
