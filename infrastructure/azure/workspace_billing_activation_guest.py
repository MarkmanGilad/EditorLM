"""Root-only, replayable editor activation after a controller admission grant."""
import hashlib
import http.client
import json
import os
from pathlib import Path
import subprocess
import stat
import tempfile
import time
from uuid import UUID

from cloud_release_contract import require
from cloud_release_installer import assert_cleanup_settled, locked, plain, save_json
from cloud_release_inspection import inspect_guest, inspect_identity, inspect_installation, editor_health_status
from workspace_billing_install import closed_admission, PERMIT
from workspace_billing_funding import ACTIVATION_ROOT, activation_funding, digest as funding_digest, publish_activation_funding
from workspace_trial_history import checked_receipt
from workspace_trial_history_lifecycle import before_admission


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def protected_json(path):
    path = plain(Path(path)); info = path.stat()
    require(path.is_file() and info.st_uid == 0 and info.st_mode & 0o022 == 0
            and info.st_nlink == 1 and info.st_size <= 8192, 'activation_configuration_invalid')
    return json.loads(path.read_bytes())


def check_configuration(binding):
    folder = plain(Path('/etc/editorlm'))
    marker = protected_json(folder / 'deployment.json')
    manifest = protected_json(folder / 'service-deployment.json')
    bridge = protected_json(folder / 'account-bridge.json')
    ocr_path = folder / 'ocr-deployment.json'
    combined = {'services':manifest, 'ocr':protected_json(ocr_path)} if ocr_path.exists() or ocr_path.is_symlink() else manifest
    require(marker == {'target': 'dedicated-test'} and digest(combined) == binding['manifestHash'],
            'activation_configuration_changed')
    env = plain(folder / 'agent.env'); info = env.stat()
    require(env.is_file() and info.st_uid == 0 and info.st_nlink == 1 and info.st_mode & 0o022 == 0
            and info.st_size <= 4096, 'activation_configuration_invalid')
    lines = env.read_text(encoding='utf-8').splitlines()
    require(len(lines) == 2 and lines[0] == 'CODER_AGENT_URL=https://test-cloud.editorlm.com'
            and lines[1].startswith('CODER_AGENT_TOKEN='), 'activation_configuration_changed')
    target = manifest['accountDeployment']
    require(bridge['userId'] == binding['userId'] and bridge['deploymentId'] ==
            'credits-new-azure:' + target['projectRef'] + ':' + target['origin'], 'activation_configuration_changed')
    require(digest({'userId': binding['userId'], 'agentToken': lines[1].split('=', 1)[1], 'key': bridge['key']})
            == binding['credentialsHash'], 'activation_configuration_changed')


def boot_identity():
    value = Path('/proc/sys/kernel/random/boot_id').read_text(encoding='ascii').strip()
    require(str(UUID(value)) == value, 'activation_boot_invalid')
    return value


def editor_health():
    connection = http.client.HTTPConnection('127.0.0.1', 8080, timeout=3)
    try:
        connection.request('GET', '/healthz')
        response = connection.getresponse(); raw = response.read(65537)
        return response.status == 200 and len(raw) <= 65536 and editor_health_status(json.loads(raw))
    except (OSError, ValueError, AttributeError, http.client.HTTPException):
        return False
    finally:
        connection.close()


def start_service(name):
    require(name in ('editorlm-editor', 'editorlm-agent'), 'activation_service_invalid')
    result = subprocess.run(['systemctl', 'start', name], capture_output=True, timeout=30)
    require(result.returncode == 0, 'activation_service_pending')


def services_running():
    states = []
    for name in ('editorlm-editor', 'editorlm-agent'):
        result = subprocess.run(['systemctl', 'show', '-p', 'ActiveState', '--value', name],
                                capture_output=True, text=True, timeout=15)
        require(result.returncode == 0 and result.stdout.strip() in ('active', 'inactive', 'failed'),
                'activation_service_unknown')
        states.append(result.stdout.strip())
    return states == ['active', 'active']


