from copy import deepcopy
import unittest
from uuid import uuid4

import test_workspace_billing_observer as physical
from test_workspace_billing import USER
from workspace_billing_observer import VM_API, DISK_API
from workspace_resource_cost_observer import ResourceCostObserver


class ResourceCostObserverTests(unittest.TestCase):
    def setUp(self):
        self.f = physical.ObservationTests(methodName='runTest')
        self.f.setUp(); self.addCleanup(self.f.doCleanups)
        self.f.reserve(); self.f.publish_vm(); self.f.meter.tick(USER)
        self.f.disk['sku'] = {'name': 'Synthetic_Data'}
        self.os_id = self.f.root + 'Microsoft.Compute/disks/editorlm-ws-' + self.f.store.read(USER)['workspaceId'][:8] + '-os'
        self.os = dict(id=self.os_id, location='israelcentral', managedBy=self.f.vm_id, sku={'name': 'Synthetic_OS'},
                       tags=deepcopy(self.f.vm['tags']), properties=dict(uniqueId=str(uuid4()), diskSizeGB=64, provisioningState='Succeeded'))
        self.f.vm['properties']['storageProfile']['osDisk'] = {'managedDisk': {'id': self.os_id}}
        self.f.store.azure.responses[self.os_id + DISK_API] = (200, self.os)
        self.observer = ResourceCostObserver(self.f.store)

    def test_samples_actual_machine_and_disks_without_touching_billing_or_requesting_guest(self):
        before = deepcopy(self.f.store.read(USER))
        self.f.store.azure.calls.clear()
        self.f.store.coder.call.reset_mock()
        value = self.observer.collect(USER)
        self.assertEqual([r['state'] for r in value['resources']], ['present'] * 3)
        self.assertEqual(value['resources'][0]['resource'], 'standard')
        self.assertEqual(value['resources'][0]['provider_sku'], 'Standard_D2as_v5')
        self.assertEqual(value['resources'][1]['capacity_gib'], 64)
        self.assertIsNone(value['resources'][2]['used_bytes'])
        self.assertEqual(self.f.store.read(USER), before)
        self.assertEqual(len(self.f.store.azure.calls), 3)
        self.f.store.coder.call.assert_not_called()

    def test_deallocated_and_archived_machine_do_not_hide_retained_disk(self):
        self.f.vm['properties']['instanceView']['statuses'] = [{'code': 'PowerState/deallocated'}]
        self.assertEqual(self.observer.collect(USER)['resources'][0]['power'], 'deallocated')
        self.f.store.azure.responses[self.f.vm_id + VM_API] = (404, None)
        self.f.store.azure.responses[self.os_id + DISK_API] = (404, None)
        self.f.disk.pop('managedBy')
        value = self.observer.collect(USER)
        self.assertEqual([r['state'] for r in value['resources']], ['absent', 'absent', 'present'])
        self.assertEqual(value['resources'][2]['capacity_gib'], 16)

    def test_unavailable_foreign_or_changed_identity_is_unknown_not_zero_cost(self):
        self.f.vm['properties']['vmId'] = str(uuid4())
        self.f.disk['properties']['uniqueId'] = str(uuid4())
        self.os['tags']['ownerId'] = str(uuid4())
        self.assertEqual([r['state'] for r in self.observer.collect(USER)['resources']], ['unknown'] * 3)
        self.f.store.azure.unavailable = True
        value = self.observer.collect(USER)
        self.assertTrue(all(r['physical_id'] is None and r['state'] == 'unknown' for r in value['resources']))

    def test_resource_changes_during_read_reject_the_mixed_snapshot(self):
        original = self.f.store.azure.call
        def changed(method, path):
            result = original(method, path)
            record = self.f.store.read(USER)
            record['billingCompute']['diskGiB'] = 32
            self.f.store.save_billing_fields(record, {'billingCompute'})
            return result
        self.f.store.azure.call = changed
        with self.assertRaisesRegex(ValueError, 'resource_cost_evidence_invalid'): self.observer.collect(USER)


if __name__ == '__main__': unittest.main()
