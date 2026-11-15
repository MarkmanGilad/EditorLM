"""Root-only, replayable editor activation after a controller admission grant."""
import hashlib
import http.client
import json
import os
from pathlib import Path
import subprocess
import time
from uuid import UUID

from cloud_release_contract import require
from cloud_release_installer import assert_cleanup_settled, locked, plain, save_json
from cloud_release_inspection import inspect_guest, inspect_identity, inspect_installation, editor_health_status
from workspace_billing_install import closed_admission, PERMIT
from workspace_billing_funding import ACTIVATION_ROOT, activation_funding, digest as funding_digest, publish_activation_funding
from workspace_trial_history import checked_receipt
from workspace_trial_history_lifecycle import before_admission
from workspace_software_readahead import prepare_next_boot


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


def require_verified_pins(expected, home):
    """Activation must not make unjournaled changes to installation metadata."""
    path = plain(Path(home) / '.local/share/code-server/extensions/extensions.json')
    require(path.stat().st_size <= 4 * 1024 * 1024, 'activation_registration_invalid')
    rows = json.loads(path.read_bytes())
    require(isinstance(rows, list), 'activation_registration_invalid')
    selected = {item['extensionId'] for item in expected['components'] if 'extensionId' in item}
    pinned = {row.get('identifier', {}).get('id', '').lower() for row in rows
              if isinstance(row.get('metadata'), dict) and row['metadata'].get('pinned') is True}
    require(selected <= pinned, 'activation_registration_unpinned')


def activate(expected, grant, *, runtime, permit, root, home, state, configuration,
             identity, closed, inspect, start, running, health, boot, funding, history, clock=time.time, sleep=time.sleep,
             checkpoint=lambda stage: None):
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
        checkpoint('grant_and_lock')
        identity(expected)
        checkpoint('vm_and_disk_identity')
        configuration(binding)
        checkpoint('configuration')
        assert_cleanup_settled(Path(state)/'generations'/str(expected['generation']))
        boot_id = boot()
        claim = {'activationId': grant['activationId'], 'binding': binding, 'cycleId': grant['cycleId'],
                 'bootId': boot_id, 'trust': expected['trust'], 'releaseId': expected['releaseId']}
        if 'recovery' in expected: claim['recovery'] = expected['recovery']
        funded=activation_funding(grant,boot_id)
        journal = plain(runtime / 'state.json')
        previous = json.loads(journal.read_bytes()) if journal.exists() else None
        checkpoint('cleanup_boot_and_journal')
        if permit.exists():
            # An uncertain reply never authorizes clearing a live permit,
            # stopping services or switching the owner/release behind a user.
            require(json.loads(permit.read_bytes()) == claim and isinstance(previous, dict)
                    and previous.get('claim') == claim, 'activation_operation_changed')
            # A replay must independently verify the installed bytes on this boot.
            checkpoint('admission_fence')
            inspect_installation(expected, root=root, home=home, state=state, recovery=expected.get('recovery'))
            checkpoint('signed_inventory')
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
            checkpoint('admission_fence')
            inspect_installation(expected, root=root, home=home, state=state, recovery=expected.get('recovery'))
            checkpoint('signed_inventory')
            if 'recovery' not in expected:
                require_verified_pins(expected, home)
            checkpoint('extension_pins')
            save_json(journal, {'claim': claim, 'phase': 'prepared'})
            previous = {'claim': claim, 'phase': 'prepared'}
        require(previous['phase'] in ('prepared', 'editor', 'admitting', 'active'), 'activation_state_invalid')
        checkpoint('prepared_journal')
        history_receipt=checked_receipt(history(expected['diskBinding'],boot_id),expected['diskBinding'])
        require(history_receipt['bootId']==boot_id and history_receipt['phase']=='watching',
                'activation_history_pending')
        checkpoint('history_monitor')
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
        checkpoint('funding')
        if not permit.exists():
            require(clock()<grant['expiresAt'],'activation_grant_expired')
            permit.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            save_json(permit, claim)
        active = running() if previous['phase'] == 'active' else False
        require(type(active) is bool, 'activation_service_unknown')
        checkpoint('permit_and_service_state')
        if previous['phase'] != 'active' or not active:
            require(clock() < grant['expiresAt'], 'activation_grant_expired')
            start('editorlm-editor')  # systemctl start is idempotent, never restart.
            checkpoint('start_editor')
            if previous['phase'] in ('prepared', 'editor'):
                save_json(journal, {'claim': claim, 'phase': 'editor'})
            deadline = min(grant['expiresAt'], clock() + 30)
            while not health():
                require(clock() < deadline, 'activation_health_pending')
                sleep(0.25)
            checkpoint('editor_health')
            identity(expected); configuration(binding)
            require(clock() < grant['expiresAt'], 'activation_grant_expired')
            funding_receipt=fund()
            # Persist before opening the tunnel; a lost response can mean that
            # a user is already working. Never roll back that work on a retry.
            save_json(journal, {'claim': claim, 'phase': 'admitting'})
            start('editorlm-agent')
            checkpoint('recheck_and_start_agent')
        result = inspect(expected, require_running=True)
        checkpoint('running_inspection')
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


