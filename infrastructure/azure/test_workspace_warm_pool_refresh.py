"""Release refresh preserves durable claims and retires only anonymous machines."""
from copy import deepcopy
from pathlib import Path
import tempfile
import threading
import unittest

import test_workspace_warm_pool_contract as fixtures
from test_workspace_warm_pool import Azure
from workspace_warm_pool import WarmPool
from workspace_warm_pool_catalog import WarmCatalog
from workspace_warm_pool_contract import checked_intent, creation_request, observe_standby, slot_intent, slot_tags


def pointer(sequence, digest):
    return dict(releaseId='test-release-' + str(sequence), highestSequence=sequence,
                manifestSha256=digest * 64, manifestBlob='manifests/' + digest * 64 + '.json',
                keyringBlobSha256='c' * 64)


class WarmRefreshTests(unittest.TestCase):
    def setUp(self):
        fixtures.WarmContractTests.setUp(self)
        self.config['warmPoolRelease'] = pointer(1, 'a')
        self.config['warmPool']['expiresAtUs'] = 400_000_000
        self.intent = slot_intent(self.config, fixtures.SLOT, 100)
        self.vm['tags'] = slot_tags(self.intent)
        self.vm['properties']['networkProfile']['networkInterfaces'][0]['properties'] = {'deleteOption': 'Delete'}
        self.updated = deepcopy(self.config)
        self.updated['warmPoolRelease'] = pointer(2, 'b')
        self.updated['warmPool']['expiresAtUs'] = 3_000_000_000
        self.updated['warmPoolHistory'] = [dict(expiresAtUs=400_000_000, slotTtlSeconds=600,
                                               release=deepcopy(self.config['warmPoolRelease']))]
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory())) / 'pool'
        self.lock = threading.RLock()
        self.catalog = WarmCatalog(self.folder, self.config, self.lock)
        previous = self.catalog.read()
        planned = deepcopy(previous)
        planned['revision'] += 1
        planned['slots'].append(dict(intent=self.intent, phase='planned', observation=None, claim=None))
        self.catalog.save(previous, planned)

    def ready(self):
        previous = self.catalog.read()
        creating = deepcopy(previous)
        creating['revision'] += 1
        creating['slots'][0]['phase'] = 'creating'
        self.catalog.save(previous, creating)
        ready = deepcopy(creating)
        ready['revision'] += 1
        ready['slots'][0].update(phase='ready', observation=observe_standby(
            self.config, self.intent, self.vm, now_us=101) | dict(guestReceiptSha256='d' * 64))
        self.catalog.save(creating, ready)

    def reopen(self):
        return WarmCatalog(self.folder, self.updated, self.lock)

    def test_history_is_explicit_and_preserves_exact_intent_without_rewriting_catalog(self):
        before = self.catalog.file.read_bytes()
        missing = deepcopy(self.updated)
        del missing['warmPoolHistory']
        with self.assertRaises(ValueError):
            WarmCatalog(self.folder, missing, self.lock).read()
        self.assertEqual(self.reopen().read(), self.catalog.read())
        self.assertEqual(self.catalog.file.read_bytes(), before)
        with self.assertRaises(ValueError):
            creation_request(self.updated, self.intent, now_us=102)

    def test_history_cannot_authorize_changed_identity_expiry_or_release(self):
        for key, value in [('vmName', 'editorlm-ws-foreign'), ('controllerId', fixtures.SLOT),
                           ('expiresAtUs', 400_000_001), ('sshPublicKeySha256', 'f' * 64),
                           ('release', pointer(1, 'f'))]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                checked_intent(self.updated, dict(self.intent, **{key: value}))
        for previous in [dict(self.updated['warmPoolHistory'][0], release=pointer(3, 'a')),
                         dict(self.updated['warmPoolHistory'][0], release=pointer(2, 'a')),
                         dict(self.updated['warmPoolHistory'][0], slotTtlSeconds=True)]:
            config = deepcopy(self.updated)
            config['warmPoolHistory'] = [previous]
            with self.assertRaises(ValueError):
                checked_intent(config, self.intent)

    def test_old_ready_slot_cannot_be_selected_under_new_policy(self):
        self.ready()
        before = self.catalog.file.read_bytes()
        self.assertIsNone(self.reopen().claim(fixtures.USER, fixtures.USER, fixtures.SLOT, fixtures.USER, 102))
        self.assertEqual(self.catalog.file.read_bytes(), before)

    def test_history_cannot_be_used_to_add_an_obsolete_slot_to_a_fresh_catalog(self):
        catalog = WarmCatalog(self.folder / 'new', self.updated, self.lock)
        previous = catalog.read()
        invalid = deepcopy(previous)
        invalid['revision'] += 1
        invalid['slots'] = self.catalog.read()['slots']
        with self.assertRaises(ValueError):
            catalog.save(previous, invalid)
        self.assertEqual(catalog.read(), previous)

    def test_window_extension_alone_preserves_original_expiry_and_bars_new_selection(self):
        self.ready()
        self.updated['warmPoolRelease'] = deepcopy(self.config['warmPoolRelease'])
        catalog = self.reopen()
        self.assertEqual(catalog.read()['slots'][0]['intent']['expiresAtUs'], 400_000_000)
        self.assertIsNone(catalog.claim(fixtures.USER, fixtures.USER, fixtures.SLOT, fixtures.USER, 102))

    def test_existing_claim_recovers_unchanged_after_release_and_window_refresh(self):
        self.ready()
        claim = self.catalog.claim(fixtures.USER, fixtures.USER, fixtures.SLOT, fixtures.USER, 102)
        before = self.catalog.file.read_bytes()
        reopened = self.reopen()
        self.assertEqual(reopened.claim(fixtures.USER, fixtures.USER, fixtures.SLOT, fixtures.USER, 500_000_000), claim)
        self.assertEqual(self.catalog.file.read_bytes(), before)
        azure = Azure(self.updated)
        pool = WarmPool(reopened, azure, None, clock=lambda: 500_000_000, new_id=lambda: fixtures.USER)
        self.assertEqual(pool.advance()['action'], 'planned')
        slots = reopened.read()['slots']
        self.assertEqual(slots[0], claim)
        self.assertEqual(slots[1]['intent']['release'], self.updated['warmPoolRelease'])
        self.assertEqual(azure.writes, [])

    def test_unsubmitted_obsolete_slot_retires_without_creating_old_release(self):
        catalog = self.reopen()
        azure = Azure(self.updated)
        pool = WarmPool(catalog, azure, None, clock=lambda: 102, new_id=lambda: fixtures.USER)
        self.assertEqual(pool.advance()['action'], 'retired')
        self.assertEqual(azure.writes, [])
        self.assertEqual(pool.advance()['action'], 'planned')
        self.assertEqual(catalog.read()['slots'][1]['intent']['release'], self.updated['warmPoolRelease'])

    def test_obsolete_standby_retires_before_replacement_and_never_touches_owned_vm(self):
        self.ready()
        catalog = self.reopen()
        azure = Azure(self.updated)
        pool = WarmPool(catalog, azure, None, clock=lambda: 102, new_id=lambda: fixtures.USER)
        vm_path = pool._paths(self.intent)[0]
        azure.values[vm_path] = deepcopy(self.vm)
        self.assertEqual(pool.advance()['action'], 'retiring')
        self.assertEqual([call[0] for call in azure.writes], ['DELETE'])
        self.assertEqual(pool.advance()['action'], 'wait')
        del azure.values[vm_path]
        self.assertEqual(pool.advance()['action'], 'retired')
        self.assertEqual(pool.advance()['action'], 'planned')
        self.assertEqual(catalog.read()['slots'][1]['intent']['release'], self.updated['warmPoolRelease'])

    def test_release_refresh_never_deletes_an_attached_or_owned_machine(self):
        self.ready()
        azure = Azure(self.updated)
        pool = WarmPool(self.reopen(), azure, None, clock=lambda: 102)
        owned = deepcopy(self.vm)
        owned['tags']['ownerId'] = fixtures.USER
        owned['properties']['storageProfile']['dataDisks'] = [{'lun': 0}]
        azure.values[pool._paths(self.intent)[0]] = owned
        self.assertEqual(pool.advance()['action'], 'quarantined')
        self.assertEqual(azure.writes, [])


if __name__ == '__main__':
    unittest.main()
