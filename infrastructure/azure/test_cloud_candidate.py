import copy
import hashlib
import io
import json
from pathlib import Path
import tarfile
import unittest

import test_cloud_release as fixtures
from cloud_release_candidate import build_candidate, component_from_archive, copy_candidate_helpers
from cloud_release_contract import ReleaseError, verify_release
from cloud_release_ci import WORKFLOW, REPOSITORY, check_run, verify_candidate_provenance
from cloud_release_contract import ACTIVITY_HELPERS
from cloud_release_installer import prepare


class CandidateTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls): fixtures.SignedReleaseTests.setUpClass()

    def setUp(self):
        self.f = fixtures.SignedReleaseTests(); self.f.setUp()
        self.commit = '1' * 40
        core = self.f.component('editorlm-core', '2.6.49', {
            'package.json': b'{"publisher":"editorlm","name":"editorlm","version":"2.6.49"}',
            'out/src/extension.js': b'exports.activate=()=>{}'}, 'vsix')
        core['buildId'] = self.commit
        items = []
        for c in [core, self.f.office, self.f.python]:
            item = {'id': c['id'], 'version': c['version'],
                    'artifact': {k: c['artifact'][k] for k in ['format', 'sha256', 'bytes']}}
            item['artifact']['file'] = c['id'] + '.archive'
            if c['id'] == 'editorlm-core': item['buildId'] = self.commit
            items.append(item)
        self.spec = {'schemaVersion': 1, 'releaseId': 'test-candidate', 'sequence': 3,
                     'base': fixtures.BASE, 'components': items}
        self.output = self.f.base / 'candidate'

    def tearDown(self): self.f.tearDown()

    def build(self, spec=None, output=None):
        return build_candidate(spec or self.spec, self.f.base, output or self.output,
                               adapters=Path(__file__).parent, node=fixtures.NODE, source_commit=self.commit)

    def test_deterministic_candidate_can_enter_existing_signed_contract(self):
        first = self.build(); second = self.build(output=self.f.base / 'second')
        self.assertEqual(first, second)
        raw = (self.output / 'manifest.json').read_bytes(); manifest = json.loads(raw)
        self.assertEqual(first['manifestSha256'], hashlib.sha256(raw).hexdigest())
        self.assertEqual(first['validation'], 'archive-preparation-only'); self.assertFalse(first['signed'])
        self.assertEqual((self.f.base / 'second/manifest.json').read_bytes(), raw)
        signed = self.f.sign(manifest, raw=raw)
        verified, _ = verify_release(signed, self.f.keyring, self.f.anchor['public'], fixtures.NODE,
                                     channel='sandbox', base=fixtures.BASE)
        self.assertEqual(verified, manifest)
        with self.assertRaises(ReleaseError):
            verify_release(raw, self.f.keyring, self.f.anchor['public'], fixtures.NODE,
                           channel='sandbox', base=fixtures.BASE)

    def test_recovery_policy_is_part_of_reviewed_candidate_hash_and_signed_payload(self):
        _,trust=self.f.verify()
        policy={'mode':'restore-verified-previous','previousReleases':[{
            'releaseId':self.f.manifest['releaseId'],'sequence':1,'manifestSha256':trust['manifestSha256']}]}
        self.spec['failureRecovery']=policy
        receipt=self.build();raw=(self.output/'manifest.json').read_bytes();manifest=json.loads(raw)
        self.assertEqual(manifest['failureRecovery'],policy)
        self.assertEqual(receipt['manifestSha256'],hashlib.sha256(raw).hexdigest())
        checked,_=verify_release(self.f.sign(manifest,raw=raw),self.f.keyring,self.f.anchor['public'],fixtures.NODE,
            channel='sandbox',base=fixtures.BASE)
        self.assertEqual(checked['failureRecovery'],policy)
        self.spec['failureRecovery']['previousReleases'][0]['sequence']=3
        with self.assertRaisesRegex(ReleaseError,'recovery_policy_invalid'):
            self.build(output=self.f.base/'invalid-recovery')
        self.assertFalse((self.f.base/'invalid-recovery').exists())

    def test_wrong_hash_missing_core_and_commit_mismatch_leave_no_candidate(self):
        for mutate in [lambda s: s['components'][0]['artifact'].update(sha256='0'*64),
                       lambda s: s['components'].pop(0),
                       lambda s: s['components'][0].update(buildId='2'*40)]:
            value = copy.deepcopy(self.spec); mutate(value)
            with self.assertRaises(ReleaseError): self.build(value)
            self.assertFalse(self.output.exists())
            self.assertEqual(list(self.f.base.glob('.cloud-candidate-*')), [])

    def test_candidate_is_never_overwritten(self):
        receipt = self.build()
        with self.assertRaisesRegex(ReleaseError, 'candidate_output_exists'): self.build()
        self.assertEqual(json.loads((self.output / 'candidate.json').read_bytes()), receipt)

    def test_credit_candidate_requires_and_replays_both_native_activity_adapters(self):
        self.spec['nativeActivity'] = True
        with self.assertRaisesRegex(ReleaseError, 'native_activity_components_missing'): self.build()
        adapters = self.f.base / 'native-adapters'; adapters.mkdir()
        for name in set().union(*ACTIVITY_HELPERS.values()):
            (adapters / name).write_text("exports.patch=s=>s+'\\n// activity';", encoding='utf-8')
        canonical = Path(__file__).resolve().parents[2] / 'src/gateway/cloudFundingReader.js'
        (adapters / 'cloud-funding-admission.cjs').write_bytes(canonical.read_bytes())
        for identity, publisher, extension, version, entry, login in [
            ('codex', 'openai', 'chatgpt', '26.1002.51308', 'out/extension.js', 'webview/login.js'),
            ('claude-code', 'anthropic', 'claude-code', '2.1.294', 'extension.js', 'extension.js')]:
            original = b'exports.activate=()=>{};'
            files = {entry: original, login: original, 'webview/index.js': b'const view=1;',
                     'package.json': json.dumps({'publisher': publisher, 'name': extension, 'version': version}).encode()}
            c = self.f.component(identity, version, files, 'vsix')
            self.spec['components'].append({'id': identity, 'version': version, 'artifact': {
                'file': identity + '.archive', **{k: c['artifact'][k] for k in ['format', 'sha256', 'bytes']}}})
            name = 'cloud-codex-login.cjs' if identity == 'codex' else 'cloud-claude-login.cjs'
            mapping = [{'version': version, 'relative': f'extensions/{publisher}.{extension}-{version}/{login}',
                        'originalHash': hashlib.sha256(original).hexdigest()}]
            (adapters / name).write_text('exports.releases=' + json.dumps(mapping)
                + ";exports.patch=s=>s+'\\n// login';", encoding='utf-8')
        originals = {x['id']: (self.f.base / x['artifact']['file']).read_bytes() for x in self.spec['components']}
        build_candidate(self.spec, self.f.base, self.output, adapters=adapters, node=fixtures.NODE, source_commit=self.commit)
        manifest = json.loads((self.output / 'manifest.json').read_bytes())
        checked, _ = verify_release(self.f.sign(manifest), self.f.keyring, self.f.anchor['public'], fixtures.NODE,
                                    channel='sandbox', base=fixtures.BASE)
        provision = self.f.root / 'provision'; provision.mkdir(exist_ok=True)
        import shutil
        for p in adapters.iterdir(): shutil.copyfile(p, provision / p.name)
        for c in checked['components']:
            self.assertEqual((self.f.base / (c['id'] + '.archive')).read_bytes(), originals[c['id']])
            result = prepare(c, self.f.base / (c['id'] + '.archive'), self.f.root, fixtures.NODE)
            if c['id'] in ('codex', 'claude-code'):
                self.assertIn('nativeActivity', c)
                for row in c['nativeActivity']['files']:
                    self.assertEqual(hashlib.sha256(result[row['path']][0]).hexdigest(), row['installedSha256'])
        (provision / 'cloud-funding-admission.cjs').write_text('// changed dependency', encoding='utf-8')
        native = next(c for c in checked['components'] if c['id'] == 'codex')
        with self.assertRaisesRegex(ReleaseError, 'native_activity_helper_mismatch'):
            prepare(native, self.f.base / 'codex.archive', self.f.root, fixtures.NODE)
        # A running generation keeps its pinned bootstrap overlay. The stopped
        # installer may use authenticated temporary helpers, still bound to the
        # signed receipt, without rewriting that overlay or falling back to it.
        retained = {p.name: p.read_bytes() for p in provision.iterdir()}
        result = prepare(native, self.f.base / 'codex.archive', self.f.root, fixtures.NODE,
                         native_adapters=adapters)
        self.assertEqual(hashlib.sha256(result['out/extension.js'][0]).hexdigest(),
                         native['nativeActivity']['files'][0]['installedSha256'])
        self.assertEqual({p.name: p.read_bytes() for p in provision.iterdir()}, retained)
        # An invalid explicit transport cannot silently fall back to an otherwise
        # valid installed helper set.
        (provision / 'cloud-funding-admission.cjs').write_bytes((adapters / 'cloud-funding-admission.cjs').read_bytes())
        (adapters / 'cloud-funding-admission.cjs').write_text('// untrusted helper', encoding='utf-8')
        with self.assertRaisesRegex(ReleaseError, 'native_activity_helper_mismatch'):
            prepare(native, self.f.base / 'codex.archive', self.f.root, fixtures.NODE,
                    native_adapters=adapters)

    def test_malformed_archive_and_wrong_extension_identity_are_rejected(self):
        self.spec['components'][0]['version'] = 'wrong-version'
        with self.assertRaisesRegex(ReleaseError, 'extension_identity_invalid'): self.build()
        self.assertFalse(self.output.exists())
        item = self.spec['components'][-1]; archive = self.f.base / item['artifact']['file']
        with tarfile.open(archive, 'w') as tar:
            member = tarfile.TarInfo('../escape'); member.size = 1; tar.addfile(member, io.BytesIO(b'x'))
        item['artifact'].update(bytes=archive.stat().st_size, sha256=hashlib.sha256(archive.read_bytes()).hexdigest())
        with self.assertRaisesRegex(ReleaseError, 'path_invalid'):
            component_from_archive(item, inputs=self.f.base, adapters=Path(__file__).parent, node=fixtures.NODE)

    def test_only_relative_input_paths_are_accepted(self):
        for path in ['../editorlm-core.archive', '/editorlm-core.archive', 'C:/input.vsix']:
            value = copy.deepcopy(self.spec); value['components'][0]['artifact']['file'] = path
            with self.assertRaises(ReleaseError): self.build(value)
        self.assertFalse(self.output.exists())

    def test_vendor_extension_needs_an_exact_reviewed_adapter_mapping(self):
        c = self.f.component('codex', 'unmapped-version', {'package.json': b'{}'}, 'vsix')
        item = {'id': c['id'], 'version': c['version'],
                'artifact': {k: c['artifact'][k] for k in ['format', 'sha256', 'bytes']}}
        item['artifact']['file'] = 'codex.archive'
        with self.assertRaisesRegex(ReleaseError, 'adapter_failed'):
            component_from_archive(item, inputs=self.f.base, adapters=Path(__file__).parent, node=fixtures.NODE)

    def test_promotion_binds_candidate_to_exact_workflow_commit_and_attempt(self):
        receipt = self.build()
        run = {'status':'completed', 'conclusion':'success', 'head_branch':'codex/azure-integrated-rollout', 'event':'workflow_dispatch',
               'head_repository':{'full_name':REPOSITORY}, 'path':WORKFLOW, 'head_sha':self.commit,
               'id':123, 'run_attempt':2}
        provenance = {'schemaVersion':1, 'repository':REPOSITORY, 'workflow':WORKFLOW, 'sourceCommit':self.commit,
                      'runId':123, 'runAttempt':2, 'releaseId':receipt['releaseId'], 'manifestSha256':receipt['manifestSha256']}
        (self.output/'provenance.json').write_text(json.dumps(provenance))
        verify_candidate_provenance(self.output,run,receipt['releaseId'],receipt['manifestSha256'])
        for field,value in [('path','.github/workflows/unrelated.yml'), ('conclusion','failure'),
                            ('event','pull_request'), ('head_branch','main'), ('head_branch','other'), ('id',True)]:
            with self.subTest(field=field),self.assertRaises(ReleaseError):check_run({**run,field:value})
        for field,value in [('run_attempt',1), ('head_sha','2'*40), ('id',124)]:
            with self.subTest(field=field),self.assertRaises(ReleaseError):
                verify_candidate_provenance(self.output,{**run,field:value},receipt['releaseId'],receipt['manifestSha256'])
        with self.assertRaises(ReleaseError):
            verify_candidate_provenance(self.output,run,receipt['releaseId'],'0'*64)


if __name__ == '__main__': unittest.main()
