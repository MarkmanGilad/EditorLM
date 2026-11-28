"""One private environment per approved, verified EditorLM account.

The account website calls this bounded endpoint with the user's access token.
User identity and active-account status are rechecked with Supabase; caller
JSON cannot select an owner, image, machine size, command, path or resource.
Operator/agent credentials remain on the private control host.
"""
import base64
from copy import deepcopy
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

import requests
from workspace_http import Fault, Http
from foundation import API_NETWORK
from workspace import WORKSPACE_SIZE, template
from workspace_target import target
from workspace_bootstrap import initial_script, encrypted_credentials, finish_script, MAX_OVERLAY_BYTES

SCOPE = '/subscriptions/0066c9e7-8dbb-4ceb-b33a-4db95c4e89ce/resourceGroups/rg-editorlm-cloud-pilot'
AUTH = 'https://kggaqypblwbpttlovtns.supabase.co/auth/v1/user'
BILLING = 'https://kggaqypblwbpttlovtns.supabase.co/rest/v1/rpc/get_current_editorlm_billing_v2'
CODER = 'http://127.0.0.1:3000/api/v2'


def sync_record_directory(folder):
    if os.name == 'nt':
        return
    descriptor = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def checked_uuid(value):
    try:
        valid = isinstance(value, str) and str(UUID(value)) == value
    except ValueError:
        valid = False
    if not valid:
        raise Fault('identity_invalid', 403)
    return value


