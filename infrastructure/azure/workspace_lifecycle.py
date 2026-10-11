"""Bounded idle deallocation, protected admission and durable wake coordination."""
import base64
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import threading
import time

IDLE_SECONDS = 3600
CALLBACK = '/api/editorlm/workspace/idle-ready'


def timestamp(value):
    if not isinstance(value, str):
        raise ValueError('workspace_activity_unknown')
    result = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if result.tzinfo is None:
        raise ValueError('workspace_activity_unknown')
    return result.timestamp()


def install_guard_script(*, control_origin='https://cloud.editorlm.com', credit=False):
    from workspace_target import TARGETS
    if control_origin not in {value.control_origin for value in TARGETS.values()}:
        raise ValueError('workspace_target_invalid')
    folder = Path(__file__).parent
    parts = ['set -eu', 'umask 077', 'test "$(id -u)" = 0']
    files = [('idle_guard.py', '/opt/editorlm/provision/idle_guard.py'),
             ('idle-agent-status.cjs', '/opt/editorlm/provision/idle-agent-status.cjs')]
    if credit:
        if control_origin != 'https://test-cloud.editorlm.com':
            raise ValueError('credit_idle_target_invalid')
        files.append(('workspace_billing_editor.py', '/opt/editorlm/provision/workspace_billing_editor.py'))
        files.append(('workspace_billing_agents.py', '/opt/editorlm/provision/workspace_billing_agents.py'))
        files.append(('workspace_billing_fence.py', '/opt/editorlm/provision/workspace_billing_fence.py'))
        files.append(('workspace_billing_funding.py', '/opt/editorlm/provision/workspace_billing_funding.py'))
        for name in ('workspace_idle_usage.py', 'workspace_idle_usage_store.py', 'workspace_idle_usage_guard.py', 'workspace_owner_stop.py'):
            files.append((name, '/opt/editorlm/provision/' + name))
    for name, target in files:
        data = (folder / name).read_bytes()
        if name == 'idle_guard.py':
            data = data.replace(b'https://cloud.editorlm.com', control_origin.encode('ascii'))
        encoded, digest = base64.b64encode(data).decode(), hashlib.sha256(data).hexdigest()
        parts += ["test ! -L '" + target + "'", "printf '%s' '" + encoded + "' | base64 -d > '" + target + ".next'",
                  "test \"$(sha256sum '" + target + ".next' | cut -d' ' -f1)\" = '" + digest + "'",
                  "chmod 0644 '" + target + ".next'", "mv '" + target + ".next' '" + target + "'"]
    # Remove only our exact unneeded listener setting. Native VS Code already
    # owns an authenticated private endpoint, accessed through its namespace.
    parts += ["python3 - <<'NATIVE'", 'from pathlib import Path',
              "p=Path('/etc/systemd/system/editorlm-editor.service.d/idle.conf')",
              "if p.exists():",
              " s=p.read_text()",
              " assert not p.is_symlink() and 'Environment=VSCODE_AGENT_HOST_SOCKET_PATH=/srv/editorlm/user/.cache/editorlm/idle-agent-host.sock' in s and 'idle_guard.py socket-cleanup' in s",
              " p.unlink()", 'NATIVE', 'systemctl daemon-reload']
    return '\n'.join(parts) + '\n'


def checked_credit_idle(credit, control_origin):
    from workspace_billing_editor import policy
    if (control_origin != 'https://test-cloud.editorlm.com' or not isinstance(credit, dict)
            or set(credit) not in ({'deploymentId', 'policy'}, {'deploymentId', 'policy', 'usagePolicy'}, {'deploymentId', 'policy', 'ownerStop'}) or not isinstance(credit['deploymentId'], str)
            or not re.fullmatch(r'credits-new-azure:[a-z]{20}:https://[a-z0-9.-]+\.editorlm\.com', credit['deploymentId'])):
        raise ValueError('credit_idle_target_invalid')
    result = {'deploymentId': credit['deploymentId'], 'policy': policy(credit['policy'])}
    if 'ownerStop' in credit:
        from workspace_owner_stop import permit
        result['ownerStop'] = permit(credit['ownerStop'])
        if result['ownerStop']['binding']['deploymentId'] != credit['deploymentId']:
            raise ValueError('credit_idle_target_invalid')
    if 'usagePolicy' in credit:
        from workspace_idle_usage import policy as usage_policy
        result['usagePolicy'] = usage_policy(credit['usagePolicy'])
    return result