FIRST_PROJECT = r"""
const fs = require('node:fs/promises');
const path = require('node:path');
const [home, core] = process.argv.slice(1);
async function prepare() {
  const documents = path.join(home, 'Documents');
  const profile = path.join(home, '.local/share/code-server');
  const target = path.join(documents, 'project1');
  const settings = path.join(profile, 'coder.json');
  if ((await fs.readdir(documents)).length) return;
  let previous;
  try { previous = JSON.parse(await fs.readFile(settings, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; previous = {}; }
  if (previous.query?.workspace || (previous.query?.folder && previous.query.folder !== target)) return;
  const stage = await fs.mkdtemp(path.join(profile, '.first-project-'));
  try {
    const project = path.join(stage, 'project1');
    const { writeProjectCapabilities } = require(path.join(core, 'out/src/capabilities/projectState.js'));
    const { initializeProject } = require(path.join(core, 'out/src/project/projectInitializer.js'));
    // Optional packages and assistant connections use their normal authenticated setup.
    await writeProjectCapabilities(project, { schemaVersion: 1, hosts: [], enabled: {}, pendingReload: false });
    await initializeProject(project, { conversation: 'English', artifact: 'English' });
    const nextSettings = path.join(stage, 'coder.json');
    await fs.writeFile(nextSettings, JSON.stringify({ ...previous, query: { ...previous.query, folder: target } }), { mode: 0o600 });
    // Both services are fenced. A retry after recording the destination can finish publication.
    await fs.rename(nextSettings, settings);
    await fs.rename(project, target);
    process.stdout.write('CREATED_PROJECT1');
  } finally { await fs.rm(stage, { recursive: true, force: true }); }
}
prepare().catch(() => { process.exitCode = 1; });
"""


def start_with_first_project(name, expected):
    marker = plain(Path('/srv/editorlm/.editorlm-system/first-project-pending.json'))
    if name == 'editorlm-editor' and marker.exists():
        import pwd
        require(protected_json(marker) == expected['diskBinding'], 'activation_configuration_changed')
        require(all(service_state(unit) == 'inactive' for unit in ('editorlm-editor', 'editorlm-agent')),
                'activation_service_pending')
        user = pwd.getpwnam('editorlm')
        require(user.pw_uid != 0 and user.pw_dir == '/srv/editorlm/user', 'activation_owner_changed')
        components = [item for item in expected['components'] if item.get('extensionId') == 'editorlm.editorlm']
        require(len(components) == 1 and components[0]['area'] == 'extensions', 'credit_core_release_required')
        core = plain(Path('/opt/editorlm/extensions') / components[0]['directory'])
        seed = subprocess.run(['/opt/editorlm/code-server/lib/node', '-e', FIRST_PROJECT, user.pw_dir, str(core)],
                       user=user.pw_uid, group=user.pw_gid, extra_groups=[], cwd=user.pw_dir,
                       env={'HOME':user.pw_dir, 'PATH':'/usr/bin:/bin'}, umask=0o077,
                       stdout=subprocess.PIPE, check=True, timeout=60)
        if seed.stdout == b'CREATED_PROJECT1':
            project = plain(Path(user.pw_dir) / 'Documents' / 'project1')
            info = project.stat()
            require(project.is_dir() and info.st_uid == user.pw_uid, 'activation_owner_changed')
            proof = plain(Path('/etc/editorlm/first-project.json'))
            save_json(proof, {'userId': expected['diskBinding']['userId'], 'device': str(info.st_dev),
                              'inode': str(info.st_ino)})
            proof.chmod(0o644)
        marker.unlink()
        fd = os.open(marker.parent, os.O_RDONLY | os.O_DIRECTORY)
        try: os.fsync(fd)
        finally: os.close(fd)
    start_service(name)


def activate_guest(payload):
    import syslog
    ticks = {}
    previous = time.monotonic()
    def checkpoint(stage):
        nonlocal previous
        now = time.monotonic()
        ticks[stage] = round(now - previous, 4)
        previous = now

    result = activate(payload['expected'], payload['grant'], runtime=ACTIVATION_ROOT,
        permit=PERMIT, root='/opt/editorlm', home='/srv/editorlm/user', state='/srv/editorlm/.editorlm-system/releases',
        configuration=check_configuration, identity=inspect_identity, closed=closed_admission,
        inspect=inspect_guest, start=lambda name: start_with_first_project(name, payload['expected']),
        running=services_running, health=editor_health, boot=boot_identity,
        funding=publish_activation_funding, checkpoint=checkpoint,
        history=lambda binding,boot:before_admission(binding,boot,continuity=payload['historyContinuity']))
    syslog.syslog(syslog.LOG_INFO, 'EDITORLM_ACTIVATION_TIMINGS=' + json.dumps(ticks))
    try:
        prepare_next_boot(payload['expected']['components'])
    except (OSError, ValueError, subprocess.SubprocessError):
        syslog.syslog(syslog.LOG_WARNING, 'EDITORLM_SOFTWARE_READAHEAD_UNAVAILABLE')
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
