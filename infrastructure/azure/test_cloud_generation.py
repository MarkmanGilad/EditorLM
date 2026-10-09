"""A new OS generation must reinstall software without resetting persistent trust."""
import json
import unittest
from unittest.mock import patch

import test_cloud_release as fixtures
from cloud_release_contract import ReleaseError
from cloud_release_generation import install_generation


class GenerationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fixtures.SignedReleaseTests.setUpClass()

    def setUp(self):
        self.f = fixtures.SignedReleaseTests()
        self.f.setUp()

    def tearDown(self):
        self.f.tearDown()

    def install(self, generation, manifest=None, **changes):
        f = self.f
        args = dict(generation=generation, state_dir=f.state, root=f.root, home=f.home,
                    node=fixtures.NODE, channel='sandbox', base=fixtures.BASE,
                    activity=lambda: False, health=lambda _: True)
        args.update(changes)
        return install_generation(f.sign(manifest or f.manifest), f.keyring, f.anchor['public'],
                                  {'office-viewer': f.base/'office-viewer.archive',
                                   'python-runtime': f.base/'python-runtime.archive'}, **args)

    def test_new_generation_reinstalls_same_release_and_preserves_personal_files(self):
        self.assertTrue(self.install(1)['changed'])
        self.assertFalse(self.install(1)['changed'])
        # Even with the exact same paths/release, a new machine cannot reuse
        # the previous generation's "complete" receipt as installation proof.
        self.assertTrue(self.install(2)['changed'])
        self.assertEqual(json.loads((self.f.state/'watermark.json').read_bytes())['highestSequence'], 1)
        for name, data in self.f.personal.items():
            self.assertEqual(fixtures.Path(name).read_bytes(), data)
        with self.assertRaisesRegex(ReleaseError, 'generation_replay'):
            self.install(1)

    def test_new_generation_cannot_reset_sequence_or_substitute_manifest(self):
        self.install(1, {**self.f.manifest, 'sequence': 3})
        with self.assertRaisesRegex(ReleaseError, 'release_replay'):
            self.install(2)
        with self.assertRaisesRegex(ReleaseError, 'sequence_conflict'):
            self.install(2, {**self.f.manifest, 'sequence': 3, 'releaseId': 'other-release'})

    def test_unresolved_old_journal_cannot_be_applied_to_new_os(self):
        self.install(1)
        path = self.f.state/'generations/1/transaction.json'
        journal = json.loads(path.read_bytes()); journal['phase'] = 'needs_recovery'
        path.write_text(json.dumps(journal))
        with self.assertRaisesRegex(ReleaseError, 'previous_generation_recovery_required'):
            self.install(2)

    def test_failed_health_retains_highwater_and_allows_same_generation_recovery(self):
        with self.assertRaisesRegex(ReleaseError, 'health_unknown_or_failed'):
            self.install(1, {**self.f.manifest, 'sequence': 5}, health=lambda _: False)
        self.assertEqual(json.loads((self.f.state/'watermark.json').read_bytes())['highestSequence'], 5)
        with self.assertRaisesRegex(ReleaseError, 'release_replay'):
            self.install(2)


if __name__ == '__main__': unittest.main()