def credit_probe_script(credit, *, control_origin):
    body = json.dumps(checked_credit_idle(credit, control_origin)).encode()
    encoded, digest = base64.b64encode(body).decode(), hashlib.sha256(body).hexdigest()
    return install_guard_script(control_origin=control_origin, credit=True) + '''
install -d -m 0700 /run/editorlm-idle
printf '%s' '__BODY__' | base64 -d > /run/editorlm-idle/probe-__DIGEST__.json
chmod 0600 /run/editorlm-idle/probe-__DIGEST__.json
/usr/bin/python3 /opt/editorlm/provision/idle_guard.py credit-probe /run/editorlm-idle/probe-__DIGEST__.json
'''.replace('__BODY__', encoded).replace('__DIGEST__', digest)


def hold_script(ticket, expires, *, control_origin='https://cloud.editorlm.com', credit=None):
    if not re.fullmatch(r'[A-Za-z0-9_-]{43}', ticket) or type(expires) not in (int, float):
        raise ValueError('idle_ticket_invalid')
    digest = hashlib.sha256(ticket.encode()).hexdigest()
    request = {'ticket': ticket, 'expiresAt': expires}
    if credit is not None:
        request['credit'] = checked_credit_idle(credit, control_origin)
    body = base64.b64encode(json.dumps(request).encode()).decode()
    return install_guard_script(control_origin=control_origin, credit=credit is not None) + '''
install -d -m 0700 /run/editorlm-idle
printf '%s' '__BODY__' | base64 -d > /run/editorlm-idle/__DIGEST__.json
chmod 0600 /run/editorlm-idle/__DIGEST__.json
systemd-run --quiet --collect --unit=editorlm-idle-__DIGEST__ --property=UMask=0077 /usr/bin/python3 /opt/editorlm/provision/idle_guard.py hold /run/editorlm-idle/__DIGEST__.json
printf 'EDITORLM_IDLE_GUARD_STARTED\\n'
'''.replace('__BODY__', body).replace('__DIGEST__', digest)


