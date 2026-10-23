"""Read-only closure inventory from the existing Azure/Coder observer.

No deletion authority is inferred from names or tags alone. The ARM collection
is scanned without a tag filter, including all pages, before and after detail
reads. Unknown associated resources make the inventory incomplete, not empty.
"""
from copy import deepcopy
import hashlib
import json
from urllib.parse import parse_qsl, urlsplit

from foundation import API_NETWORK
from workspace_billing import BillingStateError, BillingUnavailable, identifier
from workspace_billing_observer import (MachineObserver, VM_API, DISK_API, same_resource)
from workspace_registration import registered_binding, registration_state
from workspace_warm_pool_binding import documents_disk_id

# Contract checked against the installed Azure resource SDK's
# resources/v2025_04_01/operations/_operations.py (list_by_resource_group).
COLLECTION_API = '2025-04-01'
NIC_API = '?api-version=' + API_NETWORK
CONTEXT = ('userId', 'email', 'workspaceId', 'coderOwnerId', 'vmName', 'generation',
           'operation', 'billingCompute', 'billingComputeHistory', 'billingRegistration',
           'diskId', 'diskUniqueId', 'filesystemUuid', 'diskContract', 'lifecycle', 'bootstrapped',
           'billingIdentity', 'computeOwnerId', 'url')


def require(value):
    if not value:
        raise BillingStateError('closure_inventory_evidence_invalid')


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':'),
                                     ensure_ascii=True, allow_nan=False).encode()).hexdigest()


def collection_path(value, scope):
    """Restrict pagination to the same ARM host, resource group and collection.

    Opaque continuation tokens may contain percent escapes; only this GET path
    bypasses Azure.call's stricter resource-operation query guard.
    """
    root = scope + '/resources'
    if value is None:
        return root + '?api-version=' + COLLECTION_API
    require(isinstance(value, str) and len(value) <= 8192
            and not any(ord(c) <= 32 or ord(c) == 127 for c in value) and '\\' not in value)
    try:
        parsed = urlsplit(value)
        require(parsed.scheme == 'https' and parsed.netloc == 'management.azure.com'
                and parsed.path == root and not parsed.fragment)
        pairs = parse_qsl(parsed.query, keep_blank_values=True, strict_parsing=True)
        require(len(pairs) == len({key for key, _ in pairs})
                and set(key for key, _ in pairs) <= {'api-version', '$skiptoken', '$top'}
                and dict(pairs).get('api-version') == COLLECTION_API
                and bool(dict(pairs).get('$skiptoken'))
                and all(not any(ord(c) < 32 or ord(c) == 127 for c in item) for pair in pairs for item in pair))
        if '$top' in dict(pairs):
            require(dict(pairs)['$top'].isascii() and dict(pairs)['$top'].isdigit()
                    and 1 <= int(dict(pairs)['$top']) <= 1000)
        return root + '?' + parsed.query
    except (ValueError, TypeError):
        raise BillingStateError('closure_inventory_evidence_invalid') from None


