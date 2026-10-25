"""Root-only, conservative admission barrier before workspace deallocation.

Reads process roles, connection state and native AHP status only. It never reads
source documents or chats. Unknown work is busy. No CPU-idle heuristic is used.
"""
import errno
try:
    import fcntl
except ImportError:
    fcntl = None
import hashlib
import json
import os
from pathlib import Path
try:
    import pwd
except ImportError:
    pwd = None
import re
import secrets
import socket
import stat
import struct
import subprocess
import sys
import time
import urllib.request

HOME = Path('/srv/editorlm/user')
ROOT = Path('/run/editorlm-idle')
UNITS = ('editorlm-editor', 'editorlm-agent')
CALLBACK = 'https://cloud.editorlm.com/api/editorlm/workspace/idle-ready'
NODE = '/opt/editorlm/code-server/lib/node'
PROBE = '/opt/editorlm/provision/idle-agent-status.cjs'
RUNTIME = '/opt/editorlm/code-server/lib/vscode/node_modules/@github/copilot-sdk-linux-x64/prebuilds/linux-x64/copilot-runtime'


def unit(name):
    raw = subprocess.check_output(['systemctl', 'show', name, '--property=MainPID,ActiveState,FreezerState,ControlGroup'], text=True, timeout=5)
    data = dict(line.split('=', 1) for line in raw.splitlines() if '=' in line)
    if data.get('ActiveState') != 'active' or not data.get('ControlGroup', '').startswith('/system.slice/'):
        raise RuntimeError('unit_state_unknown')
    return data


def trusted(path):
    p = Path(path).resolve(strict=True)
    v = p.stat()
    return v.st_uid == 0 and v.st_mode & 0o022 == 0


def trusted_bootstrap(path):
    """Match Node's exact-file then .js resolution for this one pinned script.

    A present but untrusted file must never fall through to a trusted sibling.
    No directories, packages, alternate extensions or user paths are resolved.
    """
    bare = '/opt/editorlm/code-server/lib/vscode/out/bootstrap-fork'
    if path not in (bare, bare + '.js'):
        return False
    try:
        return trusted(path)
    except FileNotFoundError:
        if path != bare:
            return False
        try:
            return trusted(bare + '.js')
        except FileNotFoundError:
            return False


def role(exe, args, editor_main, agent_main, pid):
    if exe == '/usr/local/bin/coder' and pid == agent_main and args[1:] == ['agent']:
        return 'base'
    if exe == NODE and trusted(exe):
        scripts = [value for value in args[1:] if value.startswith('/opt/editorlm/code-server/')]
        if pid == editor_main:
            return 'base'
        if any(value in ('/opt/editorlm/code-server/lib/vscode/out/server-main.js', '/opt/editorlm/code-server/lib/vscode/out/server-main', '/opt/editorlm/code-server/out/node/entry', '/opt/editorlm/code-server/out/node/entry.js') for value in scripts):
            return 'base'
        if (args.count('--type=ptyHost') == 1
                and not any(value.startswith('--type=') and value != '--type=ptyHost' for value in args)
                and len(scripts) == 1 and scripts[0] in {
                    '/opt/editorlm/code-server/lib/vscode/out/bootstrap-fork',
                    '/opt/editorlm/code-server/lib/vscode/out/bootstrap-fork.js'}
                and trusted_bootstrap(scripts[0])):
            return 'terminal-host'
        if '--type=agentHost' in args and any(value.endswith(('/out/bootstrap-fork', '/out/bootstrap-fork.js')) for value in scripts):
            return 'native'
    if exe == RUNTIME and trusted(exe):
        return 'native-child'
    # A separate user manager may own scheduled jobs outside the frozen units.
    # Its presence is unverified work, even while its CPU is quiet.
    return 'work'


def editor_connected():
    for name in ('tcp', 'tcp6'):
        for line in Path('/proc/net/' + name).read_text().splitlines()[1:]:
            fields = line.split()
            if fields[3] == '01' and int(fields[1].rsplit(':', 1)[1], 16) == 8080:
                return True
    return False


