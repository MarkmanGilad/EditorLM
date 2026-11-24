"""Signed cloud-software contract. No network, private key or account operations."""
import base64
import hashlib
import json
from pathlib import PurePosixPath, Path
import re
import posixpath
import subprocess
import time

MAX_DOCUMENT = 2 * 1024 * 1024
MAX_MANIFEST = 8 * 1024 * 1024
MAX_MANIFEST_ENVELOPE = 12 * 1024 * 1024
PROFILES = {
    'codex': ('openai', 'chatgpt', 'cloud-codex-login.cjs'),
    'claude-code': ('anthropic', 'claude-code', 'cloud-claude-login.cjs'),
    'editorlm-core': ('editorlm', 'editorlm', None),
    'office-viewer': ('editorlm', 'office-open-xml-viewer', None),
    'python-runtime': (None, 'python', None),
    'pandoc': (None, 'pandoc', None),
}

# Exact reviewed native activity surfaces. Older signed releases remain readable;
# new credit candidates require these records before they can be promoted.
NATIVE_ACTIVITY = {
    'codex': {
        '26.1002.51308': {'out/extension.js': 'cloud-codex-activity.cjs'},
        '26.1117.41037': {'out/extension.js': 'cloud-codex-activity.cjs'},
    },
    'claude-code': {
        '2.1.294': {'extension.js': 'cloud-claude-activity.cjs',
                    'webview/index.js': 'cloud-claude-funding.cjs'},
        '2.1.331': {'extension.js': 'cloud-claude-activity.cjs',
                    'webview/index.js': 'cloud-claude-funding.cjs'},
    },
}
ACTIVITY_HELPERS = {
    'codex': {'cloud-codex-activity.cjs', 'cloud-funding-admission.cjs'},
    'claude-code': {'cloud-claude-activity.cjs', 'cloud-claude-funding.cjs',
                    'cloud-funding-admission.cjs', 'cloud-claude-login.cjs', 'cloud-codex-login.cjs'},
}


def activity_targets(component):
    require(component['id'] in NATIVE_ACTIVITY, 'native_activity_invalid')
    targets = NATIVE_ACTIVITY[component['id']].get(component['version'])
    require(targets is not None, 'native_activity_version')
    return targets


def validate_activity(component):
    receipt = component['nativeActivity']
    targets = activity_targets(component)
    fields(receipt, ['schemaVersion', 'helpers', 'files'])
    require(type(receipt['schemaVersion']) is int and receipt['schemaVersion'] == 1, 'native_activity_invalid')
    helpers = receipt['helpers']
    require(isinstance(helpers, dict) and set(helpers) == ACTIVITY_HELPERS[component['id']]
            and all(digest(value) for value in helpers.values()), 'native_activity_helpers')
    rows = receipt['files']
    require(isinstance(rows, list) and len(rows) == len(targets), 'native_activity_files')
    seen = set()
    for row in rows:
        fields(row, ['path', 'inputSha256', 'installedSha256'])
        require(isinstance(row['path'], str) and row['path'] in targets and row['path'] not in seen
                and digest(row['inputSha256']) and digest(row['installedSha256']), 'native_activity_files')
        seen.add(row['path'])
        matches = [f for f in component['files'] if f['path'] == row['path']]
        require(len(matches) == 1 and matches[0]['sha256'] == row['installedSha256'], 'native_activity_files')

class ReleaseError(ValueError):
    """Constant diagnostic code; never include credentials or artifact locators."""


def require(condition, code):
    if not condition:
        raise ReleaseError(code)


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, 'duplicate_json_key')
        result[key] = value
    return result


def parse(raw, limit=MAX_DOCUMENT):
    require(isinstance(raw, bytes) and len(raw) <= limit, 'document_size_invalid')
    try:
        return json.loads(raw.decode('utf-8'), object_pairs_hook=unique_object,
                          parse_constant=lambda _: (_ for _ in ()).throw(ReleaseError('nonfinite_json')))
    except (UnicodeError, json.JSONDecodeError):
        raise ReleaseError('invalid_json') from None


