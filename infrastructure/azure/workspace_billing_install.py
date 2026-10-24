"""Install an assigned signed release with admission closed throughout.

This is the existing cloud installer composed with authenticated delivery and
the new-VM bootstrap fence. It never starts the Coder agent or admits a user.
"""
import http.client
import json
import os
from pathlib import Path
import socket
import shutil
from uuid import UUID
import subprocess
import tempfile
import time

from cloud_release_contract import PROFILES, require, verify_release
from cloud_release_download import cached_release, download_release
from cloud_release_generation import install_generation, recover_generation
from cloud_release_installer import archive_files, fingerprints, idle, locked, plain, software_space
from cloud_release_inspection import inspect_identity, inspect_installation, stopped_services, editor_health_status

PERMIT = '/run/editorlm-admission/permit'
CONDITION = '[Unit]\nConditionPathExists=' + PERMIT + '\n'


def closed_admission():
    """Missing/unknown state is never an idle authorization."""
    require(os.geteuid() == 0, 'bootstrap_root_required')
    permit = plain(Path(PERMIT))
    require(not permit.exists(), 'bootstrap_admission_open')
    if permit.parent.exists():
        require(permit.parent.is_dir() and permit.parent.stat().st_uid == 0
                and permit.parent.stat().st_mode & 0o077 == 0, 'bootstrap_admission_unverified')
    else:
        # /run is emptied on reboot. Missing private directory means closed;
        # only a later admitted activation may recreate its permit.
        require(permit.parent.parent.stat().st_uid == 0
                and permit.parent.parent.stat().st_mode & 0o022 == 0, 'bootstrap_admission_unverified')
    for service in ('editorlm-editor', 'editorlm-agent'):
        path = plain(Path('/etc/systemd/system') / (service + '.service.d') / 'billing-admission.conf')
        stat = path.stat()
        require(all(parent.stat().st_uid == 0 and parent.stat().st_mode & 0o022 == 0
                    for parent in path.parents), 'bootstrap_admission_unverified')
        require(stat.st_uid == 0 and stat.st_mode & 0o022 == 0
                and path.read_text(encoding='utf-8') == CONDITION, 'bootstrap_admission_unverified')
    stopped_services()
    return False


