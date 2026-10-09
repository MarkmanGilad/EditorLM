"""One private environment per approved, verified EditorLM account.

The account website calls this bounded endpoint with the user's access token.
User identity and active-account status are rechecked with Supabase; caller
JSON cannot select an owner, image, machine size, command, path or resource.
Operator/agent credentials remain on the private control host.
"""
import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import threading
import time
from urllib.parse import urlsplit
from uuid import UUID

from workspace_http import Fault, Http
from workspace import WORKSPACE_SIZE, template
from workspace_target import target
from workspace_bootstrap import initial_script, encrypted_credentials, finish_script

SCOPE = '/subscriptions/0066c9e7-8dbb-4ceb-b33a-4db95c4e89ce/resourceGroups/rg-editorlm-cloud-pilot'
AUTH = 'https://kggaqypblwbpttlovtns.supabase.co/auth/v1/user'
BILLING = 'https://kggaqypblwbpttlovtns.supabase.co/rest/v1/rpc/get_current_editorlm_billing_v2'
CODER = 'http://127.0.0.1:3000/api/v2'



def checked_uuid(value):
    try:
        valid = isinstance(value, str) and str(UUID(value)) == value
    except ValueError:
        valid = False
    if not valid:
        raise Fault('identity_invalid', 403)
    return value


def checked_configuration(value):
    if (not isinstance(value, dict) or not isinstance(value.get('allowedEmails'), list)
            or not 0 <= len(value['allowedEmails']) <= 50
            or not all(isinstance(email, str) and re.fullmatch(r'[A-Za-z0-9._+%-]+@[A-Za-z0-9.-]+', email) for email in value['allowedEmails'])):
        raise ValueError('workspace_configuration_invalid')
    if not re.fullmatch(r'sb_publishable_[A-Za-z0-9_-]+', value.get('publishableKey', '')):
        raise ValueError('workspace_configuration_invalid')
    selected = target(value)
    image = selected.scope + '/providers/Microsoft.Compute/galleries/' + selected.gallery + '/images/editorlmWorkspace/versions/'
    if not isinstance(value.get('imageVersionId'), str) or not value['imageVersionId'].startswith(image) or not re.fullmatch(r'\d+\.\d+\.\d+', value['imageVersionId'][len(image):]):
        raise ValueError('workspace_image_invalid')
    if 'idleEnabled' in value and type(value['idleEnabled']) is not bool:
        raise ValueError('workspace_configuration_invalid')
    if not value.get('sshPublicKey', '').startswith('ssh-') or not re.fullmatch(r'[a-f0-9]{64}', value.get('overlayHash', '')):
        raise ValueError('workspace_configuration_invalid')
    if len(set(email.casefold() for email in value['allowedEmails'])) != len(value['allowedEmails']):
        raise ValueError('workspace_configuration_invalid')
    if 'transferStorageAccount' in value and (not isinstance(value['transferStorageAccount'], str)
            or not re.fullmatch(r'[a-z0-9]{3,24}', value['transferStorageAccount'])):
        raise ValueError('transfer_storage_invalid')
    if value.get('deploymentTarget') == 'dedicated-test' and not value['allowedEmails']:
        raise ValueError('test_allowlist_required')
    if (value.get('deploymentTarget') == 'dedicated-test' and value.get('transferStorageAccount')
            and value['transferStorageAccount'] != 'steditorlmtransferc05ec9'):
        raise ValueError('test_transfer_storage_invalid')
    if 'updateTestUsers' in value:
        if (value.get('deploymentTarget') != 'dedicated-test'
                or not isinstance(value['updateTestUsers'], list)
                or not 1 <= len(value['updateTestUsers']) <= 50):
            raise ValueError('workspace_update_configuration_invalid')
        for uid in value['updateTestUsers']:
            try:
                checked_uuid(uid)
            except Fault:
                raise ValueError('workspace_update_configuration_invalid') from None
    if 'releaseBroker' in value:
        broker = value['releaseBroker']
        if (value.get('deploymentTarget') != 'dedicated-test' or not isinstance(broker, dict)
                or set(broker) != {'trustAnchor', 'base', 'node'}
                or not isinstance(broker['trustAnchor'], str) or len(broker['trustAnchor']) > 4096
                or not broker['trustAnchor'].startswith('-----BEGIN PUBLIC KEY-----')
                or broker['node'] != '/usr/bin/node' or not isinstance(broker['base'], dict)):
            raise ValueError('workspace_release_configuration_invalid')
    if 'archiveAfterSeconds' in value:
        if (value.get('deploymentTarget') != 'dedicated-test' or type(value['archiveAfterSeconds']) is not int
                or not 3600 <= value['archiveAfterSeconds'] <= 60 * 86400
                or not isinstance(value.get('archiveTestUsers'), list) or not value['archiveTestUsers']):
            raise ValueError('workspace_archive_configuration_invalid')
        for uid in value['archiveTestUsers']:
            checked_uuid(uid)
    for key, limit in [('machineLimit', 50), ('savedLimit', 10000), ('provisionWorkers', 8)]:
        if key in value and (type(value[key]) is not int or not 1 <= value[key] <= limit):
            raise ValueError('workspace_capacity_invalid')
    checked_uuid(value.get('templateId'))
    return value



