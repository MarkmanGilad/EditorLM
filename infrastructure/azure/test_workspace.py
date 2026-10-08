"""Deployment contract checks for per-workspace storage and isolation."""
import unittest
from workspace import template

class WorkspaceContractTests(unittest.TestCase):
    def setUp(self):
        self.resources = {resource['type']: resource for resource in template()['resources']}

    def test_document_disk_is_16_gib_and_detached_when_vm_is_deleted(self):
        disk = self.resources['Microsoft.Compute/disks']
        self.assertEqual(disk['properties']['diskSizeGB'], 16)
        self.assertEqual(disk['sku']['name'], 'StandardSSD_LRS')
        vm = self.resources['Microsoft.Compute/virtualMachines']['properties']
        self.assertEqual(vm['hardwareProfile']['vmSize'], 'Standard_D4as_v5')
        self.assertEqual(vm['storageProfile']['dataDisks'][0]['deleteOption'], 'Detach')
        self.assertEqual(vm['storageProfile']['dataDisks'][0]['lun'], 0)
        self.assertEqual(vm['storageProfile']['osDisk']['diskSizeGB'], 64)

    def test_workspace_has_no_public_address_or_azure_identity(self):
        vm = self.resources['Microsoft.Compute/virtualMachines']
        self.assertNotIn('identity', vm)
        ip = self.resources['Microsoft.Network/networkInterfaces']['properties']['ipConfigurations'][0]['properties']
        self.assertNotIn('publicIPAddress', ip)
        self.assertIn("'workspaces'", ip['subnet']['id'])
        self.assertTrue(vm['properties']['osProfile']['linuxConfiguration']['disablePasswordAuthentication'])

    def test_data_disk_has_no_public_export_path(self):
        disk = self.resources['Microsoft.Compute/disks']['properties']
        self.assertEqual(disk['networkAccessPolicy'], 'DenyAll')
        self.assertEqual(disk['publicNetworkAccess'], 'Disabled')

    def test_image_boot_is_trusted_and_user_bootstrap_has_no_credentials(self):
        vm = self.resources['Microsoft.Compute/virtualMachines']['properties']
        self.assertEqual(vm['securityProfile'], {'securityType': 'TrustedLaunch',
            'uefiSettings': {'secureBootEnabled': True, 'vTpmEnabled': True}})
        self.assertIn('/opt/editorlm/provision/home.sh', vm['osProfile']['customData'])
        self.assertNotIn('token', vm['osProfile']['customData'].lower())

if __name__ == '__main__':
    unittest.main()
