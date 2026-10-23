"""Read-only physical cost evidence, independent of credit admission and charging.

Each resource is sampled independently. A failed or foreign observation is
unknown, not absent. No Coder or guest command is issued and no state is saved.
The delivery journal assigns a sample ID/time and persists before transmission.
"""
from copy import deepcopy
import re
import time

from workspace_billing import identifier
from workspace_billing_observer import machine_sizes, same_resource, VM_API, DISK_API
from workspace_registration import registration_state
from workspace_target import target
from workspace_warm_pool_binding import machine_name, documents_disk_id

ROLES = ('machine', 'os_disk', 'documents_disk')
FIELDS = ('physical_id', 'provider_sku', 'region', 'resource', 'capacity_gib', 'power', 'used_bytes')
CONTEXT = ('userId', 'workspaceId', 'billingCompute', 'billingRegistration', 'diskId', 'diskUniqueId')


def empty(role, state='unknown'):
    return dict.fromkeys(FIELDS) | {'role': role, 'state': state}


def require(value):
    if not value: raise ValueError('resource_cost_evidence_invalid')


def checked_resources(resources):
    require(isinstance(resources, list) and len(resources) == 3)
    ids = []
    for role, item in zip(ROLES, resources):
        require(isinstance(item, dict) and set(item) == set(FIELDS) | {'role', 'state'}
                and item['role'] == role and item['state'] in ('present', 'unknown', 'absent'))
        if item['state'] != 'present':
            require(all(item[k] is None for k in FIELDS))
            continue
        require(identifier(item['physical_id']) == item['physical_id'])
        ids.append(item['physical_id'])
        require(isinstance(item['provider_sku'], str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,119}', item['provider_sku'])
                and isinstance(item['region'], str) and re.fullmatch(r'[a-z][a-z0-9-]{0,39}', item['region']) and item['region'] != 'global')
        if role == 'machine':
            require(isinstance(item['resource'], str) and re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,79}', item['resource'])
                    and item['power'] in ('running', 'deallocated', 'stopped', 'starting', 'stopping', 'deallocating', 'unknown')
                    and item['capacity_gib'] is None and item['used_bytes'] is None)
        else:
            require(item['resource'] is None and item['power'] is None and type(item['capacity_gib']) is int
                    and 1 <= item['capacity_gib'] <= 2147483647)
            used = item['used_bytes']
            require(used is None or (role == 'documents_disk' and isinstance(used, str) and re.fullmatch(r'0|[1-9][0-9]{0,18}', used)
                                     and int(used) <= item['capacity_gib'] * 1073741824))
    require(len(ids) == len(set(ids)))
    return resources