def pin_verified_extensions(expected, home):
    """Pin only signed managed registrations after strict stopped inspection.

    VS Code's native per-extension pin keeps its Marketplace updater from
    replacing a managed version between signed release installation and wake.
    Other extensions, user settings and provider state are preserved.
    The caller holds the activation lock with editor admission closed.
    """
    path = plain(Path(home) / '.local/share/code-server/extensions/extensions.json')
    info = path.stat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= 4 * 1024 * 1024,
            'activation_registration_invalid')
    original = path.read_bytes(); rows = json.loads(original)
    require(isinstance(rows, list), 'activation_registration_invalid')
    selected = {item['extensionId'] for item in expected['components'] if 'extensionId' in item}
    changed = False
    for row in rows:
        if row.get('identifier', {}).get('id', '').lower() not in selected: continue
        metadata = row.get('metadata', {})
        require(isinstance(metadata, dict), 'activation_registration_invalid')
        if metadata.get('pinned') is True: continue
        row['metadata'] = dict(metadata, pinned=True); changed = True
    if not changed: return False
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode='wb', dir=path.parent, prefix='.editorlm-pin-', delete=False) as output:
            temporary = Path(output.name)
            if os.name != 'nt':
                os.fchmod(output.fileno(), stat.S_IMODE(info.st_mode))
                os.fchown(output.fileno(), info.st_uid, info.st_gid)
            output.write(json.dumps(rows, separators=(',', ':')).encode()); output.flush(); os.fsync(output.fileno())
        # Refuse concurrent profile edits instead of overwriting them.
        current = path.stat()
        require((current.st_dev, current.st_ino, current.st_uid, current.st_gid, current.st_mode, current.st_nlink)
                == (info.st_dev, info.st_ino, info.st_uid, info.st_gid, info.st_mode, info.st_nlink)
                and path.read_bytes() == original, 'activation_registration_changed')
        os.replace(temporary, path); temporary = None
        if os.name != 'nt':
            fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
            try: os.fsync(fd)
            finally: os.close(fd)
    finally:
        if temporary is not None: temporary.unlink()
    return True


