"""Deployment contract checks for per-workspace storage and isolation."""
import base64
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
        self.assertEqual(vm['hardwareProfile']['vmSize'], 'Standard_D2as_v5')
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

    def test_credit_template_preserves_incarnation_and_uses_explicit_sku_and_disk(self):
        billing={'instanceId':'bc000000-0000-4000-8000-000000000003','vmSize':'Standard_D2as_v5','diskGiB':32}
        rendered={item['type']:item for item in template(billing=billing)['resources']}
        vm=rendered['Microsoft.Compute/virtualMachines']; disk=rendered['Microsoft.Compute/disks']
        self.assertEqual(vm['tags']['billingInstanceId'],billing['instanceId'])
        self.assertEqual(disk['tags'],vm['tags'])
        self.assertEqual(vm['properties']['hardwareProfile']['vmSize'],billing['vmSize'])
        self.assertEqual(disk['properties']['diskSizeGB'],32)
        self.assertEqual(vm['properties']['storageProfile']['dataDisks'][0]['deleteOption'],'Detach')
        self.assertNotIn('billingInstanceId',self.resources['Microsoft.Compute/virtualMachines']['tags'])

    def test_credit_template_cannot_silently_fall_back_from_invalid_configuration(self):
        valid={'instanceId':'bc000000-0000-4000-8000-000000000003','vmSize':'Standard_D2as_v5','diskGiB':32}
        for billing in ({},valid|{'instanceId':'bad'},valid|{'diskGiB':True},valid|{'vmSize':'../../other'},valid|{'extra':1}):
            with self.assertRaises(ValueError): template(billing=billing)

    def test_credit_first_boot_closes_admission_before_home_initialization_or_disk_mount(self):
        billing={'instanceId':'bc000000-0000-4000-8000-000000000003','vmSize':'Standard_D2as_v5','diskGiB':32}
        from test_workspace_disk_bootstrap import RECORD
        for restore in (False,True):
            args={'existing_disk':RECORD['diskId'],'filesystem_uuid':RECORD['filesystemUuid']} if restore else {}
            vm=next(r for r in template(billing=billing,**args)['resources'] if r['type']=='Microsoft.Compute/virtualMachines')
            script=base64.b64decode(vm['properties']['osProfile']['customData']).decode()
            self.assertLess(script.index('ConditionPathExists=/run/editorlm-admission/permit'),
                script.index('mountpoint -q /srv/editorlm' if restore else 'bash /opt/editorlm/provision/home.sh'))
            self.assertLess(script.index('systemctl daemon-reload'),script.index('systemctl stop editorlm-editor editorlm-agent'))
            if restore:self.assertNotIn('home.sh',script)

if __name__ == '__main__':
    unittest.main()