class Verify:
    def __init__(self, configuration, http=None):
        self.key = configuration['publishableKey']
        self.allowed = {e.casefold() for e in configuration['allowedEmails']} if configuration.get('deploymentTarget') == 'dedicated-test' else None
        # Isolate concurrent checks and discard connections that may have
        # become stale while the workspace was idle. Only this identity check
        # owns the short-lived session; background Azure clients are unchanged.
        self.http = http

    def identity(self, token):
        if not isinstance(token, str) or not re.fullmatch(r'[A-Za-z0-9_.-]{30,8192}', token):
            raise Fault('authentication_required', 401)
        http = self.http or Http(timeout=(3, 12))
        try:
            headers = {'apikey': self.key, 'Authorization': 'Bearer ' + token}
            status, _, user = http.call('GET', AUTH, headers=headers)
            if status in (408, 429) or status >= 500:
                raise Fault('provider_unavailable')
            if status != 200 or not isinstance(user, dict) or not user.get('email_confirmed_at'):
                raise Fault('authentication_required', 401)
            identity = checked_uuid(user.get('id'))
            email = user.get('email')
            if not isinstance(email, str) or not re.fullmatch(r'[^\s@]+@[^\s@]+', email):
                raise Fault('cloud_access_unavailable', 403)
            if self.allowed is not None and email.casefold() not in self.allowed:
                raise Fault('cloud_access_unavailable', 403)
            status, _, billing = http.call('POST', BILLING, headers=headers, body={})
            if status in (408, 429) or status >= 500:
                raise Fault('provider_unavailable')
            if status != 200 or not isinstance(billing, dict) or billing.get('overview', {}).get('status') != 'active':
                raise Fault('cloud_access_unavailable', 403)
            return identity, email.casefold()
        finally:
            if self.http is None:
                http.session.close()