def activate(expected, grant, *, runtime, permit, root, home, state, configuration,
             identity, closed, inspect, start, running, health, boot, funding, history, clock=time.time, sleep=time.sleep):
    """Trusted composition API. None of these callbacks are supplied by an owner."""
    require(set(grant) == {'activationId', 'binding', 'cycleId', 'expiresAt','funding'}, 'activation_grant_invalid')
    require(str(UUID(grant['activationId'])) == grant['activationId']
            and str(UUID(grant['cycleId'])) == grant['cycleId'], 'activation_grant_invalid')
    binding = grant['binding']
    require(binding['generation'] == expected['generation'] and binding['userId'] == expected['diskBinding']['userId']
            and binding['workspaceId'] == expected['diskBinding']['workspaceId'], 'activation_grant_invalid')
    require(type(grant['expiresAt']) in (int, float), 'activation_grant_invalid')
    runtime, permit = plain(Path(runtime)), plain(Path(permit))
    with locked(runtime):
        identity(expected); configuration(binding)
        assert_cleanup_settled(Path(state)/'generations'/str(expected['generation']))
        boot_id = boot()
        claim = {'activationId': grant['activationId'], 'binding': binding, 'cycleId': grant['cycleId'],
                 'bootId': boot_id, 'trust': expected['trust'], 'releaseId': expected['releaseId']}
        if 'recovery' in expected: claim['recovery'] = expected['recovery']
        funded=activation_funding(grant,boot_id)
        journal = plain(runtime / 'state.json')
        previous = json.loads(journal.read_bytes()) if journal.exists() else None
        if permit.exists():
            # An uncertain reply never authorizes clearing a live permit,
            # stopping services or switching the owner/release behind a user.
            require(json.loads(permit.read_bytes()) == claim and isinstance(previous, dict)
                    and previous.get('claim') == claim, 'activation_operation_changed')
        else:
            require(clock() < grant['expiresAt'] <= clock() + 91, 'activation_grant_expired')
            require(closed() is False, 'activation_admission_unknown')
            if previous is not None and previous.get('claim', {}).get('bootId') == boot_id:
                if previous.get('phase') == 'aborted':
                    proof = expected.get('recovery')
                    require(isinstance(proof, dict) and proof == previous.get('recoveryProof')
                            and proof.get('failed') == {'releaseId': previous['claim']['releaseId'], 'trust': previous['claim']['trust']}
                            and proof.get('restored') == {'releaseId': expected['releaseId'], 'trust': expected['trust']}
                            and previous['claim']['binding'] == binding, 'activation_recovery_changed')
                else:
                    require(previous.get('claim') == claim, 'activation_operation_changed')
            # Inspect actual signed bytes before granting the first connection.
            inspect_installation(expected, root=root, home=home, state=state, recovery=expected.get('recovery'))
            if 'recovery' not in expected:
                pin_verified_extensions(expected, home)
            save_json(journal, {'claim': claim, 'phase': 'prepared'})
            previous = {'claim': claim, 'phase': 'prepared'}
        require(previous['phase'] in ('prepared', 'editor', 'admitting', 'active'), 'activation_state_invalid')
        # Even a replay inspects immutable software and current ownership; a
        # stale receipt is not proof of a healthy process after a reboot.
        inspect_installation(expected, root=root, home=home, state=state, recovery=expected.get('recovery'))
        history_receipt=checked_receipt(history(expected['diskBinding'],boot_id),expected['diskBinding'])
        require(history_receipt['bootId']==boot_id and history_receipt['phase']=='watching',
                'activation_history_pending')
        # Persist funding before the systemd condition can admit a start.
        # Replaying the same seed never resets coverage or outage grace.
        def fund():
            receipt=funding(funded)
            require(isinstance(receipt,dict) and type(receipt.get('schemaVersion')) is int
                and type(receipt.get('sequence')) is int and receipt=={
                    'schemaVersion':1,'sequence':funded['sequence'],'grantHash':funding_digest(funded),
                    'bootId':boot_id,'state':'funded'},'activation_funding_pending')
            return receipt
        funding_receipt=fund()
        if not permit.exists():
            require(clock()<grant['expiresAt'],'activation_grant_expired')
            permit.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            save_json(permit, claim)
        active = running() if previous['phase'] == 'active' else False
        require(type(active) is bool, 'activation_service_unknown')
        if previous['phase'] != 'active' or not active:
            require(clock() < grant['expiresAt'], 'activation_grant_expired')
            start('editorlm-editor')  # systemctl start is idempotent, never restart.
            if previous['phase'] in ('prepared', 'editor'):
                save_json(journal, {'claim': claim, 'phase': 'editor'})
            deadline = min(grant['expiresAt'], clock() + 30)
            while not health():
                require(clock() < deadline, 'activation_health_pending')
                sleep(0.25)
            identity(expected); configuration(binding)
            require(clock() < grant['expiresAt'], 'activation_grant_expired')
            funding_receipt=fund()
            # Persist before opening the tunnel; a lost response can mean that
            # a user is already working. Never roll back that work on a retry.
            save_json(journal, {'claim': claim, 'phase': 'admitting'})
            start('editorlm-agent')
        result = inspect(expected, require_running=True)
        save_json(journal, {'claim': claim, 'phase': 'active'})
        return dict(result, activationState='active', activationId=grant['activationId'],
                    cycleId=grant['cycleId'], bootId=boot_id,funding=funding_receipt)


def service_state(name):
    require(name in ('editorlm-editor','editorlm-agent'), 'activation_service_invalid')
    result = subprocess.run(['systemctl','show','-p','ActiveState','--value',name],
                            capture_output=True,text=True,timeout=15)
    require(result.returncode == 0 and result.stdout.strip() in ('active','inactive','failed'), 'activation_service_unknown')
    return result.stdout.strip()


def stop_unadmitted_editor(name):
    require(name == 'editorlm-editor', 'activation_service_invalid')
    result = subprocess.run(['systemctl','stop',name],capture_output=True,timeout=30)
    require(result.returncode == 0, 'activation_stop_pending')


