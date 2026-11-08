"""Keep the dedicated cloud controller's Coder credentials usable while user VMs sleep."""
import argparse
import datetime
import http.client
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile
import time
import uuid


OPERATOR = Path('/var/lib/editorlm-coder-credit/operator.json')
CREDENTIALS = Path('/etc/editorlm-billing/credentials.json')
CONFIG = Path('/etc/editorlm-billing/controller.json')
SCOPE = {'coder:workspaces.create', 'coder:workspaces.delete', 'coder:workspaces.operate',
         'organization:read', 'user:*'}
DAY = 86400


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def private_file(path):
    for part in (path, *path.parents):
        mode = part.lstat()
        require(mode.st_uid == 0 and not stat.S_ISLNK(mode.st_mode) and not mode.st_mode & 0o022,
                'unsafe credential path')
    info = path.stat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and not info.st_mode & 0o077
            and info.st_size <= 8192, 'unsafe credential file')
    return json.loads(path.read_bytes())


def api(method, route, token, body=None):
    conn = http.client.HTTPConnection('127.0.0.1', 3001, timeout=12)
    try:
        conn.request(method, '/api/v2' + route, body=json.dumps(body) if body else None,
                     headers={'Coder-Session-Token': token, 'Content-Type': 'application/json'})
        response = conn.getresponse()
        data = response.read(65537)
        require(response.status in (200, 201) and len(data) < 65537,
                f'Coder rejected {method} ({response.status})')
        return json.loads(data)
    finally:
        conn.close()


def metadata(token):
    key = token.split('-', 1)[0]
    require(re.fullmatch('[A-Za-z0-9]{10}', key), 'invalid service key id')
    # Coder's protected database is used only to verify key metadata.
    sql = ("select json_build_object('owner', user_id, 'type', login_type, 'scopes', scopes, "
           "'allow', allow_list, 'expiry', expires_at, 'lifetime', lifetime_seconds) "
           f"from api_keys where id='{key}'")
    data = subprocess.check_output(['runuser', '-u', 'editorlm_coder_credit', '--', 'psql', '-XAt',
                                    '-v', 'ON_ERROR_STOP=1', '-d', 'editorlm_coder_credit', '-c', sql],
                                   timeout=10, text=True)
    require(data.strip(), 'service key metadata missing')
    result = json.loads(data)
    result['expiry'] = datetime.datetime.fromisoformat(result['expiry']).timestamp()
    return result


def save(previous, token):
    require(private_file(CREDENTIALS) == previous, 'credentials changed concurrently')
    info = CREDENTIALS.stat()
    with tempfile.NamedTemporaryFile(dir=CREDENTIALS.parent, mode='w', delete=False) as tmp:
        path = Path(tmp.name)
        try:
            os.fchown(tmp.fileno(), info.st_uid, info.st_gid)
            json.dump(dict(previous, coderToken=token), tmp)
            tmp.flush()
            os.fsync(tmp.fileno())
            os.replace(path, CREDENTIALS)
        finally:
            path.unlink(missing_ok=True)
    fd = os.open(CREDENTIALS.parent, os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def renew(force=False):
    cfg = json.loads(CONFIG.read_bytes())
    require(cfg['deploymentTarget'] == 'dedicated-test'
            and cfg['accountDeployment']['name'] == 'credits-new-azure', 'unexpected deployment')
    owner = cfg['coderStartupHelper']['operatorId']
    org = cfg['coderStartupHelper']['organizationId']
    operator = private_file(OPERATOR)
    require(operator['userId'] == owner and operator['organizationId'] == org, 'unexpected operator')
    credentials = private_file(CREDENTIALS)
    require(set(credentials) == {'billingToken', 'coderToken'}, 'unexpected credential fields')
    # A verified request refreshes the sliding Coder login session even when all workspaces sleep.
    identity = api('GET', '/users/me', operator['token'])
    require(identity['id'] == owner and identity['status'] == 'active', 'operator authentication failed')
    parent = metadata(operator['token'])
    require(parent['owner'] == owner and parent['type'] == 'password' and parent['lifetime'] == DAY
            and set(parent['scopes']) == {'coder:all'} and set(parent['allow']) == {'*:*'}
            and parent['expiry'] > time.time() + DAY / 2, 'operator session has not refreshed')
    allowed = {f'organization:{org}', 'organization_member:*', 'template:*', 'user:*', 'workspace:*'}

    def checked(token):
        meta = metadata(token)
        require(meta['owner'] == owner and meta['type'] == 'token' and set(meta['scopes']) == SCOPE
                and set(meta['allow']) == allowed, 'unexpected controller permissions')
        return meta

    previous = checked(credentials['coderToken'])
    if not force and previous['expiry'] > time.time() + DAY / 3:
        require(api('GET', '/users/me', credentials['coderToken'])['id'] == owner, 'controller authentication failed')
        return 'current'
    seconds = min(DAY, int(parent['expiry'] - time.time()) - 10)
    key = api('POST', f'/users/{owner}/keys/tokens', operator['token'], {
        'token_name': 'editorlm-service-' + uuid.uuid4().hex[:16], 'lifetime': seconds * 10**9,
        'scopes': sorted(SCOPE), 'allow_list': sorted(allowed)})['key']
    successor = checked(key)
    require(time.time() + DAY / 2 < successor['expiry'] <= parent['expiry'] + 2 and
            api('GET', '/users/me', key)['id'] == owner, 'successor verification failed')
    save(credentials, key)
    return 'rotated'


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    cli.add_argument('--rotate-now', action='store_true')
    print(renew(cli.parse_args().rotate_now))