def install_stopped_release(delivery, configuration, expected, *, root, home, state, runtime,
                            activity, identity, health, initialize, session=None, prepared=False, native_adapters=None):
    """Trusted local API; callbacks/mode are operator code, never guest reports.

    prepared=True accepts the controller's immutable release pointer and reads
    only the verified local cache. It cannot fall back to a wake-time download.
    """
    require(type(prepared) is bool, 'bootstrap_mode_invalid')
    root, home, state, runtime = (plain(Path(p)).resolve() for p in (root, home, state, runtime))
    require(not runtime.is_relative_to(root) and not runtime.is_relative_to(home)
            and not runtime.is_relative_to(state), 'bootstrap_runtime_scope_invalid')
    require(callable(identity) and callable(health) and callable(initialize), 'bootstrap_gate_required')
    with locked(runtime):
        idle(activity); identity(expected)
        watermark = plain(state / 'watermark.json')
        previous = json.loads(watermark.read_bytes()) if watermark.exists() else None
        if prepared:
            raw, ring, artifacts, trust = cached_release(delivery, configuration, root / '.release-cache',
                software_root=root, state=previous)
        else:
            raw, ring, artifacts, trust = download_release(delivery, configuration, root / '.release-cache',
                generation=expected['generation'], software_root=root, state=previous, session=session)
        # Both controller and retained disk floors must accept the exact same
        # assigned release. A fresh OS cannot reset either replay protection.
        manifest, checked = verify_release(raw, ring, configuration['trustAnchor'], configuration['node'],
            channel='sandbox', base=configuration['base'], state=expected['trust'])
        require(checked == trust == expected['trust'] and manifest['releaseId'] == expected['releaseId'],
                'bootstrap_release_changed')
        idle(activity); identity(expected)
        user_registry = plain(home / '.local/share/code-server/extensions/extensions.json')
        if previous:
            require(user_registry.is_file(), 'restore_profile_missing')
            if previous.get('generation', 0) < expected['generation']:
                known = {publisher + '.' + name for publisher, name, _ in PROFILES.values() if publisher}
                retained = {row.get('identifier', {}).get('id', '').lower()
                            for row in json.loads(user_registry.read_bytes())} & known
                selected = {PROFILES[c['id']][0] + '.' + PROFILES[c['id']][1]
                            for c in manifest['components'] if PROFILES[c['id']][0]}
                require(retained <= selected, 'restore_release_incomplete')
        elif not user_registry.exists():
            # This initializes only a fresh profile. Restored settings and
            # extension registrations are never replaced by the image baseline.
            initialize()
        require(user_registry.is_file(), 'bootstrap_profile_missing')
        before = fingerprints(home)
        current = state / 'generations' / str(expected['generation'])
        journal = plain(current / 'transaction.json')
        if journal.exists() and json.loads(journal.read_bytes()).get('phase') in ('applying', 'needs_recovery'):
            recover_generation(generation=expected['generation'], state_dir=state, root=root, home=home,
                               activity=activity, health=lambda: health(None))
        idle(activity); identity(expected)
        result = install_generation(raw, ring, configuration['trustAnchor'], artifacts,
            generation=expected['generation'], state_dir=state, root=root, home=home,
            node=configuration['node'], channel='sandbox', base=configuration['base'],
            activity=activity, health=health, native_adapters=native_adapters)
        idle(activity); identity(expected)
        evidence = inspect_installation(expected, root=root, home=home, state=state)
        require(fingerprints(home) == before, 'protected_settings_changed')
        return dict(evidence, releaseId=result['releaseId'], activationState='stopped')


def wake_identity():
    value = Path('/proc/sys/kernel/random/boot_id').read_text(encoding='ascii').strip()
    require(str(UUID(value)) == value, 'update_boot_invalid')
    return value


def preflight_prepared_release(pointer, configuration, expected, previous, previous_boot, *,
                               root, home, state, runtime, activity, identity, boot, free_space=shutil.disk_usage):
    """Read-only release and normal-wake evidence before controller assignment."""
    root, home, state, runtime = (plain(Path(p)).resolve() for p in (root, home, state, runtime))
    require(not runtime.is_relative_to(root) and not runtime.is_relative_to(home)
            and not runtime.is_relative_to(state), 'bootstrap_runtime_scope_invalid')
    require(str(UUID(previous_boot)) == previous_boot, 'update_boot_invalid')
    require(all(expected.get(k) == previous.get(k) for k in ('generation','vmId','diskBinding')),
            'update_binding_changed')
    with locked(runtime):
        idle(activity); identity(expected)
        current_boot = boot()
        require(str(UUID(current_boot)) == current_boot and current_boot != previous_boot, 'update_requires_normal_wake')
        inspect_installation(previous, root=root, home=home, state=state, recovery=previous.get('recovery'))
        watermark = plain(state / 'watermark.json')
        retained = json.loads(watermark.read_bytes())
        raw, ring, artifacts, trust = cached_release(pointer, configuration, root / '.release-cache',
            software_root=root, state=retained)
        manifest, accepted = verify_release(raw, ring, configuration['trustAnchor'], configuration['node'],
            channel='sandbox', base=configuration['base'], state=expected['trust'])
        require(trust == accepted == expected['trust'] and manifest['releaseId'] == expected['releaseId'],
                'bootstrap_release_changed')
        for component in manifest['components']:
            archive_files(component, artifacts[component['id']])
        require(free_space(root).free >= software_space(manifest), 'disk_space_insufficient')
        idle(activity); identity(expected)
        require(boot() == current_boot and json.loads(watermark.read_bytes()) == retained, 'update_binding_changed')
        return dict(nonce=expected['nonce'], generation=expected['generation'], vmId=expected['vmId'],
                    bootId=current_boot, releaseId=manifest['releaseId'], manifestSha256=trust['manifestSha256'],
                    previousManifestSha256=previous['trust']['manifestSha256'], activationState='prepared')


