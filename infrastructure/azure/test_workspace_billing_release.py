"""Release assignment and renewal through real signing/download/install code."""
import base64
from copy import deepcopy
import hashlib
import json
import time
import unittest
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit

import test_workspace_billing_install as installation
import test_workspace_billing_archive_runner as archiving
from test_workspace_billing import USER, WORKSPACE
from test_workspace_billing_provisioning import EMAIL
from test_workspace_registration import OWNER
from workspace_billing_entry import BillingEntry
from workspace_billing_release import BillingRelease
from workspace_release_storage import ReleaseStorage, STORAGE_VERSION, IDENTITY, stamp
from workspace_http import Fault, Http
from cloud_release_contract import ReleaseError


class ReleaseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls): installation.InstallationTests.setUpClass()

    def setUp(self):
        self.i = installation.InstallationTests(); self.addCleanup(self.i.doCleanups); self.i.setUp()
        self.s = self.i.s; self.store = self.s.store
        record = self.store.read(USER)
        record.update(billingEntry=True, computeReserved=True,
                      bridgeKeyHash=hashlib.sha256(record['key'].encode()).hexdigest())
        self.store._write_record(record); self.store.active_limit = 1
        raw, ring = self.s.raw, self.s.f.keyring
        self.pointer = {'releaseId': self.s.f.manifest['releaseId'], 'highestSequence': self.s.f.manifest['sequence'],
            'manifestBlob': 'manifests/' + hashlib.sha256(raw).hexdigest() + '.json',
            'keyringBlobSha256': hashlib.sha256(ring).hexdigest(),
            'manifestSha256': hashlib.sha256(base64.b64decode(json.loads(raw)['payload'])).hexdigest()}
        self.i.objects['/releases/channels/sandbox.json'] = json.dumps(self.pointer).encode()
        self.now = time.time(); self.links = 0
        self.storage = Mock()
        self.storage.read.side_effect = lambda name: self.i.objects['/releases/' + name]
        def read_link(name, seconds):
            self.links += 1
            return 'https://steditorlmtestc05ec920.blob.core.windows.net/releases/' + name + '?sp=r&spr=https&sr=b&sig=fixture' + str(self.links)
        self.storage.read_link.side_effect = read_link
        self.broker = BillingRelease(self.store, self.s.release_configuration, storage=self.storage, clock=lambda: self.now)

    def test_actual_entry_installs_the_pinned_release_using_fresh_private_delivery(self):
        entry = BillingEntry(self.store, self.s.provisioner, self.broker)
        with patch.object(self.s.provisioner, 'activate', return_value={'action': 'wait'}) as activation:
            self.assertEqual(entry.advance(USER, EMAIL, OWNER), {'action': 'wait'})
        activation.assert_called_once()
        self.assertEqual(self.i.guest_calls, 1); self.assertEqual(len(self.s.inspected), 1)
        current = self.store.read(USER)
        self.assertEqual(current['billingRelease']['pointer'], self.pointer)
        self.assertEqual(current['billingSoftware']['trust'], current['billingRelease']['trust'])
        self.assertFalse(current['bootstrapped'])
        self.assertNotIn('sig=fixture', json.dumps(current)); self.i.personal_unchanged()

    def test_channel_changes_cannot_reassign_interrupted_boot_and_delivery_is_renewable(self):
        selected = self.broker.select(USER)
        first = self.broker.delivery(USER, selected)
        self.i.objects['/releases/channels/sandbox.json'] = b'{"other":"unapproved"}'
        self.now += 301
        restarted = BillingRelease(self.store, self.s.release_configuration, storage=self.storage, clock=lambda: self.now)
        self.assertEqual(restarted.select(USER), selected)
        second = restarted.delivery(USER, selected)
        self.assertEqual(first['manifestSha256'], second['manifestSha256'])
        self.assertGreater(second['expiresAt'], first['expiresAt'])
        self.assertNotEqual(first['manifest']['url'], second['manifest']['url'])
        self.assertEqual(second['generation'], 1)

    def test_lost_install_reply_retries_same_assignment_and_preserves_personal_files(self):
        entry = BillingEntry(self.store, self.s.provisioner, self.broker)
        self.i.lost = True
        with self.assertRaises(TimeoutError): entry.advance(USER, EMAIL, OWNER)
        operation = self.store.read(USER)['operation']
        self.assertEqual(operation['kind'], 'billing-software')
        self.i.objects['/releases/channels/sandbox.json'] = b'{}'
        self.i.lost = False
        with patch.object(self.s.provisioner, 'activate', return_value={'action': 'wait'}):
            self.assertEqual(entry.advance(USER, EMAIL, OWNER), {'action': 'wait'})
        self.assertEqual(self.i.guest_calls, 2); self.i.personal_unchanged()

    def test_bad_hash_or_pointer_sequence_cannot_publish_assignment_or_links(self):
        original = self.i.objects['/releases/' + self.pointer['manifestBlob']]
        self.i.objects['/releases/' + self.pointer['manifestBlob']] += b' '
        with self.assertRaisesRegex(ReleaseError, 'hash_mismatch'): self.broker.select(USER)
        self.i.objects['/releases/' + self.pointer['manifestBlob']] = original
        self.pointer['highestSequence'] = 0
        self.i.objects['/releases/channels/sandbox.json'] = json.dumps(self.pointer).encode()
        with self.assertRaisesRegex(ReleaseError, 'pointer_mismatch'): self.broker.select(USER)
        self.assertNotIn('billingRelease', self.store.read(USER))
        self.storage.read_link.assert_not_called()

    def test_stale_ordinary_record_cannot_clear_the_assignment(self):
        stale = self.store.read(USER); self.broker.select(USER)
        selected = self.store.read(USER)['billingRelease']
        self.store.save(stale)
        self.assertEqual(self.store.read(USER)['billingRelease'], selected)

    def test_replaced_generation_or_drain_during_link_creation_discards_delivery(self):
        selected = self.broker.select(USER)
        original = self.storage.read_link.side_effect
        def raced(name, seconds):
            record = self.store.read(USER); record['generation'] += 1; self.store._write_record(record)
            return original(name, seconds)
        self.storage.read_link.side_effect = raced
        with self.assertRaisesRegex(ReleaseError, 'delivery_pending'): self.broker.delivery(USER, selected)
        self.assertNotIn('sig=', json.dumps(self.store.read(USER)))

    def test_non_manifest_pointer_is_rejected_before_provisioning(self):
        self.pointer['manifestBlob'] = 'artifacts/' + 'a' * 64
        self.i.objects['/releases/channels/sandbox.json'] = json.dumps(self.pointer).encode()
        entry = BillingEntry(self.store, self.s.provisioner, self.broker)
        with patch.object(self.s.provisioner, 'launch') as launch:
            with self.assertRaises(ReleaseError): entry.advance(USER, EMAIL, OWNER)
        launch.assert_not_called(); self.storage.read_link.assert_not_called()

    def publish_raw(self, raw):
        self.pointer['manifestBlob'] = 'manifests/' + hashlib.sha256(raw).hexdigest() + '.json'
        payload = base64.b64decode(json.loads(raw)['payload'])
        self.pointer.update(manifestSha256=hashlib.sha256(payload).hexdigest(), releaseId=json.loads(payload)['releaseId'])
        self.i.objects['/releases/' + self.pointer['manifestBlob']] = raw
        self.i.objects['/releases/channels/sandbox.json'] = json.dumps(self.pointer).encode()

    def test_invalid_signature_with_matching_object_hash_is_rejected(self):
        envelope = json.loads(self.s.raw)
        manifest = json.loads(base64.b64decode(envelope['payload']))
        manifest['releaseId'] += '-tampered'
        envelope['payload'] = base64.b64encode(json.dumps(manifest).encode()).decode()
        self.publish_raw(json.dumps(envelope).encode())
        with self.assertRaisesRegex(ReleaseError, 'signature_invalid'): self.broker.select(USER)
        self.assertNotIn('billingRelease', self.store.read(USER)); self.storage.read_link.assert_not_called()

    def test_signed_release_without_credit_client_is_rejected_before_provisioning(self):
        manifest = deepcopy(self.s.f.manifest)
        manifest['components'] = [component for component in manifest['components'] if component['id'] != 'editorlm-core']
        self.publish_raw(self.s.f.sign(manifest))
        entry = BillingEntry(self.store, self.s.provisioner, self.broker)
        with patch.object(self.s.provisioner, 'launch') as launch:
            with self.assertRaisesRegex(ReleaseError, 'credit_core_release_required'): entry.advance(USER, EMAIL, OWNER)
        launch.assert_not_called(); self.storage.read_link.assert_not_called()


    def archived_release_fixture(self):
        selected = self.broker.select(USER)
        archive = archiving.ArchiveRunnerTests(); archive.setUp()
        self.addCleanup(archive.doCleanups)
        record = archive.c.read(USER)
        record.update(billingEntry=True, billingRelease=deepcopy(self.store.read(USER)['billingRelease']),
                      releaseTrust=deepcopy(selected['trust']))
        archive.c._write_record(record)
        broker = BillingRelease(archive.c, self.s.release_configuration, storage=self.storage, clock=lambda: self.now)
        return archive, broker, selected

    def promote(self, sequence=None):
        manifest = deepcopy(self.s.f.manifest)
        manifest['sequence'] = sequence if sequence is not None else manifest['sequence'] + 1
        manifest['releaseId'] += '-next'
        self.pointer['highestSequence'] = manifest['sequence']
        self.publish_raw(self.s.f.sign(manifest))
        return manifest

    def test_completed_archive_reselects_signed_channel_without_resetting_trust(self):
        archive, broker, selected = self.archived_release_fixture()
        before = archive.c.read(USER)
        promoted = self.promote()
        # An ordinary retained-VM wake still uses the pinned assignment.
        self.assertEqual(broker.select(USER), selected)
        archive.step()
        self.assertEqual(archive.c.read(USER)['billingRelease'], before['billingRelease'])
        with self.assertRaisesRegex(ReleaseError, 'assignment_pending'): broker.select(USER)
        archive.complete()
        archived = archive.c.read(USER)
        self.assertNotIn('billingRelease', archived)
        for key in ('releaseTrust', 'diskId', 'diskUniqueId', 'filesystemUuid', 'workspaceId', 'generation'):
            self.assertEqual(archived.get(key), before.get(key))
        archive.c.save(before)
        self.assertEqual(archive.c.read(USER), archived)
        next_release = broker.select(USER)
        self.assertEqual(next_release['checked'], promoted)
        self.assertEqual(archive.c.read(USER)['releaseTrust'], selected['trust'])
        self.assertEqual(archive.c.read(USER)['billingRelease']['trust'], next_release['trust'])
        # Replaying a completed archive must not clear the next build's pin.
        pinned = archive.c.read(USER)
        archive.complete()
        self.assertEqual(archive.c.read(USER), pinned)
        # A second promotion or controller restart cannot alter this new boot.
        self.i.objects['/releases/channels/sandbox.json'] = b'{}'
        restarted = BillingRelease(archive.c, self.s.release_configuration, storage=self.storage, clock=lambda: self.now)
        self.assertEqual(restarted.select(USER), next_release)
        self.storage.read_link.assert_not_called()

    def test_archive_during_signature_fetch_cannot_restore_the_retired_assignment(self):
        archive, broker, _ = self.archived_release_fixture()
        read = self.storage.read.side_effect
        def completing(name):
            if name.startswith('manifests/'):
                self.storage.read.side_effect = read
                archive.complete()
            return read(name)
        self.storage.read.side_effect = completing
        with self.assertRaisesRegex(ReleaseError, 'assignment_changed'): broker.select(USER)
        self.assertEqual(archive.c.read(USER)['lifecycle'], 'archived')
        self.assertNotIn('billingRelease', archive.c.read(USER))

    def test_archive_failure_keeps_assignment_until_final_durable_write(self):
        archive, broker, selected = self.archived_release_fixture()
        before = archive.c.read(USER)
        write = archive.c._write_record
        def fail_finish(record):
            if record.get('lifecycle') == 'archived': raise OSError('synthetic archive completion failure')
            write(record)
        with patch.object(archive.c, '_write_record', side_effect=fail_finish):
            with self.assertRaises(OSError): archive.complete()
        record = archive.c.read(USER)
        self.assertEqual(record['billingRelease'], before['billingRelease'])
        self.assertEqual(record['releaseTrust'], selected['trust'])
        with self.assertRaisesRegex(ReleaseError, 'assignment_pending'): broker.select(USER)
        archive.complete()
        self.assertNotIn('billingRelease', archive.c.read(USER))

    def test_verified_archive_retires_os_update_receipts_but_keeps_their_history_and_floor(self):
        archive,broker,selected=self.archived_release_fixture()
        record=archive.c.read(USER)
        # Archive retirement is independent of update execution. These opaque
        # receipts represent an unresolved old-OS attempt; they grant no access.
        update={'id':'retained-attempt','phase':'recovering','generation':record['generation']}
        recovery={'updateId':'retained-attempt','evidence':{'vmId':'discarded-os'}}
        record.update(billingPreparedUpdate=deepcopy(update),billingRecovery=deepcopy(recovery))
        archive.c._write_record(record);stale=deepcopy(record)
        archive.complete();after=archive.c.read(USER)
        self.assertNotIn('billingPreparedUpdate',after);self.assertNotIn('billingRecovery',after)
        self.assertEqual(after['billingPreparedUpdateHistory'],[update])
        self.assertEqual(after['billingRecoveryHistory'],[recovery])
        self.assertEqual(after['releaseTrust'],selected['trust'])
        archive.c.save(stale);self.assertEqual(archive.c.read(USER),after)
        self.assertIsNotNone(broker.select(USER))

    def test_archived_rebuild_rejects_replay_and_same_sequence_substitution(self):
        original_pointer = deepcopy(self.pointer)
        self.promote()
        archive, broker, selected = self.archived_release_fixture()
        archive.complete()
        self.i.objects['/releases/channels/sandbox.json'] = json.dumps(original_pointer).encode()
        with self.assertRaisesRegex(ReleaseError, 'release_replay'): broker.select(USER)
        self.assertNotIn('billingRelease', archive.c.read(USER))
        conflicting = deepcopy(self.s.f.manifest)
        conflicting['sequence'] = selected['trust']['highestSequence']
        conflicting['releaseId'] += '-conflicting'
        self.publish_raw(self.s.f.sign(conflicting))
        with self.assertRaisesRegex(ReleaseError, 'sequence_conflict'): broker.select(USER)
        self.assertEqual(archive.c.read(USER)['releaseTrust'], selected['trust'])
        self.assertNotIn('billingRelease', archive.c.read(USER))
        self.storage.read_link.assert_not_called()