class Azure:
    def __init__(self, configuration=None):
        self.target = target(configuration)
        self.scope = self.target.scope
        self.http = Http()

    def call(self, method, path, body=None):
        if not path.startswith(self.scope + '/'):
            raise Fault('azure_scope_invalid')
        status, _, result = self.http.call('GET', 'http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=https%3A%2F%2Fmanagement.azure.com%2F', headers={'Metadata': 'true'})
        if status != 200 or not isinstance(result, dict) or not isinstance(result.get('access_token'), str):
            raise Fault('azure_identity_unavailable')
        status, headers, value = self.http.call(method, 'https://management.azure.com' + path,
            headers={'Authorization': 'Bearer ' + result['access_token']}, body=body)
        return status, headers, value

    def vm(self, name):
        if not re.fullmatch(r'editorlm-ws-[a-f0-9]{8}', name):
            raise Fault('workspace_machine_invalid')
        return self.call('GET', self.scope + '/providers/Microsoft.Compute/virtualMachines/' + name + '?api-version=2024-03-01&$expand=instanceView')

    def deploy(self, record, configuration):
        status, _, vm = self.vm(record['vmName'])
        if status == 200:
            tags = vm.get('tags', {})
            if tags.get('workspaceId') != record['workspaceId'] or tags.get('ownerId') != record['userId'] or vm.get('identity'):
                raise Fault('workspace_owner_mismatch')
            return
        if status != 404:
            raise Fault('azure_workspace_unavailable')
        parameters = {'workspaceName': record['vmName'], 'imageVersionId': configuration['imageVersionId'],
                      'sshPublicKey': configuration['sshPublicKey'], 'ownerId': record['userId'], 'workspaceId': record['workspaceId']}
        path = self.scope + '/providers/Microsoft.Resources/deployments/editorlm-' + record['userId'].replace('-', '') + '?api-version=2022-09-01'
        if record.get('diskContract') == 1:
            from workspace_rebuild import Rebuild
            # Recheck exact disk identity and detachment immediately before ARM.
            from types import SimpleNamespace
            Rebuild(SimpleNamespace(azure=self)).disk(record, detached=True)
            rendered = template(existing_disk=record['diskId'], filesystem_uuid=record['filesystemUuid'])
        else:
            rendered = template()
        status, _, _ = self.call('PUT', path, {'properties': {'mode': 'Incremental', 'template': rendered,
                'parameters': {name: {'value': value} for name, value in parameters.items()}}})
        if status not in (200, 201, 202):
            raise Fault('azure_deployment_unavailable')
        for _ in range(80):
            status, _, value = self.call('GET', path)
            state = value.get('properties', {}).get('provisioningState') if isinstance(value, dict) else None
            if status == 200 and state == 'Succeeded':
                return
            if state in ('Failed', 'Canceled'):
                raise Fault('azure_deployment_failed')
            time.sleep(10)
        raise Fault('azure_deployment_pending')

    def owned_vm(self, record):
        status, _, vm = self.vm(record['vmName'])
        if (status != 200 or vm.get('tags', {}).get('workspaceId') != record['workspaceId']
                or vm.get('tags', {}).get('ownerId') != record.get('computeOwnerId', record['userId']) or vm.get('identity')):
            raise Fault('workspace_owner_mismatch')
        return vm

    def power(self, record):
        vm = self.owned_vm(record)
        states = [item.get('code') for item in vm.get('properties', {}).get('instanceView', {}).get('statuses', [])
                  if str(item.get('code', '')).startswith('PowerState/')]
        if len(states) != 1:
            raise Fault('workspace_power_unavailable')
        return states[0].split('/')[1]

    def deallocate(self, record):
        # This is a power operation, never a disk/VM deletion or Coder build stop.
        self.owned_vm(record)
        path = self.scope + '/providers/Microsoft.Compute/virtualMachines/' + record['vmName'] + '/deallocate?api-version=2024-03-01'
        if self.call('POST', path)[0] not in (200, 202):
            raise Fault('workspace_stop_failed')
        for _ in range(90):
            if self.power(record) == 'deallocated':
                return
            time.sleep(5)
        raise Fault('workspace_stop_pending')

    def resize_sleeping(self, record):
        if self.power(record) != 'deallocated':
            raise Fault('workspace_resize_requires_sleep')
        vm = self.owned_vm(record)
        if vm['properties']['hardwareProfile']['vmSize'] == WORKSPACE_SIZE:
            return
        path = self.scope + '/providers/Microsoft.Compute/virtualMachines/' + record['vmName'] + '?api-version=2024-03-01'
        if self.call('PATCH', path, {'properties': {'hardwareProfile': {'vmSize': WORKSPACE_SIZE}}})[0] not in (200, 202):
            raise Fault('workspace_resize_failed')
        for _ in range(60):
            vm = self.owned_vm(record)
            if vm['properties']['hardwareProfile']['vmSize'] == WORKSPACE_SIZE and vm['properties'].get('provisioningState') == 'Succeeded':
                return
            time.sleep(5)
        raise Fault('workspace_resize_pending')

    def start(self, record):
        vm = self.owned_vm(record)
        powers = [item.get('code', '') for item in vm.get('properties', {}).get('instanceView', {}).get('statuses', [])]
        if 'PowerState/running' in powers:
            return
        path = self.scope + '/providers/Microsoft.Compute/virtualMachines/' + record['vmName'] + '/start?api-version=2024-03-01'
        if self.call('POST', path)[0] not in (200, 202):
            raise Fault('workspace_start_failed')
        for _ in range(60):
            _, _, vm = self.vm(record['vmName'])
            if any(item.get('code') == 'PowerState/running' for item in vm.get('properties', {}).get('instanceView', {}).get('statuses', [])):
                return
            time.sleep(5)
        raise Fault('workspace_start_pending')

    def command(self, name, script):
        path = self.scope + '/providers/Microsoft.Compute/virtualMachines/' + name + '/runCommand?api-version=2024-03-01'
        status, headers, value = self.call('POST', path, {'commandId': 'RunShellScript', 'script': script.splitlines()})
        if status == 202:
            # Operation polling belongs to the same subscription and Compute API.
            location = headers.get('Location') or headers.get('location')
            parts = urlsplit(location or '')
            subscription = self.scope.split('/resourceGroups/')[0]
            if parts.scheme != 'https' or parts.netloc != 'management.azure.com' or not parts.path.casefold().startswith(subscription.casefold() + '/providers/microsoft.compute/locations/' + self.target.location + '/'):
                raise Fault('azure_operation_invalid')
            for _ in range(150):
                # Azure permits polling the original resource's operation URL.
                _, _, token = self.http.call('GET', 'http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=https%3A%2F%2Fmanagement.azure.com%2F', headers={'Metadata': 'true'})
                status, _, value = self.http.call('GET', location, headers={'Authorization': 'Bearer ' + token['access_token']})
                operation_state = value.get('status') if isinstance(value, dict) else None
                if operation_state in ('Failed', 'Canceled'):
                    raise Fault('azure_command_failed')
                if status == 200 and operation_state not in ('InProgress', 'Running', 'Accepted'):
                    break
                if status not in (200, 202):
                    raise Fault('azure_command_failed')
                time.sleep(5)
        if status != 200 or not isinstance(value, dict):
            raise Fault('azure_command_failed')
        output = value.get('properties', {}).get('output', value.get('output', value))
        if not isinstance(output, dict) or not isinstance(output.get('value'), list):
            raise Fault('azure_command_output_unavailable')
        return '\n'.join(item.get('message', '') for item in output['value'])


