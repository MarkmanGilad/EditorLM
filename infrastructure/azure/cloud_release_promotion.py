"""Owner-approved immutable release promotion. Private signing keys stay in Key Vault.

The caller supplies an independently approved payload hash and release ID.
Candidate archives are data, never executable build scripts. A conditional
pointer write serializes promotions and retains a global sequence watermark.
"""
import base64
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile

from cloud_release_contract import MAX_MANIFEST, parse, require, verify_release


def promotion_guard(environment):
    require(environment.get('GITHUB_EVENT_NAME') == 'workflow_dispatch', 'owner_dispatch_required')
    require(environment.get('GITHUB_REPOSITORY') == 'MarkmanGilad/EditorLM'
            and environment.get('GITHUB_REF') == 'refs/heads/codex/azure-integrated-rollout'
            and environment.get('GITHUB_WORKFLOW_REF') == 'MarkmanGilad/EditorLM/.github/workflows/cloud-release-promote.yml@refs/heads/codex/azure-integrated-rollout'
            and environment.get('GITHUB_ACTOR') == 'MarkmanGilad'
            and environment.get('GITHUB_TRIGGERING_ACTOR') == 'MarkmanGilad', 'owner_dispatch_required')


def promote(folder, approved_id, approved_sha, *, keyring, anchor, node, base, signer, store):
    folder = Path(folder)
    require(re.fullmatch(r'[a-f0-9]{64}', approved_sha or '') is not None, 'approval_invalid')
    payload = (folder / 'manifest.json').read_bytes()
    require(hashlib.sha256(payload).hexdigest() == approved_sha, 'approval_hash_mismatch')
    manifest = parse(payload, MAX_MANIFEST)
    require(manifest.get('releaseId') == approved_id and manifest.get('channel') == 'sandbox', 'approval_release_mismatch')
    signature, key_id = signer(hashlib.sha256(payload).digest())
    require(isinstance(signature, bytes) and len(signature) == 64, 'signature_invalid')
    envelope = json.dumps({'payload': base64.b64encode(payload).decode(), 'signature': {
        'algorithm': 'ES256', 'keyId': key_id, 'value': base64.b64encode(signature).decode()}}, separators=(',', ':')).encode()
    previous, etag = store.current()
    checked, watermark = verify_release(envelope, keyring, anchor, node, channel='sandbox', base=base, state=previous or {})
    # Read everything and check it before the first artifact publication.
    artifacts = []
    for component in checked['components']:
        digest = component['artifact']['sha256']
        path = folder / (digest + '.artifact')
        require(not path.is_symlink() and path.is_file(), 'artifact_missing')
        data = path.read_bytes()
        require(len(data) == component['artifact']['bytes'] and hashlib.sha256(data).hexdigest() == digest, 'artifact_hash_mismatch')
        artifacts.append((digest, data))
    for digest, data in artifacts:
        store.immutable('artifacts/' + digest, data)
    # ECDSA can produce different valid signatures for identical payloads.
    # Address the envelope bytes separately from the owner's payload hash.
    manifest_blob = 'manifests/' + hashlib.sha256(envelope).hexdigest() + '.json'
    store.immutable(manifest_blob, envelope)
    ring_sha = hashlib.sha256(keyring).hexdigest()
    store.immutable('keyrings/' + ring_sha + '.json', keyring)
    pointer = dict(watermark, releaseId=approved_id, keyringBlobSha256=ring_sha,
                   manifestBlob=manifest_blob)
    store.compare_exchange(pointer, etag)
    return pointer


def key_vault_signer(key_uri, key_id):
    require(re.fullmatch(r'https://kv-editorlm-test-c05ec9\.vault\.azure\.net/keys/releases/[a-f0-9]{32}', key_uri or '') is not None,
            'signing_target_invalid')
    def sign(digest):
        # Azure signs an already-computed SHA-256 digest; the verifier hashes
        # the original payload once. Do not call signData on this digest.
        args = ['az', 'keyvault', 'key', 'sign', '--id', key_uri, '--algorithm', 'ES256',
                '--digest', base64.b64encode(digest).decode(), '--output', 'json', '--only-show-errors']
        result = subprocess.run(args, capture_output=True, check=True, timeout=60)
        value = json.loads(result.stdout)
        encoded = value.get('signature')
        require(value.get('algorithm') == 'ES256' and value.get('keyId') == key_uri
                and isinstance(encoded, str), 'signature_invalid')
        return base64.urlsafe_b64decode(encoded + '=' * (-len(encoded) % 4)), key_id
    return sign


