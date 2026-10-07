"""Render the control identity's workspace role; this never grants access."""
import json
import sys
from pathlib import Path

SCOPE = '/subscriptions/0066c9e7-8dbb-4ceb-b33a-4db95c4e89ce/resourceGroups/rg-editorlm-cloud-pilot'


def definition():
    return {
        'Name': 'EditorLM Workspace Provisioner',
        'IsCustom': True,
        'Description': 'Create and operate private EditorLM workspace VMs; retain document disks. No IAM, public IP, firewall or secret-store administration.',
        'Actions': [
            'Microsoft.Resources/subscriptions/resourceGroups/read',
            'Microsoft.Resources/deployments/read',
            'Microsoft.Resources/deployments/write',
            'Microsoft.Resources/deployments/validate/action',
            'Microsoft.Resources/deployments/operations/read',
            'Microsoft.Compute/virtualMachines/read',
            'Microsoft.Compute/virtualMachines/write',
            'Microsoft.Compute/virtualMachines/delete',
            'Microsoft.Compute/virtualMachines/start/action',
            'Microsoft.Compute/virtualMachines/deallocate/action',
            'Microsoft.Compute/virtualMachines/restart/action',
            'Microsoft.Compute/virtualMachines/runCommand/action',
            'Microsoft.Compute/virtualMachines/instanceView/read',
            'Microsoft.Compute/virtualMachines/extensions/read',
            'Microsoft.Compute/virtualMachines/extensions/write',
            'Microsoft.Compute/virtualMachines/extensions/delete',
            'Microsoft.Compute/disks/read',
            'Microsoft.Compute/disks/write',
            'Microsoft.Compute/galleries/read',
            'Microsoft.Compute/galleries/images/read',
            'Microsoft.Compute/galleries/images/versions/read',
            'Microsoft.Compute/images/read',
            'Microsoft.Network/networkInterfaces/read',
            'Microsoft.Network/networkInterfaces/write',
            'Microsoft.Network/networkInterfaces/delete',
            'Microsoft.Network/networkInterfaces/join/action',
            'Microsoft.Network/virtualNetworks/read',
            'Microsoft.Network/virtualNetworks/subnets/read',
            'Microsoft.Network/virtualNetworks/subnets/join/action',
        ],
        'NotActions': [], 'DataActions': [], 'NotDataActions': [],
        'AssignableScopes': [SCOPE],
    }


if __name__ == '__main__':
    Path(sys.argv[1]).write_text(json.dumps(definition(), indent=2) + '\n', encoding='utf-8')
