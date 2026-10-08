#!/usr/bin/python3
"""Private control-server operation for the owner's explicitly approved test account."""
import io
import hashlib
import json
import os
from pathlib import Path
import tarfile
import time
import requests

os.umask(0o077)
root = Path('/root/editorlm-ready-workspace')
root.mkdir(exist_ok=True)
session = requests.Session()
session.trust_env = False
session.headers['Coder-Session-Token'] = json.loads(Path('/root/editorlm-coder-operator.json').read_text())['token']
base = 'http://127.0.0.1:3000/api/v2'

def api(method, route, **kwargs):
    result = session.request(method, base + route, timeout=60, **kwargs)
    if result.status_code >= 400:
        # Only the route/status are diagnostic; provider responses may include credentials.
        raise RuntimeError(f'Coder {method} {route.split("?")[0]} returned {result.status_code}')
    return result.json()

def wait_version(identity):
    for _ in range(150):
        value = api('GET', '/templateversions/' + identity)
        if value['job']['status'] == 'succeeded':
            return
        if value['job']['status'] in ('failed', 'canceled'):
            raise RuntimeError('Private template import failed: ' + value['job'].get('error', '')[:500])
        time.sleep(2)
    raise RuntimeError('Private template import still pending')

organizations = api('GET', '/users/me/organizations')
assert len(organizations) == 1
org = organizations[0]['id']
users = api('GET', '/users', params={'q': 'markman.gilad@gmail.com'})['users']
users = [user for user in users if user['email'].lower() == 'markman.gilad@gmail.com']
assert len(users) == 1 and users[0]['login_type'] == 'oidc'
owner = users[0]
assert not any(role['name'] in ('owner', 'user-admin', 'template-admin') for role in owner['roles'])
templates = api('GET', '/organizations/' + org + '/templates')
existing = [item for item in templates if item['name'] == 'editorlm-ready']
source_hash = hashlib.sha256((root/'main.tf').read_bytes()).hexdigest()
receipt = root/'template-source.txt'
changed = not receipt.exists() or receipt.read_text() != source_hash
if not existing or changed:
    archive = io.BytesIO()
    with tarfile.open(fileobj=archive, mode='w') as out:
        content = (root/'main.tf').read_bytes()
        entry = tarfile.TarInfo('main.tf')
        entry.size, entry.mode = len(content), 0o644
        out.addfile(entry, io.BytesIO(content))
    uploaded = api('POST', '/files', data=archive.getvalue(), headers={'Content-Type': 'application/x-tar'})
    version = api('POST', '/organizations/' + org + '/templateversions', json={
        'storage_method': 'file', 'file_id': uploaded['hash'], 'provisioner': 'terraform',
        'name': 'cloud-' + source_hash[:12], 'message': 'Preinstalled workspace with operator-managed Azure power',
        **({'template_id': existing[0]['id']} if existing else {}),
    })
    wait_version(version['id'])
    if not existing:
        template = api('POST', '/organizations/' + org + '/templates', json={
            'name': 'editorlm-ready', 'display_name': 'EditorLM', 'template_version_id': version['id'],
            'description': 'Preinstalled private workspace. Azure machine power is currently managed by the administrator.',
            'disable_everyone_group_access': True, 'default_ttl_ms': 0,
        })
    else:
        template = existing[0]
        response = session.patch(base + '/templates/' + template['id'] + '/versions', json={'id': version['id']}, timeout=30)
        response.raise_for_status()
        template['active_version_id'] = version['id']
    receipt.write_text(source_hash)
else:
    template = existing[0]
workspaces = api('GET', '/workspaces', params={'q': 'owner:' + owner['username']})['workspaces']
existing = [item for item in workspaces if item['name'] == 'my-workspace' and item['owner_id'] == owner['id']]
if not existing:
    workspace = api('POST', '/users/' + owner['id'] + '/workspaces', json={
        'name': 'my-workspace', 'template_id': template['id'], 'organization_id': org,
    })
else:
    workspace = existing[0]
    if workspace['latest_build']['template_version_id'] != template['active_version_id']:
        api('POST', '/workspaces/' + workspace['id'] + '/builds', json={
            'transition': 'start', 'template_version_id': template['active_version_id'],
        })
for _ in range(90):
    workspace = api('GET', '/workspaces/' + workspace['id'])
    job = workspace['latest_build']['job']
    if job['status'] == 'succeeded':
        break
    if job['status'] in ('failed', 'canceled'):
        raise RuntimeError('Private workspace build failed: ' + job.get('error', '')[:500])
    time.sleep(2)
else:
    raise RuntimeError('Private workspace build pending')
resources = api('GET', '/workspacebuilds/' + workspace['latest_build']['id'] + '/resources')
agents = [agent for resource in resources for agent in resource.get('agents') or []]
assert len(agents) == 1
state = api('GET', '/workspacebuilds/' + workspace['latest_build']['id'] + '/state')
agent_states = [instance['attributes'] for resource in state['resources']
                if resource['type'] == 'coder_agent' and resource['name'] == 'main'
                for instance in resource['instances']]
assert len(agent_states) == 1 and agent_states[0]['token']
private = {'workspace_id': workspace['id'], 'owner_id': owner['id'], 'agent_id': agents[0]['id'],
           'agent_token': agent_states[0]['token'], 'username': owner['username']}
(root/'connection.json').write_text(json.dumps(private))
print(json.dumps({key: private[key] for key in ('workspace_id', 'owner_id', 'agent_id', 'username')}))
print('Private template and user-owned workspace prepared; agent credential stays root-only.')