def abort_before_admission(expected, grant, recovery, *, runtime, permit, identity, configuration,
                           boot, state, stop, closed):
    """Abort only a proven pre-tunnel activation under the existing OS lock."""
    require(isinstance(recovery,dict) and recovery.get('failed') ==
            {'releaseId':expected['releaseId'],'trust':expected['trust']}, 'activation_recovery_changed')
    runtime,permit=plain(Path(runtime)),plain(Path(permit))
    with locked(runtime):
        identity(expected);configuration(grant['binding'])
        boot_id=boot();journal=plain(runtime/'state.json')
        previous=json.loads(journal.read_bytes())
        claim={'activationId':grant['activationId'],'binding':grant['binding'],'cycleId':grant['cycleId'],
               'bootId':boot_id,'trust':expected['trust'],'releaseId':expected['releaseId']}
        require(previous.get('claim')==claim and previous.get('phase') in ('prepared','editor','aborting','aborted'),
                'activation_may_be_admitted')
        if previous['phase'] in ('aborting','aborted'):
            require(previous.get('recoveryProof')==recovery,'activation_recovery_changed')
        require(state('editorlm-agent')=='inactive','activation_may_be_admitted')
        require(not permit.exists() or json.loads(permit.read_bytes())==claim,'activation_operation_changed')
        save_json(journal,{'claim':claim,'phase':'aborting','recoveryProof':recovery})
        if permit.exists():
            permit.unlink()
            if os.name != 'nt':
                fd=os.open(permit.parent,os.O_RDONLY|os.O_DIRECTORY)
                try:os.fsync(fd)
                finally:os.close(fd)
        stop('editorlm-editor')
        require(state('editorlm-editor')=='inactive' and state('editorlm-agent')=='inactive'
                and closed() is False,'activation_stop_pending')
        identity(expected);configuration(grant['binding'])
        require(boot()==boot_id,'activation_boot_changed')
        receipt={k:expected[k] for k in ('nonce','generation','vmId','releaseId')}
        receipt.update(manifestSha256=expected['trust']['manifestSha256'],activationId=grant['activationId'],
                       cycleId=grant['cycleId'],bootId=boot_id,activationState='aborted-before-admission')
        save_json(journal,{'claim':claim,'phase':'aborted','recoveryProof':recovery,'abortReceipt':receipt})
        return receipt


def aborted_recovery_authority(expected, *, runtime, identity, closed):
    """Caller holds the activation lock through software restoration."""
    identity(expected);require(closed() is False,'activation_stop_pending')
    journal=json.loads(plain(Path(runtime)/'state.json').read_bytes())
    proof=expected['recovery'];claim=journal.get('claim') or {};binding=claim.get('binding') or {}
    require(journal.get('phase')=='aborted' and journal.get('abortReceipt')==expected['activationAbort']
            and journal.get('recoveryProof')==proof
            and proof['failed']=={'releaseId':claim.get('releaseId'),'trust':claim.get('trust')}
            and proof['restored']=={'releaseId':expected['releaseId'],'trust':expected['trust']}
            and binding.get('generation')==expected['generation']
            and all(binding.get(k)==expected['diskBinding'].get(k) for k in ('userId','workspaceId')),
            'activation_abort_unverified')
    return proof['failed']


def abort_guest(payload):
    return abort_before_admission(payload['expected'],payload['grant'],payload['recoveryProof'],
        runtime=ACTIVATION_ROOT,permit=PERMIT,identity=inspect_identity,configuration=check_configuration,
        boot=boot_identity,state=service_state,stop=stop_unadmitted_editor,closed=closed_admission)


def activate_guest(payload):
    result = activate(payload['expected'], payload['grant'], runtime=ACTIVATION_ROOT,
        permit=PERMIT, root='/opt/editorlm', home='/srv/editorlm/user', state='/srv/editorlm/.editorlm-system/releases',
        configuration=check_configuration, identity=inspect_identity, closed=closed_admission,
        inspect=inspect_guest, start=start_service, running=services_running, health=editor_health, boot=boot_identity,
        funding=publish_activation_funding,
        history=lambda binding,boot:before_admission(binding,boot,continuity=payload['historyContinuity']))
    key = plain(Path('/root/editorlm-controller-transfer.pem'))
    if key.exists():
        info = key.stat()
        require(key.is_file() and info.st_uid == 0 and info.st_nlink == 1 and info.st_mode & 0o077 == 0,
                'activation_transfer_key_invalid')
        key.unlink()
    fd = os.open(key.parent, os.O_RDONLY | os.O_DIRECTORY)
    try: os.fsync(fd)
    finally: os.close(fd)
    return result
