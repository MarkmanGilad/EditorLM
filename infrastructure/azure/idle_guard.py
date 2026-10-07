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
import socket
import stat
import struct
import subprocess
import sys
import time
import urllib.request

HOME = Path('/srv/editorlm/user')
SOCKET = HOME / '.cache/editorlm/idle-agent-host.sock'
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


def role(exe, args, editor_main, agent_main, pid):
    if exe == '/usr/local/bin/coder' and pid == agent_main and args[1:] == ['agent']:
        return 'base'
    if exe == NODE and trusted(exe):
        scripts = [value for value in args[1:] if value.startswith('/opt/editorlm/code-server/')]
        if pid == editor_main:
            return 'base'
        if any(value in ('/opt/editorlm/code-server/lib/vscode/out/server-main.js', '/opt/editorlm/code-server/lib/vscode/out/server-main', '/opt/editorlm/code-server/out/node/entry', '/opt/editorlm/code-server/out/node/entry.js') for value in scripts):
            return 'base'
        if '--type=agentHost' in args and any(value.endswith(('/out/bootstrap-fork', '/out/bootstrap-fork.js')) for value in scripts):
            return 'native'
    if exe == RUNTIME and trusted(exe):
        return 'native-child'
    if exe == '/usr/lib/systemd/systemd' and '--user' in args and trusted(exe):
        return 'base'
    return 'work'


def editor_connected():
    for name in ('tcp', 'tcp6'):
        for line in Path('/proc/net/' + name).read_text().splitlines()[1:]:
            fields = line.split()
            if fields[3] == '01' and int(fields[1].rsplit(':', 1)[1], 16) == 8080:
                return True
    return False


def native_idle(pid):
    if SOCKET.is_symlink() or not stat.S_ISSOCK(SOCKET.stat().st_mode):
        return False
    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    sock.settimeout(2)
    try:
        sock.connect(str(SOCKET))
        peer, uid, _ = struct.unpack('3i', sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
        if peer != pid or uid != pwd.getpwnam('editorlm').pw_uid:
            return False
    finally:
        sock.close()
    result = subprocess.run([NODE, PROBE], capture_output=True, text=True, timeout=6)
    return result.returncode == 0 and json.loads(result.stdout) == {'schemaVersion': 1, 'state': 'idle'}


def workload_state(*, check_native=True):
    try:
        editor, agent = unit(UNITS[0]), unit(UNITS[1])
        editor_main, agent_main = int(editor['MainPID']), int(agent['MainPID'])
        if not editor_main or not agent_main or editor_connected():
            return 'busy'
        natives, children = [], []
        for p in Path('/proc').iterdir():
            if not p.name.isdigit():
                continue
            try:
                status = (p / 'status').read_text()
                uid = int(next(line for line in status.splitlines() if line.startswith('Uid:')).split()[1])
                if uid < 1000:
                    continue
                exe = str((p / 'exe').resolve(strict=True))
                args = [v.decode('utf-8', 'replace') for v in (p / 'cmdline').read_bytes().split(b'\0') if v]
                kind = role(exe, args, editor_main, agent_main, int(p.name))
                if kind == 'work':
                    return 'busy'
                if kind == 'native':
                    natives.append(int(p.name))
                if kind == 'native-child':
                    parent = int(next(line for line in status.splitlines() if line.startswith('PPid:')).split()[1])
                    children.append(parent)
            except FileNotFoundError:
                continue
        if len(natives) > 1 or any(parent not in natives for parent in children):
            return 'unknown'
        if check_native and natives and not native_idle(natives[0]):
            return 'unknown'
        return 'idle'
    except Exception:
        return 'unknown'


def freeze():
    # The entire editor and access-agent trees are frozen, preventing a new
    # shell/assistant from starting between the final check and power-off.
    for name in UNITS:
        subprocess.run(['systemctl', 'freeze', name], check=True, capture_output=True, timeout=5)
    if any(unit(name)['FreezerState'] != 'frozen' for name in UNITS):
        raise RuntimeError('freeze_not_confirmed')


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
    state = workload_state()
    if state != 'idle':
        callback(ticket, state)
        print('Idle guard retained active or unknown work.', flush=True)
        return
    posted = False
    frozen = False
    try:
        freeze()
        frozen = True
        # Native session state was read live before freezing. A new ordinary
        # process or connection racing that check still cancels the stop.
        if workload_state(check_native=False) != 'idle':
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
            path.unlink(missing_ok=True)


def cleanup_socket():
    uid = pwd.getpwnam('editorlm').pw_uid
    if os.getuid() not in (0, uid):
        raise RuntimeError('socket_cleanup_not_allowed')
    for parent in (SOCKET.parent.parent, SOCKET.parent):
        if parent.is_symlink():
            raise RuntimeError('socket_directory_invalid')
    SOCKET.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if os.getuid() == 0:
        os.chown(SOCKET.parent, uid, pwd.getpwnam('editorlm').pw_gid)
    SOCKET.parent.chmod(0o700)
    if not SOCKET.exists():
        return
    if SOCKET.is_symlink() or not stat.S_ISSOCK(SOCKET.lstat().st_mode):
        raise RuntimeError('socket_path_invalid')
    s = socket.socket(socket.AF_UNIX); s.settimeout(1)
    try:
        s.connect(str(SOCKET))
    except OSError as e:
        if e.errno not in (errno.ECONNREFUSED, errno.ENOENT):
            raise
        SOCKET.unlink(missing_ok=True)
    else:
        raise RuntimeError('native_socket_still_live')
    finally:
        s.close()


if __name__ == '__main__':
    os.umask(0o077)
    if sys.argv[1:] == ['socket-cleanup']:
        cleanup_socket()
    elif os.getuid() != 0:
        raise SystemExit('Root idle operator required')
    elif sys.argv[1:] == ['probe']:
        print(json.dumps({'schemaVersion': 1, 'state': workload_state()}))
    elif len(sys.argv) == 3 and sys.argv[1] == 'hold':
        hold(Path(sys.argv[2]))
    elif len(sys.argv) == 3 and sys.argv[1] == 'status' and re.fullmatch(r'[a-f0-9]{64}', sys.argv[2]):
        path = ROOT / (sys.argv[2] + '.json')
        value = json.loads(path.read_text()) if path.exists() and not path.is_symlink() else {}
        frozen = all(unit(name)['FreezerState'] == 'frozen' for name in UNITS)
        print(json.dumps({'schemaVersion':1,'committed':value.get('committed') is True,'frozen':frozen}))
    else:
        raise SystemExit('Idle operation invalid')