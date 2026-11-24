"""Bounded native-editor evidence over the existing authenticated local bridge.

This is only editor evidence, never authority to freeze or deallocate a VM.
The caller must enumerate every extension host and separately prove native
agent/process/browser activity. Missing, stale or ambiguous evidence fails.
"""
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import re
import secrets
import socket
import stat
import struct
import time


class EditorEvidenceError(ValueError):
    pass


def require(value):
    if not value:
        raise EditorEvidenceError('editor_idle_evidence_unknown')


def parse(raw):
    def pairs(items):
        result = {}
        for key, value in items:
            require(key not in result)
            result[key] = value
        return result
    require(isinstance(raw, (bytes, str)) and len(raw) <= 8192)
    try:
        return json.loads(raw, object_pairs_hook=pairs,
                          parse_constant=lambda value: require(False))
    except (ValueError, UnicodeError):
        raise EditorEvidenceError('editor_idle_evidence_unknown') from None


def policy(value):
    require(isinstance(value, dict) and set(value) == {'revision', 'warningMs', 'disconnectMs'}
            and all(type(n) is int and 0 < n <= 9007199254740991 for n in value.values())
            and value['warningMs'] < value['disconnectMs'])
    return dict(value)


def reason_fields(request):
    require('reason' not in request or request['reason'] in ('funding','owner'))
    if request.get('reason') == 'owner':
        require(isinstance(request.get('ownerRequest'), str) and re.fullmatch(r'[a-f0-9]{64}', request['ownerRequest']))
        return {'reason', 'ownerRequest'}
    require('ownerRequest' not in request)
    return {'reason'} if 'reason' in request else set()


def evidence(value, deployment, request):
    fields = {'schemaVersion', 'scope', 'deploymentId', 'challenge', 'policy', 'sequence', 'idleForMs',
              'background', 'dirty', 'warningShown', 'prepared', 'holdId', 'holdRemainingMs'}
    require(isinstance(value, dict) and set(value) == fields | reason_fields(request)
            and value.get('reason')==request.get('reason') and value.get('ownerRequest')==request.get('ownerRequest')
            and type(value['schemaVersion']) is int
            and value['schemaVersion'] == 1 and value['scope'] == 'editor' and value['deploymentId'] == deployment
            and value['challenge'] == request['challenge'] and policy(value['policy']) == request['policy']
            and all(type(value[k]) is bool for k in ('dirty', 'warningShown', 'prepared'))
            and all(type(value[k]) is int and 0 <= value[k] <= 9007199254740991
                    for k in ('sequence', 'idleForMs', 'holdRemainingMs'))
            and value['background'] in {'idle', 'busy', 'unknown'})
    hold = value['holdId']
    require(hold is None or isinstance(hold, str) and re.fullmatch(r'[a-f0-9]{64}', hold))
    require(value['holdRemainingMs'] <= 15000 and (hold is not None or value['holdRemainingMs'] == 0))
    if value['prepared']:
        require(hold == request.get('holdId', hold) and hold is not None
                and value['holdRemainingMs'] > 0 and not value['dirty'] and value['background'] == 'idle'
                and (request.get('reason') in ('funding','owner') or value['warningShown']
                     and value['idleForMs'] >= request['policy']['disconnectMs']))
    return dict(value)


def protected_read(path, uid):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == uid and info.st_nlink == 1
                and info.st_mode & 0o077 == 0 and info.st_size <= 8192)
        with os.fdopen(fd, 'rb', closefd=False) as stream:
            return parse(stream.read(8193))
    finally:
        os.close(fd)