def native_idle(pid):
    # VS Code provides its own authenticated socket in the agent host's private
    # mount namespace. Do not create a second listener or weaken its token check.
    values = dict(v.split(b'=', 1) for v in (Path('/proc') / str(pid) / 'environ').read_bytes().split(b'\0') if b'=' in v)
    endpoint = values.get(b'VSCODE_AGENT_HOST_SOCKET_PATH', b'').decode()
    token = values.get(b'VSCODE_AGENT_HOST_CONNECTION_TOKEN', b'').decode()
    if (not endpoint.startswith(('/tmp/', str(HOME) + '/')) or '..' in Path(endpoint).parts
            or not token or len(token) > 8192):
        return False
    path = Path('/proc') / str(pid) / 'root' / endpoint.lstrip('/')
    if not stat.S_ISSOCK(path.lstat().st_mode):
        return False
    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    sock.settimeout(2)
    try:
        sock.connect(str(path))
        peer, uid, _ = struct.unpack('3i', sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
        if peer != pid or uid != pwd.getpwnam('editorlm').pw_uid:
            return False
    finally:
        sock.close()
    result = subprocess.run([NODE, PROBE], capture_output=True, text=True, timeout=6,
        env={'PATH': os.defpath, 'EDITORLM_IDLE_SOCKET': str(path), 'EDITORLM_IDLE_TOKEN': token})
    return result.returncode == 0 and json.loads(result.stdout) == {'schemaVersion': 1, 'state': 'idle'}


def editor_hosts(*, proc=Path('/proc'), uid=None):
    """Enumerate native extension hosts, independently of bridge descriptors.

    This is an editor inventory, not a declaration that other work is idle.
    The existing workload and native-agent checks still own that decision.
    """
    from workspace_billing_editor import process_identity, require
    uid = pwd.getpwnam('editorlm').pw_uid if uid is None else uid
    require(type(uid) is int and uid >= 1000)
    before = unit(UNITS[0])
    require(before.get('FreezerState') == 'running' and str(before.get('MainPID', '')).isdigit()
            and int(before['MainPID']) > 0)
    group = before['ControlGroup']
    require(group == '/system.slice/editorlm-editor.service')
    main = int(before['MainPID'])
    main_incarnation = process_identity(proc, main)
    hosts = {}
    entries = [p for p in proc.iterdir() if p.name.isdigit()]
    require(len(entries) <= 32768)
    for path in entries:
        try:
            status = (path / 'status').read_text()
        except FileNotFoundError:
            continue  # Gone before observation; no evidence is attributed to it.
        uid_lines = [line.split()[1:] for line in status.splitlines() if line.startswith('Uid:')]
        require(len(uid_lines) == 1 and len(uid_lines[0]) == 4 and all(v.isdigit() for v in uid_lines[0]))
        owners = [int(v) for v in uid_lines[0]]
        if uid not in owners:
            continue
        require(owners == [uid] * 4)
        incarnation = process_identity(proc, int(path.name))
        raw = (path / 'cmdline').read_bytes()
        require(len(raw) <= 65536)
        args = [part.decode('utf-8', 'strict') for part in raw.split(b'\0') if part]
        if not any(value == '--type=extensionHost' or value == 'extensionHost' for value in args):
            continue
        require(args.count('--type=extensionHost') == 1)
        exe = str((path / 'exe').resolve(strict=True))
        scripts = [value for value in args[1:] if value.startswith('/opt/editorlm/code-server/')]
        expected = {'/opt/editorlm/code-server/lib/vscode/out/bootstrap-fork',
                    '/opt/editorlm/code-server/lib/vscode/out/bootstrap-fork.js'}
        require(exe == NODE and trusted(exe) and len(scripts) == 1 and scripts[0] in expected
                and trusted_bootstrap(scripts[0]))
        lines = (path / 'cgroup').read_text().splitlines()
        require(len(lines) == 1 and lines[0] == '0::' + group)
        require(process_identity(proc, int(path.name)) == incarnation)
        hosts[int(path.name)] = incarnation
        require(len(hosts) <= 32)
    after = unit(UNITS[0])
    require(after == before and process_identity(proc, main) == main_incarnation)
    return hosts



def workload_state(*, check_native=True, prepared_hosts=None, prepared_agents=None, check_connections=True, proc=Path('/proc'), uid=None):
    try:
        owner_uid = pwd.getpwnam('editorlm').pw_uid if uid is None else uid
        editor, agent = unit(UNITS[0]), unit(UNITS[1])
        editor_main, agent_main = int(editor['MainPID']), int(agent['MainPID'])
        if not editor_main or not agent_main or check_connections and editor_connected():
            return 'busy'
        natives, children, terminal_hosts, base_processes = [], [], {}, set()
        observed_hosts, observed_agents=set(),set()
        if prepared_agents is not None:
            from workspace_billing_agents import attribute_process
            from workspace_billing_editor import require
            require(isinstance(prepared_hosts,dict) and isinstance(prepared_agents,dict) and len(prepared_agents)<=64)
        if prepared_hosts is not None:
            from workspace_billing_editor import process_identity, require
            expected_uid = owner_uid
            require(type(expected_uid) is int and expected_uid >= 1000 and isinstance(prepared_hosts, dict)
                    and len(prepared_hosts) <= 32
                    and all(type(pid) is int and pid > 0 and isinstance(start, str) and start.isdigit()
                            for pid, start in prepared_hosts.items()))
            require(editor['ControlGroup'] == '/system.slice/editorlm-editor.service')
        for p in proc.iterdir():
            if not p.name.isdigit():
                continue
            try:
                status = (p / 'status').read_text()
                uid = int(next(line for line in status.splitlines() if line.startswith('Uid:')).split()[1])
                if uid < 1000:
                    if prepared_hosts is not None and int(p.name) in prepared_hosts:
                        return 'unknown'
                    continue
                exe = str((p / 'exe').resolve(strict=True))
                args = [v.decode('utf-8', 'replace') for v in (p / 'cmdline').read_bytes().split(b'\0') if v]
                pid = int(p.name)
                if prepared_hosts is not None and pid in prepared_hosts:
                    observed_hosts.add(pid)
                    scripts = [v for v in args[1:] if v.startswith('/opt/editorlm/code-server/')]
                    owners = next(line for line in status.splitlines() if line.startswith('Uid:')).split()[1:]
                    require(owners == [str(expected_uid)] * 4 and exe == NODE and trusted(exe)
                            and args.count('--type=extensionHost') == 1 and len(scripts) == 1
                            and scripts[0] in {'/opt/editorlm/code-server/lib/vscode/out/bootstrap-fork',
                                              '/opt/editorlm/code-server/lib/vscode/out/bootstrap-fork.js'}
                            and trusted(scripts[0])
                            and (p / 'cgroup').read_text().splitlines() == ['0::' + editor['ControlGroup']]
                            and process_identity(proc, pid) == prepared_hosts[pid])
                    kind = 'base'
                elif prepared_agents is not None and pid in prepared_agents:
                    value=prepared_agents[pid]
                    require(value['hostPid'] in prepared_hosts and value['hostStart']==prepared_hosts[value['hostPid']])
                    checked=attribute_process({'provider':value['provider'],'version':value['version'],'pid':pid,'start':value['start']},
                        value['hostPid'],value['hostStart'],expected_uid,proc=proc)
                    require(checked==value)
                    observed_agents.add(pid)
                    kind='base'
                else:
                    kind = role(exe, args, editor_main, agent_main, pid)
                if kind == 'work':
                    return 'busy'
                if kind == 'base':
                    base_processes.add(pid)
                if kind == 'terminal-host':
                    from workspace_billing_editor import process_identity
                    expected_uid = owner_uid
                    owners = next(line for line in status.splitlines() if line.startswith('Uid:')).split()[1:]
                    group = editor['ControlGroup']
                    if (owners != [str(expected_uid)] * 4 or group != '/system.slice/editorlm-editor.service'
                            or (p / 'cgroup').read_text().splitlines() != ['0::' + group]):
                        return 'unknown'
                    parent = int(next(line for line in status.splitlines() if line.startswith('PPid:')).split()[1])
                    terminal_hosts[pid] = (process_identity(proc, pid), parent)
                if kind == 'native':
                    natives.append(int(p.name))
                if kind == 'native-child':
                    parent = int(next(line for line in status.splitlines() if line.startswith('PPid:')).split()[1])
                    children.append(parent)
            except FileNotFoundError:
                continue
        if prepared_hosts is not None and observed_hosts!=set(prepared_hosts): return 'unknown'
        if prepared_agents is not None and observed_agents!=set(prepared_agents): return 'unknown'
        if terminal_hosts:
            from workspace_billing_editor import process_identity
            if len(terminal_hosts) > 1 or any(parent not in base_processes for _, parent in terminal_hosts.values()):
                return 'unknown'
            for p in proc.iterdir():
                if not p.name.isdigit(): continue
                try:
                    parent = int(next(line for line in (p / 'status').read_text().splitlines()
                                      if line.startswith('PPid:')).split()[1])
                except FileNotFoundError: continue
                if parent in terminal_hosts: return 'busy'
            for pid, (identity, _) in terminal_hosts.items():
                p = proc / str(pid)
                if process_identity(proc, pid) != identity or not (p / 'fd').is_dir(): return 'unknown'
                for fd in (p / 'fd').iterdir():
                    target = str(fd.readlink())
                    if target == '/dev/ptmx' or target.startswith('/dev/pts/'): return 'busy'
                if process_identity(proc, pid) != identity: return 'unknown'
        if len(natives) > 1 or any(parent not in natives for parent in children):
            return 'unknown'
        if check_native and natives and not native_idle(natives[0]):
            return 'unknown'
        return 'idle'
    except Exception:
        return 'unknown'


def credit_context(value):
    """Root-owned request policy and native deployment binding, not user input."""
    from workspace_billing_editor import EditorClient, policy, require
    require(CALLBACK == 'https://test-cloud.editorlm.com/api/editorlm/workspace/idle-ready'
            and isinstance(value, dict) and set(value) in ({'deploymentId', 'policy'}, {'deploymentId', 'policy', 'usagePolicy'}, {'deploymentId', 'policy', 'ownerStop'})
            and isinstance(value['deploymentId'], str)
            and re.fullmatch(r'credits-new-azure:[a-z]{20}:https://[a-z0-9.-]+\.editorlm\.com', value['deploymentId']))
    selected = policy(value['policy'])
    client = EditorClient(value['deploymentId'], pwd.getpwnam('editorlm').pw_uid)
    from workspace_billing_funding import guest_state
    extra = {}
    if 'ownerStop' in value:
        from workspace_owner_stop import permit, publish_guest, reader
        consent = permit(value['ownerStop'])
        require(consent['binding']['deploymentId'] == value['deploymentId'])
        publish_guest(consent)
        extra = {'ownerRequest': consent['requestId'], 'ownerAllowed': reader(value['deploymentId'], consent['requestId'])}
    if 'usagePolicy' in value:
        from workspace_idle_usage import policy as usage_policy
        extra = {'usagePolicy': usage_policy(value['usagePolicy']), 'deploymentId': value['deploymentId']}
    return {**extra, 'client': client, 'policy': selected, 'hosts': {}, 'hold': None, 'deadline': None,
            'funding': lambda: guest_state(value['deploymentId']), 'reason': None}


def credit_funding_reason(context):
    state=context['funding']()
    if state not in ('funded','grace','draining'): raise ValueError('credit_funding_unknown')
    if context.get('ownerRequest'):
        if context['ownerAllowed']() is not True: raise ValueError('owner_stop_consent_unavailable')
        return 'owner'
    return 'funding' if state=='draining' else None


def credit_funding_current(context):
    try: return credit_funding_reason(context)==context.get('reason')
    except Exception: return False


def credit_probe(context):
    """Show the 30-minute native warning and report eligibility without saving."""
    from workspace_billing_editor import sample_editors
    context['blocker']='unknown'
    def result(state,blocker):
        context['blocker']=blocker
        return state
    try: context['reason']=credit_funding_reason(context)
    except Exception: return 'unknown'
    context['client'].reason=context['reason']
    context['client'].owner_request = context.get('ownerRequest')
    if 'usagePolicy' in context:
        from workspace_idle_usage_guard import tick
        try: tick(context, ROOT, editor_hosts, workload_state)
        except Exception: pass  # Notification/storage failure cannot veto safe shutdown.
    hosts = editor_hosts()
    context['hosts'] = dict(hosts)
    if not hosts:
        state=workload_state()  # Closed editors do not introduce another hour.
        return result(state,{'idle':'none','busy':'background'}.get(state,'unknown'))
    values = sample_editors(context['client'], editor_hosts, context['policy'], action='warn')
    if editor_hosts() != hosts:
        return 'unknown'
    if any(value['background'] == 'unknown' for value in values.values()):
        return 'unknown'
    if any(value['background'] != 'idle' for value in values.values()):
        return result('busy','background')
    if context['reason'] not in ('funding','owner') and any(not value['warningShown']
           or value['idleForMs'] < context['policy']['disconnectMs'] for value in values.values()):
        return result('busy','editor')
    from workspace_billing_agents import collect_agents
    context['agents']=collect_agents(context['client'],editor_hosts,context['policy'])
    if context['agents']['hosts']!=hosts: return 'unknown'
    # Only these independently inventoried, idle-reporting extension hosts can
    # be retained. Every other process/agent still needs its original proof.
    state=workload_state(prepared_hosts=hosts, prepared_agents=context['agents']['processes'], check_connections=False)
    return result(state,{'idle':'none','busy':'background'}.get(state,'unknown'))


def credit_probe_report(context):
    try:
        state=credit_probe(context)
        return {'schemaVersion':1,'state':state,'blocker':context['blocker']}
    except Exception:return {'schemaVersion':1,'state':'unknown','blocker':'unknown'}


def credit_prepare(context):
    from workspace_billing_editor import sample_editors, require
    state = credit_probe(context)
    if state != 'idle':
        return state
    hosts = context['hosts']
    if not hosts:
        return 'idle'
    context['hold'] = secrets.token_hex(32)
    from workspace_billing_fence import NativeFences
    context['fences']=NativeFences(hosts,context['hold'],pwd.getpwnam('editorlm').pw_gid)
    started = time.monotonic()
    values = sample_editors(context['client'], editor_hosts, context['policy'],
                            action='prepare', hold_id=context['hold'])
    require(editor_hosts() == hosts)
    from workspace_billing_agents import collect_agents
    context['agents']=collect_agents(context['client'],editor_hosts,context['policy'],hold_id=context['hold'])
    require(context['agents']['hosts']==hosts)
    # Subtracting the whole collection a second time is conservative. Never
    # turn the last window's later lease into permission for earlier windows.
    context['deadline'] = min(started + min(v['holdRemainingMs'] for v in values.values()) / 1000,
                              time.monotonic() + context['agents']['remainingMs'] / 1000)
    require(context['deadline'] > time.monotonic())
    return 'idle'


def credit_disconnect(context):
    """Request navigation, then independently wait for network closure."""
    if not credit_funding_current(context): return False
    hosts = context['hosts']
    if hosts:
        if editor_hosts() != hosts or time.monotonic() >= context['deadline']:
            return False
        from workspace_billing_agents import collect_agents
        checked=collect_agents(context['client'],editor_hosts,context['policy'],hold_id=context['hold'])
        if any(checked[key]!=context['agents'][key] for key in ('hosts','processes','sequences','fences')):
            return False
        context['deadline']=min(context['deadline'],time.monotonic()+checked['remainingMs']/1000)
        for pid in hosts:
            if time.monotonic() >= context['deadline']:
                return False
            result = context['client'].request(pid, 'disconnect', context['policy'], hold_id=context['hold'])
            if result['requested'] is not True:
                return False
        while editor_connected():
            if time.monotonic() >= context['deadline']:
                return False
            time.sleep(0.05)
    # An acknowledgement is never a substitute for this independent check.
    quiet = workload_state(prepared_hosts=hosts, prepared_agents=(context.get('agents') or {}).get('processes',{})) == 'idle'
    return quiet and credit_funding_current(context) and (context['deadline'] is None or time.monotonic() < context['deadline'])


def credit_cancel(context):
    if context and context['hold']:
        for pid in context['hosts']:
            try: context['client'].request(pid, 'cancel', context['policy'], hold_id=context['hold'])
            except Exception: pass  # Browser/preload leases expire independently.
    if context and context.get('fences'): context['fences'].close()
    if context and context.get('ownerRequest'):
        from workspace_owner_stop import revoke_guest
        try: revoke_guest(context['ownerRequest'])
        except Exception: pass  # Bounded consent expires without renewal.


def credit_frozen(context):
    if not credit_funding_current(context): return False
    if any(unit(name).get('FreezerState')!='frozen' for name in UNITS): return False
    if not context['hosts']: return True
    return context['fences'].quiet(context['agents']['fences'])


def freeze():
    # The entire editor and access-agent trees are frozen, preventing a new
    # shell/assistant from starting between the final check and power-off.
    try:
        for name in UNITS:
            subprocess.run(['systemctl', 'freeze', name], check=True, capture_output=True, timeout=5)
        if any(unit(name)['FreezerState'] != 'frozen' for name in UNITS):
            raise RuntimeError('freeze_not_confirmed')
    except Exception:
        thaw()
        raise



def thaw():
    for name in UNITS:
        subprocess.run(['systemctl', 'thaw', name], capture_output=True, timeout=5)


def save(path, value):
    temporary = path.with_suffix('.next')
    temporary.write_text(json.dumps(value)); temporary.chmod(0o600)
    os.replace(temporary, path)


def callback(ticket, state):
    request = urllib.request.Request(CALLBACK, data=json.dumps({'state': state}).encode(),
        headers={'Authorization': 'Bearer ' + ticket, 'Content-Type': 'application/json'}, method='POST')
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):
            raise RuntimeError('idle_callback_redirect_rejected')
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    with opener.open(request, timeout=15) as response:
        if response.status != 200 or not response.headers.get('Content-Type', '').startswith('application/json'):
            raise RuntimeError('idle_callback_unknown')
        data = response.read(2049)
        if len(data) > 2048:
            raise RuntimeError('idle_callback_unknown')
        result = json.loads(data)
        if set(result) != {'decision'} or result['decision'] not in {'commit', 'cancel'}:
            raise RuntimeError('idle_callback_unknown')
        return result['decision']


