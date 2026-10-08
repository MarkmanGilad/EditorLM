"""Render the temporary image builder; no identity, public IP or customer data."""
import base64
import json
from pathlib import Path
import sys
from foundation import resource, rid

nic = rid('Network/networkInterfaces', 'editorlm-image-builder-nic')
vm = resource('Compute/virtualMachines', 'editorlm-image-builder', {
    'hardwareProfile': {'vmSize': 'Standard_D2as_v5'},
    'storageProfile': {
        'imageReference': {'publisher': 'Canonical', 'offer': 'ubuntu-24_04-lts', 'sku': 'server', 'version': 'latest'},
        'osDisk': {'name': 'editorlm-image-builder-os', 'createOption': 'FromImage', 'diskSizeGB': 64,
            'deleteOption': 'Delete', 'managedDisk': {'storageAccountType': 'StandardSSD_LRS'}}},
    'osProfile': {'computerName': 'editorlm-builder', 'adminUsername': 'editorlmadmin',
        'linuxConfiguration': {'disablePasswordAuthentication': True,
            'ssh': {'publicKeys': [{'path': '/home/editorlmadmin/.ssh/authorized_keys', 'keyData': "[parameters('sshPublicKey')]"}]}}},
    'networkProfile': {'networkInterfaces': [{'id': nic, 'properties': {'deleteOption': 'Delete'}}]},
    'securityProfile': {'securityType': 'TrustedLaunch', 'uefiSettings': {'secureBootEnabled': True, 'vTpmEnabled': True}},
    'diagnosticsProfile': {'bootDiagnostics': {'enabled': True}},
}, [nic])
template = {'$schema': 'https://schema.management.azure.com/schemas/2019-04-01/deploymentTemplate.json#',
    'contentVersion': '1.0.0.0', 'parameters': {'sshPublicKey': {'type': 'string', 'minLength': 30}},
    'resources': [resource('Network/networkInterfaces', 'editorlm-image-builder-nic', {
        'ipConfigurations': [{'name': 'primary', 'properties': {'privateIPAllocationMethod': 'Dynamic',
            'subnet': {'id': "[resourceId('Microsoft.Network/virtualNetworks/subnets', 'editorlm-vnet', 'workspaces')]"}}}]}), vm]}
Path(sys.argv[1]).write_text(json.dumps(template, indent=2) + '\n')