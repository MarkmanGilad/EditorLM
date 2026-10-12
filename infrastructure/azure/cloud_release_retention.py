"""Signed software retention selection and observation; never deletion authority.

The trusted caller must separately prove observation time, inactivity, absence
of process/link references, and a durable scoped cleanup transaction before any
file removal. This module neither removes files nor edits rollback metadata.
"""
import base64
import hashlib
import os
import json
import time
import uuid
from pathlib import Path
import stat

from cloud_release_contract import PROFILES, parse, require, verify_release
from cloud_release_installer import directory, locked, plain, save_json, verify_tree
from cloud_release_inspection import inspect_installation, inventory_fingerprint

LIMIT = 32 * 1024 * 1024
TRUST = ('highestSequence', 'manifestSha256', 'keyringVersion', 'keyringSha256')


def private_document(path):
    path = plain(path)
    info = path.stat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= LIMIT,
            'retention_evidence_invalid')
    if os.name != 'nt':
        require(info.st_uid == os.geteuid() and info.st_mode & 0o077 == 0,
                'retention_evidence_permissions')
    return path.read_bytes()


def expected_installation(manifest, trust, generation):
    components = []
    for component in manifest['components']:
        area, folder = directory(component)
        publisher, name, _ = PROFILES[component['id']]
        item = {'area': area, 'directory': folder, 'version': component['version'],
                'inventory': inventory_fingerprint(component['files'], posix=os.name != 'nt')}
        if publisher:
            item['extensionId'] = publisher + '.' + name
        else:
            item.update(pointer='bin/pandoc' if component['id'] == 'pandoc' else 'runtime/python-3.12.10',
                        entry='bin/pandoc' if component['id'] == 'pandoc' else '')
        components.append(item)
    return {'generation': generation, 'releaseId': manifest['releaseId'], 'trust': trust, 'components': components}


def history(folder, root, trust_anchor, node, channel, base):
    location = plain(folder/'verified-releases')
    require(location.is_dir(), 'retention_history_missing')
    if os.name != 'nt':
        require(location.stat().st_uid == os.geteuid() and location.stat().st_mode & 0o077 == 0,
                'retention_evidence_permissions')
    entries = list(location.iterdir())
    require(len(entries) <= 512, 'retention_history_limit')
    result = []
    for path in sorted(entries):
        raw = private_document(path)
        require(path.name == hashlib.sha256(raw).hexdigest()+'.json', 'retention_history_hash_invalid')
        record = parse(raw, LIMIT)
        require(set(record) == {'schemaVersion','kind','softwareRoot','transactionDirectory',
                               'releaseId','trust','manifest','keyring','directories'}
                and type(record['schemaVersion']) is int and record['schemaVersion'] == 1
                and record['kind'] == 'software-verification-history'
                and record['softwareRoot'] == str(root) and record['transactionDirectory'] == str(folder),
                'retention_history_scope_invalid')
        try:
            signed = base64.b64decode(record['manifest'], validate=True)
            ring = base64.b64decode(record['keyring'], validate=True)
        except (ValueError, TypeError):
            require(False, 'retention_history_encoding_invalid')
        manifest, accepted = verify_release(signed, ring, trust_anchor, node,
            channel=channel, base=base, state=record['trust'])
        require(accepted == record['trust'] and manifest['releaseId'] == record['releaseId']
                and record['directories'] == {c['id']: '/'.join(directory(c)) for c in manifest['components']},
                'retention_history_binding_invalid')
        result.append({'descriptor': {'releaseId': record['releaseId'], 'trust': accepted},
                       'manifest': manifest, 'receipt': path.name})
    return result


def inspect_retention(raw, keyring_raw, trust_anchor, *, root, home, state_dir,
                      generation, node, channel, base):
    """Return candidates only after inspecting the committed current release.

    There is no "latest lower sequence" fallback for the prior installation.
    Missing/recovered predecessor evidence defers selection, preserving files.
    """
    require(type(generation) is int and generation > 0, 'retention_generation_invalid')
    paths = [Path(p) for p in (root, home, state_dir)]
    require(all(p.is_absolute() for p in paths), 'retention_scope_invalid')
    root, home, state = (plain(p).resolve() for p in paths)
    require(all(a != b and not a.is_relative_to(b) for a in (root, home, state)
                for b in (root, home, state) if a != b)
            and len({root, home, state}) == 3, 'retention_scope_invalid')
    folder = plain(state/'generations'/str(generation))
    require(state.is_dir() and folder.is_dir(), 'retention_state_missing')
    with locked(state), locked(folder):
        return _inspect_locked(raw, keyring_raw, trust_anchor, root=root, home=home,
            state=state, folder=folder, generation=generation, node=node, channel=channel, base=base)