def recover_cancelled_hold(deployment):
    """Reconcile an orphaned NEW freeze; a timeout is never thaw authority.

    The original guard owns the same lock for its entire handshake. Only a
    durable held request from this boot/deployment can be reconciled, using its
    existing authenticated callback. A committed or uncertain stop stays frozen.
    """
    from workspace_billing_editor import protected_read, require
    require(CALLBACK == 'https://test-cloud.editorlm.com/api/editorlm/workspace/idle-ready'
            and fcntl is not None)
    states = [unit(name)['FreezerState'] for name in UNITS]
    if states == ['running'] * len(UNITS):
        return True
    require(all(value in ('running', 'frozen') for value in states))
    info = ROOT.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and info.st_mode & 0o077 == 0)
    fd = os.open(ROOT / '.lock', os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
                and info.st_mode & 0o077 == 0)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return False
        boot = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
        paths = [p for p in ROOT.iterdir() if re.fullmatch(r'[a-f0-9]{64}\.json', p.name)]
        require(len(paths) <= 64)
        held = []
        for path in paths:
            value = protected_read(path, 0)
            if value.get('state') != 'held' or value.get('bootId') != boot:
                continue
            held.append((path, value))
        require(len(held) == 1)
        path, value = held[0]
        require(value.get('committed') is False and isinstance(value.get('credit'), dict)
                and value['credit'].get('deploymentId') == deployment
                and isinstance(value.get('ticket'), str)
                and re.fullmatch(r'[A-Za-z0-9_-]{43}', value['ticket'])
                and hashlib.sha256(value['ticket'].encode()).hexdigest() == path.stem)
        # The original activity proof has expired. Ask to cancel an uncommitted
        # attempt, never submit a new held/commit assertion during recovery.
        decision = callback(value['ticket'], 'unknown')
        if decision == 'commit':
            value['committed'] = True
            save(path, value)
            return False
        require(decision == 'cancel')
        # Cancellation is authoritative even after expiry; elapsed time alone
        # could not distinguish a lost commit reply from an abandoned attempt.
        thaw()
        require(all(unit(name)['FreezerState'] == 'running' for name in UNITS))
        path.unlink()
        return True
    finally:
        os.close(fd)