def recover_stopped_release(expected, *, root, home, state, runtime, activity, identity, health, completed_authority=None):
    """Restore managed software and freshly inspect it; never admit an editor."""
    root, home, state, runtime = (plain(Path(p)).resolve() for p in (root, home, state, runtime))
    require(not runtime.is_relative_to(root) and not runtime.is_relative_to(home)
            and not runtime.is_relative_to(state), 'bootstrap_runtime_scope_invalid')
    proof = expected.get('recovery')
    require(isinstance(proof, dict) and proof.get('restored') ==
            {'releaseId': expected['releaseId'], 'trust': expected['trust']}, 'recovery_authority_invalid')
    with locked(runtime):
        idle(activity); identity(expected)
        watermark = plain(state / 'watermark.json')
        floor = dict(proof['failed']['trust'], generation=expected['generation'])
        require(json.loads(watermark.read_bytes()) == floor, 'recovery_trust_mismatch')
        transaction = plain(state / 'generations' / str(expected['generation']) / 'transaction.json')
        journal = json.loads(transaction.read_bytes())
        require(journal.get('releaseId') == proof['failed']['releaseId']
                and (journal.get('phase') in ('applying','needs_recovery','rolled_back')
                     or journal.get('phase')=='complete' and callable(completed_authority)), 'recovery_transaction_mismatch')
        recover_generation(generation=expected['generation'], state_dir=state, root=root, home=home,
                           activity=activity, health=lambda: health(None), completed_authority=completed_authority)
        idle(activity); identity(expected)
        counts = inspect_installation(expected, root=root, home=home, state=state, recovery=proof)
        require(json.loads(watermark.read_bytes()) == floor, 'recovery_trust_mismatch')
        return dict(counts, nonce=expected['nonce'], generation=expected['generation'], vmId=expected['vmId'],
                    releaseId=expected['releaseId'], manifestSha256=expected['trust']['manifestSha256'],
                    failedManifestSha256=proof['failed']['trust']['manifestSha256'], activationState='restored')


def preflight_guest(payload):
    configuration = dict(payload['configuration'], node='/opt/editorlm/code-server/lib/node', channel='sandbox')
    return preflight_prepared_release(payload['delivery'], configuration, payload['expected'],
        payload['previous'], payload['previousBootId'], root='/opt/editorlm', home='/srv/editorlm/user',
        state='/srv/editorlm/.editorlm-system/releases', runtime='/root/.editorlm-billing-release',
        activity=closed_admission, identity=inspect_identity, boot=wake_identity)


def recover_guest(payload):
    expected=payload['expected']
    paths=dict(root='/opt/editorlm',home='/srv/editorlm/user',state='/srv/editorlm/.editorlm-system/releases',
        runtime='/root/.editorlm-billing-release',activity=closed_admission,identity=inspect_identity,health=isolated_health)
    if 'activationAbort' not in expected:return recover_stopped_release(expected,**paths)
    from workspace_billing_activation_guest import aborted_recovery_authority
    from workspace_billing_funding import ACTIVATION_ROOT
    with locked(ACTIVATION_ROOT):
        authority=aborted_recovery_authority(expected,runtime=ACTIVATION_ROOT,identity=inspect_identity,closed=closed_admission)
        def authorize(journal,watermark):
            return (authority['releaseId']==journal.get('releaseId')
                and all(watermark.get(k)==v for k,v in authority['trust'].items()))
        return recover_stopped_release(expected,**paths,completed_authority=authorize)