def fields(value, allowed, required=None):
    require(isinstance(value, dict) and set(value) <= set(allowed) and
            set(required if required is not None else allowed) <= set(value), 'fields_invalid')


def integer(value, minimum=0):
    return type(value) is int and value >= minimum


def digest(value):
    return isinstance(value, str) and re.fullmatch(r'[a-f0-9]{64}', value) is not None


def name(value):
    return isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', value) is not None


def safe_path(value):
    require(isinstance(value, str) and value and len(value) < 512 and
            '\\' not in value and ':' not in value and '\x00' not in value, 'path_invalid')
    p = PurePosixPath(value)
    require(not p.is_absolute() and p.as_posix() == value and
            all(part not in ('', '.', '..') for part in value.split('/')), 'path_invalid')
    return value


def envelope(raw, public_key, node, *, limit=MAX_DOCUMENT):
    value = parse(raw, ((limit + 2) // 3) * 4 + 8192)
    fields(value, ['payload', 'signature'])
    fields(value['signature'], ['algorithm', 'keyId', 'value'])
    require(value['signature']['algorithm'] in ('Ed25519', 'ES256') and name(value['signature']['keyId']), 'signature_invalid')
    try:
        payload = base64.b64decode(value['payload'], validate=True)
        signature = base64.b64decode(value['signature']['value'], validate=True)
    except (ValueError, TypeError):
        raise ReleaseError('signature_invalid') from None
    require(len(payload) <= limit and len(signature) == 64, 'signature_invalid')
    request = json.dumps({'payload': value['payload'], 'signature': value['signature']['value'],
                          'publicKey': public_key, 'algorithm': value['signature']['algorithm']}).encode()
    try:
        checked = subprocess.run([str(node), str(Path(__file__).with_name('cloud-release-signature.cjs'))],
                                 input=request, capture_output=True, timeout=15)
    except (OSError, subprocess.TimeoutExpired):
        raise ReleaseError('signature_verifier_unavailable') from None
    require(checked.returncode == 0, 'signature_invalid')
    return parse(payload, limit), value['signature']['keyId'], hashlib.sha256(payload).hexdigest()


def verify_release(raw, keyring_raw, trust_anchor, node, *, channel, base, state=None, now=None):
    """The trust anchor, channel and base come from operator configuration, never a project."""
    state = state or {}
    now = time.time() if now is None else now
    ring, _, ring_sha = envelope(keyring_raw, trust_anchor, node)
    fields(ring, ['schemaVersion', 'version', 'keys'])
    require(type(ring['schemaVersion']) is int and ring['schemaVersion'] == 1 and integer(ring['version'], 1), 'keyring_invalid')
    require(ring['version'] >= state.get('keyringVersion', 0), 'keyring_replay')
    if ring['version'] == state.get('keyringVersion', 0):
        require(state.get('keyringSha256') == ring_sha, 'keyring_conflict')
    require(isinstance(ring['keys'], list) and 0 < len(ring['keys']) <= 32, 'keyring_invalid')
    keys = {}
    for key in ring['keys']:
        fields(key, ['keyId', 'publicKey', 'notBefore', 'notAfter', 'revoked', 'algorithm'], ['keyId', 'publicKey', 'notBefore', 'notAfter', 'revoked'])
        require(name(key['keyId']) and key['keyId'] not in keys and
                isinstance(key['publicKey'], str) and len(key['publicKey']) <= 4096 and
                integer(key['notBefore']) and integer(key['notAfter']) and
                key['notBefore'] < key['notAfter'] and type(key['revoked']) is bool, 'keyring_invalid')
        require(key.get('algorithm', 'Ed25519') in ('Ed25519', 'ES256'), 'keyring_invalid')
        keys[key['keyId']] = key
    outer = parse(raw, MAX_MANIFEST_ENVELOPE)
    require(isinstance(outer, dict) and isinstance(outer.get('signature'), dict), 'signature_invalid')
    key = keys.get(outer['signature'].get('keyId'))
    require(key is not None and not key['revoked'] and key['notBefore'] <= now < key['notAfter'], 'key_untrusted')
    require(outer['signature'].get('algorithm') == key.get('algorithm', 'Ed25519'), 'signature_algorithm_mismatch')
    manifest, _, payload_sha = envelope(raw, key['publicKey'], node, limit=MAX_MANIFEST)
    validate_manifest(manifest, channel=channel, base=base, state=state, payload_sha=payload_sha)
    return manifest, {'manifestSha256': payload_sha, 'highestSequence': manifest['sequence'],
                      'keyringVersion': ring['version'], 'keyringSha256': ring_sha}


def validate_manifest(manifest, *, channel, base, state=None, payload_sha=None):
    """Schema/build validation only. Installation still requires verify_release."""
    state = state or {}
    required = ['schemaVersion', 'releaseId', 'sequence', 'channel', 'platform', 'base', 'components']
    fields(manifest, required + ['failureRecovery'], required)
    require(type(manifest['schemaVersion']) is int and manifest['schemaVersion'] == 1 and name(manifest['releaseId']) and
            integer(manifest['sequence'], 1), 'manifest_invalid')
    require(channel in ('sandbox', 'production') and manifest['channel'] == channel and
            manifest['platform'] == 'linux-x64' and manifest['base'] == base, 'release_not_assigned')
    highest = state.get('highestSequence', 0)
    require(integer(highest) and manifest['sequence'] >= highest, 'release_replay')
    if manifest['sequence'] == highest:
        require(state.get('manifestSha256') == payload_sha, 'sequence_conflict')
    if 'failureRecovery' in manifest:
        recovery = manifest['failureRecovery']
        fields(recovery, ['mode', 'previousReleases'])
        require(recovery['mode'] == 'restore-verified-previous' and isinstance(recovery['previousReleases'], list)
                and 1 <= len(recovery['previousReleases']) <= 32, 'recovery_policy_invalid')
        identities = set(); hashes = set(); sequences = set()
        for previous in recovery['previousReleases']:
            fields(previous, ['releaseId', 'sequence', 'manifestSha256'])
            require(name(previous['releaseId']) and previous['releaseId'] != manifest['releaseId']
                    and integer(previous['sequence'], 1) and previous['sequence'] < manifest['sequence']
                    and digest(previous['manifestSha256']) and previous['releaseId'] not in identities
                    and previous['manifestSha256'] not in hashes and previous['sequence'] not in sequences,
                    'recovery_policy_invalid')
            identities.add(previous['releaseId']); hashes.add(previous['manifestSha256']); sequences.add(previous['sequence'])
    components = manifest['components']
    require(isinstance(components, list) and 0 < len(components) <= len(PROFILES), 'components_invalid')
    ids = set()
    for c in components:
        fields(c, ['id', 'version', 'artifact', 'files', 'customization', 'buildId', 'nativeActivity'], ['id', 'version', 'artifact', 'files'])
        require(isinstance(c['id'], str) and c['id'] in PROFILES and c['id'] not in ids and name(c['version']), 'component_unknown')
        ids.add(c['id'])
        if c['id']=='editorlm-core':require(name(c.get('buildId')), 'core_build_identity_missing')
        elif 'buildId' in c:require(name(c['buildId']), 'component_build_identity_invalid')
        fields(c['artifact'], ['format', 'sha256', 'bytes', 'unpackedBytes', 'stripPrefix', 'metadata'], ['format', 'sha256', 'bytes', 'unpackedBytes'])
        a = c['artifact']
        require(a['format'] in ('vsix', 'tar') and digest(a['sha256']) and
                integer(a['bytes'], 1) and integer(a['unpackedBytes'], 1) and
                a['unpackedBytes'] <= 2_000_000_000, 'artifact_invalid')
        if 'metadata' in a:
            require(a['format']=='tar' and isinstance(a['metadata'],list) and len(a['metadata'])<=4, 'artifact_metadata_invalid')
            metadata_paths=set()
            for entry in a['metadata']:
                fields(entry,['path','sha256','bytes'])
                require(entry['path']=='component-manifest.json' and entry['path'] not in metadata_paths and
                        digest(entry['sha256']) and integer(entry['bytes'],1) and entry['bytes']<=MAX_DOCUMENT, 'artifact_metadata_invalid')
                metadata_paths.add(entry['path'])
        if 'stripPrefix' in a:
            require(a['format']=='tar', 'artifact_invalid');safe_path(a['stripPrefix'])
        require(isinstance(c['files'], list) and 0 < len(c['files']) <= 50000, 'files_invalid')
        paths = set()
        for f in c['files']:
            fields(f, ['path', 'sha256', 'bytes', 'mode', 'linkTarget'], ['path', 'sha256', 'bytes', 'mode'])
            path = safe_path(f['path'])
            require(path not in paths and digest(f['sha256']) and integer(f['bytes']) and
                    type(f['mode']) is int and f['mode'] in (0o644, 0o755), 'files_invalid')
            if 'linkTarget' in f:
                target=f['linkTarget']
                require(PROFILES[c['id']][0] is None and a['format']=='tar' and isinstance(target,str) and target and
                        len(target)<512 and '\\' not in target and ':' not in target and '\x00' not in target and
                        not PurePosixPath(target).is_absolute() and f['mode']==0o755, 'link_invalid')
                safe_path(posixpath.normpath(str(PurePosixPath(path).parent/target)))
                require(hashlib.sha256(target.encode()).hexdigest()==f['sha256'] and len(target.encode())==f['bytes'],'link_invalid')
            paths.add(path)
        if PROFILES[c['id']][2]:
            fields(c.get('customization'), ['bundlePath', 'originalBundleSha256', 'installedBundleSha256', 'adapterSha256'])
            custom = c['customization']; safe_path(custom['bundlePath'])
            require(custom['bundlePath'] in paths and
                    all(digest(custom[k]) for k in ['originalBundleSha256', 'installedBundleSha256', 'adapterSha256']),
                    'customization_invalid')
        else:
            require('customization' not in c, 'customization_invalid')
        if 'nativeActivity' in c:
            validate_activity(c)
    return manifest


def verify_failure_recovery(failed_raw, failed_ring, previous_raw, previous_ring, trust_anchor, node, *,
                            channel, base, failed_state, previous_state, now=None):
    """Authorize only failure restoration of an exact previously verified release.

    Both states come from protected controller receipts. This read-only proof is
    not permission to install an older manifest or to reopen editor admission;
    those require independent physical, restored-byte and billing evidence.
    """
    trust_fields = ['manifestSha256', 'highestSequence', 'keyringVersion', 'keyringSha256']
    for receipt in (failed_state, previous_state):
        fields(receipt, trust_fields)
        require(digest(receipt['manifestSha256']) and digest(receipt['keyringSha256'])
                and integer(receipt['highestSequence'], 1) and integer(receipt['keyringVersion'], 1),
                'recovery_binding_invalid')
    failed, floor = verify_release(failed_raw, failed_ring, trust_anchor, node,
        channel=channel, base=base, state=previous_state, now=now)
    previous, restored = verify_release(previous_raw, previous_ring, trust_anchor, node,
        channel=channel, base=base, state=previous_state, now=now)
    require(floor == failed_state and restored == previous_state
            and floor['highestSequence'] > restored['highestSequence']
            and floor['keyringVersion'] >= restored['keyringVersion'], 'recovery_binding_invalid')
    policy = failed.get('failureRecovery')
    reference = {'releaseId': previous['releaseId'], 'sequence': previous['sequence'],
                 'manifestSha256': restored['manifestSha256']}
    require(policy is not None and reference in policy['previousReleases'], 'recovery_not_authorized')
    return previous, {'schemaVersion': 1, 'mode': 'restore-verified-previous',
        'failed': {'releaseId': failed['releaseId'], 'trust': floor},
        'restored': {'releaseId': previous['releaseId'], 'trust': restored}}