def checked_configuration(value):
    # Credit components are tested locally, but the legacy runtime must not
    # ignore credit configuration and dispatch unreserved Azure operations.
    if isinstance(value, dict) and ('accountDeployment' in value or 'billingControllerId' in value):
        raise ValueError('workspace_billing_runtime_not_ready')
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
        self.credit_target = None
        if 'accountDeployment' in configuration or 'billingControllerId' in configuration:
            from workspace_billing_identity import identity_target
            self.credit_target = identity_target(configuration)
        self.auth_url = self.credit_target.auth_url if self.credit_target else AUTH
        self.billing_url = self.credit_target.billing_url if self.credit_target else BILLING
        self.key = configuration['publishableKey']
        self.allowed = ({e.casefold() for e in configuration.get('allowedEmails', [])}
                        if self.credit_target or (configuration.get('deploymentTarget') == 'dedicated-test'
                        and 'allowedEmails' in configuration) else None)
        # Isolate concurrent checks and discard connections that may have
        # become stale while the workspace was idle. Only this identity check
        # owns the short-lived session; background Azure clients are unchanged.
        self.http = http

    def identity(self, token):
        return self._identity(token)

    def closure_identity(self, token, inventory_id):
        # Only the isolated credit target has this owner-scoped contract.
        if self.credit_target is None:
            raise Fault('cloud_access_unavailable', 403)
        return self._identity(token, checked_uuid(inventory_id))

    def closure_authority(self, token, inventory_id):
        if self.credit_target is None:
            raise Fault('cloud_access_unavailable', 403)
        return self._identity(token, checked_uuid(inventory_id), require_closing=True)

    def closure_receipt_identity(self, token):
        # Identity for acknowledgement recovery, never deletion/start authority.
        if self.credit_target is None:
            raise Fault('cloud_access_unavailable', 403)
        return self._identity(token, receipt_only=True)

    def _identity(self, token, inventory_id=None, *, require_closing=False, receipt_only=False):
        if not isinstance(token, str) or not re.fullmatch(r'[A-Za-z0-9_.-]{30,8192}', token):
            raise Fault('authentication_required', 401)
        http = self.http or Http(timeout=(3, 12))
        try:
            headers = {'apikey': self.key, 'Authorization': 'Bearer ' + token}
            status, _, user = http.call('GET', self.auth_url, headers=headers)
            if type(status) is not int or not 100 <= status <= 599:
                raise Fault('provider_response_invalid')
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
            status, _, billing = http.call('POST', self.billing_url, headers=headers, body={})
            if type(status) is not int or not 100 <= status <= 599:
                raise Fault('provider_response_invalid')
            if status in (408, 429) or status >= 500:
                raise Fault('provider_unavailable')
            if status == 200 and self.credit_target and (not isinstance(billing, dict)
                    or billing.get('balance_unit') != 'microcredits' or billing.get('units_per_credit') != '1000000'):
                raise Fault('provider_response_invalid')
            if status != 200 or not isinstance(billing, dict) or not isinstance(billing.get('overview'), dict):
                raise Fault('cloud_access_unavailable', 403)
            state = billing['overview'].get('status')
            if receipt_only:
                if state not in {'closing','deleted'}:
                    raise Fault('cloud_access_unavailable', 403)
                return {'userId':identity,'email':email.casefold(),'accountState':state}
            if state == 'closing' and inventory_id is not None:
                status, _, closure = http.call('POST', self.credit_target.closure_url, headers=headers, body={})
                if type(status) is not int or not 100 <= status <= 599:
                    raise Fault('provider_response_invalid')
                if status in (408, 429) or status >= 500:
                    raise Fault('provider_unavailable')
                if status != 200:
                    raise Fault('cloud_access_unavailable', 403)
                from workspace_billing_identity import checked_closing_inventory
                try: checked_closing_inventory(closure, inventory_id)
                except ValueError: raise Fault('cloud_access_unavailable', 403) from None
                if require_closing:
                    # Read-only authority, never a grant to start a workspace.
                    # The executor must re-read before each destructive action.
                    return {'userId': identity, 'email': email.casefold(), 'closure': closure}
            elif state != 'active':
                raise Fault('cloud_access_unavailable', 403)
            if require_closing:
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
        if (not isinstance(path, str) or not path.startswith(self.scope + '/')
                or any(part in path for part in ('..', '\\', '#', '%'))):
            raise Fault('azure_scope_invalid')
        return self._management_request(method, path, body)

    def poll_compute_operation(self, url):
        from workspace_billing_azure_operation import operation_path
        if self.target != target({'deploymentTarget': 'dedicated-test'}):
            raise Fault('azure_scope_invalid')
        try: path = operation_path(url, self.target)
        except ValueError: raise Fault('azure_scope_invalid') from None
        return self._management_request('GET', path)

    def list_billing_resources(self, continuation=None):
        from workspace_closure_inventory import collection_path
        if self.target != target({'deploymentTarget': 'dedicated-test'}):
            raise Fault('azure_scope_invalid')
        return self._management_request('GET', collection_path(continuation, self.scope))

    def billing_delete_path(self, resource_id, kind):
        if self.target != target({'deploymentTarget':'dedicated-test'}):raise Fault('azure_scope_invalid')
        paths={'vm':('Microsoft.Compute/virtualMachines/','', '2024-03-01'),
               'documents_disk':('Microsoft.Compute/disks/','-data','2024-03-02'),
               'os_disk':('Microsoft.Compute/disks/','-os','2024-03-02'),
               'network':('Microsoft.Network/networkInterfaces/','-nic',API_NETWORK)}
        if kind not in paths:raise Fault('azure_scope_invalid')
        prefix,suffix,version=paths[kind]
        pattern=re.escape(self.scope+'/providers/'+prefix)+r'editorlm-ws-[a-f0-9]{8}'+re.escape(suffix)
        if not isinstance(resource_id,str) or not re.fullmatch(pattern,resource_id):raise Fault('azure_scope_invalid')
        return resource_id+'?api-version='+version

    def delete_billing_resource(self, resource_id, kind, request_id):
        checked_uuid(request_id)
        return self._management_request('DELETE',self.billing_delete_path(resource_id,kind),request_id=request_id)

    def read_delete_activity(self, resource_id, kind, request_id, since_us, until_us):
        from workspace_billing_azure_activity import read_receipt
        self.billing_delete_path(resource_id,kind);checked_uuid(request_id)
        action={'vm':'microsoft.compute/virtualmachines/delete','os_disk':'microsoft.compute/disks/delete',
                'documents_disk':'microsoft.compute/disks/delete','network':'microsoft.network/networkinterfaces/delete'}[kind]
        http=Http(timeout=(3,4))
        try:
            return read_receipt(lambda path:self._management_request('GET',path,http=http),self.target,
                resource_id,request_id,since_us,until_us,action=action,method='DELETE')
        finally:http.session.close()

    def start_billing_vm(self, name, request_id):
        if self.target != target({'deploymentTarget': 'dedicated-test'}) or not re.fullmatch(r'editorlm-ws-[a-f0-9]{8}',name):
            raise Fault('azure_scope_invalid')
        checked_uuid(request_id)
        path=self.scope+'/providers/Microsoft.Compute/virtualMachines/'+name+'/start?api-version=2024-03-01'
        return self._management_request('POST',path,request_id=request_id)

    def attach_warm_disk(self, configuration, intent, observation, binding, *, now_us, request_id, claim=None, retry_at_us=None):
        from workspace_warm_pool_contract import claim_request
        if self.target != target({'deploymentTarget':'dedicated-test'}) or target(configuration) != self.target:
            raise Fault('azure_scope_invalid')
        checked_uuid(request_id)
        request=claim_request(configuration,intent,observation,binding,now_us=now_us,claim=claim,retry_at_us=retry_at_us)
        return self._management_request(request['method'],request['path'],request['body'],
            request_id=request_id,if_match=request['headers']['If-Match'])

    def grow_billing_disk(self, disk_id, disk_gib, request_id):
        from workspace_disk_growth import DISK_UPDATE_API
        prefix=self.scope+'/providers/Microsoft.Compute/disks/'
        if (self.target!=target({'deploymentTarget':'dedicated-test'}) or not isinstance(disk_id,str)
                or not re.fullmatch(re.escape(prefix)+r'editorlm-ws-[a-f0-9]{8}-data',disk_id)
                or type(disk_gib) is not int or not 1<=disk_gib<=2147483647):
            raise Fault('azure_scope_invalid')
        checked_uuid(request_id)
        return self._management_request('PATCH',disk_id+DISK_UPDATE_API,
            {'properties':{'diskSizeGB':disk_gib}},request_id=request_id)

    def resize_billing_vm(self, name, vm_size, request_id):
        from workspace_compute_change import VM_UPDATE_API
        if (self.target!=target({'deploymentTarget':'dedicated-test'}) or not isinstance(name,str)
                or not re.fullmatch(r'editorlm-ws-[a-f0-9]{8}',name) or not isinstance(vm_size,str)
                or not re.fullmatch(r'Standard_[A-Za-z0-9_]{2,60}',vm_size)):
            raise Fault('azure_scope_invalid')
        checked_uuid(request_id)
        return self._management_request('PATCH',self.scope+'/providers/Microsoft.Compute/virtualMachines/'+name+VM_UPDATE_API,
            {'properties':{'hardwareProfile':{'vmSize':vm_size}}},request_id=request_id)

    def read_start_activity(self, name, request_id, since_us, until_us):
        from workspace_billing_azure_activity import read_receipt
        if self.target != target({'deploymentTarget': 'dedicated-test'}) or not re.fullmatch(r'editorlm-ws-[a-f0-9]{8}',name):
            raise Fault('azure_scope_invalid')
        checked_uuid(request_id)
        resource=self.scope+'/providers/Microsoft.Compute/virtualMachines/'+name
        http=Http(timeout=(3,4))
        try:
            return read_receipt(lambda path:self._management_request('GET',path,http=http),
                                self.target,resource,request_id,since_us,until_us)
        finally: http.session.close()

    def _management_request(self, method, path, body=None, *, request_id=None, http=None, if_match=None):
        if if_match is not None and (not isinstance(if_match,str) or not 1<=len(if_match)<=256
                or any(c in if_match for c in ('\r','\n')) or if_match=='*'):
            raise Fault('azure_precondition_invalid')
        http=http or self.http
        status, _, result = http.call('GET', 'http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=https%3A%2F%2Fmanagement.azure.com%2F', headers={'Metadata': 'true'})
        if status != 200 or not isinstance(result, dict) or not isinstance(result.get('access_token'), str):
            raise Fault('azure_identity_unavailable')
        headers={'Authorization':'Bearer '+result['access_token']}
        if request_id is not None: headers['x-ms-client-request-id']=request_id
        if if_match is not None: headers['If-Match']=if_match
        status, headers, value = http.call(method, 'https://management.azure.com' + path,headers=headers,body=body)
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
        if 'billingCompute' in record:
            # Credit workspaces must persist their metered start intent (and
            # invalidate any deallocation interval) before contacting Azure.
            raise Fault('workspace_billing_start_required')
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
    origin = 'http://127.0.0.1:3000'

    def __init__(self, configuration=None, *, token=None, isolated=False, token_provider=None):
        # Only the fresh credit runtime selects the separate local account DB.
        # No caller-controlled host or fallback to the prototype is accepted.
        if type(isolated) is not bool or isolated and (
                (configuration or {}).get('deploymentTarget') != 'dedicated-test'
                or not isinstance(token, str) or not token) or token_provider is not None and (
                not isolated or not callable(token_provider)):
            raise Fault('coder_target_invalid')
        self.origin = 'http://127.0.0.1:3001' if isolated else 'http://127.0.0.1:3000'
        # Credit runtime supplies its separately loaded credential explicitly.
        # The historical controller keeps its existing operator-file contract.
        self.token = token if token is not None else json.loads(Path('/root/editorlm-coder-operator.json').read_text())['token']
        self._token_provider = token_provider
        self.workspace_name = 'integration-workspace' if (configuration or {}).get('deploymentTarget') == 'dedicated-test' else 'my-workspace'
        self.http = Http()

    def _credential(self):
        if self._token_provider is None:
            return self.token
        try:
            token = self._token_provider()
            if not isinstance(token, str) or not re.fullmatch(r'[A-Za-z0-9_-]{30,256}', token):
                raise ValueError('invalid credential')
            return token
        except Exception:
            # No stale-secret fallback or replay of an uncertain provider write.
            raise Fault('coder_authentication_failed') from None

    def call(self, method, route, body=None):
        if not route.startswith('/') or route.startswith('//') or '#' in route:
            raise Fault('coder_route_invalid')
        status, _, value = self.http.call(method, self.origin + '/api/v2' + route,
            headers={'Coder-Session-Token': self._credential()}, body=body)
        if not 200 <= status < 300:
            if self.origin == 'http://127.0.0.1:3001' and status == 401:
                raise Fault('coder_authentication_failed')
            raise Fault('coder_request_failed')
        return value

    def closure_workspace(self, workspace_id, *, delete=False):
        checked_uuid(workspace_id)
        if self.workspace_name!='integration-workspace' or type(delete) is not bool:raise Fault('coder_route_invalid')
        path='/workspaces/'+workspace_id+('/builds' if delete else '')
        return self.http.call('POST' if delete else 'GET',self.origin+'/api/v2'+path,
            headers={'Coder-Session-Token':self.token},body={'transition':'delete'} if delete else None)

    def _workspace_items(self,kind):
        if getattr(self,'workspace_name','my-workspace')!='integration-workspace':
            return self.call('GET','/'+kind)[kind]
        from workspace_coder_inventory import complete_list
        def require_inventory(value):
            if not value:raise Fault('coder_inventory_invalid')
        return list(complete_list(self.call,kind,require=require_inventory,identifier=checked_uuid).values())

    def workspace(self, user_id, email, template_id, *, expected_owner=None, expected_workspace=None,
                  retired_workspace=None):
        checked_uuid(user_id); checked_uuid(template_id)
        if retired_workspace is not None:
            checked_uuid(retired_workspace)
            if (expected_owner is None or expected_workspace is not None
                    or getattr(self,'workspace_name',None) != 'integration-workspace'):
                raise Fault('workspace_selection_invalid')
        elif (expected_owner is None) != (expected_workspace is None):
            raise Fault('workspace_selection_invalid')
        if expected_owner is not None: checked_uuid(expected_owner)
        if expected_workspace is not None: checked_uuid(expected_workspace)
        orgs = self.call('GET', '/users/me/organizations')
        if not isinstance(orgs, list) or len(orgs) != 1:
            raise Fault('coder_organization_invalid')
        org = checked_uuid(orgs[0]['id'])
        users = self._workspace_items('users')
        owners = [user for user in users if user['email'].casefold() == email]
        if expected_owner is not None and (len(owners) != 1 or owners[0].get('id') != expected_owner):
            raise Fault('coder_owner_invalid')
        if not owners:
            # Existing pinned CLI creates an OIDC-only member, without an email invitation.
            environment = {**os.environ, 'CODER_URL': self.origin, 'CODER_SESSION_TOKEN': self._credential()}
            result = subprocess.run(['/usr/local/bin/coder', 'users', 'create', '--email', email,
                '--username', 'u-' + user_id.replace('-', '')[:16], '--login-type', 'oidc'],
                env=environment, capture_output=True, timeout=60)
            if result.returncode:
                raise Fault('coder_member_creation_failed')
            owners = [user for user in self._workspace_items('users') if user['email'].casefold() == email]
        if len(owners) != 1 or owners[0]['login_type'] != 'oidc' or any(role['name'] in ('owner', 'user-admin', 'template-admin') for role in owners[0]['roles']):
            raise Fault('coder_owner_invalid')
        owner = owners[0]
        selected_owner = checked_uuid(owner['id'])
        if owner.get('status') == 'dormant':
            # Supabase identity/active-account checks precede this operation.
            # Newly created OIDC members are dormant until first use; their
            # agents cannot authenticate until the account is activated.
            environment = {**os.environ, 'CODER_URL': self.origin, 'CODER_SESSION_TOKEN': self._credential()}
            result = subprocess.run(['/usr/local/bin/coder', 'users', 'activate', owner['username']],
                env=environment, input=b'yes\n', capture_output=True, timeout=60)
            if result.returncode:
                raise Fault('coder_member_activation_failed')
            owner = self.call('GET', '/users/' + checked_uuid(owner['id']))
        if owner.get('status') != 'active':
            raise Fault('coder_owner_inactive', 403)
        if (owner.get('id') != selected_owner or owner.get('email', '').casefold() != email
                or owner.get('login_type') != 'oidc'
                or any(role['name'] in ('owner', 'user-admin', 'template-admin') for role in owner.get('roles', []))):
            raise Fault('coder_owner_invalid')
        workspaces = [item for item in self._workspace_items('workspaces') if item['owner_id'] == owner['id']]
        name = getattr(self, 'workspace_name', 'my-workspace')
        if name == 'integration-workspace':
            workspaces = [item for item in workspaces if item['name'] == name]
        if (len(workspaces) > 1 or workspaces and workspaces[0]['name'] != name
                or expected_workspace is not None and (len(workspaces) != 1 or workspaces[0].get('id') != expected_workspace)):
            raise Fault('workspace_selection_invalid')
        def validate_workspace(value):
            if name == 'integration-workspace' and (not isinstance(value, dict)
                    or value.get('owner_id') != owner['id'] or value.get('template_id') != template_id
                    or value.get('name') != name or value.get('deleted') is not False
                    or expected_workspace is not None and value.get('id') != expected_workspace
                    or retired_workspace is not None and value.get('id') == retired_workspace):
                raise Fault('workspace_selection_invalid')
            checked_uuid(value.get('id'))
            if name == 'integration-workspace':
                build = value.get('latest_build')
                if not isinstance(build, dict) or build.get('workspace_id') != value['id']:
                    raise Fault('workspace_selection_invalid')
                checked_uuid(build.get('id'))
        if not workspaces:
            value = self.call('POST', '/users/' + checked_uuid(owner['id']) + '/workspaces',
                {'name': name, 'template_id': template_id, 'organization_id': org})
            validate_workspace(value)
        else:
            value = workspaces[0]
            validate_workspace(value)
            if value['latest_build']['status'] == 'stopped':
                self.call('POST', '/workspaces/' + checked_uuid(value['id']) + '/builds', {'transition': 'start'})
        for _ in range(100):
            workspace_id = checked_uuid(value['id'])
            value = self.call('GET', '/workspaces/' + workspace_id)
            validate_workspace(value)
            if value['id'] != workspace_id:
                raise Fault('workspace_selection_invalid')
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
        with self.lock:
            current = self.read(record['userId']) or {}
            if current.get('billingTrialReturn') is not None and (
                    record.get('billingTrialReturn') != current['billingTrialReturn']
                    or record.get('workspaceId') != current.get('workspaceId')):
                # A retired worker cannot restore a deleted environment while
                # the returning owner's new identity is being prepared.
                return
            if ((current.get('operation') or {}).get('kind') in {'billing-closure','billing-archive','billing-disk-grow','billing-compute-change','billing-trial-removal','billing-warm'}
                    or current.get('lifecycle')=='archived' and current.get('billingArchive') is not None):
                # The execution journal owns this terminal fence. An ordinary
                # stale worker may neither clear it nor revive the workspace.
                return
            if 'billingCompute' in current:
                compute = current['billingCompute']
                incoming = record.get('billingCompute')
                generation, proposed = current.get('generation'), record.get('generation')
                same_generation = (generation is None and proposed is None
                                   or type(generation) is int and type(proposed) is int and generation == proposed)
                initial_generation = (generation is None and type(proposed) is int and proposed == 1
                                      and not current.get('billingComputeHistory'))
                if (not isinstance(compute, dict) or not isinstance(incoming, dict)
                        or compute.get('instanceId') != incoming.get('instanceId')
                        or not (same_generation or initial_generation)):
                    raise Fault('workspace_record_stale', 409)
            saved = dict(record)
            # Background lifecycle jobs can hold older ordinary records. They
            # never own or roll back the financial/provisioning journals.
            for field in ('billing', 'billingHistory', 'billingRegistration', 'billingCompute', 'billingComputeHistory', 'billingComputeChangeLast', 'billingComputeChangeHistory', 'billingPowerLast', 'billingIdentity', 'billingDiskInstance', 'billingDiskGrowth', 'billingDiskGrowthHistory', 'billingDiskGrowthLast', 'billingBootstrap', 'billingSoftware', 'billingActivation', 'billingRecovery', 'billingRecoveryHistory', 'billingPreparedUpdate', 'billingPreparedUpdateHistory', 'billingAdmission', 'billingIdleLast', 'billingRelease', 'billingMaintenance', 'billingMaintenanceHistory', 'billingFunding', 'billingFundingRevoke', 'billingStorage', 'billingIdlePolicy', 'billingGracePolicy', 'billingDeallocation', 'billingArchive', 'billingArchiveHistory', 'billingTrialRemoval', 'billingTrialRemovalHistory', 'billingTrialReturn', 'billingEnvironmentHistory', 'billingTrialHistoryStop', 'billingTrialHistoryDelivery', 'billingResourceCosts', 'billingDiskUsage'):
                if field in current:
                    saved[field] = current[field]
                else:
                    saved.pop(field, None)
            if 'billingCompute' in current:
                if current['billingCompute'].get('warmBinding') is not None:
                    # A consumed slot has a different VM name. Stale ordinary
                    # records must not undo the journal's atomic name handoff.
                    saved['vmName'] = current.get('vmName')
                if 'releaseTrust' in current: saved['releaseTrust'] = current['releaseTrust']
                else: saved.pop('releaseTrust', None)
                # Only the scoped activation writer can attest readiness.
                saved['bootstrapped'] = current.get('bootstrapped') is True
                if not saved['bootstrapped']: saved['status'] = 'pending'
            if 'billingIdentity' in current:
                for field in ('workspaceId', 'coderOwnerId', 'url'):
                    if record.get(field) not in (None, current[field]):
                        raise Fault('workspace_owner_mismatch', 403)
                    saved[field] = current[field]
                if 'billingCompute' not in current:
                    for field in ('vmName', 'computeOwnerId'):
                        saved[field] = current[field]
            if 'billingDiskInstance' in current:
                for field in ('diskId', 'diskUniqueId', 'filesystemUuid', 'diskContract'):
                    if record.get(field) not in (None, current[field]):
                        raise Fault('workspace_owner_mismatch', 403)
                    saved[field] = current[field]
            if (('billingBootstrap' in current and current.get('bootstrapped') is not True)
                    or (current.get('operation') or {}).get('kind') == 'billing-bootstrap'):
                saved['bootstrapped'] = False
                saved['status'] = 'pending'
            if 'billingActivation' in current:
                for field in ('bootstrapped', 'status', 'lifecycle', 'checkedAt'):
                    if field in current: saved[field] = current[field]
                    else: saved.pop(field, None)
            # A lifecycle worker holding an older snapshot cannot clear or
            # create the durable power intent owned by the credit coordinator.
            if current.get('billingEntry') is True:
                saved['billingEntry'] = True
                for field in ('computeReserved', 'capacityWaiting', 'lifecycle', 'wakeRequested'):
                    if field in current: saved[field] = current[field]
                    else: saved.pop(field, None)
            else:
                saved.pop('billingEntry', None)
            if current.get('billingEntry') is True or 'billingIdleLast' in current or (current.get('operation') or {}).get('kind') == 'billing-idle':
                for field in ('idleTicket', 'computeReserved'):
                    if field in current: saved[field] = current[field]
                    else: saved.pop(field, None)
                # A stale ordinary snapshot must not undo an intervening wake.
                saved['requestedAt'] = max(current.get('requestedAt', 0), saved.get('requestedAt', 0))
                for field in ('idleTicketCancelled', 'wakeRequested'):
                    saved[field] = current.get(field) is True or saved.get(field) is True
            if ((current.get('operation') or {}).get('kind') in {'billing-power', 'billing-identity', 'billing-disk', 'billing-disk-grow', 'billing-compute-change', 'billing-bootstrap', 'billing-software', 'billing-activation', 'billing-idle'}
                    or (saved.get('operation') or {}).get('kind') in {'billing-power', 'billing-identity', 'billing-disk', 'billing-disk-grow', 'billing-compute-change', 'billing-bootstrap', 'billing-software', 'billing-activation', 'billing-idle'}):
                if 'operation' in current:
                    saved['operation'] = current['operation']
                else:
                    saved.pop('operation', None)
            self._write_record(saved)

    def save_billing_grace_policy(self, record, expected):
        from workspace_billing_grace_policy import scope, forward
        with self.lock:
            current = self.read(record['userId'])
            controller = self.configuration.get('billingControllerId')
            if (current is None or current.get('billingGracePolicy') != expected
                    or self.configuration.get('deploymentTarget') != 'dedicated-test'
                    or scope(current, controller) != scope(record, controller)):
                raise Fault('workspace_record_stale', 409)
            value = record.get('billingGracePolicy')
            forward(expected, value, scope(current, controller))
            current['billingGracePolicy'] = value
            self._write_record(current)

    def save_billing_idle_policy(self, record, expected):
        from workspace_billing_idle_policy import scope, forward
        with self.lock:
            current = self.read(record['userId'])
            controller = self.configuration.get('billingControllerId')
            if (current is None or current.get('billingIdlePolicy') != expected
                    or self.configuration.get('deploymentTarget') != 'dedicated-test'
                    or scope(current, controller) != scope(record, controller)):
                raise Fault('workspace_record_stale', 409)
            value = record.get('billingIdlePolicy')
            forward(expected, value, scope(current, controller))
            current['billingIdlePolicy'] = value
            self._write_record(current)

    def save_billing_idle(self, record, expected, *, outcome=None, proof=None, observed_at_us=None):
        from workspace_billing import integer
        from workspace_billing_lifecycle import idle_operation, denied_activation
        with self.lock:
            current = self.read(record['userId'])
            proposed = record.get('operation')
            if (current is None or current.get('operation') != expected
                    or any(current.get(key) != record.get(key) for key in
                           ('workspaceId', 'generation', 'billingCompute', 'billingActivation'))
                    or self.configuration.get('deploymentTarget') != 'dedicated-test'):
                raise Fault('workspace_operation_pending', 409)
            recovering=isinstance(expected,dict) and expected.get('kind')=='billing-activation'
            selected = idle_operation(current, proposed or expected)
            if proposed is not None and (expected is None or recovering):
                from workspace_billing_idle_policy import checked, scope, editor_policy
                cached = checked(current.get('billingIdlePolicy'),scope(current,self.configuration['billingControllerId']))
                if 'replacement' in proposed:
                    from workspace_billing_archive import validate_replacement
                    validate_replacement(self,current,proposed['replacement'])
                if proposed['policy'] != editor_policy(cached):
                    raise Fault('workspace_operation_pending',409)
            if expected is not None and not recovering: idle_operation(current, expected)
            if proposed is not None:
                if outcome is not None or proof is not None or observed_at_us is not None:
                    raise Fault('workspace_operation_pending', 409)
                if recovering:
                    denied_activation(current,expected)
                    if (proposed.get('activation')!=expected or proposed.get('activationLifecycle')!=current.get('lifecycle')
                            or proposed['phase']!='holding' or current.get('bootstrapped') is not False
                            or current['billing']['phase']!='running'
                            or selected['requestedAt']!=current.get('requestedAt',0)):
                        raise Fault('workspace_operation_pending',409)
                    current['idleTicketCancelled']=False
                elif expected is None:
                    billing = current.get('billing') or {}
                    if (proposed['phase'] != 'holding' or current.get('lifecycle') != 'active'
                            or current.get('bootstrapped') is not True or billing.get('phase') != 'running'
                            or selected['requestedAt'] != current.get('requestedAt', 0)
                            or current['billingActivation'].get('cycleId') != billing.get('cycle_id')):
                        raise Fault('workspace_operation_pending', 409)
                    current['idleTicketCancelled'] = False
                else:
                    immutable = ('kind', 'id', 'binding', 'ticket', 'policy', 'requestedAt')
                    valid = all(proposed[key] == expected[key] for key in immutable)
                    valid = valid and all(proposed.get(key)==expected.get(key) for key in ('activation','activationLifecycle','ownerStop','replacement'))
                    before, after = expected['phase'], proposed['phase']
                    if before == 'holding': valid = valid and after == 'committed'
                    elif before == 'committed': valid = valid and after == 'submitted' and proposed['attempt'] == 1
                    else:
                        valid = valid and after == 'submitted' and (
                            proposed['attempt'] == expected['attempt'] and proposed['submittedAtUs'] == expected['submittedAtUs']
                            and expected['responseCode'] is None and proposed['responseCode'] is not None
                            or proposed['attempt'] == expected['attempt'] + 1
                            and proposed['submittedAtUs'] >= expected['submittedAtUs'] + 30000000
                            and proposed['responseCode'] is None)
                    if not valid: raise Fault('workspace_operation_pending', 409)
                current.update(lifecycle='holding' if proposed['phase'] == 'holding' else 'stopping',
                               idleTicket=proposed['ticket'])
            else:
                if outcome == 'cancelled':
                    if expected['phase'] != 'holding' or proof is not None or observed_at_us is not None:
                        raise Fault('workspace_operation_pending', 409)
                    current.update(lifecycle='active', idleTicketCancelled=True)
                    if 'activation' in expected:
                        proposed=expected['activation']
                        current['bootstrapped']=False
                        if expected['activationLifecycle'] is None: current.pop('lifecycle',None)
                        else: current['lifecycle']=expected['activationLifecycle']
                elif outcome == 'deallocated':
                    integer(observed_at_us)
                    if (not isinstance(proof, dict) or proof.get('target') != 'dedicated-test'
                            or proof.get('account_id') != current['userId'] or proof.get('workspace_id') != current['workspaceId']
                            or proof.get('instance_id') != selected['binding']['instanceId']
                            or proof.get('power') != 'deallocated' or proof.get('infrastructure_terminal') is not True
                            or observed_at_us < current['billing']['last_observed_us']):
                        raise Fault('workspace_operation_pending', 409)
                    current.update(lifecycle='sleeping', bootstrapped=False, computeReserved=False)
                else: raise Fault('workspace_operation_pending', 409)
                current['billingIdleLast'] = {'operation': selected, 'outcome': outcome, 'observedAtUs': observed_at_us}
                current.pop('idleTicket', None)
            current.update(operation=proposed, status='pending')
            current.pop('billingAdmission', None)
            self._write_record(current)

    def save_billing_trial_history_stop(self, record, value):
        from workspace_billing_lifecycle import idle_operation
        from workspace_trial_history_control import stop_record
        with self.lock:
            current=self.read(record['userId'])
            fields=('workspaceId','generation','billingCompute','operation','diskId','diskUniqueId',
                    'filesystemUuid','billingTrialHistoryStop')
            if (current is None or self.configuration.get('deploymentTarget')!='dedicated-test'
                    or any(current.get(k)!=record.get(k) for k in fields)):
                raise Fault('workspace_record_stale',409)
            operation=idle_operation(current,current.get('operation'))
            if value!=stop_record(current,operation,value.get('receipt')):
                raise Fault('workspace_operation_pending',409)
            current['billingTrialHistoryStop']=value
            self._write_record(current)

    def save_billing_trial_history_delivery(self, record, value):
        from workspace_trial_history_publication import checked_delivery, scope, facts
        value=checked_delivery(value)
        with self.lock:
            current=self.read(record['userId'])
            fields=('workspaceId','generation','billingCompute','billingRegistration','operation','billing',
                'diskId','diskUniqueId','filesystemUuid','billingTrialHistoryStop','billingIdleLast','billingTrialHistoryDelivery')
            if (current is None or self.configuration.get('deploymentTarget')!='dedicated-test'
                    or any(current.get(k)!=record.get(k) for k in fields)):
                raise Fault('workspace_record_stale',409)
            source,flags=facts(current)
            if (value['scope']!=scope(current,self.configuration['billingControllerId'])
                    or value['sourceSha256']!=source or any(value['request'][k]!=v for k,v in flags.items())):
                raise Fault('workspace_operation_pending',409)
            previous=current.get('billingTrialHistoryDelivery')
            if value['recorded'] and (previous is None or dict(value,recorded=previous['recorded'])!=previous):
                raise Fault('workspace_record_stale',409)
            current['billingTrialHistoryDelivery']=value
            self._write_record(current)

    def save_billing_activation(self, record, expected, *, receipt=None):
        from workspace_billing_recovery import installed_trust
        from workspace_billing_funding import activation_funding, digest as funding_digest
        from workspace_billing_funding_control import activation_seed
        from workspace_billing_identity import identity_target
        with self.lock:
            current = self.read(record['userId'])
            proposed = record.get('operation'); selected = proposed or expected or {}
            if (current is None or current.get('operation') != expected
                    or current.get('billingCompute') != record.get('billingCompute')
                    or current.get('generation') != record.get('generation')
                    or current.get('releaseTrust') != record.get('releaseTrust')
                    or current.get('billingRecovery') != record.get('billingRecovery')
                    or selected.get('kind') != 'billing-activation'
                    or expected is not None and expected.get('kind') != 'billing-activation'
                    or selected.get('binding') != (current.get('billingSoftware') or {}).get('binding')
                    or installed_trust(current) is None or selected.get('trust') != installed_trust(current)
                    or selected.get('releaseId') != (current.get('billingSoftware') or {}).get('releaseId')
                    or selected.get('cycleId') != (current.get('billing') or {}).get('cycle_id')
                    or (current.get('billing') or {}).get('phase') != 'running'
                    or not (current.get('billing') or {}).get('current')
                    or (current.get('billing') or {}).get('drain') is not False):
                raise Fault('workspace_operation_pending', 409)
            from workspace_bootstrap_journal import checked_binding
            binding = checked_binding(selected.get('binding'))
            if (binding['instanceId'] != current['billingCompute'].get('instanceId')
                    or binding['generation'] != current.get('generation')
                    or binding['instanceId'] != current.get('billingDiskInstance')):
                raise Fault('workspace_record_stale', 409)
            seed=selected.get('funding')
            account=identity_target(self.configuration)
            deployment='credits-new-azure:'+account.project_ref+':'+account.account_origin
            if not isinstance(seed,dict) or seed!=activation_seed(current,deployment,seed.get('observedAtUs'),seed.get('sequence')):
                raise Fault('workspace_activation_failed',409)
            descriptor={'activationId':selected['id'],'binding':binding,'cycleId':selected['cycleId'],'funding':seed}
            activation_funding(descriptor,'00000000-0000-0000-0000-000000000000')
            prior=(current.get('billingFunding') or {}).get('grant')
            prior_seed=expected['funding'] if expected else (
                {key:prior[key] for key in ('sequence','observedAtUs','coveredUntilUs','graceUntilUs')}
                | {'deploymentId':prior['binding']['deploymentId']} if prior else None)
            if (prior_seed is None and seed['sequence']!=1 or prior_seed is not None and seed!=prior_seed
                    and (seed['sequence']!=prior_seed['sequence']+1 or seed['observedAtUs']<prior_seed['observedAtUs'])):
                raise Fault('workspace_record_stale',409)
            current.update(operation=proposed, bootstrapped=False, status='pending')
            if receipt is not None:
                from workspace_filesystem_growth_control import growth_complete
                if not growth_complete(current):raise Fault('workspace_filesystem_growth_pending',409)
                evidence = receipt.get('evidence') or {}
                if (expected is None or proposed is not None or receipt.get('binding') != binding
                        or receipt.get('activationId') != expected['id'] or receipt.get('trust') != expected['trust']
                        or receipt.get('cycleId') != expected['cycleId'] or receipt.get('releaseId') != expected['releaseId']
                        or evidence.get('nonce') != expected['nonce'] or evidence.get('activationState') != 'active'
                        or evidence.get('activationId') != expected['id'] or evidence.get('cycleId') != expected['cycleId']
                        or evidence.get('releaseId') != expected['releaseId']
                        or evidence.get('manifestSha256') != expected['trust']['manifestSha256']
                        or evidence.get('vmId') != current['billingCompute']['azureVmId']
                        or evidence.get('generation') != current['generation']):
                    raise Fault('workspace_activation_failed', 409)
                checked_uuid(evidence.get('bootId'))
                funding=activation_funding(descriptor,evidence['bootId'])
                funding_receipt=evidence.get('funding')
                if (not isinstance(funding_receipt,dict) or type(funding_receipt.get('schemaVersion')) is not int
                        or type(funding_receipt.get('sequence')) is not int or funding_receipt!={
                            'schemaVersion':1,'sequence':funding['sequence'],'grantHash':funding_digest(funding),
                            'bootId':evidence['bootId'],'state':'funded'}):
                    raise Fault('workspace_activation_failed',409)
                current.update(billingActivation=receipt, bootstrapped=True, status='ready', lifecycle='active', checkedAt=time.time())
                current['billingFunding']={'grant':funding,'delivered':True}
                from workspace_billing import admission_lease
                current['billingAdmission'] = admission_lease(current, receipt.get('verifiedAtUs'))
            self._write_record(current)

    def save_billing_admission(self, record, receipt, verified_at_us):
        from workspace_filesystem_growth_control import growth_complete
        with self.lock:
            current = self.read(record['userId'])
            if (current is None or current.get('billingActivation') != receipt
                    or not growth_complete(current)
                    or current.get('billingCompute') != record.get('billingCompute')
                    or current.get('releaseTrust') != record.get('releaseTrust')
                    or current.get('billingRecovery') != record.get('billingRecovery')):
                raise Fault('workspace_record_stale', 409)
            from workspace_billing import admission_lease
            current['billingAdmission'] = admission_lease(current, verified_at_us)
            current['status'] = 'ready'
            current['checkedAt'] = time.time()
            self._write_record(current)

    def save_billing_software(self, record, expected, *, receipt=None):
        with self.lock:
            current = self.read(record['userId'])
            proposed = record.get('operation')
            selected = proposed or expected or {}
            if (current is None or current.get('operation') != expected
                    or current.get('billingCompute') != record.get('billingCompute')
                    or current.get('generation') != record.get('generation')
                    or selected.get('kind') != 'billing-software'
                    or expected is not None and expected.get('kind') != 'billing-software'
                    or selected.get('binding') != (current.get('billingBootstrap') or {}).get('binding')
                    or selected.get('trust') != record.get('releaseTrust')):
                raise Fault('workspace_operation_pending', 409)
            from workspace_bootstrap_journal import checked_binding
            binding = checked_binding(selected.get('binding'))
            if (binding['instanceId'] != (current.get('billingCompute') or {}).get('instanceId')
                    or binding['generation'] != current.get('generation')
                    or binding['instanceId'] != current.get('billingDiskInstance')):
                raise Fault('workspace_record_stale', 409)
            if receipt is not None:
                evidence = receipt.get('evidence') or {}
                if (expected is None or proposed is not None or receipt.get('binding') != binding
                        or receipt.get('trust') != expected['trust'] or receipt.get('releaseId') != expected['releaseId']
                        or evidence.get('nonce') != expected['nonce'] or evidence.get('activationState') != 'stopped'):
                    raise Fault('workspace_bootstrap_failed', 409)
                current['billingSoftware'] = receipt
            current['releaseTrust'] = record['releaseTrust']
            current['operation'] = proposed
            current['bootstrapped'] = False
            current['status'] = 'pending'
            self._write_record(current)

    def save_billing_bootstrap(self, record, expected, *, receipt=None):
        with self.lock:
            current = self.read(record['userId'])
            proposed = record.get('operation')
            if (current is None or current.get('operation') != expected
                    or current.get('billingCompute') != record.get('billingCompute')
                    or current.get('generation') != record.get('generation')
                    or current.get('billingDiskInstance') != record.get('billingDiskInstance')
                    or expected is not None and expected.get('kind') != 'billing-bootstrap'
                    or proposed is not None and proposed.get('kind') != 'billing-bootstrap'):
                raise Fault('workspace_operation_pending', 409)
            from workspace_bootstrap_journal import checked_binding
            binding = checked_binding((proposed or expected or {}).get('binding'))
            if (binding['userId'] != current['userId'] or binding['workspaceId'] != current.get('workspaceId')
                    or binding['instanceId'] != (current.get('billingCompute') or {}).get('instanceId')
                    or binding['generation'] != current.get('generation')
                    or binding['instanceId'] != current.get('billingDiskInstance')
                    or expected is not None and binding != expected.get('binding')):
                raise Fault('workspace_record_stale', 409)
            if receipt is not None:
                if (expected is None or expected.get('step') != 'configure' or proposed is not None
                        or receipt != {'binding': expected.get('binding'), 'state': 'configured'}):
                    raise Fault('workspace_bootstrap_failed', 409)
                current['billingBootstrap'] = receipt
                current['bootstrapped'] = False
                current['status'] = 'pending'
            current['operation'] = proposed
            self._write_record(current)

    def save_billing_disk(self, record, expected, *, binding=None):
        with self.lock:
            current = self.read(record['userId'])
            proposed = record.get('operation')
            compute = current.get('billingCompute') if current else None
            if (current is None or current.get('workspaceId') != record.get('workspaceId')
                    or not isinstance(compute, dict) or compute != record.get('billingCompute')
                    or current.get('operation') != expected
                    or expected is not None and expected.get('kind') != 'billing-disk'
                    or proposed is not None and proposed.get('kind') != 'billing-disk'):
                raise Fault('workspace_operation_pending', 409)
            if binding is not None:
                from workspace_rebuild import disk_binding
                if (expected is None or proposed is not None or disk_binding(binding, restore=True) != binding
                        or binding['userId'] != current['userId'] or binding['workspaceId'] != current['workspaceId']
                        or binding['diskUniqueId'] != compute['azureDiskUniqueId']
                        or any(current.get(key) not in (None, binding[key]) for key in ('diskId','diskUniqueId','filesystemUuid'))):
                    raise Fault('workspace_owner_mismatch', 403)
                for key in ('diskId','diskUniqueId','filesystemUuid'): current[key] = binding[key]
                current['diskContract'] = 1
                generation = current.get('generation', 1)
                if type(generation) is not int or not 1 <= generation < 2147483647:
                    raise Fault('workspace_record_stale', 409)
                current['generation'] = generation
                current['billingDiskInstance'] = compute['instanceId']
                current['bootstrapped'] = False
                current['status'] = 'pending'
            current['operation'] = proposed
            self._write_record(current)

    def save_billing_identity(self, record, expected, *, binding=None):
        """CAS the shared preparation intent and pin only the verified Coder identity."""
        with self.lock:
            current = self.read(record['userId'])
            proposed = record.get('operation')
            if (current is None or current.get('email') != record.get('email')
                    or current.get('operation') != expected
                    or expected is not None and expected.get('kind') != 'billing-identity'
                    or proposed is not None and proposed.get('kind') != 'billing-identity'):
                raise Fault('workspace_operation_pending', 409)
            if binding is not None:
                if (expected is None or proposed is not None or set(binding) != {'workspaceId', 'coderOwnerId', 'url'}
                        or any(current.get(key) not in (None, binding[key]) for key in binding)):
                    raise Fault('workspace_owner_mismatch', 403)
                current.update(binding)
                current['billingIdentity'] = {'schemaVersion': 1, 'operationId': expected['id'],
                    'templateId': expected['templateId'], 'target': 'dedicated-test', **binding}
                if 'billingCompute' not in current:
                    name = 'editorlm-ws-' + checked_uuid(binding['workspaceId'])[:8]
                    if current.get('vmName') not in (None, name):
                        raise Fault('workspace_owner_mismatch', 403)
                    current['vmName'] = name
                    current['computeOwnerId'] = current['userId']
            current['operation'] = proposed
            self._write_record(current)

    def save_billing_warm(self, record, expected, *, complete=False):
        from workspace_warm_pool_assignment import save
        save(self, record, expected, complete=complete)

    def save_billing_power(self, record, expected):
        with self.lock:
            current = self.read(record['userId'])
            if (current is None or current.get('workspaceId') != record.get('workspaceId')
                    or current.get('operation') != expected
                    or expected is not None and expected.get('kind') != 'billing-power'
                    or record.get('operation') is not None and record['operation'].get('kind') != 'billing-power'):
                raise Fault('workspace_operation_pending', 409)
            if current.get('billingSoftwareCleanupWake') is not None:
                from workspace_software_cleanup_wake import checked_wake
                wake=checked_wake(current)
                proposed=record.get('operation') or {}
                if (proposed.get('kind')!='billing-power' or proposed.get('id')!=wake['powerOperationId']
                        or proposed.get('action')!='start'):
                    # Only restore_after_power may atomically replace this
                    # child operation with its original cleanup fence.
                    raise Fault('workspace_operation_pending',409)
            current['operation'] = record.get('operation')
            if current['operation'] is not None:
                current.pop('billingDeallocation', None)
            if 'billingPowerLast' in record:
                current['billingPowerLast'] = record['billingPowerLast']
            self._write_record(current)

    def save_billing_create_retry(self, record, expected_compute):
        with self.lock:
            current = self.read(record['userId'])
            billing = (current or {}).get('billing') or {}
            last = (current or {}).get('billingPowerLast') or {}
            if (current is None or current.get('workspaceId') != record.get('workspaceId')
                    or current.get('operation') is not None or current.get('billingCompute') != expected_compute
                    or expected_compute.get('azureVmId') is not None
                    or billing.get('phase') != 'closed' or any(billing.get(key) for key in ('current','pending','queue'))
                    or last.get('result') != 'rejected' or last.get('action') != 'create'
                    or last.get('deploymentState') not in ('Failed','Canceled')
                    or last.get('instanceId') != expected_compute.get('instanceId') or last.get('cycleId') != billing.get('cycle_id')
                    or record.get('billingComputeHistory') != current.get('billingComputeHistory', []) + [expected_compute]):
                raise Fault('workspace_operation_pending', 409)
            current['billingCompute'] = record['billingCompute']
            current['billingComputeHistory'] = record['billingComputeHistory']
            self._write_record(current)

    def save_billing_restore(self, record, expected_compute):
        with self.lock:
            current = self.read(record['userId'])
            if (current is None or current.get('workspaceId') != record.get('workspaceId')
                    or current.get('operation') is not None or current.get('lifecycle') != 'archived'
                    or record.get('bootstrapped') is not False or record.get('status') != 'pending'
                    or record.get('lifecycle') != 'restoring'
                    or current.get('billingCompute') != expected_compute
                    or (current.get('billing') or {}).get('phase') != 'closed'
                    or any((current.get('billing') or {}).get(key) for key in ('current','pending','queue'))
                    or any(current.get(key) != record.get(key) for key in ('diskId','diskUniqueId','filesystemUuid','diskContract'))):
                raise Fault('workspace_operation_pending', 409)
            for field in ('billingCompute','billingComputeHistory','vmName','generation','lifecycle','bootstrapped','status'):
                current[field] = record[field]
            self._write_record(current)

    def save_billing_revoke(self, record, expected, *, receipt=None):
        from workspace_billing_funding import activation_denial
        with self.lock:
            current=self.read(record['userId'])
            if (current is None or current.get('billingFundingRevoke')!=expected
                    or self.configuration.get('deploymentTarget')!='dedicated-test'
                    or any(current.get(key)!=record.get(key) for key in
                        ('workspaceId','generation','billingCompute','operation','billing'))):
                raise Fault('workspace_operation_pending',409)
            operation=current.get('operation') or {}; billing=current.get('billing') or {}
            state=record.get('billingFundingRevoke')
            if (operation.get('kind')!='billing-activation' or billing.get('drain') is not True
                    or not isinstance(state,dict) or set(state)!={'request','delivered'} or type(state['delivered']) is not bool):
                raise Fault('workspace_storage_invalid')
            request=state['request']
            activation={key:operation[key] for key in ('binding','cycleId','funding')}
            activation['activationId']=operation['id']
            if request.get('activation')!=activation or request.get('revocation',{}).get('reason')!=billing['drain_reason']:
                raise Fault('workspace_record_stale',409)
            value=activation_denial(request,'00000000-0000-0000-0000-000000000000')
            if expected and request==expected['request']:
                valid=not expected['delivered'] or state['delivered']
            else:
                previous=(current.get('billingFunding') or {}).get('grant') or {}
                prior=max(operation['funding']['sequence'],previous.get('sequence',0),
                    expected['request']['revocation']['sequence'] if expected else 0)
                valid=value['sequence']==prior+1 and state['delivered'] is False
            if not valid: raise Fault('workspace_record_stale',409)
            if state['delivered']:
                if receipt is None or receipt!=activation_denial(request,receipt.get('binding',{}).get('bootId')):
                    raise Fault('workspace_record_stale',409)
                current['billingFunding']={'grant':receipt,'delivered':True}
            elif receipt is not None: raise Fault('workspace_storage_invalid')
            current['billingFundingRevoke']=state
            self._write_record(current)

    def save_billing_funding(self, record, expected):
        from workspace_billing_funding import grant
        from workspace_billing_funding_control import funding_grant
        from workspace_billing_identity import identity_target
        with self.lock:
            current=self.read(record['userId'])
            if (current is None or current.get('billingFunding')!=expected
                    or self.configuration.get('deploymentTarget')!='dedicated-test'
                    or current.get('operation') is not None
                    or any(current.get(key)!=record.get(key) for key in
                        ('workspaceId','generation','billingCompute','billingActivation','billing'))):
                raise Fault('workspace_operation_pending',409)
            state=record.get('billingFunding')
            if not isinstance(state,dict) or set(state)!={'grant','delivered'} or type(state['delivered']) is not bool:
                raise Fault('workspace_storage_invalid')
            value=grant(state['grant'])
            account=identity_target(self.configuration)
            now=max(value['observedAtUs'],current['billing']['last_observed_us'])
            checked=funding_grant(current,'credits-new-azure:'+account.project_ref+':'+account.account_origin,now,value['sequence'])
            if any(value[key]!=checked[key] for key in value if key!='observedAtUs'):
                raise Fault('workspace_record_stale',409)
            if expected is None:
                valid=value['sequence']==1 and state['delivered'] is False
            elif value==expected['grant']:
                valid=not expected['delivered'] or state['delivered']
            else:
                valid=value['sequence']==expected['grant']['sequence']+1 and state['delivered'] is False
            if not valid: raise Fault('workspace_record_stale',409)
            current['billingFunding']=state
            self._write_record(current)

    def save_billing_storage(self, record, expected):
        from workspace_billing_storage_control import checked_state, context
        from workspace_disk_usage import checked as checked_usage
        with self.lock:
            current=self.read(record['userId'])
            if (current is None or current.get('billingStorage')!=expected
                    or self.configuration.get('deploymentTarget')!='dedicated-test'
                    or context(current)!=context(record)):
                raise Fault('workspace_record_stale',409)
            state=checked_state(record);value=state['request']
            if expected is None:
                valid=value['sequence']==1 and state['delivered'] is False
            elif value==expected['request']:
                valid=not expected['delivered'] or state['delivered']
            else:
                valid=value['sequence']==expected['request']['sequence']+1 and state['delivered'] is False
            if not valid:raise Fault('workspace_record_stale',409)
            current['billingStorage']=state
            current['billingDiskUsage']=checked_usage(record.get('billingDiskUsage'),value) if state['delivered'] else None
            self._write_record(current)

    def save_billing_growth_guest(self, record, expected):
        from workspace_filesystem_growth_control import checked_state, growth_request
        with self.lock:
            current=self.read(record['userId'])
            if (current is None or expected is None or current.get('billingDiskGrowth')!=expected
                    or self.configuration.get('deploymentTarget')!='dedicated-test'
                    or (current.get('operation') or {}).get('kind')!='billing-activation'
                    or any(current.get(key)!=record.get(key) for key in
                        ('workspaceId','generation','billingCompute','billingSoftware','operation'))):
                raise Fault('workspace_record_stale',409)
            previous=checked_state(current);state=checked_state(record)
            valid=state is not None and all(state[key]==previous[key]
                for key in ('operationId','diskBinding','targetGiB'))
            if valid and previous['request'] is None:
                valid=(state['request']==growth_request(current,previous['operationId']) and state['receipt'] is None)
            elif valid:
                valid=state['request']==previous['request'] and (
                    previous['receipt'] is None or state['receipt']==previous['receipt'])
            if not valid:raise Fault('workspace_record_stale',409)
            current['billingDiskGrowth']=state
            self._write_record(current)

    def save_billing_disk_growth(self, record, expected, *, proof=None):
        from workspace_disk_growth import checked_operation, context, RETRY_DELAY_US
        from workspace_filesystem_growth_control import pending_growth
        with self.lock:
            current=self.read(record['userId']);controller=self.configuration.get('billingControllerId')
            if (current is None or self.configuration.get('deploymentTarget')!='dedicated-test'
                    or current.get('operation')!=expected or context(current,controller)!=context(record,controller)):
                raise Fault('workspace_record_stale',409)
            proposed=record.get('operation')
            if expected is not None:checked_operation(current,controller)
            if proposed is not None:
                checked_operation(record,controller)
                if expected is None:
                    valid=proposed['phase']=='prepared'
                else:
                    transitions={'prepared':'bound','bound':'submitted','submitted':('accepted','rejected'),'rejected':'bound'}
                    next_phase=transitions.get(expected['phase'],())
                    valid=(proposed['phase'] in ((next_phase,) if isinstance(next_phase,str) else next_phase)
                        and all(proposed[k]==expected[k] for k in ('kind','id','before','targetGiB','intent'))
                        and (expected['receipt'] is None or proposed['receipt']==expected['receipt']))
                    if expected['phase']=='rejected':
                        valid=valid and (proposed['requestId']!=expected['requestId']
                            and proposed['attempts']==expected['attempts']+[{k:expected[k] for k in ('requestId','responseCode','attemptAtUs')}]
                            and proposed['attemptAtUs']>=expected['attemptAtUs']+RETRY_DELAY_US)
                    elif expected['phase']=='bound':
                        valid=valid and all(proposed[k]==expected[k] for k in ('requestId','attempts')) \
                            and proposed['attemptAtUs']>=expected['attemptAtUs']
                    else:
                        valid=valid and all(proposed[k]==expected[k] for k in ('requestId','attempts','attemptAtUs'))
                if not valid or proof is not None:raise Fault('workspace_record_stale',409)
                current['operation']=deepcopy(proposed)
                current.pop('billingDeallocation',None)
            else:
                if (expected is None or expected['phase'] not in {'submitted','accepted'}
                        or not isinstance(proof,dict) or proof.get('power') not in {'absent','deallocated'}
                        or proof.get('infrastructure_terminal') is not True
                        or any(proof.get(k)!=expected['receipt'][k] for k in
                            ('account_id','workspace_id','instance_id','target'))
                        or proof.get('resource')!=expected['before']['compute']['resource']
                        or (expected['receipt']['resource']!=expected['before']['compute']['resource']
                            and (proof.get('power')!='absent' or current.get('lifecycle')!='archived'))
                        or proof.get('physical_disk')!={'disk_id':current['diskId'],
                            'disk_unique_id':current['diskUniqueId'],'disk_gib':expected['targetGiB']}):
                    raise Fault('workspace_disk_growth_pending',409)
                if current.get('billingDiskGrowth') is not None:
                    current.setdefault('billingDiskGrowthHistory',[]).append(deepcopy(current['billingDiskGrowth']))
                current['billingCompute']=dict(current['billingCompute'],diskGiB=expected['targetGiB'])
                current['billingRegistration']={'schemaVersion':1,'current':deepcopy(expected['receipt']),'pending':None}
                current['billingDiskGrowth']=pending_growth(current,expected['id'])
                current['billingDiskGrowthLast']=deepcopy(expected)
                current.update(operation=None,bootstrapped=False,status='pending')
                current.pop('billingAdmission',None)
            self._write_record(current)

    def save_billing_compute_change(self, record, expected, *, proof=None):
        from workspace_compute_change_control import save_compute_change
        return save_compute_change(self, record, expected, proof=proof)

    def save_billing_closure(self, plan, plan_hash):
        from workspace_closure_execution import PINNED
        from workspace_closure_inventory import digest
        if digest(plan)!=plan_hash:raise Fault('workspace_closure_conflict',409)
        with self.lock:
            user=checked_uuid(plan['accountId']);current=self.read(user)
            wanted={'kind':'billing-closure','id':plan['consent']['action_id'],
                    'inventoryId':plan['consent']['inventory_id'],'planSha256':plan_hash}
            if current is not None and current.get('operation')==wanted:return
            if not plan['resources'] or plan['context'].get('coderOnly') is True:
                context=plan['context']
                if ((current is None and context.get('recordAbsent') is not True)
                        or current is not None and (context.get('recordAbsent') is not False and context.get('coderOnly') is not True
                            or digest(current)!=context.get('preparationSha256'))):
                    raise Fault('workspace_closure_conflict',409)
            if current is None:
                if plan['resources'] or plan['context'].get('recordAbsent') is not True:raise Fault('workspace_closure_conflict',409)
                current={'userId':user,'email':plan['email'],'computeReserved':False}
            elif current.get('operation') is not None or any(current.get(key)!=plan['context'].get(key) for key in PINNED):
                raise Fault('workspace_closure_conflict',409)
            billing=current.get('billing')
            if billing is not None and (billing.get('phase')!='closed' or billing.get('current') or billing.get('pending') or billing.get('queue')):
                raise Fault('workspace_closure_conflict',409)
            for jobs in (getattr(self,'jobs',{}),getattr(getattr(self,'lifecycle_manager',None),'jobs',{})):
                job=jobs.get(user)
                if job is not None and not job.done():raise Fault('workspace_closure_conflict',409)
            current.update(operation=wanted,lifecycle='closing',status='pending',bootstrapped=False)
            self._write_record(current)

    def save_billing_deallocation(self, record, value):
        from workspace_billing_deallocation import binding, checked
        with self.lock:
            current = self.read(record['userId'])
            fields = ('workspaceId', 'billingCompute', 'generation', 'billing', 'operation', 'lifecycle', 'billingDeallocation')
            if current is None or any(current.get(key) != record.get(key) for key in fields):
                raise Fault('workspace_record_stale', 409)
            if value is not None:
                checked(value, self.configuration['billingControllerId'])
                if current.get('operation') is not None or value['binding'] != binding(current):
                    raise Fault('workspace_operation_pending', 409)
                current['billingDeallocation'] = value
            else:
                current.pop('billingDeallocation', None)
            self._write_record(current)

    def save_billing_resource_costs(self, user, expected, value):
        from workspace_resource_cost_delivery import checked, FIELD
        with self.lock:
            current = self.read(checked_uuid(user))
            if current is None or current.get('userId') != user or current.get(FIELD) != expected:
                raise Fault('workspace_record_stale', 409)
            current[FIELD] = checked(value, user)
            self._write_record(current)

    def save_billing_fields(self, record, fields):
        if set(fields) not in ({'billing', 'billingHistory'}, {'billingRegistration'}, {'billingCompute'}):
            raise Fault('workspace_storage_invalid')
        with self.lock:
            current = self.read(record['userId'])
            if (current is None or current.get('userId') != record.get('userId')
                    or current.get('workspaceId') != record.get('workspaceId')):
                raise Fault('workspace_owner_mismatch', 403)
            if ((current.get('operation') or {}).get('kind') in {'billing-disk-grow','billing-compute-change','billing-warm'}
                    and any(current.get(field)!=record.get(field) for field in fields)):
                raise Fault('workspace_operation_pending',409)
            for field in fields:
                if field in record:
                    current[field] = record[field]
                else:
                    current.pop(field, None)
            self._write_record(current)

    def _write_record(self, record):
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
        sync_record_directory(self.root)

    def prepare(self, token):
        if 'accountDeployment' in self.configuration or 'billingControllerId' in self.configuration:
            entry = getattr(self, 'billing_entry', None)
            if entry is None: raise Fault('workspace_billing_runtime_not_ready')
            return entry.prepare(token)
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
        if 'accountDeployment' in self.configuration or 'billingControllerId' in self.configuration:
            entry = getattr(self, 'billing_entry', None)
            if entry is None: raise Fault('workspace_billing_runtime_not_ready')
            return entry.reserve(record['userId'], record['email'])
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

    def _admit_legacy_editor(self, host):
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

    def admit_editor(self, host):
        """Fast billing/maintenance gate; native Coder still authenticates owners."""
        if 'accountDeployment' not in self.configuration and 'billingControllerId' not in self.configuration:
            return self._admit_legacy_editor(host)
        if (self.configuration.get('deploymentTarget') != 'dedicated-test'
                or not isinstance(self.configuration.get('accountDeployment'), dict)):
            raise Fault('request_not_allowed', 403)
        if not isinstance(host, str) or not re.fullmatch(r'[a-z0-9-]+\.test-workspaces\.editorlm\.com', host):
            raise Fault('workspace_host_invalid', 403)
        coordinator = getattr(self, 'billing_provisioner', None)
        if coordinator is None: return False
        from workspace_billing import admission_current
        # _write_record publishes each complete record with os.replace. Read
        # that published snapshot, not the global transaction lock: billing and
        # provisioning hold it across remote I/O, which otherwise stalls every
        # editor asset and can exceed nginx's webview admission timeout. This
        # path never renews a lease; persisted fences, expiry and revocation
        # still deny immediately, and native Coder still authenticates owners.
        records = [r for r in self.records() if urlsplit(r.get('url', '')).hostname == host]
        # Unknown or ambiguous apps cannot bypass billing by falling back
        # to the earlier unmanaged test-template behavior.
        if len(records) != 1: return False
        record = records[0]; binding = (record.get('billingActivation') or {}).get('binding') or {}
        from workspace_billing_guest import bootstrap_manifest
        manifest_hash = hashlib.sha256(json.dumps(bootstrap_manifest(self.configuration),
            sort_keys=True, separators=(',', ':')).encode()).hexdigest()
        if binding.get('manifestHash') != manifest_hash or binding.get('overlayHash') != self.configuration.get('overlayHash'):
            return False
        return admission_current(record, coordinator.power.meter.clock())

    def ready(self, record):
        if 'billingCompute' in record:
            coordinator = getattr(self, 'billing_provisioner', None)
            return coordinator is not None and coordinator.ready(record['userId'], record['email']) is True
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

    def issue_warm_download(self):
        """One short-lived overlay grant for an anonymous standby; no account data."""
        with self.lock:
            for path in self.download_root.glob('*.json'):
                if not path.is_symlink() and json.loads(path.read_text()).get('expiresAt', 0) <= time.time():
                    path.unlink()
            # Leave most of the shared bound to owner entry downloads.
            if len(list(self.download_root.glob('*.json'))) >= 30:
                raise Fault('workspace_download_busy')
            nonce = secrets.token_urlsafe(32)
            path = self.download_root / (hashlib.sha256(nonce.encode()).hexdigest() + '.json')
            with path.open('x') as stream:
                json.dump({'warmStandby': True, 'expiresAt': time.time() + 600}, stream)
            path.chmod(0o600)
            return nonce

    def revoke_download(self, nonce):
        if not re.fullmatch(r'[A-Za-z0-9_-]{43}', nonce):
            return
        with self.lock:
            path = self.download_root / (hashlib.sha256(nonce.encode()).hexdigest() + '.json')
            if path.exists() and not path.is_symlink():
                path.unlink()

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
        if len(data) > MAX_OVERLAY_BYTES or hashlib.sha256(data).hexdigest() != self.configuration['overlayHash']:
            raise Fault('workspace_overlay_invalid')
        return data

    def provision(self, user_id, email, token):
        if 'accountDeployment' in self.configuration or 'billingControllerId' in self.configuration:
            entry = getattr(self, 'billing_entry', None)
            if entry is None: raise Fault('workspace_billing_runtime_not_ready')
            return entry.run(user_id, email, token)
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
                if action == 'create' and isinstance(body, dict) and 'allowedEmails' in self.configuration and str(body.get('recipientEmail', '')).casefold() not in {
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
            closure_routes = {'/api/editorlm/workspace/closure-inventory': 'prepare_closure_inventory',
                              '/api/editorlm/workspace/closure-execute': 'execute_closure_step'}
            owner_routes={'/api/editorlm/workspace/storage-status':'storage_status',
                          '/api/editorlm/workspace/billing-status':'billing_status',
                          '/api/editorlm/workspace/owner-stop':'owner_stop'}
            transfer = self.path.startswith('/api/editorlm/transfers/')
            if (self.path not in {'/api/editorlm/workspace', '/api/editorlm/workspace/idle-ready', '/api/editorlm/workspace/update-report', '/api/editorlm/workspace/update-delivery', '/api/editorlm/workspace/update-check', *owner_routes, *closure_routes} and not transfer
                    or self.headers.get('Origin') is not None or self.headers.get('Transfer-Encoding') is not None):
                raise Fault('request_not_allowed', 403)
            length = self.headers.get('Content-Length', '')
            if not length.isdigit() or not 1 <= int(length) <= 4096 or self.headers.get('Content-Type') != 'application/json':
                raise Fault('request_invalid', 400)
            raw = self.rfile.read(int(length))
            if self.path in closure_routes or self.path in owner_routes:
                from cloud_release_contract import parse
                if (len(self.headers.get_all('Authorization', [])) != 1 or len(self.headers.get_all('Content-Length', [])) != 1
                        or self.headers.get('Cookie') is not None):
                    raise Fault('request_not_allowed', 403)
                body = parse(raw)
            else:
                body = json.loads(raw)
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
            elif self.path in owner_routes:
                if body!={}:raise Fault('request_invalid',400)
                action=getattr(self.server.control,owner_routes[self.path],None)
                if not callable(action):raise Fault('request_not_allowed',403)
                self.reply(200,action(authorization[7:]))
            elif self.path == '/api/editorlm/workspace/idle-ready':
                if not isinstance(body, dict) or set(body) != {'state'} or not isinstance(body['state'], str) or body['state'] not in {'held', 'busy', 'unknown'}:
                    raise Fault('request_invalid', 400)
                self.reply(200, self.server.control.lifecycle_manager.confirm(authorization[7:], body['state']))
            elif self.path in closure_routes:
                if not isinstance(body, dict) or set(body) != {'inventory_id'}:
                    raise Fault('request_invalid', 400)
                inventory_id = checked_uuid(body['inventory_id'])
                action = getattr(self.server.control, closure_routes[self.path], None)
                if not callable(action): raise Fault('request_not_allowed', 403)
                self.reply(200, action(authorization[7:], inventory_id))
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
