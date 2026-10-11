"""Installed bytes and registrations, not a successful updater report, prove state."""
import copy
import hashlib
import json
import os
from pathlib import Path
import unittest

import test_cloud_release as fixtures
from cloud_release_contract import PROFILES
from cloud_release_generation import install_generation
from cloud_release_installer import directory
from cloud_release_inspection import inspect_installation, inventory_fingerprint


class InspectionTransportTests(unittest.TestCase):
    def test_full_inventory_fingerprint_is_compact_order_independent_and_sensitive(self):
        files = [{'path': 'source/שלום/' + str(i), 'sha256': hashlib.sha256(str(i).encode()).hexdigest(),
                  'bytes': i, 'mode': 0o644} for i in range(25057)]
        self.assertGreater(len(json.dumps(files)), 3 * 1024 * 1024)
        expected = inventory_fingerprint(files)
        self.assertLess(len(json.dumps(expected)), 120)
        self.assertEqual(expected, inventory_fingerprint(list(reversed(files))))
        self.assertNotEqual(expected, inventory_fingerprint(files[:-1]))
        for key, changed in [('path', 'other'), ('sha256', '0' * 64), ('bytes', 999), ('linkTarget', 'other')]:
            altered = [dict(f) for f in files]; altered[0][key] = changed
            self.assertNotEqual(expected, inventory_fingerprint(altered))
        altered = [dict(f) for f in files]; altered[0]['mode'] = 0o755
        self.assertNotEqual(expected, inventory_fingerprint(altered))


class InspectionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls): fixtures.SignedReleaseTests.setUpClass()

    def setUp(self):
        self.f = fixtures.SignedReleaseTests(); self.f.setUp()
        f = self.f; raw = f.sign(f.manifest)
        _, trust = fixtures.contract.verify_release(raw, f.keyring, f.anchor['public'], fixtures.NODE,
                                                    channel='sandbox', base=fixtures.BASE)
        install_generation(raw, f.keyring, f.anchor['public'],
                           {c['id']: f.base / (c['id'] + '.archive') for c in f.manifest['components']},
                           generation=1, state_dir=f.state, root=f.root, home=f.home,
                           node=fixtures.NODE, channel='sandbox', base=fixtures.BASE,
                           activity=lambda: False, health=lambda _: True)
        self.expected = {'generation': 1, 'trust': trust, 'releaseId': f.manifest['releaseId'], 'components': []}
        for c in f.manifest['components']:
            area, folder = directory(c); publisher, name, _ = PROFILES[c['id']]
            value = {'area': area, 'directory': folder, 'version': c['version'],
                     'inventory': inventory_fingerprint(c['files'], posix=os.name != 'nt')}
            if publisher: value['extensionId'] = publisher + '.' + name
            else: value.update(pointer='runtime/python-3.12.10', entry='')
            self.expected['components'].append(value)

    def tearDown(self): self.f.tearDown()

    def inspect(self, **changes):
        return inspect_installation({**self.expected, **changes}, root=self.f.root, home=self.f.home, state=self.f.state)

    def test_success_inspects_bytes_and_preserves_personal_files(self):
        self.assertEqual(self.inspect(), {'componentsVerified': 2, 'filesVerified': 3})
        for path, original in self.f.personal.items(): self.assertEqual(Path(path).read_bytes(), original)

    def test_stale_generation_and_trust_receipts_rejected(self):
        with self.assertRaises(ValueError): self.inspect(generation=2)
        with self.assertRaises(ValueError): self.inspect(trust={**self.expected['trust'], 'highestSequence': 2})
        path = self.f.state / 'generations/1/transaction.json'
        value = json.loads(path.read_bytes()); value['phase'] = 'needs_recovery'; path.write_text(json.dumps(value))
        with self.assertRaises(ValueError): self.inspect()

    def test_success_receipt_cannot_hide_tampered_or_extra_files(self):
        c = self.expected['components'][0]; root = self.f.root / c['area'] / c['directory']
        path = root / 'out/main.js'; original = path.read_bytes(); path.write_bytes(b'x' * len(original))
        with self.assertRaises(ValueError): self.inspect()
        path.write_bytes(original); extra = root / 'extra.js'; extra.write_text('unreviewed')
        with self.assertRaises(ValueError): self.inspect()

    def test_inventory_detects_renamed_file_and_changed_link_target(self):
        c = self.expected['components'][0]; root = self.f.root / c['area'] / c['directory']
        path = root / 'out/main.js'; renamed = path.with_name('renamed.js')
        path.rename(renamed)
        with self.assertRaises(ValueError): self.inspect()
        renamed.rename(path)
        path.unlink(); path.symlink_to(root / 'package.json')
        with self.assertRaises(ValueError): self.inspect()

    def test_removed_and_duplicate_active_registration_rejected(self):
        path = self.f.user_registry; rows = json.loads(path.read_bytes())
        path.write_text(json.dumps(rows[1:]))
        with self.assertRaises(ValueError): self.inspect()
        path.write_text(json.dumps(rows + [rows[0]]))
        with self.assertRaises(ValueError): self.inspect()
        changed = copy.deepcopy(rows); changed[0]['location']['path'] = '/other/location'
        path.write_text(json.dumps(changed))
        with self.assertRaises(ValueError): self.inspect()

    def test_active_extension_link_and_runtime_pointer_must_match(self):
        c = self.expected['components'][0]; link = self.f.user_extensions / c['directory']
        link.unlink(); link.symlink_to(self.f.old, target_is_directory=True)
        with self.assertRaises(ValueError): self.inspect()
        link.unlink(); link.symlink_to(self.f.root / c['area'] / c['directory'], target_is_directory=True)
        alias = self.f.root / 'runtime/python-3.12.10'; alias.unlink()
        with self.assertRaises(ValueError): self.inspect()

    def test_linked_persistent_receipt_cannot_claim_completion(self):
        path = self.f.state / 'watermark.json'; other = self.f.base / 'user-receipt.json'
        other.write_bytes(path.read_bytes()); path.unlink(); path.symlink_to(other)
        with self.assertRaises(ValueError): self.inspect()


if __name__ == '__main__': unittest.main()
