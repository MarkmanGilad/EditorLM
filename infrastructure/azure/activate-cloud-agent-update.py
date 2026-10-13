"""Finish a bounded operator update only after the existing idle barrier admits it."""
try:
    import fcntl
except ImportError:
    fcntl = None
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import time

ROOT = Path('/opt/editorlm-agent-update')
SERVER = Path('/opt/editorlm/code-server/lib/vscode/out/server-main.js')
UNITS = ['editorlm-editor', 'editorlm-agent']
LOCK_ROOT = Path('/run/editorlm-idle')


def main():
    assert os.getuid() == 0
    assert fcntl is not None
    expected = json.loads((ROOT / 'activation-request.json').read_text())
    digest = hashlib.sha256(SERVER.read_bytes()).hexdigest()
    assert digest == expected['serverSha256'], 'Installed server changed; activation deferred'
    receipt = ROOT / 'activation-receipt.json'
    if receipt.exists() and json.loads(receipt.read_text()).get('serverSha256') == digest:
        return
    folder = LOCK_ROOT; folder.mkdir(mode=0o700, exist_ok=True)
    with (folder / '.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        spec = importlib.util.spec_from_file_location('idle_guard', ROOT / 'idle_guard.py')
        guard = importlib.util.module_from_spec(spec); spec.loader.exec_module(guard)
        guard.PROBE = str(ROOT / 'idle-agent-status.cjs')
        if guard.workload_state() != 'idle':
            print('Waiting for the existing editor session or agent work to finish.')
            return
        stopped = False
        try:
            guard.freeze()
            if guard.workload_state(check_native=False) != 'idle':
                return
            stopped = True
            subprocess.run(['systemctl', 'stop', *UNITS], check=True, timeout=60)
            subprocess.run(['systemctl', 'start', *UNITS], check=True, timeout=60)
            stopped = False
            subprocess.run(['systemctl', 'is-active', '--quiet', *UNITS], check=True)
            for attempt in range(30):
                check = subprocess.run(['curl', '--fail', '--silent', '--max-time', '2', 'http://127.0.0.1:8080/healthz'], capture_output=True)
                if check.returncode == 0:
                    break
                time.sleep(1)
            else:
                raise RuntimeError('Editor health check failed')
            result = {'serverSha256': digest, 'activatedAt': time.time(), 'servicesHealthy': True,
                      'idleBarrierPassed': True}
            temporary = receipt.with_suffix('.next'); temporary.write_text(json.dumps(result)); temporary.chmod(0o600)
            os.replace(temporary, receipt)
            subprocess.run(['systemctl', 'disable', '--now', 'editorlm-agent-update-activation.timer'], check=True, capture_output=True)
            print(json.dumps(result))
        finally:
            guard.thaw()
            if stopped:
                subprocess.run(['systemctl', 'start', *UNITS], check=False, timeout=60)


if __name__ == '__main__':
    main()