def agent_evidence(value, deployment, request):
    require(isinstance(value,dict) and set(value)=={'schemaVersion','scope','deploymentId','challenge','policy',
        'sequence','state','processes','holdId','holdRemainingMs','fenceProviders'} | reason_fields(request)
        and value.get('reason')==request.get('reason') and value.get('ownerRequest')==request.get('ownerRequest')
        and type(value['schemaVersion']) is int and value['schemaVersion']==2
        and value['scope']=='editor-agents' and value['deploymentId']==deployment
        and value['challenge']==request['challenge'] and policy(value['policy'])==request['policy']
        and type(value['sequence']) is int and 0<=value['sequence']<=9007199254740991
        and value['state']=='idle' and isinstance(value['processes'],list) and len(value['processes'])<=64
        and isinstance(value['fenceProviders'],list) and len(value['fenceProviders'])<=2
        and all(type(provider) is str and provider in ('claude','codex') for provider in value['fenceProviders'])
        and len(set(value['fenceProviders']))==len(value['fenceProviders'])
        and type(value['holdRemainingMs']) is int and 0<=value['holdRemainingMs']<=15000)
    hold=request.get('holdId')
    require(value['holdId']==hold and (value['holdRemainingMs']>0 if hold else value['holdRemainingMs']==0))
    require(hold is not None or not value['fenceProviders'])
    seen=set()
    for process in value['processes']:
        require(isinstance(process,dict) and set(process)=={'provider','version','pid','start'}
            and type(process['provider']) is str and type(process['version']) is str
            and (process['provider'],process['version']) in {('claude','2.1.294'),('claude','2.1.331'),('codex','26.1002.51308'),('codex','26.1117.41037')}
            and (not hold or process['provider'] in value['fenceProviders'])
            and type(process['pid']) is int and 1<process['pid']<=2147483647
            and isinstance(process['start'],str) and re.fullmatch(r'[0-9]{1,32}',process['start'])
            and process['pid'] not in seen)
        seen.add(process['pid'])
    return dict(value)


def disconnect_evidence(value, deployment, request):
    """Navigation acknowledgement only, never power-off or billing evidence."""
    require(isinstance(value, dict) and set(value) == {
        'schemaVersion', 'scope', 'deploymentId', 'challenge', 'policy', 'holdId', 'requested'} | reason_fields(request)
        and value.get('reason')==request.get('reason') and value.get('ownerRequest')==request.get('ownerRequest')
        and type(value['schemaVersion']) is int and value['schemaVersion'] == 1
        and value['scope'] == 'editor-disconnect' and value['deploymentId'] == deployment
        and value['challenge'] == request['challenge'] and policy(value['policy']) == request['policy']
        and isinstance(value['holdId'], str) and re.fullmatch(r'[a-f0-9]{64}', value['holdId'])
        and value['holdId'] == request['holdId'] and type(value['requested']) is bool)
    return dict(value)


def protected_path(root, relative, uid):
    path = root
    for part in relative.parts:
        require(part not in {'', '.', '..'})
        path = path / part
        info = path.lstat()
        require(not stat.S_ISLNK(info.st_mode) and info.st_uid in {0, uid} and info.st_mode & 0o022 == 0)
    return path


def process_identity(proc, pid):
    raw = (proc / str(pid) / 'stat').read_text()
    require(raw.startswith(str(pid) + ' (') and ') ' in raw)
    fields = raw.rsplit(') ', 1)[1].split()
    require(len(fields) >= 20 and fields[19].isdigit())
    return fields[19]