def _inspect_locked(raw, keyring_raw, trust_anchor, *, root, home, state, folder,
                    generation, node, channel, base):
    watermark = parse(private_document(state/'watermark.json'))
    manifest, accepted = verify_release(raw, keyring_raw, trust_anchor, node,
        channel=channel, base=base, state=watermark)
    expected = expected_installation(manifest, accepted, generation)
    inspect_installation(expected, root=root, home=home, state=state)
    journal = parse(private_document(folder/'transaction.json'), LIMIT)
    metadata = journal.get('afterMetadata')
    actual = {str(p): hashlib.sha256(p.read_bytes()).hexdigest() if p.exists() else None
              for p in map(plain, (root/'asset-manifest.json', root/'extensions-manifest.json',
                        home/'.local/share/code-server/extensions/extensions.json'))}
    require(metadata == actual, 'retention_metadata_changed')
    current = {'releaseId': manifest['releaseId'], 'trust': accepted}
    previous = journal.get('previousInstallation')
    result = {'schemaVersion': 1, 'generation': generation, 'current': current, 'previous': previous,
              'status': 'deferred', 'reason': 'predecessor_unverified', 'candidateDirectories': [],
              'retainedDirectories': sorted('/'.join(directory(c)) for c in manifest['components']),
              'deletionAuthorized': False}
    if previous is None:
        return result
    require(isinstance(previous, dict) and set(previous) == {'releaseId','trust'}
            and isinstance(previous['trust'], dict) and set(previous['trust']) == set(TRUST)
            and type(previous['trust']['highestSequence']) is int
            and 0 < previous['trust']['highestSequence'] < accepted['highestSequence'],
            'retention_predecessor_invalid')
    records = history(folder, root, trust_anchor, node, channel, base)
    predecessors = [item for item in records if item['descriptor'] == previous]
    currents = [item for item in records if item['descriptor'] == current]
    require(len(predecessors) == len(currents) == 1, 'retention_history_identity_missing')
    kept = { '/'.join(directory(c)) for item in (currents[0], predecessors[0]) for c in item['manifest']['components'] }
    for component in predecessors[0]['manifest']['components']:
        require(verify_tree(component, plain(root.joinpath(*directory(component)))), 'retention_previous_tree_invalid')
    candidates = {}
    for item in records:
        if item['descriptor']['trust']['highestSequence'] >= previous['trust']['highestSequence']:
            continue
        for component in item['manifest']['components']:
            relative = '/'.join(directory(component))
            if relative in kept: continue
            path = plain(root/relative)
            if not path.exists(): continue
            require(verify_tree(component, path), 'retention_candidate_tree_invalid')
            if os.name != 'nt':
                require(path.stat().st_uid == os.geteuid() and path.stat().st_mode & 0o022 == 0,
                        'retention_candidate_permissions')
            # Retain the signed provenance rather than deriving deletion from a name.
            candidates.setdefault(relative, []).append(item['receipt'])
    result.update(status='selected', reason=None, retainedDirectories=sorted(kept),
                  candidateDirectories=[{'path': name, 'historyReceipts': sorted(receipts)}
                                        for name, receipts in sorted(candidates.items())])
    return result


def observation_clock():
    """Read boot-scoped monotonic time; wall-clock changes cannot satisfy a window."""
    require(os.name == 'posix', 'retention_observation_clock_unavailable')
    boot = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
    require(str(uuid.UUID(boot)) == boot, 'retention_observation_clock_invalid')
    return boot, time.monotonic_ns()


