"""Safe-entry replacement uses signed releases and the real resource journals."""
import base64
from concurrent.futures import Future
from copy import deepcopy
import hashlib
import json
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import test_cloud_release as signing
import test_workspace_billing_archive_runner as archiving
from test_workspace_billing import USER
from workspace_billing import BillingStateError, BillingUnavailable
from workspace_billing_archive_runner import ArchiveRunner
from workspace_billing_entry import BillingEntry
from workspace_billing_release import BillingRelease
from workspace_control import Fault
from cloud_release_contract import ReleaseError


class ReplacementTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls): signing.SignedReleaseTests.setUpClass()

    def setUp(self):
        self.a = archiving.ArchiveRunnerTests()
        self.a.setUp(); self.addCleanup(self.a.doCleanups)
        self.c, self.f = self.a.c, self.a.f
        # No archive time elapses. An explicit replacement has a different reason.
        self.f.now -= 48 * archiving.HOUR_US
        self.a.fixture.monotonic -= 48 * archiving.HOUR_US * 1000
        self.s = signing.SignedReleaseTests()
        self.s.setUp(); self.addCleanup(self.s.tearDown)
        paths = ['gateway/' + name for name in ('serviceDeployment', 'cloudAccountConnection', 'accountSnapshot', 'accountService')]
        paths += ['core/cloudIdleSession', 'integrations/cloudIdleSession', 'integrations/cloudClaudeActivity', 'integrations/editorLmBridge']
        core = self.s.component('editorlm-core', '2.6.48',
            {'out/src/' + name + '.js': b'synthetic core' for name in paths}, 'tar')
        core['buildId'] = 'replacement-test'
        self.s.manifest['components'].append(core)
        self.objects = {}; storage = Mock()
        storage.read.side_effect = lambda name: self.objects[name]
        configuration = dict(trustAnchor=self.s.anchor['public'], base=signing.BASE, node=signing.NODE)
        self.releases = BillingRelease(self.c, configuration, storage=storage)
        from workspace_release_check import check_replacement
        def metadata(configuration, floor, pointer=None):
            return check_replacement(dict(mode='replacement',configuration=configuration,floor=floor,target=pointer),
                                     storage=storage)[1]
        seam = patch('workspace_release_check.bounded_replacement', side_effect=metadata)
        seam.start(); self.addCleanup(seam.stop)
        self.c.billing_releases = self.releases
        self.c.configuration['replacementTestUsers'] = [USER]
        record = self.c.read(USER)
        record.update(billingEntry=True, email='replacement@example.com', key='x' * 43,
            bridgeKeyHash=hashlib.sha256(('x' * 43).encode()).hexdigest())
        self.c._write_record(record)
        self.publish(1)
        old = self.releases.select(USER)
        record = self.c.read(USER)
        record.update(releaseTrust=old['trust'], billingSoftware={'trust': old['trust']})
        self.c._write_record(record)
        self.target = self.publish(2)
        self.runner = self.a.runner
        self.entry = object.__new__(BillingEntry)
        self.entry.c, self.entry.releases = self.c, self.releases
        self.entry.prepared_updates = None
        self.entry.p = Mock(power=self.a.fixture.power)
        self.c.lifecycle_manager = SimpleNamespace(archive_runner=self.runner)
        self.email = record['email']

    def publish(self, sequence):
        manifest = deepcopy(self.s.manifest)
        manifest.update(sequence=sequence, releaseId='replacement-test-' + str(sequence))
        raw = self.s.sign(manifest); ring = self.s.keyring
        pointer = dict(releaseId=manifest['releaseId'], highestSequence=sequence,
            manifestSha256=hashlib.sha256(base64.b64decode(json.loads(raw)['payload'])).hexdigest(),
            manifestBlob='manifests/' + hashlib.sha256(raw).hexdigest() + '.json',
            keyringBlobSha256=hashlib.sha256(ring).hexdigest())
        self.objects[pointer['manifestBlob']] = raw
        self.objects['keyrings/' + pointer['keyringBlobSha256'] + '.json'] = ring
        self.objects['channels/sandbox.json'] = json.dumps(pointer).encode()
        return pointer

    def begin(self): return self.entry._replace_on_entry(USER, self.email)

    def complete(self):
        for _ in range(16):
            if self.begin() is None: return
        self.fail('replacement did not finish')

    def test_update_does_not_wait_for_archive_and_keeps_exact_disk_and_target(self):
        before = self.c.read(USER)
        self.assertEqual(self.a.fixture.archive.candidate(USER)['action'], 'wait')
        self.assertEqual(self.begin(), {'action': 'archiving'})
        journal = self.c.read(USER)['billingArchive']
        self.assertEqual(journal['plan']['purpose'], 'release-update-compute')
        self.assertEqual(journal['plan']['targetRelease']['pointer'], self.target)
        self.assertEqual(self.a.deletes, [])
        self.complete(); after = self.c.read(USER)
        self.assertEqual(after['billingRelease']['pointer'], self.target)
        self.assertEqual(after['releaseTrust'], before['releaseTrust'])
        for field in ('diskId','diskUniqueId','filesystemUuid','diskContract','workspaceId','coderOwnerId','billing'):
            self.assertEqual(after[field], before[field])
        self.assertEqual([r[1] for r in self.a.deletes], ['vm','os_disk','network'])
        self.assertEqual(self.releases.select(USER)['pointer'], self.target)

    def test_restart_and_channel_change_cannot_change_claimed_target(self):
        self.begin(); self.publish(3)
        self.c.lifecycle_manager.archive_runner = ArchiveRunner(self.a.fixture.archive)
        self.complete()
        self.assertEqual(self.c.read(USER)['billingRelease']['pointer'], self.target)

    def test_lost_delete_reply_resumes_without_resending_or_selecting_new_target(self):
        self.begin(); self.a.lost_reply = True
        with self.assertRaises(BillingUnavailable): self.begin()
        self.objects['channels/sandbox.json'] = b'{}'
        self.complete()
        self.assertEqual(len([r for r in self.a.deletes if r[1] == 'vm']), 1)
        self.assertEqual(self.releases.select(USER)['pointer'], self.target)

    def test_uncertain_compute_is_never_stopped_or_deleted(self):
        self.f.vm['properties']['instanceView']['statuses'] = [{'code':'PowerState/running'}]
        self.assertEqual(self.begin(), {'action':'wait'})
        self.assertEqual(self.a.deletes, [])
        self.entry.p.launch.assert_not_called()

    def running(self):
        from test_workspace_billing_lifecycle import LifecycleTests
        f = LifecycleTests(); f.setUp(); self.addCleanup(f.doCleanups)
        previous = self.c.read(USER)
        self.c = f.store
        self.c.configuration['replacementTestUsers'] = [USER]
        self.releases = BillingRelease(self.c, self.releases.configuration, storage=self.releases.storage)
        self.c.billing_releases = self.releases
        record = self.c.read(USER)
        for key in ('email','key','bridgeKeyHash','billingEntry','billingRelease','releaseTrust','billingSoftware'):
            record[key] = deepcopy(previous[key])
        self.c._write_record(record)
        self.c.lifecycle_manager = f.lifecycle
        self.entry.c, self.entry.releases = self.c, self.releases
        self.entry.p = Mock(power=f.power)
        return f

    def test_busy_and_unknown_running_entry_keep_current_session_without_queued_stop(self):
        f = self.running()
        for state in ('busy','unknown'):
            f.probe_state = state
            self.assertIsNone(self.begin())
            self.assertIsNone(self.c.read(USER).get('operation'))
            self.assertEqual(f.posts, [])
            f.lifecycle._submit.assert_not_called()

    def test_running_safe_entry_pins_target_through_guard_poll_stop_and_channel_change(self):
        f = self.running()
        with patch('workspace_billing_lifecycle.secrets.token_urlsafe', return_value='x' * 43):
            self.assertEqual(self.begin(), {'action':'holding'})
        before = self.c.read(USER)
        operation = before['operation']
        self.assertEqual(operation['replacement']['pointer'], self.target)
        self.entry.request(USER, self.email)
        after = self.c.read(USER)
        self.assertEqual(after['requestedAt'], before['requestedAt'])
        self.assertFalse(after.get('idleTicketCancelled', False))
        self.assertEqual(self.begin(), {'action':'wait'})
        self.assertEqual(f.lifecycle.confirm('x' * 43, 'held'), {'decision':'commit'})
        f.lifecycle.stop(USER)
        self.assertEqual(len(f.posts), 1)
        f.deallocate(); f.lifecycle.stop(USER)
        stopped = self.c.read(USER)
        self.assertEqual(stopped['lifecycle'], 'sleeping')
        self.assertEqual(stopped['billing']['phase'], 'closed')
        self.assertEqual(stopped['billingIdleLast']['operation']['replacement'], operation['replacement'])
        self.publish(3)
        f.lifecycle._submit.reset_mock()
        f.lifecycle.tick()
        f.lifecycle._submit.assert_called_once_with(USER, f.lifecycle.archive_runner.step)
        f.lifecycle.archive_runner.step = Mock(return_value={'action':'archiving'})
        self.assertEqual(self.begin(), {'action':'archiving'})
        f.lifecycle.archive_runner.step.assert_called_once_with(USER, release=operation['replacement'])

    def test_running_guard_busy_confirmation_cancels_without_deallocation(self):
        f = self.running()
        with patch('workspace_billing_lifecycle.secrets.token_urlsafe', return_value='x' * 43): self.begin()
        self.assertEqual(f.lifecycle.confirm('x' * 43, 'busy'), {'decision':'cancel'})
        self.assertIsNone(self.c.read(USER).get('operation'))
        self.assertEqual(f.posts, [])

    def test_lifecycle_continuation_after_safe_stop_uses_pinned_target_without_archive_delay(self):
        from uuid import uuid4
        from workspace_billing_lifecycle import idle_binding
        record = self.c.read(USER)
        record['billingActivation'] = {'evidence': {'bootId': USER}}
        selected = self.releases._checked(self.target, record['releaseTrust'])
        assignment = dict(schemaVersion=1, pointer=self.target, trust=selected['trust'])
        operation = dict(kind='billing-idle', id=str(uuid4()), binding=idle_binding(record),
            ticket='a' * 64, policy=dict(revision=1,warningMs=1800000,disconnectMs=2700000),
            phase='submitted', requestedAt=0, attempt=1, submittedAtUs=self.f.now,
            responseCode=202, replacement=assignment)
        record['billingIdleLast'] = dict(outcome='deallocated', operation=operation)
        self.c._write_record(record)
        self.publish(3)
        # No authenticated owner poll or synthetic archive-age advance is needed.
        self.assertEqual(self.runner.step(USER), {'action':'archiving'})
        self.assertEqual(self.c.read(USER)['billingArchive']['plan']['targetRelease'], assignment)
        self.complete()
        self.assertEqual(self.releases.select(USER)['pointer'], self.target)

    def test_running_guard_cannot_change_target_after_claim(self):
        f = self.running()
        with patch('workspace_billing_lifecycle.secrets.token_urlsafe', return_value='x' * 43): self.begin()
        record = self.c.read(USER); original = deepcopy(record['operation'])
        selected = self.releases._checked(self.publish(3), record['releaseTrust'])
        changed = deepcopy(original)
        changed.update(phase='committed', replacement=dict(schemaVersion=1, pointer=selected['pointer'], trust=selected['trust']))
        record['operation'] = changed
        with self.assertRaises(Fault): self.c.save_billing_idle(record, original)
        self.assertEqual(self.c.read(USER)['operation'], original)
        self.assertEqual(f.posts, [])

    def test_unapproved_account_and_current_release_need_no_replacement(self):
        self.c.configuration['replacementTestUsers'] = []
        self.assertIsNone(self.begin())
        self.c.configuration['replacementTestUsers'] = [USER]
        self.objects['channels/sandbox.json'] = json.dumps(self.c.read(USER)['billingRelease']['pointer']).encode()
        self.assertIsNone(self.begin())
        self.assertEqual(self.a.deletes, [])

    def test_competing_entry_job_cannot_claim_deletion(self):
        self.c.jobs[USER] = Future()
        self.assertEqual(self.begin(), {'action':'wait'})
        self.assertIsNone(self.c.read(USER).get('operation'))
        self.assertEqual(self.a.deletes, [])

    def test_bad_signed_bytes_or_old_channel_cannot_claim_replacement(self):
        self.objects[self.target['manifestBlob']] += b'corrupt'
        self.assertIsNone(self.begin())
        self.assertIsNone(self.c.read(USER).get('operation'))
        self.assertEqual(self.a.deletes, [])

    def test_replayed_channel_cannot_replace_or_reset_the_trust_floor(self):
        record = self.c.read(USER)
        record['releaseTrust']['highestSequence'] = 3
        record['billingSoftware']['trust'] = deepcopy(record['releaseTrust'])
        self.c._write_record(record)
        self.assertIsNone(self.begin())
        self.assertEqual(self.c.read(USER)['releaseTrust'], record['releaseTrust'])
        self.assertEqual(self.a.deletes, [])

    def test_unavailable_or_timed_out_candidate_preserves_installed_entry(self):
        before = self.c.read(USER)
        for error in (TimeoutError('metadata deadline'), ReleaseError('update_metadata_unavailable')):
            with patch.object(self.releases, 'replacement', side_effect=error):
                self.assertIsNone(self.begin())
            self.assertEqual(self.c.read(USER), before)
            self.assertEqual(self.a.deletes, [])

    def test_claimed_target_verification_failure_cannot_reopen_the_old_machine(self):
        self.begin()
        before = self.c.read(USER)
        with patch.object(self.releases, '_checked', side_effect=TimeoutError('metadata unavailable')):
            with self.assertRaises(TimeoutError): self.begin()
        self.assertEqual(self.c.read(USER), before)
        self.assertEqual(self.a.deletes, [])

    def test_slow_metadata_does_not_hold_the_global_controller_lock(self):
        import threading
        original = self.releases.replacement
        observed = []
        def metadata(*args):
            acquired = threading.Event()
            def another_owner():
                with self.c.lock: acquired.set()
            thread = threading.Thread(target=another_owner, daemon=True)
            thread.start()
            observed.append(acquired.wait(1))
            return original(*args)
        with patch.object(self.releases, 'replacement', side_effect=metadata): self.begin()
        self.assertEqual(observed, [True])

    def test_state_changed_during_metadata_is_not_used_for_a_destructive_claim(self):
        original = self.releases.replacement
        def metadata(*args):
            result = original(*args)
            record = self.c.read(USER); record['requestedAt'] = record.get('requestedAt', 0) + 1
            self.c._write_record(record)
            return result
        with patch.object(self.releases, 'replacement', side_effect=metadata):
            self.assertEqual(self.begin(), {'action':'wait'})
        self.assertIsNone(self.c.read(USER).get('operation'))
        self.assertEqual(self.a.deletes, [])

    def test_removing_opt_in_after_claim_prevents_provider_writes(self):
        self.begin()
        self.c.configuration['replacementTestUsers'] = []
        with self.assertRaises(BillingStateError): self.begin()
        self.assertEqual(self.a.deletes, [])

    def test_completed_receipt_remains_readable_after_opt_in_is_removed(self):
        self.begin(); self.complete()
        self.c.configuration['replacementTestUsers'] = []
        self.assertEqual(self.runner.step(USER), {'action':'archived'})

    def test_missing_disk_stops_replacement_without_creating_a_blank_disk(self):
        from workspace_billing_observer import DISK_API
        self.c.azure.responses[self.f.disk_id + DISK_API] = (404, None)
        self.assertEqual(self.begin(), {'action': 'wait'})
        self.assertEqual(self.a.deletes, [])
        self.entry.p.launch.assert_not_called()

    def test_new_running_observation_or_changed_disk_blocks_claimed_deletion(self):
        self.begin()
        self.f.vm['properties']['instanceView']['statuses'] = [{'code':'PowerState/running'}]
        with self.assertRaises(BillingStateError): self.begin()
        self.assertEqual(self.a.deletes, [])

    def test_in_place_transaction_requires_reconciliation_before_replacement(self):
        record = self.c.read(USER)
        record['billingPreparedUpdate'] = {'phase':'installing'}
        self.c._write_record(record)
        with self.assertRaises(BillingStateError): self.begin()
        self.assertIsNone(self.c.read(USER).get('operation'))
        self.assertEqual(self.a.deletes, [])

    def test_owner_poll_preserves_claim_and_blocks_ordinary_wake(self):
        self.begin(); before = self.c.read(USER)
        self.entry.request(USER, self.email)
        after = self.c.read(USER)
        for key in ('billingArchive','billingDeallocation','operation'):
            self.assertEqual(after[key], before[key])
        self.assertFalse(self.entry.reserve(USER, self.email))
        self.complete()

    def test_authenticated_prepare_finishes_removal_before_scheduling_restore(self):
        self.c.verify = Mock()
        self.c.verify.identity.return_value = (USER, self.email)
        self.c.active_limit = 1
        self.c.executor = Mock()
        self.c.executor.submit.return_value = Future()
        for _ in range(16):
            result = self.entry._prepare('synthetic-owner-token')
            self.assertEqual(result['status'], 'pending')
            if self.c.executor.submit.called: break
            self.assertEqual(result['reason'], 'release-update')
            self.entry.p.launch.assert_not_called()
        self.c.executor.submit.assert_called_once_with(self.entry.run, USER, self.email, 'synthetic-owner-token')
        self.assertEqual(self.c.read(USER)['lifecycle'], 'archived')
        self.assertEqual(self.c.read(USER)['billingRelease']['pointer'], self.target)

    def test_real_replacement_then_restore_reuses_disk_and_metered_generation(self):
        first = True
        def step():
            nonlocal first
            if first:
                first = False
                selected = self.releases._checked(self.target, self.c.read(USER)['releaseTrust'])
                assignment = dict(schemaVersion=1, pointer=self.target, trust=selected['trust'])
                return self.runner.step(USER, release=assignment)
            return self.runner.step(USER)
        self.a.step = step
        # Exercise the same ARM create, retained UUID, no-mkfs, new billing
        # instance and generation checks used by the existing restore contract.
        launch = self.a.fixture.power.launch
        def restore(*args):
            self.assertEqual(self.c.read(USER)['billingRelease']['pointer'], self.target)
            return launch(*args)
        with patch.object(self.a.fixture.power, 'launch', side_effect=restore):
            self.a.test_real_archive_then_restore_keeps_disk_and_creates_new_metered_incarnation()

    def test_uncertain_rebuild_keeps_target_and_disk_without_duplicate_create(self):
        from test_workspace_registration import OWNER
        self.begin(); self.complete()
        archived = self.c.read(USER)
        self.c.configuration.update(
            imageVersionId=self.f.root+'Microsoft.Compute/galleries/editorlmTestGallery/images/editorlmWorkspace/versions/2.6.48',
            sshPublicKey='ssh-ed25519 '+'a'*44)
        self.f.accounts.provisioning_offer = self.f.registry.provisioning_offer
        self.f.accounts.bind_workspace = self.f.registry.bind_workspace
        original = self.c.azure.call
        creates = []
        def transport(method, path, body=None):
            if method == 'GET': return original(method, path)
            self.assertEqual(method, 'PUT')
            self.assertEqual(self.c.read(USER)['operation']['phase'], 'submitted')
            creates.append(deepcopy(body))
            raise TimeoutError('synthetic uncertain creation')
        self.c.azure.call = transport
        power = self.a.fixture.power
        self.assertEqual(power.launch(USER, OWNER)['action'], 'reconcile')
        self.publish(3)
        self.assertEqual(self.releases.select(USER)['pointer'], self.target)
        power.launch(USER, OWNER)
        self.assertEqual(len(creates), 1)
        pending = self.c.read(USER)
        self.assertEqual(pending['generation'], archived['generation'] + 1)
        self.assertEqual(pending['lifecycle'], 'restoring')
        for key in ('diskId','diskUniqueId','filesystemUuid','releaseTrust','billingRelease'):
            self.assertEqual(pending[key], archived[key])
        self.assertFalse(pending['bootstrapped'])


if __name__ == '__main__': unittest.main()
