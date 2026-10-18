"""Real read-only inventory collector with synthetic ARM and Coder evidence."""
from copy import deepcopy
from concurrent.futures import Future
import json
import unittest
from unittest.mock import Mock

from test_workspace_billing import USER, WORKSPACE, INSTANCE, CONTROLLER
from test_workspace_billing_observer import ObservationTests
from workspace_billing import BillingStateError, BillingUnavailable
from workspace_closure_inventory import ClosureInventoryObserver, collection_path, COLLECTION_API, NIC_API
from workspace_billing_observer import VM_API, DISK_API
from workspace_billing_package import sources
from workspace_control import Azure, Fault
from pathlib import Path


class ClosureInventoryTests(unittest.TestCase):
    def setUp(self):
        self.fixture = ObservationTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        f = self.fixture
        f.reserve(); f.publish_vm(); f.observe()
        self.store, self.azure = f.store, f.store.azure
        self.os_id = f.root + 'Microsoft.Compute/disks/' + f.compute['vmName'] + '-os'
        self.nic_id = f.root + 'Microsoft.Network/networkInterfaces/' + f.compute['vmName'] + '-nic'
        f.vm['etag'] = 'vm-1'; f.disk['etag'] = 'data-1'
        f.vm['properties']['storageProfile']['osDisk'] = {'deleteOption': 'Delete', 'managedDisk': {'id': self.os_id}}
        f.vm['properties']['networkProfile'] = {'networkInterfaces': [{'id': self.nic_id, 'properties': {'deleteOption': 'Delete'}}]}
        self.os = {'id': self.os_id, 'location': 'israelcentral', 'etag': 'os-1', 'managedBy': f.vm_id,
                   'properties': {'provisioningState': 'Succeeded', 'diskSizeGB': 64, 'uniqueId': INSTANCE}}
        self.nic = {'id': self.nic_id, 'location': 'israelcentral', 'etag': 'nic-1', 'tags': {'product': 'EditorLM'},
                    'properties': {'provisioningState': 'Succeeded', 'resourceGuid': CONTROLLER, 'virtualMachine': {'id': f.vm_id},
                                   'ipConfigurations': [{'properties': {'subnet': {'id': f.root +
                                       'Microsoft.Network/virtualNetworks/editorlm-vnet/subnets/workspaces'}}}]}}
        self.azure.responses[self.os_id + DISK_API] = (200, self.os)
        self.azure.responses[self.nic_id + NIC_API] = (200, self.nic)
        self.items = []
        self.scan_calls = []
        self.scan_hook = lambda: None
        self.azure.list_billing_resources = self.collection
        self.refresh_collection()
        self.collector = ClosureInventoryObserver(self.store, f.observer)

    def refresh_collection(self):
        self.items = [{'id': value['id'], 'name': value['id'].rsplit('/', 1)[1],
                       'type': value['id'].split('/providers/')[1].rsplit('/', 1)[0],
                       'location': value['location'], 'tags': deepcopy(value.get('tags', {}))}
                      for _, (status, value) in self.azure.responses.items()
                      if status == 200 and value and '/providers/Microsoft.Resources/deployments/' not in value['id']]

    def collection(self, continuation):
        self.scan_calls.append(continuation)
        collection_path(continuation, self.azure.scope)
        self.scan_hook()
        if continuation is None:
            return 200, {}, {'value': deepcopy(self.items[:2]), 'nextLink': self.next_link()}
        return 200, {}, {'value': deepcopy(self.items[2:])}

    def next_link(self):
        return 'https://management.azure.com' + self.azure.scope + '/resources?api-version=' + COLLECTION_API + '&$skiptoken=a%2Bb%3D'

    def collect(self):
        return self.collector.collect(USER)

    def test_complete_inventory_checks_implicit_attachments_without_inventing_owner_tags(self):
        before = self.store.read(USER)
        result = self.collect()
        self.assertEqual(result['workspace_id'], WORKSPACE)
        self.assertEqual(result['binding_revision'], 1)
        self.assertEqual({r['kind'] for r in result['resources']}, {'workspace', 'vm', 'documents_disk', 'os_disk', 'network'})
        self.assertEqual(len(self.scan_calls), 4)
        self.assertEqual(result, self.collect())
        self.assertEqual(self.store.read(USER), before)
        self.assertEqual(len(result['evidence_sha256']), 64)
        self.assertNotIn('ipConfigurations', json.dumps(result))
        self.assertNotIn('osProfile', json.dumps(result))
        self.assertEqual(next(r['identity'] for r in result['evidence']['resources'] if r['kind']=='network'),CONTROLLER)

    def test_network_without_physical_identity_cannot_enter_a_deletion_inventory(self):
        self.nic['properties'].pop('resourceGuid')
        with self.assertRaises(BillingStateError):self.collect()

    def test_shared_foundation_and_other_accounts_never_enter_the_manifest(self):
        shared = {'id': self.fixture.root + 'Microsoft.Network/virtualNetworks/editorlm-vnet', 'name': 'editorlm-vnet',
                  'type': 'Microsoft.Network/virtualNetworks', 'tags': {'product': 'EditorLM'}}
        self.items += [shared, shared | {'id': self.fixture.root + 'Microsoft.Compute/disks/other-data',
            'name': 'other-data', 'type': 'Microsoft.Compute/disks', 'tags': {'ownerId': WORKSPACE}}]
        self.assertEqual(len(self.collect()['resources']), 5)

    def test_unexplained_owner_workspace_or_name_resources_make_inventory_incomplete(self):
        base = deepcopy(self.items)
        for tags, name in [({'ownerId': USER}, 'orphan'), ({'workspaceId': WORKSPACE}, 'orphan'),
                           ({}, self.fixture.compute['vmName'].upper() + '-EXTRA')]:
            self.items = base + [{'id': self.fixture.root + 'Microsoft.Compute/disks/' + name, 'name': name,
                                 'type': 'Microsoft.Compute/disks', 'tags': tags}]
            with self.assertRaises(BillingStateError): self.collect()

    def test_missing_duplicate_or_foreign_scope_collection_items_are_not_absence(self):
        base = deepcopy(self.items)
        for items in (base[1:], base + [base[0]], [base[0] | {'id': '/subscriptions/foreign/resource'}] + base[1:]):
            self.items = items
            with self.assertRaises(BillingStateError): self.collect()

    def test_unknown_paging_host_path_query_loop_and_error_never_become_complete_inventory(self):
        link = self.next_link()
        for bad in (link.replace('management.azure.com', 'attacker.invalid'), link.replace('/resources?', '/other?'),
                    link + '&api-version=' + COLLECTION_API, link + '#fragment', link.replace('a%2Bb%3D', '%0A'),
                    link.replace('$skiptoken', '$filter'), link.replace('https:', 'http:'),
                    link.replace('management.azure.com', 'management.azure.com:443')):
            with self.assertRaises(BillingStateError): collection_path(bad, self.azure.scope)
        self.azure.list_billing_resources = lambda _: (200, {}, {'value': [], 'nextLink': link})
        with self.assertRaises(BillingStateError): self.collect()
        self.azure.list_billing_resources = lambda _: (503, {}, {})
        with self.assertRaises(BillingStateError): self.collect()
        self.azure.list_billing_resources = Mock(side_effect=RuntimeError('synthetic secret'))
        with self.assertRaisesRegex(BillingUnavailable, '^closure_inventory_unavailable$'): self.collect()

    def test_foreign_os_disk_nic_or_shared_attachment_cannot_be_adopted(self):
        for item, key, value in ((self.os, 'managedBy', self.fixture.vm_id + '-other'),
                                 (self.os, 'managedByExtended', [self.fixture.vm_id]),
                                 (self.nic['properties'], 'virtualMachine', {'id': self.fixture.vm_id + '-other'}),
                                 (self.os, 'tags', {'ownerId': WORKSPACE})):
            old = deepcopy(item.get(key)); item[key] = value
            with self.assertRaises(BillingStateError): self.collect()
            if old is None: item.pop(key)
            else: item[key] = old

    def test_unexpected_public_address_subnet_or_extra_nic_is_rejected(self):
        ip = self.nic['properties']['ipConfigurations'][0]['properties']
        ip['publicIPAddress'] = {'id': 'unknown'}
        with self.assertRaises(BillingStateError): self.collect()
        ip.pop('publicIPAddress')
        ip['subnet']['id'] += '-foreign'
        with self.assertRaises(BillingStateError): self.collect()
        ip['subnet']['id'] = ip['subnet']['id'][:-8]
        self.fixture.vm['properties']['networkProfile']['networkInterfaces'].append({'id': self.nic_id + '-other'})
        with self.assertRaises(BillingStateError): self.collect()

    def test_missing_etag_pending_provider_and_unpinned_vm_fail_without_record_mutation(self):
        before = self.store.read(USER)
        self.fixture.vm.pop('etag')
        with self.assertRaises(BillingStateError): self.collect()
        self.fixture.vm['etag'] = 'vm-1'
        self.os['properties']['provisioningState'] = 'Updating'
        with self.assertRaises(BillingStateError): self.collect()
        self.os['properties']['provisioningState'] = 'Succeeded'
        before['billingCompute']['azureVmId'] = None
        before['billingCompute']['azureDiskUniqueId'] = None
        self.store.save_billing_fields(before, {'billingCompute'})
        saved = self.store.read(USER)
        with self.assertRaises(BillingStateError): self.collect()
        self.assertEqual(self.store.read(USER), saved)

    def test_azure_disks_without_etag_keep_unique_id_evidence(self):
        self.fixture.disk.pop('etag')
        self.os.pop('etag')
        result = self.collect()
        rows = {item['kind']: item for item in result['evidence']['resources']}
        self.assertIsNone(rows['documents_disk']['etag'])
        self.assertIsNone(rows['os_disk']['etag'])
        self.assertEqual(rows['documents_disk']['identity'], self.fixture.disk['properties']['uniqueId'])
        self.assertEqual(rows['os_disk']['identity'], self.os['properties']['uniqueId'])

    def test_record_or_provider_change_during_collection_cannot_authorize_inventory(self):
        def changed():
            record = self.store.read(USER)
            record['billingRegistration']['current']['expected_revision'] += 1
            record['billingRegistration']['current']['revision'] += 1
            self.store.save_billing_fields(record, {'billingRegistration'})
        self.scan_hook = changed
        with self.assertRaises(BillingStateError): self.collect()

    def test_background_job_and_operation_block_collection_before_provider_calls(self):
        self.store.jobs = {USER: Future()}
        with self.assertRaises(BillingStateError): self.collect()
        self.assertEqual(self.scan_calls, [])
        self.store.jobs[USER].set_result(None)
        record = self.store.read(USER); record['operation'] = {'kind': 'test'}; self.store.save(record)
        with self.assertRaises(BillingStateError): self.collect()
        self.assertEqual(self.scan_calls, [])

    def test_provider_resource_or_collection_changes_during_read_are_not_a_stable_snapshot(self):
        original = self.azure.call
        os_reads = []
        def changed(method, path):
            if path == self.os_id + DISK_API:
                os_reads.append(path)
                if len(os_reads) == 2: self.os['etag'] = 'os-replaced'
            return original(method, path)
        self.azure.call = changed
        with self.assertRaises(BillingStateError): self.collect()
        self.azure.call = original
        self.scan_calls.clear()
        def extra_resource():
            if len(self.scan_calls) == 3:
                self.items.append({'id': self.fixture.root + 'Microsoft.Compute/disks/orphan',
                    'name': 'orphan', 'type': 'Microsoft.Compute/disks', 'tags': {'ownerId': USER}})
        self.scan_hook = extra_resource
        with self.assertRaises(BillingStateError): self.collect()

    def test_verified_absence_with_retained_disk_preserves_documents_only(self):
        f = self.fixture
        for path in (f.vm_id + VM_API, self.os_id + DISK_API, self.nic_id + NIC_API):
            self.azure.responses[path] = (404, None)
        f.disk.pop('managedBy'); f.disk['properties']['diskState'] = 'Unattached'
        record = self.store.read(USER)
        record.update(diskContract=1, diskId=f.disk_id, diskUniqueId=USER, filesystemUuid=WORKSPACE)
        self.store.save(record)
        self.refresh_collection()
        result = self.collect()
        self.assertEqual({r['kind'] for r in result['resources']}, {'workspace', 'documents_disk'})
        self.azure.responses[self.os_id + DISK_API] = (200, self.os)
        self.refresh_collection()
        with self.assertRaises(BillingStateError): self.collect()

    def test_only_the_scoped_get_method_accepts_encoded_continuation_queries(self):
        azure = Azure({'deploymentTarget': 'dedicated-test'})
        self.addCleanup(azure.http.session.close)
        azure._management_request = Mock(return_value=(200, {}, {'value': []}))
        azure.list_billing_resources(self.next_link())
        self.assertEqual(azure._management_request.call_args.args, ('GET', collection_path(self.next_link(), azure.scope)))
        with self.assertRaises(Fault): azure.call('DELETE', collection_path(self.next_link(), azure.scope))
        azure.target = None
        with self.assertRaises(Fault): azure.list_billing_resources()
        self.assertEqual(azure._management_request.call_count, 1)

    def test_controller_package_contains_collector_via_runtime_import(self):
        self.assertIn('workspace_closure_inventory.py', sources(Path(__file__).parent))


if __name__ == '__main__': unittest.main()