def observe_retention(raw, keyring_raw, trust_anchor, *, root, home, state_dir,
                      generation, node, channel, base, observation_seconds, health):
    """Persist a scoped observation window without granting deletion authority.

    The trusted caller supplies the configured window and a real health probe.
    Health is checked at observations, not claimed continuously between calls.
    A changed installation/policy, clock reversal or unhealthy/unknown probe
    starts a new window. Reboot restarts incomplete windows; a completed
    observation remains historical evidence only after fresh healthy checks. Activity and in-use checks remain separate gates.
    """
    require(type(observation_seconds) is int and 0 < observation_seconds <= 2147483647,
            'retention_observation_policy_invalid')
    require(type(generation) is int and generation > 0, 'retention_generation_invalid')
    paths = [Path(p) for p in (root, home, state_dir)]
    require(all(p.is_absolute() for p in paths), 'retention_scope_invalid')
    root, home, state = (plain(p).resolve() for p in paths)
    require(len({root, home, state}) == 3 and all(not a.is_relative_to(b)
        for a in (root, home, state) for b in (root, home, state) if a != b), 'retention_scope_invalid')
    folder = plain(state/'generations'/str(generation))
    require(state.is_dir() and folder.is_dir(), 'retention_state_missing')
    with locked(state), locked(folder):
        if os.name != 'nt':
            require(all(p.stat().st_uid == os.geteuid() and p.stat().st_mode & 0o077 == 0
                        for p in (state, folder)), 'retention_evidence_permissions')
        arguments = dict(root=root, home=home, state=state, folder=folder,
                         generation=generation, node=node, channel=channel, base=base)
        selected = _inspect_locked(raw, keyring_raw, trust_anchor, **arguments)
        if selected['status'] != 'selected':
            return dict(selected, observation={'status':'deferred', 'reason':selected['reason']})
        binding = {'softwareRoot':str(root), 'home':str(home), 'stateDirectory':str(state),
                   'selection':selected, 'observationSeconds':observation_seconds}
        digest = hashlib.sha256(json.dumps(binding, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
        path = plain(folder/'retention-observation.json')
        previous = parse(private_document(path)) if path.exists() else None
        fields = {'schemaVersion','kind','bindingSha256','bootId','firstHealthyNs','lastObservedNs'}
        if previous is not None:
            require(isinstance(previous, dict) and set(previous) == fields
                and type(previous['schemaVersion']) is int and previous['schemaVersion'] == 1
                and previous['kind'] == 'software-retention-observation'
                and isinstance(previous['bindingSha256'], str) and len(previous['bindingSha256']) == 64
                and all(c in '0123456789abcdef' for c in previous['bindingSha256'])
                and isinstance(previous['bootId'], str)
                and type(previous['lastObservedNs']) is int and previous['lastObservedNs'] >= 0
                and (previous['firstHealthyNs'] is None or (type(previous['firstHealthyNs']) is int
                    and 0 <= previous['firstHealthyNs'] <= previous['lastObservedNs'])),
                'retention_observation_invalid')
            try:
                require(str(uuid.UUID(previous['bootId'])) == previous['bootId'], 'retention_observation_invalid')
            except ValueError:
                require(False, 'retention_observation_invalid')
        boot, now = observation_clock()
        require(isinstance(boot, str) and type(now) is int and now >= 0,
                'retention_observation_clock_invalid')
        # Persist a reset before the probe: interruption or failed reinspection
        # cannot silently preserve an earlier healthy observation window.
        save_json(path, {'schemaVersion':1, 'kind':'software-retention-observation',
            'bindingSha256':digest, 'bootId':boot, 'firstHealthyNs':None, 'lastObservedNs':now})
        try:
            healthy = health() is True
        except Exception:
            healthy = False
        # Even a trusted probe cannot leave changed bytes/metadata accepted.
        require(_inspect_locked(raw, keyring_raw, trust_anchor, **arguments) == selected,
                'retention_observation_state_changed')
        started_ns = now
        completed_boot, completed_ns = observation_clock()
        require(completed_boot == boot and type(completed_ns) is int and completed_ns >= now,
                'retention_observation_clock_invalid')
        now = completed_ns
        first = None
        if healthy:
            first = now
            if (previous is not None and previous['bindingSha256'] == digest
                    and previous['bootId'] == boot and previous['lastObservedNs'] <= started_ns
                    and previous['firstHealthyNs'] is not None):
                first = previous['firstHealthyNs']
        record = {'schemaVersion':1, 'kind':'software-retention-observation',
                  'bindingSha256':digest, 'bootId':boot, 'firstHealthyNs':first, 'lastObservedNs':now}
        completed = (healthy and previous is not None and previous['bindingSha256']==digest
            and previous['firstHealthyNs'] is not None
            and previous['lastObservedNs']-previous['firstHealthyNs']>=observation_seconds*1000000000
            and (previous['bootId']!=boot or previous['lastObservedNs']<=started_ns))
        if completed:
            # Retain the already completed same-boot interval. Never subtract
            # monotonic times across boots or invent elapsed powered-off time.
            record = previous
        save_json(path, record)
        elapsed = 0 if record['firstHealthyNs'] is None else (record['lastObservedNs']-record['firstHealthyNs'])//1000000000
        satisfied = healthy and elapsed >= observation_seconds
        result = dict(selected, observation={'status':'satisfied' if satisfied else 'deferred',
            'reason':None if satisfied else ('observation_window_pending' if healthy else 'health_unverified'),
            'elapsedSeconds':elapsed, 'requiredSeconds':observation_seconds,
            'checksArePointInTime':True})
        if satisfied:
            from cloud_release_references import inspect_references
            try:
                result['references'] = inspect_references(root=root, home=home,
                    candidate_directories=[c['path'] for c in selected['candidateDirectories']])
                require(_inspect_locked(raw, keyring_raw, trust_anchor, **arguments) == selected,
                        'retention_observation_state_changed')
            except BaseException:
                save_json(path, dict(record, firstHealthyNs=None))
                raise
        return result
