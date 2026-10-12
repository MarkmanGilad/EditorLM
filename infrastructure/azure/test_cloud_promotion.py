import unittest
import base64
import hashlib
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock
import test_cloud_release as fixtures
from cloud_release_contract import ReleaseError
from cloud_release_promotion import promotion_guard, key_vault_signer, promote, AzureReleaseStore


class PromotionBoundaryTests(unittest.TestCase):
    def test_owner_dispatch_and_owner_rerun_only_from_isolated_branch(self):
        env = {'GITHUB_EVENT_NAME': 'workflow_dispatch', 'GITHUB_REPOSITORY': 'MarkmanGilad/EditorLM',
               'GITHUB_WORKFLOW_REF': 'MarkmanGilad/EditorLM/.github/workflows/cloud-release-promote.yml@refs/heads/codex/azure-integrated-rollout',
               'GITHUB_REF': 'refs/heads/codex/azure-integrated-rollout', 'GITHUB_ACTOR': 'MarkmanGilad', 'GITHUB_TRIGGERING_ACTOR': 'MarkmanGilad'}
        promotion_guard(env)
        for field, value in [('GITHUB_EVENT_NAME', 'push'), ('GITHUB_REF', 'refs/heads/main'), ('GITHUB_WORKFLOW_REF', 'other'), ('GITHUB_REF', 'refs/heads/other'),
                             ('GITHUB_ACTOR', 'other'), ('GITHUB_TRIGGERING_ACTOR', 'other'),
                             ('GITHUB_REPOSITORY', 'other/EditorLM')]:
            with self.subTest(field=field), self.assertRaises(ReleaseError): promotion_guard({**env, field: value})

    def test_signer_rejects_other_vaults_keys_and_unversioned_key(self):
        for uri in ['https://kv-editorlm-release-0066.vault.azure.net/keys/releases/' + 'a'*32,
                    'https://kv-editorlm-test-c05ec9.vault.azure.net/keys/anchor/' + 'a'*32,
                    'https://kv-editorlm-test-c05ec9.vault.azure.net/keys/releases']:
            with self.assertRaises(ReleaseError): key_vault_signer(uri, 'test')

    def test_azure_signature_contract_and_key_identity(self):
        from unittest.mock import patch
        uri = 'https://kv-editorlm-test-c05ec9.vault.azure.net/keys/releases/' + 'a'*32
        response = {'algorithm': 'ES256', 'keyId': uri, 'signature': base64.b64encode(b's'*64).decode()}
        with patch('cloud_release_promotion.subprocess.run', return_value=SimpleNamespace(stdout=json.dumps(response).encode())):
            self.assertEqual(key_vault_signer(uri, 'key')(b'd'*32), (b's'*64, 'key'))
        response['keyId'] = uri + 'other'
        with patch('cloud_release_promotion.subprocess.run', return_value=SimpleNamespace(stdout=json.dumps(response).encode())):
            with self.assertRaises(ReleaseError): key_vault_signer(uri, 'key')(b'd'*32)

    def test_deployed_keyring_binds_es256_to_configured_release_key(self):
        from cloud_release_contract import envelope
        config = json.loads(Path(__file__).with_name('test-release-signing.json').read_bytes())
        ring, _, _ = envelope(json.dumps(config['keyring']).encode(), config['trustAnchor'], fixtures.NODE)
        key = next(item for item in ring['keys'] if item['keyId'] == config['keyId'])
        self.assertEqual(key['algorithm'], 'ES256')
        self.assertFalse(key['revoked'])
        self.assertEqual(config['keyUri'].rsplit('/', 1)[1], key['keyId'])

    def test_storage_conditional_writes_and_no_account_key(self):
        calls = []
        def run(args, **kwargs):
            calls.append(args)
            return SimpleNamespace(returncode=0, stdout=b'{}')
        store = AzureReleaseStore(run)
        store.compare_exchange({'highestSequence': 1}, None)
        self.assertIn('--if-none-match', calls[-1]); self.assertIn('*', calls[-1])
        store.compare_exchange({'highestSequence': 2}, 'previous-etag')
        self.assertIn('--if-match', calls[-1]); self.assertIn('previous-etag', calls[-1])
        self.assertIn('login', calls[-1]); self.assertNotIn('--account-key', calls[-1])


class SignedPromotionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fixtures.SignedReleaseTests.setUpClass()
        cls.ec = fixtures.node_json("const c=require('node:crypto'),p=c.generateKeyPairSync('ec',{namedCurve:'prime256v1'});process.stdout.write(JSON.stringify({public:p.publicKey.export({type:'spki',format:'pem'}),private:p.privateKey.export({type:'pkcs8',format:'pem'})}));")

    def setUp(self):
        self.f = fixtures.SignedReleaseTests(); self.f.setUp()
        self.payload = json.dumps(self.f.manifest).encode()
        (self.f.base/'manifest.json').write_bytes(self.payload)
        self.sha = hashlib.sha256(self.payload).hexdigest()
        for component in self.f.manifest['components']:
            (self.f.base/(component['artifact']['sha256']+'.artifact')).write_bytes((self.f.base/(component['id']+'.archive')).read_bytes())
        ring = self.f.ring; ring['keys'][0]['publicKey'] = self.ec['public']; ring['keys'][0]['algorithm'] = 'ES256'
        self.ring = self.f.sign(ring, self.f.anchor)
        self.store = Mock(); self.store.current.return_value = (None, None)

    def tearDown(self): self.f.tearDown()

    def signer(self, digest):
        self.assertEqual(digest, hashlib.sha256(self.payload).digest())
        source = "const c=require('node:crypto'),fs=require('node:fs'),r=JSON.parse(fs.readFileSync(0));process.stdout.write(JSON.stringify(c.sign('sha256',Buffer.from(r.payload,'base64'),{key:r.key,dsaEncoding:'ieee-p1363'}).toString('base64')));"
        signature = fixtures.node_json(source, {'payload': base64.b64encode(self.payload).decode(), 'key': self.ec['private']})
        return base64.b64decode(signature), 'test-key'

    def promote(self, **changes):
        args = dict(keyring=self.ring, anchor=self.f.anchor['public'], node=fixtures.NODE,
                    base=fixtures.BASE, signer=self.signer, store=self.store)
        args.update(changes)
        return promote(self.f.base, self.f.manifest['releaseId'], self.sha, **args)

    def test_signed_objects_precede_conditional_pointer_and_replay_rejected(self):
        receipt = self.promote()
        self.assertEqual(receipt['manifestSha256'], self.sha)
        self.assertEqual(self.store.method_calls[-1][0], 'compare_exchange')
        self.store.current.return_value = ({**receipt, 'highestSequence': 2}, 'etag')
        self.store.reset_mock()
        with self.assertRaisesRegex(ReleaseError, 'release_replay'): self.promote()
        self.store.immutable.assert_not_called(); self.store.compare_exchange.assert_not_called()

    def test_corrupt_candidate_cannot_publish_any_object(self):
        component = self.f.manifest['components'][-1]
        (self.f.base/(component['artifact']['sha256']+'.artifact')).write_bytes(b'corrupted')
        with self.assertRaisesRegex(ReleaseError, 'artifact_hash_mismatch'): self.promote()
        self.store.immutable.assert_not_called(); self.store.compare_exchange.assert_not_called()

    def test_owner_hash_is_checked_before_key_vault_call(self):
        (self.f.base/'manifest.json').write_bytes(self.payload + b' ')
        signer = Mock()
        with self.assertRaisesRegex(ReleaseError, 'approval_hash_mismatch'): self.promote(signer=signer)
        signer.assert_not_called(); self.store.current.assert_not_called()


if __name__ == '__main__': unittest.main()