def hold(path):
    if fcntl is None:
        raise RuntimeError('idle_platform_unsupported')
    lock = (ROOT / '.lock').open('a')
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise RuntimeError('another_idle_guard_is_active')
    try:
        _hold(path)
    finally:
        lock.close()


def _hold(path):
    if path.parent != ROOT or path.is_symlink() or path.stat().st_uid != 0 or path.stat().st_mode & 0o777 != 0o600:
        raise RuntimeError('idle_request_invalid')
    request = json.loads(path.read_text())
    ticket = request['ticket']
    if not re.fullmatch(r'[A-Za-z0-9_-]{43}', ticket) or request['expiresAt'] <= time.time():
        raise RuntimeError('idle_request_invalid')
    credit = None
    if 'credit' in request:
        credit = credit_context(request['credit'])
        try:
            state = credit_prepare(credit)
        except Exception:
            credit_cancel(credit)
            state = 'unknown'
    else:
        state = workload_state()
    if state != 'idle':
        credit_cancel(credit)
        callback(ticket, state)
        print('Idle guard retained active or unknown work.', flush=True)
        return
    posted = False
    frozen = False
    try:
        if credit and not credit_disconnect(credit):
            callback(ticket, 'busy')
            return
        freeze()
        frozen = True
        # Native session state was read live before freezing. A new ordinary
        # process or connection racing that check still cancels the stop.
        final = workload_state(check_native=False, prepared_hosts=credit['hosts'],
            prepared_agents=(credit.get('agents') or {}).get('processes',{})) if credit else workload_state(check_native=False)
        if credit and not credit_frozen(credit): final='busy'
        expired = credit and credit['deadline'] is not None and time.monotonic() >= credit['deadline']
        if final != 'idle' or expired:
            # Release immediately; a slow callback must not pause a raced job.
            thaw()
            frozen = False
            callback(ticket, 'busy')
            return
        request.update(state='held', committed=False, bootId=Path('/proc/sys/kernel/random/boot_id').read_text().strip())
        save(path, request)
        while True:
            try:
                # After submission a lost response might already have committed
                # power-off. Never thaw into an uncertain deallocation operation.
                posted = True
                decision = callback(ticket, 'held')
                if decision == 'cancel':
                    posted = False
                    return
                request['committed'] = True
                save(path, request)
                print('Idle guard committed a quiescent stop.', flush=True)
                return
            except Exception:
                time.sleep(5)
    finally:
        if not posted:
            if frozen:
                thaw()
            credit_cancel(credit)
            path.unlink(missing_ok=True)
        if credit and credit.get('fences'): credit['fences'].close()


