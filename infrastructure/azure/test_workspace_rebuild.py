"""Retained-disk ownership, crash reconciliation and isolated target boundaries."""
import base64
import copy
import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import Mock

from workspace import template
from workspace_control import Azure, Control, Fault, Verify, checked_configuration
from workspace_rebuild import Rebuild, disk_binding_script
from workspace_target import target
from test_workspace_control import configuration, USER, OTHER, EMAIL, TOKEN


def test_configuration():
    value = {**configuration(), 'deploymentTarget': 'dedicated-test', 'archiveAfterSeconds': 3600,
             'archiveTestUsers': [USER], 'machineLimit': 3}
    t = target(value)
    value['imageVersionId'] = t.scope + '/providers/Microsoft.Compute/galleries/' + t.gallery + '/images/editorlmWorkspace/versions/2.6.48'
    return value


class TargetTests(unittest.TestCase):
    def test_cross_target_image_and_unknown_target_rejected(self):
        checked_configuration(test_configuration())
        for change in ({'imageVersionId': configuration()['imageVersionId']}, {'deploymentTarget': 'unknown'},
                       {'allowedEmails': []}, {'transferStorageAccount': 'productionstorage'},
                       {'updateTestUsers': [False]}, {'updateTestUsers': []}):
            with self.assertRaises(ValueError): checked_configuration({**test_configuration(), **change})

    def test_target_scope_rejected_before_identity_or_network(self):
        azure = Azure(test_configuration()); azure.http = Mock()
        with self.assertRaisesRegex(Fault, 'azure_scope_invalid'):
            azure.call('DELETE', target().scope + '/providers/Microsoft.Compute/virtualMachines/editorlm-ws-12345678')
        azure.http.call.assert_not_called()

    def test_test_allowlist_checked_before_billing(self):
        http = Mock(); http.call.return_value = (200, {}, {'id': USER, 'email': 'unknown@example.com', 'email_confirmed_at': 'yes'})
        with self.assertRaises(Fault): Verify(test_configuration(), http).identity(TOKEN)
        self.assertEqual(http.call.call_count, 1)

    def test_restore_template_has_no_disk_creation_or_formatting(self):
        disk = target(test_configuration()).scope + '/providers/Microsoft.Compute/disks/editorlm-ws-12345678-data'
        rendered = template(existing_disk=disk, filesystem_uuid=USER)
        self.assertFalse(any(r['type'] == 'Microsoft.Compute/disks' for r in rendered['resources']))
        vm = rendered['resources'][-1]
        data = vm['properties']['storageProfile']['dataDisks'][0]
        self.assertEqual(data['managedDisk']['id'], disk); self.assertEqual(data['deleteOption'], 'Detach')
        script = base64.b64decode(vm['properties']['osProfile']['customData']).decode()
        self.assertNotIn('mkfs', script); self.assertNotIn('home.sh', script)
        self.assertNotIn('profile.py', script); self.assertNotIn('enable --now', script)
        self.assertLess(script.index(USER), script.index('mount /srv/editorlm'))


class RebuildTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.azure = Azure(test_configuration()); self.azure.call = Mock(); self.azure.vm = Mock()
        self.c = Control(test_configuration(), self.tmp.name, verifier=Mock(), azure=self.azure, coder=Mock(), storage=Mock())
        self.c.verified_workspace = Mock()
        scope = self.azure.scope
        self.r = {'userId': USER, 'email': EMAIL, 'workspaceId': OTHER, 'vmName': 'editorlm-ws-12345678',
                  'diskContract': 1, 'generation': 1, 'diskUniqueId': USER, 'filesystemUuid': OTHER,
                  'diskId': scope + '/providers/Microsoft.Compute/disks/editorlm-ws-12345678-data',
                  'lifecycle': 'sleeping', 'status': 'pending', 'bootstrapped': True,
                  'sleepingSince': time.time() - 7200, 'computeOwnerId': USER, 'bridgeKeyHash': 'a'*64}
        self.vm_id = scope + '/providers/Microsoft.Compute/virtualMachines/' + self.r['vmName']
        self.disk = {'id': self.r['diskId'], 'managedBy': self.vm_id, 'tags': {'ownerId': USER, 'workspaceId': OTHER},
                     'properties': {'uniqueId': USER, 'provisioningState': 'Succeeded', 'diskState': 'Attached'}}
        self.vm = {'tags': {'ownerId': USER, 'workspaceId': OTHER}, 'properties': {'vmId': OTHER,
            'instanceView': {'statuses': [{'code': 'PowerState/deallocated'}]},
            'storageProfile': {'dataDisks': [{'lun': 0, 'deleteOption': 'Detach', 'managedDisk': {'id': self.r['diskId']}}],
                'osDisk': {'deleteOption': 'Delete', 'managedDisk': {'id': scope + '/providers/Microsoft.Compute/disks/' + self.r['vmName'] + '-os'}}},
            'networkProfile': {'networkInterfaces': [{'id': scope + '/providers/Microsoft.Network/networkInterfaces/' + self.r['vmName'] + '-nic', 'properties': {'deleteOption': 'Delete'}}]}}}
        self.azure.vm.return_value = (200, {}, self.vm)
        self.azure.call.side_effect = lambda method, path, *args: (200, {}, copy.deepcopy(self.disk)) if path.startswith(self.r['diskId'] + '?') else ((202, {}, {}) if method == 'DELETE' else (404, {}, {}))
        self.c.save(self.r)

    def tearDown(self):
        self.c.executor.shutdown(); self.c.lifecycle_manager.executor.shutdown(); self.tmp.cleanup()

    def test_deletion_intent_survives_lost_response_and_reconciles_without_disk_delete(self):
        self.assertFalse(self.c.rebuild.archive(USER))
        saved = self.c.read(USER); self.assertEqual(saved['lifecycle'], 'archiving')
        self.assertEqual(saved['operation']['vmId'], OTHER)
        self.azure.vm.return_value = (404, {}, {})
        self.disk['managedBy'] = None; self.disk['properties']['diskState'] = 'Unattached'
        self.assertTrue(self.c.rebuild.archive(USER))
        saved = self.c.read(USER)
        self.assertEqual(saved['lifecycle'], 'archived'); self.assertIsNone(saved['vmName'])
        self.assertEqual(saved['diskUniqueId'], USER)
        deletes = [c.args[1] for c in self.azure.call.call_args_list if c.args[0] == 'DELETE']
        self.assertEqual(deletes, [self.vm_id + '?api-version=2024-03-01'])

    def test_wrong_unique_disk_identity_stops_even_when_tags_match(self):
        self.disk['properties']['uniqueId'] = OTHER
        with self.assertRaises(Fault): self.c.rebuild.archive(USER)
        self.assertFalse(any(c.args[0] == 'DELETE' for c in self.azure.call.call_args_list))

    def test_reconciliation_uses_each_resource_providers_supported_api(self):
        original = self.azure.call.side_effect
        def strict(method, path, *args):
            expected = ('2024-03-02' if '/disks/' in path else
                        '2024-05-01' if '/networkInterfaces/' in path else '2024-03-01')
            if not path.endswith('?api-version=' + expected):
                return 400, {}, {'error': {'code': 'NoRegisteredProviderFound'}}
            return original(method, path, *args)
        self.azure.call.side_effect = strict
        self.assertFalse(self.c.rebuild.archive(USER))
        self.azure.vm.return_value = (404, {}, {})
        self.disk.pop('managedBy')
        self.disk['properties']['diskState'] = 'Unattached'
        self.assertTrue(self.c.rebuild.archive(USER))
        self.assertEqual(self.c.read(USER)['lifecycle'], 'archived')

    def test_unknown_power_or_provider_status_never_means_deleted(self):
        self.vm['properties']['instanceView']['statuses'] = []
        with self.assertRaises(Fault): self.c.rebuild.archive(USER)
        self.assertEqual(self.c.read(USER)['lifecycle'], 'sleeping')

    def test_replaced_vm_cannot_be_deleted_using_an_old_intent(self):
        self.c.rebuild.archive(USER)
        self.vm['properties']['vmId'] = USER
        self.azure.call.reset_mock()
        with self.assertRaises(Fault): self.c.rebuild.archive(USER)
        self.assertFalse(any(c.args[0] == 'DELETE' for c in self.azure.call.call_args_list))

    def test_login_during_archive_waits_and_does_not_create_competing_job(self):
        self.c.rebuild.archive(USER); self.c.verify.identity.return_value = (USER, EMAIL)
        self.c.executor.shutdown(); self.c.executor = Mock()
        result = self.c.prepare(TOKEN)
        self.assertEqual(result['status'], 'pending'); self.assertNotIn('url', result)
        self.c.executor.submit.assert_not_called()

    def test_active_transfer_and_operation_block_archive(self):
        self.c.transfers.records = Mock(return_value=[{'senderUserId': USER, 'status': 'awaiting_upload'}])
        self.assertFalse(self.c.rebuild.archive(USER))
        self.c.transfers.records.return_value = []
        self.r['operation'] = {'kind': 'update'}; self.c.save(self.r)
        self.assertFalse(self.c.rebuild.archive(USER))

    def test_legacy_and_unlisted_accounts_never_archived(self):
        self.r.pop('diskContract'); self.c.save(self.r)
        self.assertFalse(self.c.rebuild.archive(USER))
        self.r['diskContract'] = 1; self.c.save(self.r); self.c.configuration['archiveTestUsers'] = []
        self.assertFalse(self.c.rebuild.archive(USER)); self.azure.vm.assert_not_called()

    def test_retained_disk_guard_requires_persisted_identity_without_empty_documents(self):
        record = {**self.r, 'diskId': self.azure.scope + '/providers/Microsoft.Compute/disks/editorlm-ws-' + OTHER[:8] + '-data'}
        script = disk_binding_script(record, restore=True)
        self.assertIn('private_file(path)', script)
        self.assertIn('stat.S_ISREG(info.st_mode)', script)
        self.assertIn('filesystemUuid', script)
        self.assertNotIn('rm ', script); self.assertNotIn('mkfs', script)


if __name__ == '__main__': unittest.main()