class ResourceCostObserver:
    def __init__(self, control, *, clock=None):
        self.c = control
        self.target = target(control.configuration)
        require(control.configuration.get('deploymentTarget') == 'dedicated-test' and control.azure.scope == self.target.scope)
        self.controller = identifier(control.configuration.get('billingControllerId'))
        self.sizes = machine_sizes(control.configuration)
        self.clock = clock or (lambda: time.time_ns() // 1000)

    def _get(self, path, api):
        status, _, value = self.c.azure.call('GET', path + api)
        require(type(status) is int and status in (200, 404))
        if status == 404: return None
        require(isinstance(value, dict) and same_resource(value.get('id'), path) and value.get('location') == self.target.location
                and isinstance(value.get('properties'), dict))
        return value

    @staticmethod
    def _owner(value, record):
        tags = value.get('tags')
        require(isinstance(tags, dict) and tags.get('product') == 'EditorLM' and tags.get('ownerId') == record['userId']
                and tags.get('workspaceId') == record['workspaceId'])

    def collect(self, user):
        user = identifier(user)
        with self.c.lock:
            record = deepcopy(self.c.read(user))
        require(isinstance(record, dict) and record.get('userId') == user)
        state = registration_state(record, self.controller)
        binding = state['current']
        require(binding is not None)
        result = {k: binding[k] for k in ('account_id', 'workspace_id', 'instance_id')}
        result.update(binding_revision=binding['revision'], resources=[empty(role) for role in ROLES])
        compute = record.get('billingCompute')
        # A registration in flight can change the physical incarnation. Retain
        # the gap rather than attach that observation to the wrong binding.
        if state['pending'] is not None or not isinstance(compute, dict) or compute.get('instanceId') != binding['instance_id']:
            return result
        name = machine_name(record,self.c.configuration)
        root = self.target.scope + '/providers/Microsoft.Compute/'
        vm_id = root + 'virtualMachines/' + name
        vm = None
        try:
            vm = self._get(vm_id, VM_API)
            if vm is None: result['resources'][0] = empty('machine', 'absent')
            else:
                self._owner(vm, record)
                require(vm['tags'].get('billingInstanceId') == compute['instanceId'])
                properties = vm['properties']; physical = identifier(properties.get('vmId'))
                require(physical == compute.get('azureVmId'))
                sku = properties.get('hardwareProfile', {}).get('vmSize')
                resource = next((key for key, value in self.sizes.items() if value == sku), None)
                require(resource is not None)
                statuses = properties.get('instanceView', {}).get('statuses', [])
                require(isinstance(statuses, list) and all(isinstance(s, dict) for s in statuses))
                powers = [s['code'][11:] for s in statuses if isinstance(s.get('code'), str) and s['code'].startswith('PowerState/')]
                power = powers[0] if len(powers) == 1 and powers[0] in ('running','deallocated','stopped','starting','stopping','deallocating') else 'unknown'
                result['resources'][0] = empty('machine', 'present') | dict(physical_id=physical, provider_sku=sku,
                    region=self.target.location, resource=resource, power=power)
        except Exception:
            # Metadata failure cannot stop the financial meter or authorize a
            # lifecycle transition. It remains visible as an unmeasured gap.
            vm = None
        for index, role, suffix in ((1, 'os_disk', '-os'), (2, 'documents_disk', '-data')):
            try:
                disk_id = documents_disk_id(record,self.c.configuration) if role == 'documents_disk' else root + 'disks/' + name + suffix
                disk = self._get(disk_id, DISK_API)
                if disk is None:
                    result['resources'][index] = empty(role, 'absent')
                    continue
                properties = disk['properties']
                physical = identifier(properties.get('uniqueId'))
                require(not disk.get('managedByExtended') and type(properties.get('maxShares', 1)) is int and properties.get('maxShares', 1) == 1)
                if role == 'documents_disk':
                    self._owner(disk, record)
                    pinned = record.get('diskUniqueId') or compute.get('azureDiskUniqueId')
                    require(physical == pinned and (record.get('diskId') is None or same_resource(record['diskId'], disk_id)))
                    require(not disk.get('managedBy') or same_resource(disk['managedBy'], vm_id))
                else:
                    link = (vm or {}).get('properties', {}).get('storageProfile', {}).get('osDisk', {})
                    attached = (isinstance(link, dict) and isinstance(link.get('managedDisk'), dict)
                                and same_resource(link['managedDisk'].get('id'), disk_id) and same_resource(disk.get('managedBy'), vm_id))
                    if not attached: self._owner(disk, record)
                    require(not disk.get('managedBy') or same_resource(disk['managedBy'], vm_id))
                capacity = properties.get('diskSizeGB'); sku = disk.get('sku', {}).get('name')
                require(type(capacity) is int and 1 <= capacity <= 2147483647
                        and isinstance(sku, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,119}', sku))
                result['resources'][index] = empty(role, 'present') | dict(physical_id=physical, provider_sku=sku,
                    region=self.target.location, capacity_gib=capacity)
            except Exception:
                pass
        if result['resources'][0]['power'] == 'running' and result['resources'][2]['state'] == 'present':
            from workspace_disk_usage import current
            result['resources'][2]['used_bytes'] = current(record, result['resources'][2], self.clock())
        with self.c.lock:
            current = self.c.read(user)
            require(isinstance(current, dict) and all(current.get(k) == record.get(k) for k in CONTEXT))
        return result