class EditorClient:
    def __init__(self, deployment, uid, *, proc=Path('/proc'), clock=time.monotonic, reason=None, owner_request=None):
        require(isinstance(deployment, str) and deployment.startswith('credits-new-azure:')
                and len(deployment) <= 512 and type(uid) is int and uid >= 1000)
        self.deployment, self.uid, self.proc, self.clock = deployment, uid, proc, clock
        reason_fields({'reason':reason, 'ownerRequest':owner_request} if reason=='owner'
                      else {'reason':reason} if reason is not None else {})
        require(owner_request is None or reason == 'owner')
        self.reason, self.owner_request = reason, owner_request

    def sample(self, selected_policy, action='status', *, hold_id=None):
        """Root-local collection using the guard's actual process inventory."""
        from idle_guard import editor_hosts
        return sample_editors(self, lambda: editor_hosts(proc=self.proc, uid=self.uid),
                              selected_policy, action=action, hold_id=hold_id)

    def request(self, pid, action, selected_policy, *, hold_id=None):
        require(type(pid) is int and pid > 0 and action in {'status', 'warn', 'prepare', 'cancel', 'disconnect'})
        params = {'challenge': secrets.token_hex(32), 'policy': policy(selected_policy)}
        if self.reason: params['reason']=self.reason
        if self.reason == 'owner': params['ownerRequest'] = self.owner_request
        if action in {'prepare', 'cancel', 'disconnect'}:
            require(isinstance(hold_id, str) and re.fullmatch(r'[a-f0-9]{64}', hold_id))
            params['holdId'] = hold_id
        value = self.exchange(pid, 'cloud_idle_' + action, params)
        if action == 'disconnect':
            return disconnect_evidence(value, self.deployment, params)
        return evidence(value, self.deployment, params)

    def agents(self, pid, selected_policy, *, hold_id=None):
        require(type(pid) is int and pid>0)
        params={'challenge':secrets.token_hex(32),'policy':policy(selected_policy)}
        if self.reason: params['reason']=self.reason
        if self.reason == 'owner': params['ownerRequest'] = self.owner_request
        if hold_id is not None:
            require(isinstance(hold_id,str) and re.fullmatch(r'[a-f0-9]{64}',hold_id))
            params['holdId']=hold_id
        started=self.clock()
        result=agent_evidence(self.exchange(pid,'cloud_idle_agents',params),self.deployment,params)
        elapsed=self.clock()-started
        require(math.isfinite(elapsed) and elapsed>=0)
        if hold_id is not None:
            elapsed_ms=math.ceil(elapsed*1000)
            require(result['holdRemainingMs']>elapsed_ms)
            result['holdRemainingMs']-=elapsed_ms
        return result

    def usage_warning(self,pid,selected_policy,event):
        from workspace_idle_usage import usage_event
        require(type(pid) is int and pid>0)
        params={'challenge':secrets.token_hex(32),'policy':policy(selected_policy),'usage':usage_event(event)}
        value=self.exchange(pid,'cloud_idle_usage_warning',params)
        require(isinstance(value,dict) and set(value)=={'schemaVersion','scope','deploymentId','challenge','policy','usage','accepted'}
                and type(value['schemaVersion']) is int and value['schemaVersion']==1
                and value['scope']=='editor-usage-warning' and value['deploymentId']==self.deployment
                and value['challenge']==params['challenge'] and policy(value['policy'])==params['policy']
                and usage_event(value['usage'])==params['usage'] and type(value['accepted']) is bool)
        return value['accepted']

    def exchange(self, pid, method, params):
        # The fixed private namespace is used intentionally: never follow an
        # arbitrary socket path from a user-controlled bridge descriptor.
        incarnation = process_identity(self.proc, pid)
        root = self.proc / str(pid) / 'root'
        registry = protected_path(root, Path('srv/editorlm/user/.local/share/EditorLM/mcp-bridges'), self.uid)
        candidates = [p for p in registry.iterdir() if re.fullmatch(r'bridge-' + str(pid) + r'-[a-f0-9]{16}\.json', p.name)]
        require(len(candidates) == 1)
        descriptor = protected_read(candidates[0], self.uid)
        expected = {'schemaVersion', 'pid', 'bridgeId', 'workspaceRoot', 'pipeName', 'secret', 'createdAt', 'expiresAt', 'cloudIdle'}
        require(isinstance(descriptor, dict) and set(descriptor) == expected
                and type(descriptor['schemaVersion']) is int and descriptor['schemaVersion'] == 2
                and type(descriptor['pid']) is int and descriptor['pid'] == pid
                and descriptor['bridgeId'] == candidates[0].stem.removeprefix('bridge-')
                and descriptor['cloudIdle'] == {'schemaVersion': 1, 'deploymentId': self.deployment}
                and type(descriptor['cloudIdle']['schemaVersion']) is int
                and isinstance(descriptor['secret'], str) and re.fullmatch(r'[a-f0-9]{64}', descriptor['secret'])
                and isinstance(descriptor['pipeName'], str)
                and re.fullmatch(r'/tmp/editorlm-bridge-[a-zA-Z0-9_-]{6}/bridge.sock', descriptor['pipeName']))
        created = datetime.fromisoformat(descriptor['createdAt'].replace('Z', '+00:00'))
        expires = datetime.fromisoformat(descriptor['expiresAt'].replace('Z', '+00:00'))
        require(created.tzinfo is not None and expires.tzinfo is not None
                and created <= datetime.now(timezone.utc) < expires)
        # /tmp itself is intentionally writable. Only the private endpoint
        # directory and socket are trusted, followed by SO_PEERCRED verification.
        socket_path = root / descriptor['pipeName'].lstrip('/')
        parent = socket_path.parent.lstat(); info = socket_path.lstat()
        require(stat.S_ISDIR(parent.st_mode) and parent.st_uid == self.uid and parent.st_mode & 0o077 == 0
                and stat.S_ISSOCK(info.st_mode) and info.st_uid == self.uid)
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as channel:
            deadline = self.clock() + 3
            channel.settimeout(3)
            channel.connect(str(socket_path))
            peer, uid, _ = struct.unpack('3i', channel.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
            require(peer == pid and uid == self.uid)
            channel.sendall(json.dumps({'method': method, 'secret': descriptor['secret'], 'params': params}).encode() + b'\n')
            raw = b''
            while b'\n' not in raw:
                remaining = deadline - self.clock(); require(remaining > 0)
                channel.settimeout(remaining)
                chunk = channel.recv(8193 - len(raw)); require(chunk)
                raw += chunk; require(len(raw) <= 8192)
        require(raw.endswith(b'\n') and raw.count(b'\n') == 1 and process_identity(self.proc, pid) == incarnation)
        response = parse(raw)
        require(isinstance(response, dict) and set(response) == {'ok', 'result'} and response['ok'] is True)
        return response['result']


def sample_editors(client, enumerate_hosts, selected_policy, *, action='status', hold_id=None):
    """Snapshot every enumerated editor. Enumeration must come from the root
    process guard, not descriptors, which may omit an unsupported/new window."""
    # Disconnect uses request() separately: its acknowledged host may vanish.
    # Do not return navigation acknowledgements as all-window idle evidence.
    require(action in {'status', 'warn', 'prepare', 'cancel'})
    selected_policy = policy(selected_policy)
    started = client.clock()
    before = enumerate_hosts()
    require(isinstance(before, dict) and 0 < len(before) <= 32
            and all(type(pid) is int and pid > 0 and isinstance(start, str) and start.isdigit() for pid, start in before.items()))
    before = dict(before)
    values = {}
    try:
        for pid in before:
            values[pid] = client.request(pid, action, selected_policy, hold_id=hold_id)
        require(enumerate_hosts() == before)
        if action == 'prepare':
            require(all(value['prepared'] and value['holdId'] == hold_id for value in values.values()))
            elapsed = client.clock() - started
            require(math.isfinite(elapsed) and elapsed >= 0)
            elapsed_ms = math.ceil(elapsed * 1000)
            # Conservative common lifetime at return: account for the entire
            # collection, not just the last window's fresh response. The final
            # process/freeze guard must still act within this remaining time.
            require(all(value['holdRemainingMs'] > elapsed_ms for value in values.values()))
            for value in values.values(): value['holdRemainingMs'] -= elapsed_ms
        return values
    except Exception:
        if action == 'prepare':
            # A timeout may still have prepared that window. Release all hosts,
            # including the ambiguous one; missing replies remain unknown.
            for pid in before:
                try: client.request(pid, 'cancel', selected_policy, hold_id=hold_id)
                except Exception: pass
        raise EditorEvidenceError('editor_idle_evidence_unknown') from None