if __name__ == '__main__':
    os.umask(0o077)
    if os.getuid() != 0:
        raise SystemExit('Root idle operator required')
    elif sys.argv[1:] == ['probe']:
        print(json.dumps({'schemaVersion': 1, 'state': workload_state()}))
    elif len(sys.argv) == 3 and sys.argv[1] == 'credit-probe':
        from workspace_billing_editor import protected_read, require
        path = Path(sys.argv[2])
        require(path.parent == ROOT and not path.is_symlink())
        context = None
        try:
            context = credit_context(protected_read(path, 0))
            require(recover_cancelled_hold(context['client'].deployment))
            result = credit_probe_report(context)
        except Exception: result = {'schemaVersion':1,'state':'unknown','blocker':'unknown'}
        if result['state'] != 'idle': credit_cancel(context)
        print(json.dumps(result))
    elif len(sys.argv) == 3 and sys.argv[1] == 'hold':
        hold(Path(sys.argv[2]))
    elif len(sys.argv) == 3 and sys.argv[1] == 'status' and re.fullmatch(r'[a-f0-9]{64}', sys.argv[2]):
        path = ROOT / (sys.argv[2] + '.json')
        value = json.loads(path.read_text()) if path.exists() and not path.is_symlink() else {}
        frozen = all(unit(name)['FreezerState'] == 'frozen' for name in UNITS)
        print(json.dumps({'schemaVersion':1,'committed':value.get('committed') is True,'frozen':frozen}))
    else:
        raise SystemExit('Idle operation invalid')