class ClosureInventoryObserver:
    def __init__(self, control, observer):
        require(isinstance(observer, MachineObserver) and observer.c is control)
        self.c, self.observer = control, observer
        self.target, self.controller = observer.target, observer.controller

    def diagnose_partial(self, user, *, email):
        """Internal read-only report; cannot be sent as a closure manifest."""
        from workspace_closure_reconciliation import ClosureReconciliation
        return ClosureReconciliation(self).inspect(user, email)

    def _collection(self):
        resources, seen, pages = {}, set(), 0
        continuation = None
        while True:
            path = collection_path(continuation, self.target.scope)
            require(path not in seen and pages < 32)
            seen.add(path); pages += 1
            try:
                status, _, body = self.c.azure.list_billing_resources(continuation)
            except BillingStateError:
                raise
            except Exception:
                raise BillingUnavailable('closure_inventory_unavailable') from None
            require(type(status) is int and status == 200 and isinstance(body, dict)
                    and isinstance(body.get('value'), list))
            require(len(resources) + len(body['value']) <= 4096)
            for item in body['value']:
                require(isinstance(item, dict) and isinstance(item.get('id'), str)
                        and item['id'].casefold().startswith(self.target.scope.casefold() + '/providers/')
                        and isinstance(item.get('name'), str) and isinstance(item.get('type'), str)
                        and isinstance(item.get('tags', {}), dict))
                key = item['id'].casefold()
                require(key not in resources)
                resources[key] = {field: deepcopy(item.get(field)) for field in ('id', 'name', 'type', 'location', 'tags')}
            continuation = body.get('nextLink')
            if continuation in (None, ''):
                return resources
            require(isinstance(continuation, str))

    def _associated(self, collection, record):
        name = record['billingCompute']['vmName']
        deployments = {record['billingCompute']['deploymentName']}
        history = record.get('billingComputeHistory')
        if history is None: history = []
        require(isinstance(history, list))
        for old in history:
            require(isinstance(old, dict) and isinstance(old.get('deploymentName'), str))
            deployments.add(old['deploymentName'])
        selected = {}
        for key, resource in collection.items():
            tags = resource.get('tags') or {}
            associated = (str(tags.get('ownerId', '')).casefold() == record['userId']
                          or str(tags.get('workspaceId', '')).casefold() == record['workspaceId']
                          or resource['name'].casefold() == name.casefold()
                          or resource['name'].casefold().startswith(name.casefold() + '-')
                          or resource['name'] in deployments)
            if associated:
                # Deployment records are ARM history, not customer compute or
                # storage. Recognize only this journal's exact deployment IDs.
                if resource['type'].casefold() == 'microsoft.resources/deployments' and resource['name'] in deployments:
                    continue
                selected[key] = resource
        return selected

    def _detail(self, resource, api):
        status, value = self.observer._get(resource + api)
        require(type(status) is int and status in (200, 404))
        if status == 404:
            return None
        require(isinstance(value, dict) and same_resource(value.get('id'), resource)
                and value.get('location') == self.target.location
                and isinstance(value.get('properties'), dict)
                and value['properties'].get('provisioningState') == 'Succeeded'
                and ((isinstance(value.get('etag'), str) and 1 <= len(value['etag']) <= 512)
                     or (api == DISK_API and value.get('etag') is None)))
        return value

    def collect(self, user, *, email=None):
        with self.c.lock:
            record = self.c.read(identifier(user))
            if isinstance(record, dict) and 'billingIdentity' in record and 'billingCompute' not in record:
                from workspace_closure_coder_only import collect
                return collect(self, user, email)
            if record is None or (isinstance(record, dict) and 'billingCompute' not in record):
                from workspace_closure_unprovisioned import UnprovisionedInventory
                return UnprovisionedInventory(self).collect(user, email)
            require(isinstance(record, dict) and record.get('userId') == user and record.get('operation') is None)
            if email is not None: require(record.get('email') == email)
            job = getattr(self.c, 'jobs', {}).get(user)
            require(job is None or job.done())
            before = {field: deepcopy(record.get(field)) for field in CONTEXT}
            state = registration_state(record, self.controller)
            require(state['current'] is not None and state['pending'] is None)
            compute = record.get('billingCompute')
            require(isinstance(compute, dict))
            # Never let a read-only inventory pin/adopt a previously unknown VM.
            if compute.get('azureVmId') is None:
                status, _ = self.observer._get(self.target.scope + '/providers/Microsoft.Compute/virtualMachines/'
                                              + compute['vmName'] + VM_API)
                require(status == 404)
            proof = self.observer(record)
            require(proof.get('operation_terminal') is True and proof.get('infrastructure_terminal') is True
                    and proof.get('power') in {'running', 'deallocated', 'absent'})
            binding = registered_binding(record, proof, self.controller)
            require(binding is not None)
            first = self._associated(self._collection(), record)
            root = self.target.scope + '/providers/'
            vm_id = root + 'Microsoft.Compute/virtualMachines/' + compute['vmName']
            data_id = documents_disk_id(record,self.c.configuration)
            os_id = root + 'Microsoft.Compute/disks/' + compute['vmName'] + '-os'
            nic_id = root + 'Microsoft.Network/networkInterfaces/' + compute['vmName'] + '-nic'
            specs = ((vm_id, 'vm', VM_API), (data_id, 'documents_disk', DISK_API),
                     (os_id, 'os_disk', DISK_API), (nic_id, 'network', NIC_API))
            details = {rid: self._detail(rid, api) for rid, _, api in specs}
            present = {rid.casefold() for rid, value in details.items() if value is not None}
            require(set(first) == present)
            vm, data, os_disk, nic = (details[rid] for rid in (vm_id, data_id, os_id, nic_id))
            if vm is not None:
                require(compute['azureVmId'] is not None and vm['properties'].get('vmId') == compute['azureVmId']
                        and data is not None and os_disk is not None and nic is not None)
                # Reuse all owner, workspace, incarnation, size and disk-identity
                # checks in the metering observer, plus both directions of the
                # implicit OS-disk/NIC attachments missing from that contract.
                require(same_resource(data.get('managedBy'), vm_id)
                        and data['properties'].get('uniqueId') == compute['azureDiskUniqueId']
                        and not data.get('managedByExtended'))
                for item in (vm, data):
                    tags = item.get('tags') or {}
                    require(tags.get('product') == 'EditorLM' and tags.get('ownerId') == user
                            and tags.get('workspaceId') == record['workspaceId'])
                require(vm['tags'].get('billingInstanceId') == compute['instanceId']
                        and nic.get('tags', {}).get('product') == 'EditorLM')
                storage = vm['properties'].get('storageProfile', {})
                os_link = storage.get('osDisk', {})
                require(isinstance(os_link, dict) and os_link.get('deleteOption') == 'Delete'
                        and isinstance(os_link.get('managedDisk'), dict)
                        and same_resource(os_link['managedDisk'].get('id'), os_id)
                        and same_resource(os_disk.get('managedBy'), vm_id) and not os_disk.get('managedByExtended')
                        and os_disk['properties'].get('diskSizeGB') == 64)
                identifier(os_disk['properties'].get('uniqueId'))
                identifier(nic['properties'].get('resourceGuid'))
                links = vm['properties'].get('networkProfile', {}).get('networkInterfaces')
                require(isinstance(links, list) and len(links) == 1 and isinstance(links[0], dict)
                        and same_resource(links[0].get('id'), nic_id)
                        and links[0].get('properties', {}).get('deleteOption') == 'Delete'
                        and same_resource(nic['properties'].get('virtualMachine', {}).get('id'), vm_id))
                for item in (vm, data, os_disk, nic):
                    tags = item.get('tags') or {}
                    require(isinstance(tags, dict) and tags.get('ownerId', user) == user
                            and tags.get('workspaceId', record['workspaceId']) == record['workspaceId'])
                configurations = nic['properties'].get('ipConfigurations')
                require(isinstance(configurations, list) and len(configurations) == 1)
                ip = configurations[0].get('properties', {})
                require(not ip.get('publicIPAddress') and same_resource(ip.get('subnet', {}).get('id'),
                    root + 'Microsoft.Network/virtualNetworks/editorlm-vnet/subnets/workspaces'))
            else:
                require(proof['power'] == 'absent' and os_disk is None and nic is None)
                if data is not None:
                    self.observer.retained_disk(record, detached=True)
                else:
                    require(compute['azureVmId'] is None and record.get('diskId') is None)
            # Do not store VM osProfile/customData, addresses, or provider replies.
            evidence = [{'id': rid, 'kind': kind, 'etag': details[rid].get('etag'),
                         'identity': details[rid]['properties'].get('vmId' if kind == 'vm' else 'resourceGuid' if kind == 'network' else 'uniqueId')}
                        for rid, kind, _ in specs if details[rid] is not None]
            for rid, _, api in specs:
                require(self._detail(rid, api) == details[rid])
            require(self._associated(self._collection(), record) == first)
            after_proof = self.observer(record)
            require(after_proof.get('operation_terminal') is True and after_proof.get('infrastructure_terminal') is True
                    and after_proof.get('power') == proof['power'])
            current = self.c.read(user)
            require(isinstance(current, dict) and {field: current.get(field) for field in CONTEXT} == before)
            resources = [{'id': record['workspaceId'], 'kind': 'workspace'}] + [
                {'id': item['id'], 'kind': item['kind']} for item in evidence]
            evidence = {'schemaVersion': 1, 'controllerId': self.controller, 'context': before,
                        'power': proof['power'], 'resources': evidence}
            return {'workspace_id': record['workspaceId'], 'binding_revision': binding['revision'],
                    'resources': resources, 'evidence_sha256': digest(evidence), 'evidence': evidence}
