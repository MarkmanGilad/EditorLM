"""Read-only installed-state inspection, also sent directly over the ARM channel.

The controller supplies the layout from its verified signed manifest. No guest
success report, guest-provided path, or imported guest updater is trusted here.
"""
import base64
import hashlib
import http.client
import json
import os
from pathlib import Path
import stat
import subprocess


def inventory_fingerprint(files, *, posix=True):
    """Commit to every path, byte hash, size, link target and Linux mode.

    Azure controller and guest both run Linux. Windows fixture checks omit modes
    because Windows cannot preserve the archive's POSIX permissions.
    """
    values = [dict(f) for f in files]
    if not posix:
        for value in values:
            value.pop('mode', None)
    raw = json.dumps(sorted(values, key=lambda f: f['path']),
                     sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode()
    return {'files': len(values), 'bytes': sum(f['bytes'] for f in values),
            'sha256': hashlib.sha256(raw).hexdigest()}


def editor_health_status(value):
    """code-server liveness; expired means no recent browser heartbeat."""
    return (isinstance(value, dict) and value.get('status') in {'alive', 'expired'}
            and type(value.get('lastHeartbeat')) is int and value['lastHeartbeat'] >= 0)


def check(condition):
    if not condition:
        raise ValueError('installed_release_unverified')


def unlinked(path):
    path = Path(path)
    check(not any(p.is_symlink() for p in [path, *path.parents]))
    return path


def read_json(path, limit=4 * 1024 * 1024):
    path = unlinked(path)
    check(path.is_file() and path.stat().st_size <= limit)
    return json.loads(path.read_bytes())


def inspect_installation(expected, *, root, home, state, recovery=None):
    """Controller-owned expectations, plus an already verified recovery proof.

    Recovery attests restored bytes; it neither lowers trust nor grants admission.
    The caller must verify_failure_recovery before supplying that optional proof.
    """
    root, home, state = (unlinked(p).resolve() for p in (root, home, state))
    generation = expected['generation']; trust = expected['trust']
    check(type(generation) is int and generation > 0)
    watermark = read_json(state / 'watermark.json')
    current = state / 'generations' / str(generation)
    receipt = read_json(current / 'release-state.json')
    transaction = read_json(current / 'transaction.json', 16 * 1024 * 1024)
    check(transaction.get('root') == str(root) and transaction.get('home') == str(home))
    if recovery is None:
        check(watermark == dict(trust, generation=generation))
        check(receipt == dict(trust, phase='complete', releaseId=expected['releaseId']))
        check(transaction.get('phase') == 'complete' and transaction.get('releaseId') == expected['releaseId'])
    else:
        check(isinstance(recovery, dict) and set(recovery) == {'schemaVersion', 'mode', 'failed', 'restored'}
              and type(recovery['schemaVersion']) is int and recovery['schemaVersion'] == 1
              and recovery['mode'] == 'restore-verified-previous'
              and recovery['restored'] == {'releaseId': expected['releaseId'], 'trust': trust})
        failed = recovery['failed']
        check(isinstance(failed, dict) and set(failed) == {'releaseId', 'trust'})
        floor = failed['trust']
        check(isinstance(floor, dict) and set(floor) == {'highestSequence', 'manifestSha256', 'keyringVersion', 'keyringSha256'}
              and type(floor['highestSequence']) is int and floor['highestSequence'] > trust['highestSequence']
              and watermark == dict(floor, generation=generation)
              and receipt == dict(floor, phase='rolled_back')
              and transaction.get('phase') == 'rolled_back' and transaction.get('releaseId') == failed['releaseId'])
        health = read_json(current / 'recovery-health.json')
        check(health == {'generation': generation, 'releaseId': failed['releaseId'],
                        'manifestSha256': floor['manifestSha256'], 'phase': 'verified'})
        paths = [root / 'asset-manifest.json', root / 'extensions-manifest.json',
                 home / '.local/share/code-server/extensions/extensions.json']
        snapshots = transaction.get('beforeMetadata')
        check(isinstance(snapshots, dict) and set(snapshots) == {str(path) for path in paths})
        for path in paths:
            unlinked(path); saved = snapshots[str(path)]
            check(isinstance(saved, dict) and set(saved) == {'data', 'mode'} and path.is_file())
            data = base64.b64decode(saved['data'], validate=True)
            check(path.stat().st_size == len(data) and path.read_bytes() == data)
            if os.name != 'nt':check(stat.S_IMODE(path.stat().st_mode) == saved['mode'])
    registry = read_json(root / 'extensions-manifest.json')
    user_extensions = unlinked(home / '.local/share/code-server/extensions')
    registrations = read_json(user_extensions / 'extensions.json')
    check(isinstance(registry, list) and isinstance(registrations, list))
    count = 0
    for component in expected['components']:
        destination = unlinked(root / component['area'] / component['directory'])
        check(destination.is_dir())
        inventory = []; inventory_bytes = 0
        for base, dirs, names in os.walk(destination, followlinks=False):
            for name in names + [d for d in dirs if (Path(base) / d).is_symlink()]:
                path = Path(base) / name; relative = path.relative_to(destination).as_posix()
                check(len(inventory) < component['inventory']['files'])
                if path.is_symlink():
                    target = os.readlink(path); encoded = target.encode()
                    check(path.resolve().is_relative_to(destination) and path.exists())
                    descriptor = {'path': relative, 'linkTarget': target, 'mode': 0o755,
                                  'bytes': len(encoded), 'sha256': hashlib.sha256(encoded).hexdigest()}
                else:
                    check(path.is_file())
                    check(inventory_bytes + path.stat().st_size <= component['inventory']['bytes'])
                    with path.open('rb') as stream:
                        digest = hashlib.file_digest(stream, 'sha256').hexdigest()
                    descriptor = {'path': relative, 'bytes': path.stat().st_size,
                                  'sha256': digest, 'mode': stat.S_IMODE(path.stat().st_mode)}
                inventory.append(descriptor)
                inventory_bytes += descriptor['bytes']
                check(inventory_bytes <= component['inventory']['bytes'])
                count += 1
        check(inventory_fingerprint(inventory, posix=os.name != 'nt') == component['inventory'])
        extension_id = component.get('extensionId')
        if extension_id:
            rows = [r for r in registry if r.get('id', '').lower() == extension_id]
            check(len(rows) == 1 and rows[0].get('directory') == component['directory']
                  and rows[0].get('version') == component['version'])
            rows = [r for r in registrations if r.get('identifier', {}).get('id', '').lower() == extension_id]
            check(len(rows) == 1 and rows[0].get('relativeLocation') == component['directory']
                  and rows[0].get('version') == component['version']
                  and rows[0].get('location', {}).get('scheme') == 'file'
                  and rows[0]['location'].get('path') == str(user_extensions / component['directory']))
            link = user_extensions / component['directory']
            check(link.is_symlink() and link.resolve() == destination)
        else:
            alias = root / component['pointer']; unlinked(alias.parent)
            target = destination / component['entry']
            check(alias.is_symlink() and alias.resolve() == target.resolve() and target.exists())
    return {'componentsVerified': len(expected['components']), 'filesVerified': count}


def stopped_services():
    for name in ('editorlm-editor', 'editorlm-agent'):
        service = subprocess.run(['systemctl', 'show', '-p', 'ActiveState', '--value', name],
                                 capture_output=True, text=True, timeout=15)
        check(service.returncode == 0 and service.stdout.strip() == 'inactive')


def inspect_identity(expected):
    """Check the mounted personal disk and physical VM before any guest mutation."""
    check(os.geteuid() == 0)
    connection = http.client.HTTPConnection('169.254.169.254', timeout=5)
    try:
        connection.request('GET', '/metadata/instance/compute/vmId?api-version=2021-02-01&format=text',
                           headers={'Metadata': 'true'})
        response = connection.getresponse()
        check(response.status == 200 and response.read(100).decode().strip() == expected['vmId'])
    finally:
        connection.close()
    system = unlinked(Path('/srv/editorlm/.editorlm-system'))
    check(system.stat().st_uid == 0 and system.stat().st_mode & 0o077 == 0)
    check(read_json(system / 'disk-binding.json') == expected['diskBinding'])
    mounted = subprocess.run(['findmnt', '-n', '-o', 'UUID', '--mountpoint', '/srv/editorlm'],
                             capture_output=True, text=True, timeout=10)
    check(mounted.returncode == 0 and mounted.stdout.strip() == expected['diskBinding']['filesystemUuid'])
    return system


def inspect_guest(expected, *, require_running=True):
    """Fixed dedicated-test guest paths; no state changes or provider credentials."""
    check(type(require_running) is bool)
    if not require_running:
        stopped_services()
    system = inspect_identity(expected)
    result = inspect_installation(expected, root=Path('/opt/editorlm'), home=Path('/srv/editorlm/user'),
                                  state=system / 'releases', recovery=expected.get('recovery'))
    if not require_running:
        stopped_services()
        return dict(result, nonce=expected['nonce'], generation=expected['generation'], vmId=expected['vmId'],
                    manifestSha256=expected['trust']['manifestSha256'], releaseId=expected['releaseId'], activationState='stopped')
    for name in ('editorlm-editor', 'editorlm-agent'):
        service = subprocess.run(['systemctl', 'is-active', '--quiet', name], capture_output=True, timeout=15)
        check(service.returncode == 0)
    connection = http.client.HTTPConnection('127.0.0.1', 8080, timeout=5)
    try:
        connection.request('GET', '/healthz')
        response = connection.getresponse()
        check(response.status == 200)
        raw = response.read(65537)
        check(len(raw) <= 65536)
        check(editor_health_status(json.loads(raw)))
    finally:
        connection.close()
    return dict(result, nonce=expected['nonce'], generation=expected['generation'], vmId=expected['vmId'],
                manifestSha256=expected['trust']['manifestSha256'], releaseId=expected['releaseId'])
