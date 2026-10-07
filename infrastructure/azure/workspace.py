"""Render one isolated, image-backed workspace; operator provisioning until RBAC is granted."""
import json
from pathlib import Path
import sys
from foundation import resource

def template():
    name = "[parameters('workspaceName')]"
    nic = "[concat(parameters('workspaceName'), '-nic')]"
    disk = "[concat(parameters('workspaceName'), '-data')]"
    nic_id = "[resourceId('Microsoft.Network/networkInterfaces', concat(parameters('workspaceName'), '-nic'))]"
    disk_id = "[resourceId('Microsoft.Compute/disks', concat(parameters('workspaceName'), '-data'))]"
    return {
        '$schema': 'https://schema.management.azure.com/schemas/2019-04-01/deploymentTemplate.json#',
        'contentVersion': '1.0.0.0',
        'parameters': {
            'workspaceName': {'type': 'string', 'minLength': 6, 'maxLength': 40},
            'imageVersionId': {'type': 'string'},
            'sshPublicKey': {'type': 'string', 'minLength': 30},
            'ownerId': {'type': 'string', 'minLength': 36, 'maxLength': 36},
            'workspaceId': {'type': 'string', 'minLength': 36, 'maxLength': 36},
        },
        'resources': [
            resource('Compute/disks', disk, {
                'creationData': {'createOption': 'Empty'}, 'diskSizeGB': 16,
                'networkAccessPolicy': 'DenyAll', 'publicNetworkAccess': 'Disabled',
            }, sku={'name': 'StandardSSD_LRS'}),
            resource('Network/networkInterfaces', nic, {
                'ipConfigurations': [{'name': 'private', 'properties': {
                    'privateIPAllocationMethod': 'Dynamic',
                    'subnet': {'id': "[resourceId('Microsoft.Network/virtualNetworks/subnets', 'editorlm-vnet', 'workspaces')]"},
                }}],
            }),
            resource('Compute/virtualMachines', name, {
                'hardwareProfile': {'vmSize': 'Standard_D4as_v5'},
                'storageProfile': {
                    'imageReference': {'id': "[parameters('imageVersionId')]"},
                    'osDisk': {'name': "[concat(parameters('workspaceName'), '-os')]", 'createOption': 'FromImage',
                               'diskSizeGB': 64, 'deleteOption': 'Delete', 'managedDisk': {'storageAccountType': 'StandardSSD_LRS'}},
                    'dataDisks': [{'lun': 0, 'name': disk, 'createOption': 'Attach', 'deleteOption': 'Detach',
                                   'managedDisk': {'id': disk_id}}],
                },
                'osProfile': {
                    'computerName': name, 'adminUsername': 'editorlmadmin',
                    'customData': "[base64('#!/bin/bash\nset -euo pipefail\nbash /opt/editorlm/provision/home.sh\n')]",
                    'linuxConfiguration': {'disablePasswordAuthentication': True, 'ssh': {'publicKeys': [{
                        'path': '/home/editorlmadmin/.ssh/authorized_keys', 'keyData': "[parameters('sshPublicKey')]",
                    }]}},
                },
                'networkProfile': {'networkInterfaces': [{'id': nic_id, 'properties': {'deleteOption': 'Delete'}}]},
                'securityProfile': {'securityType': 'TrustedLaunch', 'uefiSettings': {'secureBootEnabled': True, 'vTpmEnabled': True}},
                'diagnosticsProfile': {'bootDiagnostics': {'enabled': True}},
            }, [nic_id, disk_id], tags={'product': 'EditorLM', 'ownerId': "[parameters('ownerId')]", 'workspaceId': "[parameters('workspaceId')]"}),
        ],
    }

if __name__ == '__main__':
    Path(sys.argv[1]).write_text(json.dumps(template(), indent=2)+'\n')