class AzureReleaseStore:
    """Private test release objects with conditional, never blind, writes.

    The signing runner needs data access to this one release container only.
    CLI output stays captured, including errors; it is never a log payload.
    """
    account = 'steditorlmtestc05ec920'
    container = 'releases'
    pointer = 'channels/sandbox.json'

    def __init__(self, runner=subprocess.run):
        self.runner = runner

    def call(self, *args):
        result = self.runner(['az', 'storage', 'blob', *args, '--account-name', self.account,
                              '--container-name', self.container, '--auth-mode', 'login',
                              '--only-show-errors', '--output', 'json'], capture_output=True, timeout=180)
        require(result.returncode == 0, 'release_storage_failed')
        return json.loads(result.stdout) if result.stdout.strip() else None

    def read(self, name):
        if not self.call('exists', '--name', name)['exists']:
            return None, None
        properties = self.call('show', '--name', name)
        etag = properties['properties']['etag']
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'blob'
            self.call('download', '--name', name, '--file', str(path), '--if-match', etag,
                      '--no-progress')
            return path.read_bytes(), etag

    def current(self):
        data, etag = self.read(self.pointer)
        return (parse(data) if data is not None else None), etag

    def immutable(self, name, data):
        require(re.fullmatch(r'(artifacts/[a-f0-9]{64}|(?:manifests|keyrings)/[a-f0-9]{64}\.json)', name) is not None,
                'release_object_invalid')
        existing, _ = self.read(name)
        if existing is not None:
            require(existing == data, 'release_object_conflict')
            return
        self.write(name, data, '--if-none-match', '*')

    def write(self, name, data, *condition):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'blob'
            path.write_bytes(data)
            self.call('upload', '--name', name, '--file', str(path), '--overwrite', 'true',
                      '--no-progress', *condition)

    def compare_exchange(self, value, etag):
        data = json.dumps(value, separators=(',', ':')).encode()
        self.write(self.pointer, data, *(['--if-match', etag] if etag else ['--if-none-match', '*']))


def main():
    import argparse
    import os
    import shutil
    promotion_guard(os.environ)
    parser = argparse.ArgumentParser()
    parser.add_argument('--candidate', required=True)
    parser.add_argument('--release-id', required=True)
    parser.add_argument('--manifest-sha256', required=True)
    parser.add_argument('--configuration', required=True)
    args = parser.parse_args()
    config = parse(Path(args.configuration).read_bytes())
    # This config belongs to the reviewed workflow checkout, never the candidate.
    require(config['subscriptionId'] == 'c05ec920-9a4d-4735-a244-dea788a58964'
            and config['tenantId'] == '9a01805e-e524-4232-9a08-e1fac3b477de', 'signing_target_invalid')
    account = subprocess.run(['az', 'account', 'show', '--output', 'json'], capture_output=True, timeout=30)
    require(account.returncode == 0, 'signing_identity_unavailable')
    identity = json.loads(account.stdout)
    require(identity['id'] == config['subscriptionId'] and identity['tenantId'] == config['tenantId'],
            'signing_target_invalid')
    node = shutil.which('node'); require(node is not None, 'signature_verifier_unavailable')
    result = promote(args.candidate, args.release_id, args.manifest_sha256,
                     keyring=json.dumps(config['keyring'], separators=(',', ':')).encode(),
                     anchor=config['trustAnchor'], node=node, base=config['base'],
                     signer=key_vault_signer(config['keyUri'], config['keyId']), store=AzureReleaseStore())
    print(json.dumps({'releaseId': result['releaseId'], 'manifestSha256': result['manifestSha256'],
                      'channel': 'sandbox'}))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        # Provider responses may contain credential-bearing locators.
        raise SystemExit('Release promotion failed; no success receipt was issued.') from None
