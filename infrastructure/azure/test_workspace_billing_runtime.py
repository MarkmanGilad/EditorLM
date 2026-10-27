"""Real controller assembly, admission races and resource ownership; no providers."""
from copy import deepcopy
import json
import os
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch

from test_workspace_billing import USER, WORKSPACE, CONTROLLER
from workspace_billing_identity import identity_target
from workspace_billing_runtime import BillingControl, checked_configuration, protected_json
from workspace_control import Coder, Fault
from workspace_target import target


class RuntimeTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.root = self.folder / 'records'
        selected = target({'deploymentTarget': 'dedicated-test'})
        self.config = {
            'deploymentTarget': 'dedicated-test', 'billingControllerId': CONTROLLER,
            'accountDeployment': {'name': 'credits-new-azure', 'projectRef': 'a' * 20,
                'origin': 'https://test-account.editorlm.com', 'ledgerUnit': 'microcredits'},
            'publishableKey': 'sb_publishable_fixture', 'skillsOrigin': 'https://test-skills.editorlm.com',
            'billingMachineSizes': {'standard': 'Standard_D2as_v5'}, 'templateId': WORKSPACE,
            'imageVersionId': selected.scope + '/providers/Microsoft.Compute/galleries/' + selected.gallery
                + '/images/editorlmWorkspace/versions/2.6.48',
            'sshPublicKey': 'ssh-ed25519 ' + 'a' * 44, 'overlayHash': 'a' * 64,
            'assets': str(self.folder / 'assets'), 'idleEnabled': False,
            'releaseBroker': {'trustAnchor': 'fixture-not-used', 'base': {'codeServer': '4.140.0', 'core': '2.6.48'},
                              'node': str(self.folder / 'node')}, 'activeLimit': 2}
        self.verify = Mock(credit_target=identity_target(self.config))
        self.azure = Mock(scope=selected.scope)
        self.coder = Mock(workspace_name='integration-workspace')
        self.client = Mock(origin='https://test-account.editorlm.com')
        self.storage = Mock()
        self.enterContext(patch('requests.sessions.Session.request', side_effect=AssertionError('network forbidden')))

    def test_warm_policy_is_explicit_and_disabled_catalog_cannot_create(self):
        self.assertNotIn('warmPool', checked_configuration(self.config))
        control = self.make()
        self.assertIsNone(control.warm_pool)
        self.assertFalse((self.root / 'warm-pool').exists())
        control.close()
        self.config['warmPool'] = dict(enabled=False, poolId=CONTROLLER, targetReady=1,
            maximumUnclaimed=1, slotTtlSeconds=600, expiresAtUs=2_000_000_000,
            resource='standard', allowedUsers=[USER])
        control = self.make()
        self.assertIsNotNone(control.warm_pool)
        self.assertEqual(control.warm_pool.pool.advance(), {'action':'disabled'})
        self.azure.call.assert_not_called()
        control.close()
        self.assertFalse(control.warm_pool.schedule())
        for change in ({'maximumUnclaimed':2},{'enabled':1},{'resource':'unknown'}):
            with self.assertRaises(ValueError):
                checked_configuration(dict(self.config,warmPool=self.config['warmPool'] | change))

    def test_enabled_warm_runtime_requires_an_immutable_release_and_no_network_in_preflight(self):
        pointer=dict(releaseId='synthetic-warm',highestSequence=1,manifestSha256='a'*64,
            manifestBlob='manifests/'+'b'*64+'.json',keyringBlobSha256='c'*64)
        with self.assertRaises(ValueError):checked_configuration(dict(self.config,warmPoolRelease=pointer))
        self.config['warmPool']=dict(enabled=True,poolId=CONTROLLER,targetReady=1,maximumUnclaimed=1,
            slotTtlSeconds=600,expiresAtUs=2_000_000_000,resource='standard',allowedUsers=[USER])
        with self.assertRaises(ValueError):checked_configuration(self.config)
        self.config['warmPoolRelease']=pointer
        self.assertEqual(checked_configuration(self.config)['warmPoolRelease'],pointer)
        control=self.make()
        self.assertIsNotNone(control.warm_pool.pool.guest_ready.cache)
        self.azure.call.assert_not_called()
        self.azure.command.assert_not_called()
        control.close()

    def test_warm_history_is_validated_before_starting_a_worker(self):
        from test_workspace_warm_pool_refresh import pointer
        with self.assertRaises(ValueError):
            checked_configuration(dict(self.config, warmPoolHistory=[]))
        self.config['warmPool'] = dict(enabled=True, poolId=CONTROLLER, targetReady=1, maximumUnclaimed=1,
            slotTtlSeconds=600, expiresAtUs=2_000_000_000, resource='standard', allowedUsers=[USER])
        self.config['warmPoolRelease'] = pointer(2, 'b')
        previous = dict(expiresAtUs=400_000_000, slotTtlSeconds=600, release=pointer(1, 'a'))
        self.config['warmPoolHistory'] = [previous]
        self.assertEqual(checked_configuration(self.config)['warmPoolHistory'], [previous])
        control = self.make()
        self.assertIsNotNone(control.warm_pool)
        self.azure.call.assert_not_called()
        self.azure.command.assert_not_called()
        control.close()
        for invalid in (None, [previous] * 2, [dict(previous, release=pointer(3, 'c'))],
                        [dict(previous, expiresAtUs=True)], [dict(previous, extra=True)]):
            with self.subTest(history=invalid), self.assertRaises(ValueError):
                checked_configuration(dict(self.config, warmPoolHistory=invalid))

    def test_release_base_uses_the_actual_signed_candidate_contract(self):
        from cloud_release_contract import validate_manifest
        from test_cloud_release import SignedReleaseTests
        signing = json.loads(Path(__file__).with_name('test-release-signing.json').read_bytes())
        self.config['releaseBroker']['base'] = signing['base']
        checked = checked_configuration(self.config)
        SignedReleaseTests.setUpClass()
        fixture = SignedReleaseTests(); fixture.setUp(); self.addCleanup(fixture.tearDown)
        validate_manifest(fixture.manifest, channel='sandbox', base=checked['releaseBroker']['base'])
        checked['releaseBroker']['base']['core'] = '0.0.0'
        self.assertEqual(self.config['releaseBroker']['base'], signing['base'])
        invalid = ['fixture', None, {}, {'core': '2.6.48'},
                   {**signing['base'], 'extra': '1.0.0'},
                   {**signing['base'], 'core': True}, {**signing['base'], 'core': '../2.6.48'},
                   {**signing['base'], 'codeServer': '4.140.0\n'}]
        for base in invalid:
            with self.subTest(base=base), self.assertRaises(ValueError):
                checked_configuration({**self.config, 'releaseBroker': {**self.config['releaseBroker'], 'base': base}})

    def test_optional_test_allowlist_is_explicit_nonempty_and_unique(self):
        config = {**self.config, 'allowedEmails': ['Owner@example.com']}
        self.assertEqual(checked_configuration(config)['allowedEmails'], ['Owner@example.com'])
        for emails in ([], ['owner@example.com', 'OWNER@example.com'], ['invalid'], 'owner@example.com', [None]):
            with self.subTest(emails=emails), self.assertRaises(ValueError):
                checked_configuration({**self.config, 'allowedEmails': emails})

    def test_software_cleanup_requires_explicit_flag_and_observation_policy(self):
        self.assertNotIn('softwareCleanupEnabled',checked_configuration(self.config))
        self.assertIs(checked_configuration(dict(self.config,softwareCleanupEnabled=False))['softwareCleanupEnabled'],False)
        with self.assertRaises(ValueError):checked_configuration(dict(self.config,softwareCleanupEnabled=True))
        config=dict(self.config,softwareRetention={'observationSeconds':600,'sampleSeconds':60})
        self.assertIs(checked_configuration(dict(config,softwareCleanupEnabled=True))['softwareCleanupEnabled'],True)
        with self.assertRaises(ValueError):checked_configuration(dict(config,softwareCleanupEnabled=1))

    def test_software_observation_policy_is_optional_and_explicit(self):
        self.assertNotIn('softwareRetention',checked_configuration(self.config))
        value={'observationSeconds':3600,'sampleSeconds':300}
        self.assertEqual(checked_configuration(dict(self.config,softwareRetention=value))['softwareRetention'],value)
        for invalid in ({},dict(value,sampleSeconds=True),dict(value,observationSeconds=0),dict(value,delete=True)):
            with self.assertRaises(ValueError):checked_configuration(dict(self.config,softwareRetention=invalid))

    def test_update_enrollment_allowlist_is_optional_explicit_and_canonical(self):
        self.assertNotIn('updateTestUsers',checked_configuration(self.config))
        for users in ([],[USER]):
            self.assertEqual(checked_configuration({**self.config,'updateTestUsers':users})['updateTestUsers'],users)
        for users in (None,USER,[USER,USER],[{}],['invalid'],[True]):
            with self.subTest(users=users),self.assertRaises(ValueError):
                checked_configuration({**self.config,'updateTestUsers':users})

    def test_update_activation_is_separately_allowlisted_and_limited_to_initial_wave(self):
        self.assertNotIn('updateActivationTestUsers',checked_configuration(self.config))
        config={**self.config,'updateTestUsers':[USER]}
        self.assertEqual(checked_configuration({**config,'updateActivationTestUsers':[USER]})['updateActivationTestUsers'],[USER])
        for users in (None,USER,[USER,USER],['invalid'],[True]):
            with self.subTest(users=users),self.assertRaises(ValueError):
                checked_configuration({**config,'updateActivationTestUsers':users})
        with self.assertRaises(ValueError):checked_configuration({**self.config,'updateActivationTestUsers':[USER]})
        from uuid import uuid4
        users=[str(uuid4()) for _ in range(6)]
        with self.assertRaises(ValueError):checked_configuration({**self.config,'updateTestUsers':users,'updateActivationTestUsers':users})

    def test_replacement_is_separate_opt_in_and_bounded_to_five_accounts(self):
        self.assertNotIn('replacementTestUsers', checked_configuration(self.config))
        for users in ([], [USER]):
            self.assertEqual(checked_configuration(dict(self.config, replacementTestUsers=users))['replacementTestUsers'], users)
        from uuid import uuid4
        for users in (None, USER, [USER, USER], ['invalid'], [True], [str(uuid4()) for _ in range(6)]):
            with self.subTest(users=users), self.assertRaises(ValueError):
                checked_configuration(dict(self.config, replacementTestUsers=users))

    def make(self, **changes):
        args = dict(verifier=self.verify, azure=self.azure, coder=self.coder,
                    client=self.client, storage=self.storage)
        args.update(changes)
        control = BillingControl(self.config, self.root, **args)
        self.addCleanup(control.close)
        return control

    def test_startup_helper_is_optional_and_requires_explicit_owner_policy(self):
        self.assertNotIn('coderStartupHelper',checked_configuration(self.config))
        helper={'organizationId':WORKSPACE,'operatorId':CONTROLLER,'owners':{USER:'owner@example.invalid'}}
        config={**self.config,'allowedEmails':['owner@example.invalid'],'coderStartupHelper':helper}
        self.assertEqual(checked_configuration(config)['coderStartupHelper'],helper)
        for invalid in (None,False,{},dict(helper,owners={USER:'other@example.invalid'})):
            with self.subTest(invalid=invalid),self.assertRaises((ValueError,Fault)):
                checked_configuration(dict(config,coderStartupHelper=invalid))

    def test_explicit_helper_uses_scoped_coder_token_and_closes_its_client(self):
        self.config.update(allowedEmails=['owner@example.invalid'],coderStartupHelper={
            'organizationId':WORKSPACE,'operatorId':CONTROLLER,'owners':{USER:'owner@example.invalid'}})
        with patch('workspace_coder_startup.StartupCoder',return_value=self.coder) as factory:
            control=self.make(coder=None,coder_token='scoped-fixture-'+'x'*32)
            factory.assert_called_once_with(control.configuration,token='scoped-fixture-'+'x'*32,token_provider=None)
            control.close();self.coder.http.session.close.assert_called_once()

    def test_project_copy_uses_only_new_account_rpc_and_closes_expiry_worker(self):
        from test_cloud_transfers import (FakeVerify, FakeStorage, SENDER_TOKEN, RECIPIENT_TOKEN,
            ADMIN_TOKEN, SENDER, RECIPIENT, RECIPIENT_EMAIL, RECIPIENT_RPC, ADMIN)
        verify, storage = FakeVerify(), FakeStorage()
        verify.credit_target = identity_target(self.config)
        prefix = 'https://' + self.config['accountDeployment']['projectRef'] + '.supabase.co/rest/v1/rpc/'
        calls = []
        def rpc(method, url, **kwargs):
            calls.append(url)
            mapping = {prefix + 'resolve_editorlm_transfer_recipient': RECIPIENT_RPC,
                       prefix + 'get_editorlm_admin_context': ADMIN}
            self.assertIn(url, mapping)
            return verify.rpc(method, mapping[url], **kwargs)
        verify.http.call.side_effect = rpc
        c = self.make(verifier=verify, transfer_storage=storage)
        with patch.object(c.lifecycle_manager, 'tick'):
            c.start()
            self.assertTrue(c.transfers.thread.is_alive())
            result = c.transfer('create', SENDER_TOKEN, {'projectName': 'Shared fixture', 'bytes': 10,
                                                       'recipientEmail': RECIPIENT_EMAIL})
            transfer_id = result['transfer']['id']; blob = transfer_id + '/project.zip'
            self.assertEqual(c.transfers.read(transfer_id)['senderUserId'], SENDER)
            self.assertEqual(c.transfers.read(transfer_id)['recipientUserId'], RECIPIENT)
            storage.blobs[blob] = 10
            c.transfer('complete', SENDER_TOKEN, {'id': transfer_id, 'bytes': 10, 'contentSha256': 'a' * 64})
            self.assertEqual(len(c.transfer('inbox', RECIPIENT_TOKEN, {})['transfers']), 1)
            self.assertEqual(c.transfer('accept', RECIPIENT_TOKEN, {'id': transfer_id})['transfer']['status'], 'accepted')
            self.assertNotIn(blob, storage.blobs)
            c.transfers.admin(ADMIN_TOKEN)
            self.assertEqual(calls, [prefix + 'resolve_editorlm_transfer_recipient', prefix + 'get_editorlm_admin_context'])
            c.close()
            self.assertFalse(c.transfers.thread.is_alive())

    def thread(self, action):
        errors = []
        def run():
            try: action()
            except BaseException as error: errors.append(error)
        worker = threading.Thread(target=run)
        worker.start()
        return worker, errors

    def joined(self, worker, errors):
        worker.join(5)
        self.assertFalse(worker.is_alive())
        self.assertEqual(errors, [])

    def test_closure_observation_rechecks_owner_and_never_accepts_caller_resource_ids(self):
        c = self.make()
        c.save({'userId': USER, 'email': 'owner@example.invalid'})
        self.verify.identity.return_value = (USER, 'owner@example.invalid')
        with patch.object(c.lifecycle_manager, 'tick'), patch.object(c.billing_closure_observer, 'collect', return_value={'evidence': 'synthetic'}) as collect:
            c.start()
            self.assertEqual(c.observe_closure_inventory('private-token'), {'evidence': 'synthetic'})
            collect.assert_called_once_with(USER, email='owner@example.invalid')
            self.assertEqual(self.verify.identity.call_count, 2)
            self.assertEqual(c._requests, 0)
            self.assertNotIn('private-token', json.dumps(c.read(USER)))
            collect.reset_mock()
            c.save({'userId': WORKSPACE, 'email': 'different@example.invalid'})
            self.verify.identity.return_value = (WORKSPACE, 'other@example.invalid')
            with self.assertRaisesRegex(Fault, 'owner_mismatch'): c.observe_closure_inventory('private-token')
            collect.assert_not_called()
            self.verify.identity.side_effect = [(USER, 'owner@example.invalid'), (WORKSPACE, 'other@example.invalid')]
            with self.assertRaisesRegex(Fault, 'owner_mismatch'): c.observe_closure_inventory('private-token')
            self.assertEqual(c._requests, 0)
            c.close()

    def test_closure_observation_holds_the_existing_drain_lease_until_provider_reads_finish(self):
        c = self.make()
        c.save({'userId': USER, 'email': 'owner@example.invalid'})
        self.verify.identity.return_value = (USER, 'owner@example.invalid')
        active, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        def observe(user, *, email):
            self.assertEqual(user, USER)
            self.assertEqual(email, 'owner@example.invalid')
            active.set()
            if not release.wait(5): raise AssertionError('inventory read timed out')
            self.assertFalse(c._closed)
            return {'evidence': 'synthetic'}
        with patch.object(c.lifecycle_manager, 'tick'), patch.object(c.billing_closure_observer, 'collect', side_effect=observe):
            c.start()
            worker, errors = self.thread(lambda: c.observe_closure_inventory('private-token'))
            self.assertTrue(active.wait(3))
            closer, close_errors = self.thread(c.close)
            with c._runtime_lock:
                self.assertTrue(c._runtime_lock.wait_for(lambda: c._closing, timeout=1))
            self.assertFalse(c._closed)
            with self.assertRaisesRegex(Fault, 'service_stopping'): c.observe_closure_inventory('private-token')
            release.set()
            self.joined(worker, errors); self.joined(closer, close_errors)
            self.assertEqual(c._requests, 0)
            self.assertTrue(c._closed)

    def test_closure_execution_keeps_drain_lease_until_receipt_step_finishes(self):
        c=self.make();active,release=threading.Event(),threading.Event()
        self.addCleanup(release.set)
        def execute(token,inventory):
            self.assertEqual((token,inventory),('private-token',USER))
            active.set()
            if not release.wait(5):raise AssertionError('closure step timed out')
            self.assertFalse(c._closed)
            return {'state':'pending'}
        with patch.object(c.lifecycle_manager,'tick'),patch.object(c.billing_closure_runner,'step',side_effect=execute):
            c.start()
            worker,errors=self.thread(lambda:c.execute_closure_step('private-token',USER))
            self.assertTrue(active.wait(3))
            closer,close_errors=self.thread(c.close)
            with c._runtime_lock:
                self.assertTrue(c._runtime_lock.wait_for(lambda:c._closing,timeout=1))
            self.assertFalse(c._closed)
            with self.assertRaisesRegex(Fault,'service_stopping'):c.execute_closure_step('private-token',USER)
            release.set();self.joined(worker,errors);self.joined(closer,close_errors)
            self.assertEqual(c._requests,0);self.assertTrue(c._closed)

    def test_assembly_shares_one_meter_and_starts_only_explicitly(self):
        c = self.make()
        self.assertIsNone(c.lifecycle_manager.thread)
        self.assertIs(c.lifecycle_manager.power, c.billing_provisioner.power)
        self.assertIs(c.billing_entry.p, c.billing_provisioner)
        self.assertIs(c.billing_entry.releases, c.billing_releases)
        self.assertIs(c.billing_releases.storage, self.storage)
        self.assertIs(c.billing_provisioner.client, self.client)
        self.assertIs(c.billing_closure_observer.observer, c.billing_provisioner.power.observer)
        self.assertIs(c.billing_closure_runner.p, c.billing_closure_execution)
        self.assertEqual(self.azure.mock_calls, [])
        self.assertEqual(self.coder.mock_calls, [])
        with self.assertRaisesRegex(Fault, 'service_stopping'): c.prepare('token')
        with self.assertRaisesRegex(Fault, 'service_stopping'): c.observe_closure_inventory('token')
        with self.assertRaisesRegex(Fault, 'service_stopping'): c.storage_status('token')
        with self.assertRaisesRegex(Fault, 'service_stopping'): c.execute_closure_step('token', USER)
        tick = threading.Event()
        with patch.object(c.lifecycle_manager, 'tick', side_effect=tick.set):
            c.start(); self.assertTrue(tick.wait(3))
            first = c.lifecycle_manager.thread
            c.start(); self.assertIs(c.lifecycle_manager.thread, first)
            c.close(); self.assertFalse(first.is_alive())
        # Injected dependencies remain owned by their caller.
        self.client.close.assert_not_called(); self.storage.close.assert_not_called()
        self.azure.http.session.close.assert_not_called(); self.coder.http.session.close.assert_not_called()
        with self.assertRaisesRegex(Fault, 'service_stopping'): c.start()

    def test_start_recovers_only_local_receipts_before_accepting_work(self):
        c=self.make();events=[]
        def recover():
            self.assertFalse(c._started);events.append('recover')
        with patch.object(c.billing_closure_runner,'recover_recorded',side_effect=recover),patch.object(c.lifecycle_manager,'start',side_effect=lambda:events.append('scheduler')):
            c.start();c.start()
        self.assertEqual(events,['recover','scheduler'])
        self.assertEqual(self.azure.mock_calls,[]);self.assertEqual(self.coder.mock_calls,[])

    def test_invalid_saved_completion_cannot_start_scheduler_or_admit_requests(self):
        c=self.make()
        with patch.object(c.billing_closure_runner,'recover_recorded',side_effect=ValueError('synthetic corrupted receipt')),patch.object(c.lifecycle_manager,'start') as start:
            with self.assertRaises(ValueError):c.start()
            start.assert_not_called();self.assertFalse(c._started)
            with self.assertRaises(Fault):c.execute_closure_step('token',USER)

    def test_owned_dependencies_close_once_even_after_repeated_close(self):
        with patch('workspace_billing_runtime.Azure', return_value=self.azure), \
                patch('workspace_billing_runtime.Coder', return_value=self.coder), \
                patch('workspace_billing_runtime.MachineBillingClient', return_value=self.client), \
                patch('workspace_billing_runtime.ReleaseStorage', return_value=self.storage):
            c = BillingControl(self.config, self.root, billing_token='s' * 43, coder_token='c' * 43, verifier=self.verify)
            self.addCleanup(c.close)
            c.close(); c.close()
        self.azure.http.session.close.assert_called_once()
        self.coder.http.session.close.assert_called_once()
        self.client.close.assert_called_once(); self.storage.close.assert_called_once()

    def test_second_controller_is_rejected_and_closed_lease_is_reusable(self):
        first = self.make()
        with self.assertRaisesRegex(Fault, 'already_running'): self.make()
        first.close()
        second = self.make(); self.assertIsNone(second.lifecycle_manager.thread)

    def test_changed_deployment_cannot_adopt_the_same_records(self):
        c = self.make(); c.close()
        for field, value in (('billingControllerId', USER), ('templateId', USER)):
            with self.subTest(field=field):
                original = self.config[field]; self.config[field] = value
                try:
                    with self.assertRaisesRegex(ValueError, 'configuration_invalid'): self.make()
                finally: self.config[field] = original
        self.make()  # Failed startup also releases the controller lock.

    def test_unmarked_records_are_never_adopted(self):
        self.root.mkdir(mode=0o700)
        original = b'{"historical":"preserve"}'
        (self.root / (USER + '.json')).write_bytes(original)
        with self.assertRaisesRegex(ValueError, 'configuration_invalid'): self.make()
        self.assertEqual((self.root / (USER + '.json')).read_bytes(), original)
        self.assertFalse((self.root / 'runtime/deployment.json').exists())

    def test_marker_atomic_write_does_not_truncate_an_existing_staging_link(self):
        self.root.mkdir(mode=0o700)
        (self.root / 'runtime').mkdir(mode=0o700)
        victim = self.folder / 'preserved'; victim.write_bytes(b'preserve me')
        os.link(victim, self.root / 'runtime/deployment.next')
        self.make()
        self.assertEqual(victim.read_bytes(), b'preserve me')
        marker = json.loads((self.root / 'runtime/deployment.json').read_bytes())
        self.assertEqual(marker['controllerId'], CONTROLLER)
        self.assertNotIn('publishableKey', marker)

    def test_hardlinked_marker_is_rejected_without_modification(self):
        c = self.make(); c.close()
        marker = self.root / 'runtime/deployment.json'
        before = marker.read_bytes()
        os.link(marker, self.folder / 'marker-link')
        with self.assertRaisesRegex(ValueError, 'configuration_invalid'): self.make()
        self.assertEqual(marker.read_bytes(), before)

    def test_invalid_configuration_fails_before_storage_or_client_creation(self):
        mutations = [dict(deploymentTarget='production'), dict(activeLimit=True),
            dict(allowedEmails=[]), dict(imageVersionId='legacy-image'),
            dict(billingIdlePolicy={'revision': 1, 'warningMs': 1800000, 'disconnectMs': 3600000})]
        for change in mutations:
            with self.subTest(change=change), patch('workspace_billing_runtime.Azure') as factory:
                with self.assertRaises(ValueError):
                    BillingControl(dict(self.config, **change), self.root, billing_token='s' * 43)
                factory.assert_not_called(); self.assertFalse(self.root.exists())
        with self.assertRaises(ValueError): BillingControl(self.config, self.root)
        self.assertFalse(self.root.exists())
        validated = checked_configuration(self.config)
        validated['accountDeployment']['projectRef'] = 'b' * 20
        self.assertEqual(self.config['accountDeployment']['projectRef'], 'a' * 20)

    def test_constructor_failure_closes_owned_resources_and_releases_lease(self):
        with patch('workspace_billing_runtime.Azure', return_value=self.azure), \
                patch('workspace_billing_runtime.Coder', return_value=self.coder), \
                patch('workspace_billing_runtime.MachineBillingClient', return_value=self.client), \
                patch('workspace_billing_runtime.ReleaseStorage', return_value=self.storage), \
                patch('workspace_billing_runtime.BillingEntry', side_effect=RuntimeError('synthetic constructor fault')):
            with self.assertRaisesRegex(RuntimeError, 'synthetic constructor fault'):
                BillingControl(self.config, self.root, billing_token='s' * 43, coder_token='c' * 43, verifier=self.verify)
        self.client.close.assert_called_once(); self.storage.close.assert_called_once()
        self.azure.http.session.close.assert_called_once(); self.coder.http.session.close.assert_called_once()
        self.make()

    def test_file_loader_uses_only_explicit_credentials_and_does_not_start(self):
        config_file = self.folder / 'controller.json'
        secrets_file = self.folder / 'credentials.json'
        config_file.write_text(json.dumps(self.config), encoding='utf-8'); config_file.chmod(0o600)
        secrets_file.write_text(json.dumps({'billingToken': 'b' * 43, 'coderToken': 'c' * 43}), encoding='utf-8')
        secrets_file.chmod(0o600)
        with patch('workspace_billing_runtime.Azure', return_value=self.azure), \
                patch('workspace_billing_runtime.Coder', return_value=self.coder) as coder_factory, \
                patch('workspace_billing_runtime.MachineBillingClient', return_value=self.client) as billing_factory, \
                patch('workspace_billing_runtime.ReleaseStorage', return_value=self.storage):
            c = BillingControl.from_files(config_file, secrets_file, self.root)
            self.addCleanup(c.close)
            self.assertIsNone(c.lifecycle_manager.thread)
            coder_factory.assert_called_once()
            reader = coder_factory.call_args.kwargs['token_provider']
            coder_factory.assert_called_once_with(self.config, token='c' * 43, isolated=True, token_provider=reader)
            self.assertEqual(reader(), 'c' * 43)
            replacement = self.folder / 'replacement.json'
            replacement.write_text(json.dumps({'billingToken': 'b' * 43, 'coderToken': 'n' * 43}), encoding='utf-8')
            replacement.chmod(0o600); os.replace(replacement, secrets_file)
            self.assertEqual(reader(), 'n' * 43)
            billing_factory.assert_called_once_with(self.client.origin, 'b' * 43, target='dedicated-test')
            self.assertNotIn('billingToken', c.configuration)
            for path in self.root.rglob('*.json'):
                data = path.read_text()
                self.assertNotIn('b' * 43, data); self.assertNotIn('c' * 43, data)

    def test_missing_explicit_coder_credential_never_reads_legacy_secret(self):
        with patch('workspace_billing_runtime.Coder') as coder_factory:
            with self.assertRaisesRegex(ValueError, 'configuration_invalid'):
                BillingControl(self.config, self.root, billing_token='b' * 43)
            coder_factory.assert_not_called(); self.assertFalse(self.root.exists())
        with patch('workspace_control.Path.read_text', side_effect=AssertionError('legacy file forbidden')):
            coder = Coder(self.config, token='c' * 43)
            self.addCleanup(coder.http.session.close)
            self.assertEqual(coder.token, 'c' * 43)

    def test_protected_json_rejects_oversize_duplicate_keys_and_hardlinks(self):
        file = self.folder / 'input.json'
        for data in (b'{"token":"a","token":"b"}', b'x' * 100):
            file.write_bytes(data); file.chmod(0o600)
            with self.assertRaisesRegex(ValueError, 'configuration_invalid'): protected_json(file, 64)
        file.write_bytes(b'{}')
        os.link(file, self.folder / 'input-link')
        with self.assertRaisesRegex(ValueError, 'configuration_invalid'): protected_json(file, 64)

    @unittest.skipIf(os.name == 'nt', 'POSIX owner/mode checks require a POSIX host')
    def test_world_readable_credentials_are_rejected(self):
        file = self.folder / 'credentials.json'; file.write_bytes(b'{}'); file.chmod(0o644)
        with self.assertRaisesRegex(ValueError, 'configuration_invalid'): protected_json(file, 4096)

    def test_close_waits_for_admitted_request_and_worker_while_meter_stays_alive(self):
        c = self.make()
        c._write_record({'userId': USER, 'workspaceId': WORKSPACE, 'billingCompute': {}})
        admitted = threading.Event(); release_request = threading.Event()
        working = threading.Event(); release_worker = threading.Event()
        tick = threading.Event()
        # Release waiters before the controller's cleanup, including on failure.
        self.addCleanup(release_worker.set); self.addCleanup(release_request.set)
        def worker():
            working.set()
            if not release_worker.wait(5): raise AssertionError('worker release timeout')
        def prepare(_):
            admitted.set()
            if not release_request.wait(5): raise AssertionError('request release timeout')
            return c.executor.submit(worker)
        shutdown_wait = c.lifecycle_manager.shutdown.wait
        with patch.object(c.billing_entry, 'prepare', side_effect=prepare), \
                patch.object(c.billing_provisioner.power, 'tick', side_effect=lambda _: tick.set()), \
                patch.object(c.lifecycle_manager.shutdown, 'wait', side_effect=lambda _: shutdown_wait(0.01)):
            c.start(); self.assertTrue(tick.wait(3))
            request, request_errors = self.thread(lambda: c.prepare('token'))
            self.assertTrue(admitted.wait(3))
            closing, close_errors = self.thread(c.close)
            self.assertTrue(c.lifecycle_manager.quiescing.wait(3))
            with self.assertRaisesRegex(Fault, 'service_stopping'): c.prepare('another-token')
            self.assertFalse(c.lifecycle_manager.shutdown.is_set())
            release_request.set(); self.joined(request, request_errors)
            self.assertTrue(working.wait(3)); self.assertTrue(closing.is_alive())
            self.assertTrue(c.lifecycle_manager.thread.is_alive())
            self.assertFalse(c.lifecycle_manager.shutdown.is_set())
            tick.clear(); self.assertTrue(tick.wait(3))  # Actual scheduler still invokes the shared meter.
            with self.assertRaisesRegex(Fault, 'already_running'): self.make()
            second_close, second_errors = self.thread(c.close)
            release_worker.set()
            self.joined(closing, close_errors); self.joined(second_close, second_errors)
            self.assertFalse(c.lifecycle_manager.thread.is_alive())

    def test_failed_request_releases_admission_and_quiescing_stops_new_idle_jobs(self):
        c = self.make(); c.start()
        with patch.object(c.billing_entry, 'prepare', side_effect=RuntimeError('synthetic request fault')):
            with self.assertRaisesRegex(RuntimeError, 'synthetic request fault'): c.prepare('token')
        self.assertEqual(c._requests, 0)
        with c.lock: c.lifecycle_manager.quiescing.set()
        job = Mock()
        self.assertFalse(c.lifecycle_manager._submit(USER, job))
        c.close(); job.assert_not_called()

    def test_slow_resource_sampling_does_not_block_renewal_even_during_shutdown(self):
        c = self.make()
        c._write_record({'userId': USER, 'workspaceId': WORKSPACE, 'billingCompute': {},
                         'billingRegistration': {'current': {'account_id': USER}}})
        working, release, tick = threading.Event(), threading.Event(), threading.Event()
        self.addCleanup(release.set)
        def sample(_):
            working.set()
            if not release.wait(5): raise AssertionError('sampling release timeout')
        shutdown_wait = c.lifecycle_manager.shutdown.wait
        with patch.object(c.resource_costs.delivery, 'step', side_effect=sample), \
                patch.object(c.billing_provisioner.power, 'tick', side_effect=lambda _: tick.set()), \
                patch.object(c.lifecycle_manager.shutdown, 'wait', side_effect=lambda _: shutdown_wait(0.01)):
            c.start()
            self.assertTrue(working.wait(3)); self.assertTrue(tick.wait(3))
            closer, errors = self.thread(c.close)
            self.assertTrue(c.lifecycle_manager.quiescing.wait(3))
            self.assertFalse(c.lifecycle_manager.shutdown.is_set())
            tick.clear(); self.assertTrue(tick.wait(3))
            self.assertTrue(closer.is_alive())
            release.set(); self.joined(closer, errors)
            self.assertFalse(c.lifecycle_manager.thread.is_alive())


if __name__ == '__main__': unittest.main()