class Coder:
    def __init__(self, configuration=None):
        self.http = Http()
        self.workspace_name = 'integration-workspace' if (configuration or {}).get('deploymentTarget') == 'dedicated-test' else 'my-workspace'
        self.token = json.loads(Path('/root/editorlm-coder-operator.json').read_text())['token']

    def call(self, method, route, body=None):
        if not route.startswith('/') or route.startswith('//') or '#' in route:
            raise Fault('coder_route_invalid')
        status, _, value = self.http.call(method, CODER + route,
            headers={'Coder-Session-Token': self.token}, body=body)
        if not 200 <= status < 300:
            raise Fault('coder_request_failed')
        return value

    def workspace(self, user_id, email, template_id):
        orgs = self.call('GET', '/users/me/organizations')
        if not isinstance(orgs, list) or len(orgs) != 1:
            raise Fault('coder_organization_invalid')
        org = checked_uuid(orgs[0]['id'])
        users = self.call('GET', '/users')['users']
        owners = [user for user in users if user['email'].casefold() == email]
        if not owners:
            # Existing pinned CLI creates an OIDC-only member, without an email invitation.
            environment = {**os.environ, 'CODER_URL': 'http://127.0.0.1:3000', 'CODER_SESSION_TOKEN': self.token}
            result = subprocess.run(['/usr/local/bin/coder', 'users', 'create', '--email', email,
                '--username', 'u-' + user_id.replace('-', '')[:16], '--login-type', 'oidc'],
                env=environment, capture_output=True, timeout=60)
            if result.returncode:
                raise Fault('coder_member_creation_failed')
            owners = [user for user in self.call('GET', '/users')['users'] if user['email'].casefold() == email]
        if len(owners) != 1 or owners[0]['login_type'] != 'oidc' or any(role['name'] in ('owner', 'user-admin', 'template-admin') for role in owners[0]['roles']):
            raise Fault('coder_owner_invalid')
        owner = owners[0]
        if owner.get('status') == 'dormant':
            # Supabase identity/active-account checks precede this operation.
            # Newly created OIDC members are dormant until first use; their
            # agents cannot authenticate until the account is activated.
            environment = {**os.environ, 'CODER_URL': 'http://127.0.0.1:3000', 'CODER_SESSION_TOKEN': self.token}
            result = subprocess.run(['/usr/local/bin/coder', 'users', 'activate', owner['username']],
                env=environment, input=b'yes\n', capture_output=True, timeout=60)
            if result.returncode:
                raise Fault('coder_member_activation_failed')
            owner = self.call('GET', '/users/' + checked_uuid(owner['id']))
        if owner.get('status') != 'active':
            raise Fault('coder_owner_inactive', 403)
        workspaces = [item for item in self.call('GET', '/workspaces')['workspaces'] if item['owner_id'] == owner['id']]
        name = getattr(self, 'workspace_name', 'my-workspace')
        if name == 'integration-workspace':
            workspaces = [item for item in workspaces if item['name'] == name]
        if len(workspaces) > 1 or workspaces and workspaces[0]['name'] != name:
            raise Fault('workspace_selection_invalid')
        if not workspaces:
            value = self.call('POST', '/users/' + checked_uuid(owner['id']) + '/workspaces',
                {'name': name, 'template_id': template_id, 'organization_id': org})
        else:
            value = workspaces[0]
            if value['latest_build']['status'] == 'stopped':
                self.call('POST', '/workspaces/' + checked_uuid(value['id']) + '/builds', {'transition': 'start'})
        for _ in range(100):
            value = self.call('GET', '/workspaces/' + checked_uuid(value['id']))
            state = value['latest_build']['job']['status']
            if state == 'succeeded':
                break
            if state in ('failed', 'canceled'):
                raise Fault('coder_workspace_build_failed')
            time.sleep(3)
        else:
            raise Fault('coder_workspace_build_pending')
        state = self.call('GET', '/workspacebuilds/' + checked_uuid(value['latest_build']['id']) + '/state')
        agents = [instance['attributes'] for resource in state['resources']
                  if resource['type'] == 'coder_agent' and resource['name'] == 'main'
                  for instance in resource.get('instances', [])]
        if len(agents) != 1:
            raise Fault('coder_agent_invalid')
        return owner, value, agents[0]['token']


