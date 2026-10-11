"""Render the control identity's workspace role; this never grants access."""
import json
import sys
from pathlib import Path
from uuid import UUID
from workspace_target import target

SCOPE = '/subscriptions/0066c9e7-8dbb-4ceb-b33a-4db95c4e89ce/resourceGroups/rg-editorlm-cloud-pilot'


def definition(configuration=None):
    scope = target(configuration).scope
    return {
        'Name': 'EditorLM Test Workspace Provisioner' if scope != SCOPE else 'EditorLM Workspace Provisioner',
        'IsCustom': True,
        'Description': 'Create and operate private EditorLM workspace VMs; retain document disks. No storage data, IAM, public IP, firewall or secret-store administration.',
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
        'NotActions': [],
        'DataActions': [],
        'NotDataActions': [],
        'AssignableScopes': [scope],
    }


def transfer_bindings(principal):
    """Render separately applied bindings; never broaden the existing RG role."""
    if str(UUID(principal)) != principal:
        raise ValueError('controller_principal_invalid')
    account = SCOPE + '/providers/Microsoft.Storage/storageAccounts/editorlmtransfers'
    return [
        {'principalId': principal, 'principalType': 'ServicePrincipal', 'scope': account,
         'roleDefinitionId': 'db58b8e5-c6ad-4a2a-8342-4190687cbf4a'},  # Storage Blob Delegator
        {'principalId': principal, 'principalType': 'ServicePrincipal',
         'scope': account + '/blobServices/default/containers/transfers',
         'roleDefinitionId': 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'},  # Storage Blob Data Contributor
    ]


if __name__ == '__main__':
    value = transfer_bindings(sys.argv[3]) if len(sys.argv) == 4 and sys.argv[2] == '--transfer-bindings' else definition()
    Path(sys.argv[1]).write_text(json.dumps(value, indent=2) + '\n', encoding='utf-8')