def isolated_health(_manifest):
    """Smoke-test the installed editor on a private Unix socket, not a TCP port.

    The real services stay stopped. A disposable profile cannot load saved
    projects, provider sessions or user model preferences. Admission and full
    live service health remain a later controller decision.
    """
    import pwd
    closed_admission()
    user = pwd.getpwnam('editorlm')
    require(user.pw_uid != 0 and user.pw_dir == '/srv/editorlm/user', 'bootstrap_user_invalid')
    with tempfile.TemporaryDirectory(prefix='editorlm-release-health-', dir='/run') as folder:
        path = Path(folder)
        os.chown(path, user.pw_uid, user.pw_gid); path.chmod(0o700)
        config = path / 'config.yaml'
        config.write_text('auth: none\ncert: false\n', encoding='utf-8')
        os.chown(config, user.pw_uid, user.pw_gid); config.chmod(0o600)
        sock = path / 'editor.sock'
        # runuser does not load a login shell. CLI config/data/socket paths
        # override the user's settings without touching their personal disk.
        command = ['/usr/sbin/runuser', '-u', 'editorlm', '--', '/opt/editorlm/code-server/bin/code-server',
                   '--config', str(config), '--socket', str(sock), '--auth', 'none',
                   '--user-data-dir', str(path / 'data'), '--extensions-dir', str(path / 'extensions'),
                   '--disable-telemetry', '--disable-update-check']
        process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL, start_new_session=True,
            env={'PATH': '/usr/bin:/bin', 'HOME': str(path), 'XDG_CONFIG_HOME': str(path / 'config'),
                 'XDG_DATA_HOME': str(path / 'data'), 'SHELL': '/bin/sh'})
        healthy = False
        try:
            deadline = time.monotonic() + 45
            while time.monotonic() < deadline and process.poll() is None:
                closed_admission()
                connection = http.client.HTTPConnection('localhost', timeout=2)
                try:
                    connection.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                    connection.sock.settimeout(2); connection.sock.connect(str(sock))
                    connection.request('GET', '/healthz')
                    response = connection.getresponse()
                    body = response.read(65537)
                    # /healthz reports browser heartbeat, not process liveness.
                    # A fresh private probe has no browser and normally reports expired.
                    # https://github.com/coder/code-server/blob/main/docs/FAQ.md#what-is-the-healthz-endpoint
                    value = json.loads(body) if len(body) <= 65536 else None
                    healthy = response.status == 200 and editor_health_status(value)
                    if healthy: break
                except (OSError, ValueError, http.client.HTTPException):
                    pass
                finally:
                    connection.close()
                time.sleep(0.25)
        finally:
            import signal
            # Kill the entire isolated probe group, including node children.
            try: os.killpg(process.pid, signal.SIGTERM)
            except ProcessLookupError: pass
            try: process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL); process.wait(timeout=5)
            # Parent exit must not leave children running against an old build.
            try: os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError: pass
        closed_admission()
        return healthy


def maintain_runtime_profile():
    subprocess.run(['/usr/bin/python3', str(Path(__file__).with_name('profile.py')), '--runtime-only'],
                   check=True, capture_output=True, timeout=60)


def install_guest(payload):
    prepared = payload.get('prepared', False)
    require(type(prepared) is bool, 'bootstrap_mode_invalid')
    configuration = dict(payload['configuration'], node='/opt/editorlm/code-server/lib/node', channel='sandbox')
    result = install_stopped_release(payload['delivery'], configuration, payload['expected'],
        root='/opt/editorlm', home='/srv/editorlm/user', state='/srv/editorlm/.editorlm-system/releases',
        runtime='/root/.editorlm-billing-release', activity=closed_admission, prepared=prepared,
        native_adapters=Path(__file__).parent,
        identity=inspect_identity, health=isolated_health,
        initialize=lambda: subprocess.run(['/usr/bin/python3', str(Path(__file__).with_name('profile.py'))],
                                         check=True, capture_output=True, timeout=60))
    maintain_runtime_profile()
    return result