class Control:
    def __init__(self, configuration, root, *, verifier=None, azure=None, coder=None, storage=None, clock=time.time):
        self.configuration = checked_configuration(configuration)
        self.root = Path(root)
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        if self.root.is_symlink():
            raise ValueError('workspace_storage_invalid')
        self.verify = verifier or Verify(configuration)
        self.azure, self.coder = azure or Azure(configuration), coder or Coder(configuration)
        self.workspace_name = 'integration-workspace' if configuration.get('deploymentTarget') == 'dedicated-test' else 'my-workspace'
        self.lock = threading.RLock()
        self.jobs = {}
        self.download_root = self.root / 'downloads'
        self.download_root.mkdir(mode=0o700, exist_ok=True)
        self.executor = ThreadPoolExecutor(max_workers=configuration.get('provisionWorkers', 2))
        self.active_limit = 20
        from workspace_lifecycle import Lifecycle
        self.lifecycle_manager = Lifecycle(self, Fault)
        from workspace_transfers import Storage, Transfers
        if storage is None and self.configuration.get('transferStorageAccount'):
            storage = Storage(self.configuration['transferStorageAccount'], clock=clock)
        self.transfers = Transfers(self.root / 'transfers', self.verify, storage, clock=clock)
        from workspace_rebuild import Rebuild
        self.rebuild = Rebuild(self)
        from workspace_updates import Updates
        self.updates = Updates(self, clock=clock)
        self.release_broker = None
        if 'releaseBroker' in configuration:
            from workspace_release_broker import ReleaseBroker
            self.release_broker = ReleaseBroker(self, configuration['releaseBroker'])

    def read(self, user_id):
        path = self.root / (checked_uuid(user_id) + '.json')
        if path.is_symlink():
            raise Fault('workspace_storage_invalid')
        return json.loads(path.read_text()) if path.exists() else None

    def save(self, record):
        user_id = checked_uuid(record['userId'])
        target = self.root / (user_id + '.json')
        temporary = self.root / (user_id + '.new')
        if target.is_symlink() or temporary.is_symlink():
            raise Fault('workspace_storage_invalid')
        with temporary.open('w') as stream:
            json.dump(record, stream)
            stream.flush(); os.fsync(stream.fileno())
        temporary.chmod(0o600)
        os.replace(temporary, target)
        if os.name != 'nt':
            descriptor = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(descriptor)
            finally:
                os.close(descriptor)

    def prepare(self, token):
        user_id, email = self.verify.identity(token)
        with self.lock:
            record = self.read(user_id)
            if record is not None and (record.get('userId') != user_id or record.get('email') != email):
                raise Fault('workspace_owner_mismatch', 403)
            if record is None:
                if len(list(self.root.glob('*.json'))) >= self.configuration.get('savedLimit', 50):
                    raise Fault('workspace_capacity_reached', 409)
                record = {'userId': user_id, 'email': email, 'status': 'pending', 'key': secrets.token_urlsafe(32)}
                record['bridgeKeyHash'] = hashlib.sha256(record['key'].encode('ascii')).hexdigest()
                self.save(record)
            record['requestedAt'] = time.time()
            if record.get('operation'):
                self.save(record)
                # A download lease excludes provisioning/archive, but does not
                # replace an already healthy editor with a preparation screen.
                if (record.get('status') == 'ready' and record.get('bootstrapped') is True
                        and record.get('lifecycle') == 'active' and self.ready(record)):
                    return {'schemaVersion': 1, 'userId': user_id, 'status': 'ready',
                            'bridgeKeyHash': record['bridgeKeyHash'], 'url': record['url']}
                return {'schemaVersion': 1, 'userId': user_id, 'status': 'pending',
                        'bridgeKeyHash': record['bridgeKeyHash']}
            if record.get('lifecycle') == 'archiving':
                record['wakeRequested'] = True
                self.save(record)
                return {'schemaVersion': 1, 'userId': user_id, 'status': 'pending',
                        'bridgeKeyHash': record['bridgeKeyHash']}
            if record.get('lifecycle') == 'holding':
                record.update(lifecycle='active', idleTicketCancelled=True, status='pending')
            if record.get('lifecycle') == 'stopping':
                record['wakeRequested'] = True
                record['status'] = 'pending'
            elif record.get('status') == 'ready':
                # Never redirect to a stale URL while the machine is asleep or
                # its editor is still starting. All ownership checks remain live.
                if not self.ready(record):
                    record['status'] = 'pending'
            self.save(record)
            if record.get('lifecycle') != 'stopping' and (not self.jobs.get(user_id) or self.jobs[user_id].done()):
                if record.get('status') != 'ready' or time.time() - record.get('checkedAt', 0) > 60:
                    if self.reserve(record):
                        record.pop('capacityWaiting', None)
                        self.save(record)
                        self.jobs[user_id] = self.executor.submit(self.provision, user_id, email, token)
                    else:
                        record['capacityWaiting'] = True
                        self.save(record)
            # A ready environment is still owner-bound; health is checked each minute.
            result = {'schemaVersion': 1, 'userId': user_id, 'status': record['status'], 'bridgeKeyHash': record['bridgeKeyHash']}
            if record['status'] == 'ready':
                result['url'] = record['url']
            elif record.get('capacityWaiting'):
                result['reason'] = 'capacity'
            return result

    def records(self):
        result = []
        for path in self.root.glob('*.json'):
            value = self.read(path.stem)
            if not value or value.get('userId') != path.stem:
                raise Fault('workspace_storage_invalid')
            result.append(value)
        return result

    def reserve(self, record):
        if self.configuration.get('deploymentTarget') == 'dedicated-test':
            # Existing sleeping VMs still consume quota; pending creations also
            # reserve a slot. Use a bounded queue rather than unbounded jobs.
            records = self.records()
            if not record.get('vmName') and not record.get('machineReserved'):
                occupied = sum(bool(r.get('vmName') or r.get('machineReserved')) for r in records)
                if occupied >= self.configuration.get('machineLimit', 3):
                    return False
            if sum(not j.done() for j in self.jobs.values()) >= self.configuration.get('provisionWorkers', 2):
                return False
            record['machineReserved'] = True
        # Hold a slot before any background start/create; unknown old machine
        # state counts as reserved until positively confirmed deallocated.
        reserved = record.get('computeReserved', bool(record.get('vmName')))
        if not reserved:
            occupied = sum(bool(item.get('computeReserved', bool(item.get('vmName')))) for item in self.records())
            if occupied >= self.active_limit:
                return False
            record['computeReserved'] = True
            self.save(record)
        record['lifecycle'] = 'starting'
        self.save(record)
        return True

    def verified_workspace(self, record):
        current = self.coder.call('GET', '/workspaces/' + checked_uuid(record['workspaceId']))
        if current.get('id') != record['workspaceId'] or current.get('name') != self.workspace_name:
            raise Fault('workspace_owner_mismatch', 403)
        owner_id = checked_uuid(current['owner_id'])
        owner = self.coder.call('GET', '/users/' + owner_id)
        if (owner.get('id') != owner_id or owner.get('email', '').casefold() != record['email']
                or owner.get('status') != 'active' or owner.get('login_type') != 'oidc'
                or any(role.get('name') in {'owner', 'user-admin', 'template-admin'} for role in owner.get('roles', []))):
            raise Fault('workspace_owner_mismatch', 403)
        if not record.get('computeOwnerId'):
            # Operator-created and service-created machines use different verified
            # identity domains. Bind the actual tag only after verifying both.
            status, _, vm = self.azure.vm(record['vmName'])
            tag = vm.get('tags', {}).get('ownerId') if isinstance(vm, dict) else None
            if (status != 200 or vm.get('tags', {}).get('workspaceId') != record['workspaceId']
                    or tag not in {record['userId'], owner_id} or vm.get('identity')):
                raise Fault('workspace_owner_mismatch', 403)
            with self.lock:
                saved = self.read(record['userId'])
                if saved.get('workspaceId') != record['workspaceId'] or saved.get('email') != record['email']:
                    raise Fault('workspace_owner_mismatch', 403)
                if saved.get('computeOwnerId') not in {None, tag}:
                    raise Fault('workspace_owner_mismatch', 403)
                saved['computeOwnerId'] = tag
                self.save(saved)
                record['computeOwnerId'] = tag
        self.azure.owned_vm(record)
        return current

    def admit_editor(self, host):
        """Fast read-only maintenance admission; native Coder still authenticates."""
        if self.configuration.get('deploymentTarget') != 'dedicated-test':
            raise Fault('request_not_allowed', 403)
        if not isinstance(host, str) or not re.fullmatch(r'[a-z0-9-]+\.test-workspaces\.editorlm\.com', host):
            raise Fault('workspace_host_invalid', 403)
        with self.lock:
            records = [r for r in self.records() if urlsplit(r.get('url', '')).hostname == host]
            if len(records) > 1:
                raise Fault('workspace_binding_unavailable')
            if not records:
                return True  # Preserve native auth for the earlier unmanaged test app.
            record = records[0]
            return (record.get('status') == 'ready' and record.get('lifecycle') == 'active'
                    and record.get('bootstrapped') is True and not self.updates.blocks_editor(record))

    def ready(self, record):
        if self.updates.blocks_editor(record):
            return False
        if record.get('lifecycle') in {'holding', 'stopping', 'sleeping', 'archiving', 'archived', 'restoring'}:
            return False
        current = self.verified_workspace(record)
        if self.azure.power(record) != 'running':
            return False
        resources = self.coder.call('GET', '/workspacebuilds/' + checked_uuid(current['latest_build']['id']) + '/resources')
        agents = [agent for resource in resources for agent in (resource.get('agents') or [])]
        return any(agent.get('status') == 'connected' and any(app.get('slug') == 'editorlm' and app.get('health') == 'healthy'
                   for app in agent.get('apps', [])) for agent in agents)

    def issue_download(self, user_id):
        with self.lock:
            if not self.read(checked_uuid(user_id)):
                raise Fault('workspace_download_unavailable', 403)
            for path in self.download_root.glob('*.json'):
                if not path.is_symlink() and json.loads(path.read_text()).get('expiresAt', 0) <= time.time():
                    path.unlink()
            if len(list(self.download_root.glob('*.json'))) >= 40:
                raise Fault('workspace_download_busy')
            nonce = secrets.token_urlsafe(32)
            path = self.download_root / (hashlib.sha256(nonce.encode()).hexdigest() + '.json')
            with path.open('x') as stream:
                json.dump({'userId': user_id, 'expiresAt': time.time() + 600}, stream)
            path.chmod(0o600)
            return nonce

    def asset(self, nonce):
        if not re.fullmatch(r'[A-Za-z0-9_-]{43}', nonce):
            raise Fault('workspace_download_unavailable', 403)
        with self.lock:
            path = self.download_root / (hashlib.sha256(nonce.encode()).hexdigest() + '.json')
            if path.is_symlink() or not path.exists():
                raise Fault('workspace_download_unavailable', 403)
            grant = json.loads(path.read_text())
            path.unlink()
        if not grant or grant.get('expiresAt', 0) <= time.time():
            raise Fault('workspace_download_unavailable', 403)
        # Only compiled, verified product assets; no operator data or project files.
        data = (Path(self.configuration['assets']) / 'workspace-overlay.tar.gz').read_bytes()
        if len(data) > 600_000 or hashlib.sha256(data).hexdigest() != self.configuration['overlayHash']:
            raise Fault('workspace_overlay_invalid')
        return data

    def provision(self, user_id, email, token):
        try:
            if self.verify.identity(token) != (user_id, email):
                raise Fault('workspace_owner_mismatch', 403)
            record = self.read(user_id)
            if record.get('operation') or record.get('lifecycle') == 'archiving':
                raise Fault('workspace_operation_pending')
            restoring = self.rebuild.eligible(record) and not record.get('bootstrapped')
            if restoring and not record.get('vmName'):
                record['generation'] += 1
                record['lifecycle'] = 'restoring'
                self.save(record)
            owner, workspace, agent_token = self.coder.workspace(user_id, email, self.configuration['templateId'])
            workspace_id = checked_uuid(workspace['id'])
            if record.get('workspaceId') and record['workspaceId'] != workspace_id:
                raise Fault('workspace_owner_mismatch')
            if not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,62}', owner['username']):
                raise Fault('coder_owner_invalid')
            url = 'https://editorlm--' + self.workspace_name + '--' + owner['username'] + '.' + target(self.configuration).workspace_domain + '/'
            if len(urlsplit(url).hostname) > 253 or len(urlsplit(url).hostname.split('.')[0]) > 63:
                raise Fault('workspace_url_invalid')
            record.update(workspaceId=workspace_id, vmName='editorlm-ws-' + workspace_id[:8], url=url)
            with self.lock:
                self.save(record)
            if not record.get('bootstrapped'):
                record['computeOwnerId'] = user_id
                self.azure.deploy(record, self.configuration)
                self.azure.start(record)
                assets = Path(self.configuration['assets'])
                output = self.azure.command(record['vmName'], initial_script(assets, self.configuration['overlayHash'], self.issue_download(user_id), control_origin=target(self.configuration).control_origin, restore_record=record if restoring else None))
                cipher = encrypted_credentials(output, user_id, agent_token, record['key'])
                if self.configuration.get('deploymentTarget') == 'dedicated-test' and not restoring:
                    self.rebuild.capture(record)
                output = self.azure.command(record['vmName'], finish_script(cipher, control_origin=target(self.configuration).control_origin, account_bridge=self.configuration.get('deploymentTarget') != 'dedicated-test'))
                if 'EDITORLM_WORKSPACE_BOOTSTRAP_READY' not in output:
                    raise Fault('workspace_bootstrap_failed')
                record['bootstrapped'] = True
                with self.lock:
                    self.save(record)
            else:
                self.verified_workspace(record)
                if self.azure.power(record) == 'deallocated':
                    self.azure.resize_sleeping(record)
                self.azure.start(record)
            for _ in range(90):
                current = self.coder.call('GET', '/workspaces/' + workspace_id)
                resources = self.coder.call('GET', '/workspacebuilds/' + checked_uuid(current['latest_build']['id']) + '/resources')
                agents = [agent for resource in resources for agent in (resource.get('agents') or [])]
                if any(agent.get('status') == 'connected' and any(app.get('slug') == 'editorlm' and app.get('health') == 'healthy' for app in agent.get('apps', [])) for agent in agents):
                    break
                time.sleep(2)
            else:
                raise Fault('workspace_agent_pending')
            with self.lock:
                record = self.read(user_id)
                record.update(status='ready', lifecycle='active', computeReserved=True, checkedAt=time.time())
                record.pop('sleepingSince', None)
                record.pop('wakeRequested', None)
                record.pop('idleTicket', None)
                self.save(record)
            print('Workspace preparation ready.', flush=True)
        except Exception as error:
            with self.lock:
                record = self.read(user_id)
                if record:
                    record.update(status='pending', checkedAt=time.time())
                    self.save(record)
            # Never print provider bodies, tokens, email, URLs or traceback locals.
            print('Workspace preparation pending: ' + (error.code if isinstance(error, Fault) else type(error).__name__), flush=True)

    def transfer(self, action, token, body):
        with self.lock:
            if self.configuration.get('deploymentTarget') == 'dedicated-test':
                uid, _ = self.verify.identity(token)
                if action == 'create' and isinstance(body, dict) and str(body.get('recipientEmail', '')).casefold() not in {
                        email.casefold() for email in self.configuration['allowedEmails']}:
                    raise Fault('transfer_recipient_unknown', 404)
                record = self.read(uid)
                if action in {'create', 'upload-link', 'download'} and record and (
                        record.get('operation') or record.get('lifecycle') in {'archiving', 'restoring', 'starting'}):
                    raise Fault('workspace_operation_pending', 409)
            return self.transfers.dispatch(action, token, body)


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def setup(self):
        super().setup()
        self.connection.settimeout(10)

    def log_message(self, *args):
        pass

    def reply(self, status, value):
        body = json.dumps(value).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store, private')
        self.send_header('Connection', 'close')
        try:
            self.end_headers(); self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            print('Workspace caller disconnected before response.', flush=True)
        finally:
            self.close_connection = True
            print('Workspace response: status=' + str(status) + ', elapsed=' +
                  str(round(time.monotonic() - getattr(self, 'began', time.monotonic()), 2)), flush=True)

    def do_POST(self):
        self.began = time.monotonic()
        try:
            transfer = self.path.startswith('/api/editorlm/transfers/')
            if (self.path not in {'/api/editorlm/workspace', '/api/editorlm/workspace/idle-ready', '/api/editorlm/workspace/update-report', '/api/editorlm/workspace/update-delivery', '/api/editorlm/workspace/update-check'} and not transfer
                    or self.headers.get('Origin') is not None or self.headers.get('Transfer-Encoding') is not None):
                raise Fault('request_not_allowed', 403)
            length = self.headers.get('Content-Length', '')
            if not length.isdigit() or not 1 <= int(length) <= 4096 or self.headers.get('Content-Type') != 'application/json':
                raise Fault('request_invalid', 400)
            body = json.loads(self.rfile.read(int(length)))
            authorization = self.headers.get('Authorization', '')
            if not authorization.startswith('Bearer '):
                raise Fault('request_invalid', 400)
            if transfer:
                # Action names are fixed; the body shape is checked per action.
                self.reply(200, self.server.control.transfer(self.path[len('/api/editorlm/transfers/'):], authorization[7:], body))
            elif self.path == '/api/editorlm/workspace/update-report':
                self.reply(200, self.server.control.updates.report(authorization[7:], body))
            elif self.path == '/api/editorlm/workspace/update-check':
                if self.server.control.release_broker is None:
                    raise Fault('update_delivery_unavailable', 503)
                self.reply(200, self.server.control.release_broker.poll(authorization[7:], body))
            elif self.path == '/api/editorlm/workspace/update-delivery':
                if body != {}:
                    raise Fault('request_invalid', 400)
                if self.server.control.release_broker is None:
                    raise Fault('update_delivery_unavailable', 503)
                self.reply(200, self.server.control.release_broker.delivery(authorization[7:]))
            elif self.path == '/api/editorlm/workspace/idle-ready':
                if not isinstance(body, dict) or set(body) != {'state'} or not isinstance(body['state'], str) or body['state'] not in {'held', 'busy', 'unknown'}:
                    raise Fault('request_invalid', 400)
                self.reply(200, self.server.control.lifecycle_manager.confirm(authorization[7:], body['state']))
            else:
                if body != {}:
                    raise Fault('request_invalid', 400)
                self.reply(200, self.server.control.prepare(authorization[7:]))
        except Fault as error:
            print('Workspace request rejected: ' + error.code, flush=True)
            self.reply(error.status, {'error': error.code})
        except (ValueError, TimeoutError):
            self.reply(400, {'error': 'request_invalid'})
        except Exception:
            self.reply(503, {'error': 'workspace_service_unavailable'})

    def do_GET(self):
        if self.path == '/internal/editor-admission':
            if self.client_address[0] != '127.0.0.1' or self.headers.get('Origin') is not None:
                self.reply(403, {'error': 'request_not_allowed'})
                return
            try:
                allowed = self.server.control.admit_editor(self.headers.get('X-EditorLM-Host', ''))
                self.reply(200 if allowed is True else 403, {})
            except Fault as error:
                self.reply(error.status, {'error': error.code})
            except Exception:
                self.reply(503, {'error': 'workspace_service_unavailable'})
            return
        if self.path == '/internal/editor-state':
            if self.client_address[0] != '127.0.0.1' or self.headers.get('Origin') is not None:
                self.reply(403, {'error': 'request_not_allowed'})
                return
            host = self.headers.get('X-EditorLM-Host', '')
            try:
                records = [r for r in self.server.control.records() if urlsplit(r.get('url', '')).hostname == host]
                if len(records) != 1:
                    self.reply(200, {})  # Native Coder still decides access to unknown apps.
                    return
                record = records[0]
                ready = record.get('status') == 'ready' and self.server.control.ready(record)
                self.send_response(200 if ready else 401)
                self.send_header('X-EditorLM-Owner', checked_uuid(record['userId']))
                self.send_header('Content-Length', '0')
                self.send_header('Cache-Control', 'no-store')
                self.send_header('Connection', 'close')
                self.end_headers(); self.close_connection = True
            except Exception:
                self.reply(503, {'error': 'workspace_service_unavailable'})
            return
        if self.path != '/api/editorlm/workspace/assets':
            self.reply(404, {'error': 'not_found'})
            return
        try:
            authorization = self.headers.get('Authorization', '')
            if self.headers.get('Origin') is not None or not authorization.startswith('Bearer '):
                raise Fault('request_not_allowed', 403)
            data = self.server.control.asset(authorization[7:])
            self.send_response(200)
            self.send_header('Content-Type', 'application/octet-stream')
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-store, private')
            self.send_header('Connection', 'close')
            self.end_headers(); self.wfile.write(data)
            self.close_connection = True
        except Fault as error:
            self.reply(error.status, {'error': error.code})
        except Exception:
            self.reply(503, {'error': 'workspace_download_unavailable'})


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, control):
        self.control = control
        self.slots = threading.BoundedSemaphore(32)
        super().__init__(address, Handler)

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            request.close()
            return
        super().process_request(request, client_address)

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()


if __name__ == '__main__':
    if os.getuid() != 0:
        raise SystemExit('Private workspace service requires the control operator.')
    os.umask(0o077)
    configuration = json.loads(Path('/etc/editorlm-control/controller.json').read_text())
    control = Control(configuration, '/srv/editorlm/control-workspaces')
    control.lifecycle_manager.start()
    control.transfers.start()
    Server(('127.0.0.1', 3901), control).serve_forever()