class StorageTests(unittest.TestCase):
    def setUp(self):
        self.now = 100000
        self.key = {'SignedOid': USER, 'SignedTid': WORKSPACE, 'SignedStart': stamp(self.now - 300),
                    'SignedExpiry': stamp(self.now + 21600), 'SignedService': 'b', 'SignedVersion': STORAGE_VERSION,
                    'Value': base64.b64encode(b'x' * 32).decode()}
        self.http = Mock(); self.calls = []
        def call(method, url, **kwargs):
            self.calls.append((method, url, kwargs))
            if url == IDENTITY: return 200, {}, {'access_token': 'synthetic-private-token'}
            if method == 'POST':
                return 200, {}, ('<UserDelegationKey>' + ''.join('<' + k + '>' + v + '</' + k + '>' for k, v in self.key.items()) + '</UserDelegationKey>').encode()
            return 200, {}, b'{}'
        self.http.call.side_effect = call
        self.storage = ReleaseStorage(http=self.http, clock=lambda: self.now)

    def test_fixed_read_only_single_blob_capability_and_cached_delegation_key(self):
        name = 'artifacts/' + 'a' * 64
        value = self.storage.read_link(name, 300)
        parts = urlsplit(value); query = parse_qs(parts.query)
        self.assertEqual(parts.netloc, 'steditorlmtestc05ec920.blob.core.windows.net')
        self.assertEqual(parts.path, '/releases/' + name)
        self.assertEqual(query['sp'], ['r']); self.assertEqual(query['sr'], ['b'])
        self.assertEqual(query['spr'], ['https']); self.assertEqual(query['se'], [stamp(self.now + 300)])
        self.assertNotIn('synthetic-private-token', value)
        self.storage.read_link(name, 300)
        self.assertEqual(sum(method == 'POST' for method, _, _ in self.calls), 1)
        self.now += 20000; self.key['SignedExpiry'] = stamp(self.now + 21600)
        self.storage.read_link(name, 300)
        self.assertEqual(sum(method == 'POST' for method, _, _ in self.calls), 2)

    def test_invalid_path_or_duration_has_no_identity_or_storage_request(self):
        for name, seconds in (('../transfers/x', 300), ('channels/sandbox.json', 300), ('artifacts/' + 'a' * 64, 301),
                              ('artifacts/' + 'a' * 64, True), ('artifacts/a?sp=rw', 300)):
            with self.assertRaises(ReleaseError): self.storage.read_link(name, seconds)
        self.assertEqual(self.calls, [])

    def test_storage_read_cannot_choose_origin_and_enforces_metadata_bound(self):
        self.assertEqual(self.storage.read('channels/sandbox.json'), b'{}')
        self.assertEqual(self.calls[-1][1], self.storage.origin + '/releases/channels/sandbox.json')
        self.assertTrue(self.calls[-1][2]['raw'])
        with self.assertRaises(ReleaseError): self.storage.read('https://foreign.invalid/')
        self.http.call.side_effect = [(200, {}, {'access_token': 'fixture'}), (200, {}, b'x' * (3 * 1024 * 1024 + 1))]
        with self.assertRaises(Fault): self.storage.read('keyrings/' + 'a' * 64 + '.json')

    def test_bad_delegation_response_is_not_cached_and_never_issues_a_link(self):
        self.key['SignedService'] = 'q'
        with self.assertRaises(Fault): self.storage.read_link('artifacts/' + 'a' * 64, 300)
        self.assertIsNone(self.storage.key)

    def test_valid_provider_key_lengths_preserve_the_original_storage_contract(self):
        for length in (32, 64):
            self.key['Value'] = base64.b64encode(b'x' * length).decode()
            self.storage.key = None
            value = self.storage.read_link('artifacts/' + 'a' * 64, 300)
            self.assertEqual(parse_qs(urlsplit(value).query)['sp'], ['r'])
        self.key['Value'] = 'invalid!base64'; self.storage.key = None
        with self.assertRaises(Fault): self.storage.read_link('artifacts/' + 'a' * 64, 300)
        self.assertIsNone(self.storage.key)

    def test_only_release_transport_uses_the_larger_response_limit(self):
        ordinary = Http(); release = ReleaseStorage()
        self.addCleanup(ordinary.session.close); self.addCleanup(release.close)
        self.assertEqual(ordinary.max_bytes, 2 * 1024 * 1024)
        self.assertEqual(release.http.max_bytes, 12 * 1024 * 1024)
        for client in (ordinary, release.http):
            response = Mock(status_code=200, headers={}); response.iter_content.return_value = [b'x' * (3 * 1024 * 1024)]
            context = Mock(); context.__enter__ = Mock(return_value=response); context.__exit__ = Mock(return_value=False)
            client.session.request = Mock(return_value=context)
            if client is ordinary:
                with self.assertRaises(Fault): client.call('GET', 'https://example.invalid', raw=True)
            else: self.assertEqual(len(client.call('GET', 'https://example.invalid', raw=True)[2]), 3 * 1024 * 1024)
            response.iter_content.return_value = [b'x' * (12 * 1024 * 1024 + 1)]
            with self.assertRaises(Fault): client.call('GET', 'https://example.invalid', raw=True)


if __name__ == '__main__': unittest.main()
