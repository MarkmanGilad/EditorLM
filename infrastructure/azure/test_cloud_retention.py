"""Real signed installations establish cleanup candidates; no files are removed."""
import base64
import hashlib
import json
from pathlib import Path
import unittest

import test_cloud_release as fixtures
from cloud_release_contract import ReleaseError
from cloud_release_generation import install_generation
from cloud_release_installer import directory
from cloud_release_retention import inspect_retention


class RetentionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls): fixtures.SignedReleaseTests.setUpClass()

    def setUp(self):
        self.f = fixtures.SignedReleaseTests(); self.f.setUp()
        self.addCleanup(self.f.tearDown)
        self.manifests = []
        for sequence in range(1, 4): self.install(sequence)

    def install(self, sequence):
        f = self.f; version = '0.2.'+str(sequence)
        office = f.component('office-viewer', version, {
            'package.json': json.dumps({'publisher':'editorlm','name':'office-open-xml-viewer','version':version}).encode(),
            'out/main.js': ('verified release '+str(sequence)).encode()}, 'vsix')
        manifest = {**f.manifest, 'sequence':sequence, 'releaseId':'retention-'+str(sequence), 'components':[office,f.python]}
        install_generation(f.sign(manifest), f.keyring, f.anchor['public'],
            {c['id']: f.base/(c['id']+'.archive') for c in manifest['components']},
            generation=1, state_dir=f.state, root=f.root, home=f.home, node=fixtures.NODE,
            channel='sandbox', base=fixtures.BASE, activity=lambda:False, health=lambda _:True)
        self.manifests.append(manifest)

    def inspect(self, **changes):
        f=self.f
        args=dict(root=f.root, home=f.home, state_dir=f.state, generation=1, node=fixtures.NODE,
                  channel='sandbox', base=fixtures.BASE)
        args.update(changes)
        return inspect_retention(f.sign(self.manifests[-1]), f.keyring, f.anchor['public'], **args)

    def journal(self): return self.f.state/'generations/1/transaction.json'

    def test_keeps_actual_current_and_previous_and_selects_only_older_signed_software(self):
        f=self.f
        before={str(p):p.read_bytes() for folder in (f.root,f.home,f.state) for p in folder.rglob('*')
                if p.is_file() and not p.is_symlink() and p.name!='install.lock'}
        result=self.inspect()
        self.assertEqual(result['status'],'selected');self.assertFalse(result['deletionAuthorized'])
        self.assertEqual(result['current']['releaseId'],'retention-3')
        self.assertEqual(result['previous']['releaseId'],'retention-2')
        older='/'.join(directory(self.manifests[0]['components'][0]))
        self.assertEqual([c['path'] for c in result['candidateDirectories']],[older])
        self.assertEqual(len(result['retainedDirectories']),3)  # shared Python plus two viewer versions
        self.assertTrue((f.root/older).is_dir());self.assertTrue(f.old.is_dir())
        for path,data in before.items():self.assertEqual(Path(path).read_bytes(),data)

    def test_missing_predecessor_defers_instead_of_using_highest_history_sequence(self):
        path=self.journal();value=json.loads(path.read_bytes());value.pop('previousInstallation');path.write_text(json.dumps(value))
        result=self.inspect()
        self.assertEqual(result['status'],'deferred');self.assertEqual(result['reason'],'predecessor_unverified')
        self.assertEqual(result['candidateDirectories'],[])

    def test_higher_historical_verification_cannot_replace_actual_predecessor(self):
        from cloud_release_installer import retain_verification
        f=self.f;manifest={**self.manifests[-1], 'sequence':4, 'releaseId':'verified-but-not-committed'}
        raw=f.sign(manifest)
        _,trust=fixtures.contract.verify_release(raw,f.keyring,f.anchor['public'],fixtures.NODE,channel='sandbox',base=fixtures.BASE)
        retain_verification(raw,f.keyring,manifest,trust,f.root,self.journal().parent)
        result=self.inspect()
        self.assertEqual(result['previous']['releaseId'],'retention-2')
        self.assertEqual(len(result['candidateDirectories']),1)

    def test_tampered_current_previous_or_candidate_bytes_refuse_selection(self):
        for manifest in self.manifests:
            path=self.f.root.joinpath(*directory(manifest['components'][0]))/'out/main.js'
            data=path.read_bytes();path.write_bytes(b'corrupt')
            try:
                with self.subTest(release=manifest['releaseId']),self.assertRaises(ValueError):self.inspect()
            finally:path.write_bytes(data)

    def test_forged_history_even_with_matching_filename_is_rejected(self):
        location=self.journal().parent/'verified-releases'
        original=next(location.glob('*.json'));value=json.loads(original.read_bytes())
        value['directories']['office-viewer']='../personal'
        raw=json.dumps(value,sort_keys=True,separators=(',',':')).encode()
        path=location/(hashlib.sha256(raw).hexdigest()+'.json');path.write_bytes(raw);path.chmod(0o600)
        with self.assertRaisesRegex(ReleaseError,'retention_history_binding_invalid'):self.inspect()

    def test_cross_generation_relative_scope_and_linked_history_are_rejected(self):
        with self.assertRaises(ValueError):self.inspect(generation=2)
        with self.assertRaisesRegex(ReleaseError,'retention_scope_invalid'):self.inspect(root=Path('relative'))
        path=next((self.journal().parent/'verified-releases').glob('*.json'))
        outside=self.f.base/'outside-receipt';path.rename(outside);path.symlink_to(outside)
        with self.assertRaisesRegex(ReleaseError,'linked_control_path'):self.inspect()

    def test_current_metadata_change_never_gets_overwritten_or_accepted(self):
        path=self.f.root/'asset-manifest.json';data=path.read_bytes()+b' '
        path.write_bytes(data)
        with self.assertRaisesRegex(ReleaseError,'retention_metadata_changed'):self.inspect()
        self.assertEqual(path.read_bytes(),data)

    def test_predecessor_must_have_exact_signed_history(self):
        path=self.journal();value=json.loads(path.read_bytes())
        value['previousInstallation']['trust']['manifestSha256']='a'*64
        path.write_text(json.dumps(value))
        with self.assertRaisesRegex(ReleaseError,'retention_history_identity_missing'):self.inspect()


if __name__=='__main__':unittest.main()