class Lifecycle:
    def __init__(self, control, fault):
        self.c, self.fault = control, fault
        self.folder = control.root / 'idle'
        self.folder.mkdir(mode=0o700, exist_ok=True)
        if self.folder.is_symlink():
            raise ValueError('idle_storage_invalid')
        self.executor = ThreadPoolExecutor(max_workers=2)
        self.jobs = {}
        self.shutdown = threading.Event()
        self.enabled = control.configuration.get('idleEnabled') is True
        self.thread = None

    def save_ticket(self, digest, value):
        target = self.folder / (digest + '.json')
        stage = target.with_suffix('.next')
        if target.is_symlink() or stage.is_symlink():
            raise self.fault('idle_storage_invalid')
        with stage.open('w') as stream:
            json.dump(value, stream)
            stream.flush(); os.fsync(stream.fileno())
        stage.chmod(0o600)
        stage.replace(target)
        from workspace_control import sync_record_directory
        sync_record_directory(self.folder)

    def activity(self, record):
        workspace = self.c.verified_workspace(record)
        return max(timestamp(workspace['last_used_at']), record.get('requestedAt', 0), record.get('idleEligibleSince', 0))

    def start(self):
        if not self.enabled:
            return
        with self.c.lock:
            for record in self.c.records():
                if 'idleEligibleSince' not in record:
                    record['idleEligibleSince'] = time.time()
                    self.c.save(record)
        def loop():
            while not self.shutdown.wait(120):
                try:
                    self.tick()
                except Exception:
                    print('Idle lifecycle check deferred safely.', flush=True)
        self.thread = threading.Thread(target=loop, daemon=True)
        self.thread.start()

    def tick(self):
        for snapshot in self.c.records():
            uid = snapshot['userId']
            if snapshot.get('lifecycle') == 'archiving':
                try:
                    self.c.rebuild.archive(uid)
                except Exception:
                    print('Workspace archive awaiting reconciliation.', flush=True)
                continue
            if not snapshot.get('bootstrapped') or not snapshot.get('vmName'):
                continue
            with self.c.lock:
                if self.c.jobs.get(uid) and not self.c.jobs[uid].done():
                    continue
                if self.jobs.get(uid) and not self.jobs[uid].done():
                    continue
            try:
                self.c.verified_workspace(snapshot)
                power = self.c.azure.power(snapshot)
                if power == 'deallocated':
                    with self.c.lock:
                        record = self.c.read(uid)
                        record.update(lifecycle='sleeping', status='pending', computeReserved=False)
                        record.setdefault('sleepingSince', time.time())
                        self.c.save(record)
                    self.c.rebuild.archive(uid)
                    continue
                if power != 'running':
                    continue
                if snapshot.get('lifecycle') == 'stopping':
                    # A lost response or control restart must not admit new work
                    # before an uncertain stop has been reconciled.
                    digest = snapshot.get('idleTicket', '')
                    if not re.fullmatch(r'[a-f0-9]{64}', digest):
                        continue
                    output = self.c.azure.command(snapshot['vmName'], '/usr/bin/python3 /opt/editorlm/provision/idle_guard.py status ' + digest)
                    proof = [json.loads(line) for line in output.splitlines() if line.startswith('{') and line.endswith('}')]
                    if proof == [{'schemaVersion': 1, 'committed': True, 'frozen': True}]:
                        self.jobs[uid] = self.executor.submit(self.stop, uid)
                    continue
                if snapshot.get('lifecycle') == 'holding':
                    with self.c.lock:
                        record = self.c.read(uid)
                        path = self.folder / (record['idleTicket'] + '.json')
                        grant = json.loads(path.read_text())
                        if grant['state'] == 'committed':
                            # Recover a crash between durable grant commit and
                            # durable record update; never cancel a committed guest.
                            record.update(lifecycle='stopping', status='pending')
                            self.c.save(record)
                        elif grant['expiresAt'] <= time.time():
                            self.cancel(record, record['idleTicket'], grant)
                    continue
                if snapshot.get('lifecycle') == 'sleeping':
                    # An operator may have started it outside this service.
                    with self.c.lock:
                        record = self.c.read(uid)
                        record.update(lifecycle='active', status='pending', computeReserved=True, idleEligibleSince=time.time())
                        self.c.save(record)
                    continue
                if time.time() - self.activity(snapshot) >= IDLE_SECONDS:
                    self.request(snapshot)
            except Exception:
                print('Idle workspace retained: activity or power could not be verified.', flush=True)

    def request(self, snapshot, *, maintenance=False):
        uid = snapshot['userId']
        with self.c.lock:
            record = self.c.read(uid)
            if record.get('lifecycle') in {'holding', 'stopping', 'sleeping'}:
                return False
            if record.get('operation') or (self.c.rebuild.eligible(record) and self.c.rebuild.busy(uid)):
                return False
            if self.c.jobs.get(uid) and not self.c.jobs[uid].done():
                return False
            if not maintenance and time.time() - self.activity(record) < IDLE_SECONDS:
                return False
            self.c.verified_workspace(record)
            ticket = secrets.token_urlsafe(32)
            digest = hashlib.sha256(ticket.encode()).hexdigest()
            grant = {'userId': uid, 'workspaceId': record['workspaceId'], 'expiresAt': time.time() + 300,
                     'state': 'holding', 'maintenance': maintenance, 'launchReady': False}
            self.save_ticket(digest, grant)
            record.update(lifecycle='holding', status='pending', idleTicket=digest, idleTicketCancelled=False)
            self.c.save(record)
            self.jobs[uid] = self.executor.submit(self.launch_guard, uid, ticket, grant['expiresAt'])
        return True

    def launch_guard(self, uid, ticket, expires):
        try:
            from workspace_target import target
            record = self.c.read(uid)
            output = self.c.azure.command(record['vmName'], hold_script(ticket, expires, control_origin=target(self.c.configuration).control_origin))
            if 'EDITORLM_IDLE_GUARD_STARTED' not in output:
                raise self.fault('idle_guard_launch_unknown')
            digest = hashlib.sha256(ticket.encode()).hexdigest()
            with self.c.lock:
                path = self.folder / (digest + '.json')
                grant = json.loads(path.read_text())
                if grant['state'] == 'holding':
                    grant['launchReady'] = True
                    self.save_ticket(digest, grant)
        except Exception:
            # The VM may already be stopped by its callback before RunCommand's
            # final response. Never undo a committed stop on an uncertain reply.
            print('Idle guard launch awaiting reconciliation.', flush=True)

    def cancel(self, record, digest, grant):
        grant['state'] = 'cancelled'
        self.save_ticket(digest, grant)
        if record.get('idleTicket') == digest and record.get('lifecycle') == 'holding':
            record.update(lifecycle='active', status='pending', idleEligibleSince=time.time())
            self.c.save(record)
        return {'decision': 'cancel'}

    def confirm(self, ticket, state):
        if not re.fullmatch(r'[A-Za-z0-9_-]{43}', ticket) or state not in {'held', 'busy', 'unknown'}:
            raise self.fault('idle_ticket_invalid', 403)
        digest = hashlib.sha256(ticket.encode()).hexdigest()
        path = self.folder / (digest + '.json')
        if not path.exists() or path.is_symlink():
            raise self.fault('idle_ticket_invalid', 403)
        with self.c.lock:
            grant = json.loads(path.read_text())
            record = self.c.read(grant['userId'])
            if not record or record.get('workspaceId') != grant['workspaceId']:
                raise self.fault('workspace_owner_mismatch', 403)
            if grant['state'] == 'committed':
                # An old RunCommand callback must never fence a restarted guest.
                if record.get('idleTicket') != digest or record.get('lifecycle') not in {'holding', 'stopping'}:
                    return {'decision': 'cancel'}
                if record.get('lifecycle') == 'holding' and record.get('idleTicket') == digest:
                    record.update(lifecycle='stopping', status='pending')
                    self.c.save(record)
                if record.get('lifecycle') == 'stopping' and (not self.jobs.get(record['userId']) or self.jobs[record['userId']].done()):
                    self.jobs[record['userId']] = self.executor.submit(self.stop, record['userId'])
                return {'decision': 'commit'}
            if (state != 'held' or grant['state'] != 'holding' or grant['expiresAt'] <= time.time()
                    or record.get('lifecycle') != 'holding' or record.get('idleTicket') != digest
                    or record.get('idleTicketCancelled')):
                return self.cancel(record, digest, grant)
            if grant.get('launchReady') is not True:
                # Azure must acknowledge the launch command before deallocation;
                # otherwise its extension may replay the launch on the next boot.
                raise self.fault('idle_guard_launch_pending')
            # The held guest has fenced new commands. Recheck owner activity
            # and any website wake that raced the original idle observation.
            if not grant['maintenance'] and time.time() - self.activity(record) < IDLE_SECONDS:
                return self.cancel(record, digest, grant)
            self.c.azure.owned_vm(record)
            record.update(lifecycle='stopping', status='pending')
            grant['state'] = 'committed'
            self.save_ticket(digest, grant)
            self.c.save(record)
            self.jobs[record['userId']] = self.executor.submit(self.stop, record['userId'])
            return {'decision': 'commit'}

    def stop(self, uid):
        try:
            record = self.c.read(uid)
            self.c.azure.deallocate(record)
            # Stop includes the approved size change while disks remain attached.
            self.c.azure.resize_sleeping(record)
            with self.c.lock:
                record = self.c.read(uid)
                record.update(lifecycle='sleeping', status='pending', computeReserved=False)
                record.setdefault('sleepingSince', time.time())
                self.c.save(record)
            print('Workspace compute released; disks retained.', flush=True)
        except Exception:
            print('Workspace stop/resize pending reconciliation.', flush=True)
