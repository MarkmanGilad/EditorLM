"""Render one isolated workspace with retained document storage."""
import json
import base64
import re
from pathlib import Path
import sys
from foundation import resource
from uuid import UUID

WORKSPACE_SIZE = 'Standard_D2as_v5'

def template(*, billing=None, existing_disk=None, filesystem_uuid=None):
    restoring = existing_disk is not None
    if (existing_disk is None) != (filesystem_uuid is None):
        raise ValueError('workspace_restore_disk_invalid')
    if restoring:
        if (not isinstance(existing_disk, str) or not re.fullmatch(
                r'/subscriptions/[a-f0-9-]{36}/resourceGroups/[A-Za-z0-9_.()-]+/providers/Microsoft.Compute/disks/editorlm-ws-[a-f0-9]{8}-data', existing_disk)
                or not isinstance(filesystem_uuid, str)):
            raise ValueError('workspace_restore_disk_invalid')
        try:
            valid = str(UUID(filesystem_uuid)) == filesystem_uuid
        except ValueError:
            valid = False
        if not valid:
            raise ValueError('workspace_restore_disk_invalid')
    if billing is not None:
        if (not isinstance(billing, dict) or set(billing) != {'instanceId', 'vmSize', 'diskGiB'}
                or not isinstance(billing['instanceId'], str)
                or not isinstance(billing['vmSize'], str) or not re.fullmatch(r'Standard_[A-Za-z0-9_]{2,60}', billing['vmSize'])
                or type(billing['diskGiB']) is not int or not 1 <= billing['diskGiB'] <= 2147483647):
            raise ValueError('workspace_billing_template_invalid')
        try:
            valid = str(UUID(billing['instanceId'])) == billing['instanceId']
        except ValueError:
            valid = False
        if not valid:
            raise ValueError('workspace_billing_template_invalid')
    name = "[parameters('workspaceName')]"
    nic = "[concat(parameters('workspaceName'), '-nic')]"
    disk = "[concat(parameters('workspaceName'), '-data')]"
    nic_id = "[resourceId('Microsoft.Network/networkInterfaces', concat(parameters('workspaceName'), '-nic'))]"
    disk_id = "[resourceId('Microsoft.Compute/disks', concat(parameters('workspaceName'), '-data'))]"
    rendered = {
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
            }, sku={'name': 'StandardSSD_LRS'}, tags={'product': 'EditorLM', 'ownerId': "[parameters('ownerId')]", 'workspaceId': "[parameters('workspaceId')]"}),
            resource('Network/networkInterfaces', nic, {
                'ipConfigurations': [{'name': 'private', 'properties': {
                    'privateIPAllocationMethod': 'Dynamic',
                    'subnet': {'id': "[resourceId('Microsoft.Network/virtualNetworks/subnets', 'editorlm-vnet', 'workspaces')]"},
                }}],
            }),
            resource('Compute/virtualMachines', name, {
                'hardwareProfile': {'vmSize': WORKSPACE_SIZE},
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
    if billing is not None:
        # This optional fresh-provisioning contract is selected only by the
        # admitted credit path. Legacy templates do not imply a credit price.
        resources = {item['type']: item for item in rendered['resources']}
        vm = resources['Microsoft.Compute/virtualMachines']
        vm['tags']['billingInstanceId'] = billing['instanceId']
        vm['properties']['hardwareProfile']['vmSize'] = billing['vmSize']
        data = resources['Microsoft.Compute/disks']
        data['properties']['diskSizeGB'] = billing['diskGiB']
        data['tags'] = dict(vm['tags'])
        from workspace_billing_guest import admission_script
        bootstrap = '#!/bin/bash\nset -euo pipefail\n' + admission_script()
        bootstrap += 'bash /opt/editorlm/provision/home.sh\n'
        vm['properties']['osProfile']['customData'] = base64.b64encode(bootstrap.encode()).decode()
    if restoring:
        # Shared Azure restore contract: reference the retained disk, never
        # redeclare it as an Empty disk, and keep software/agent startup fenced.
        rendered['resources'] = [item for item in rendered['resources'] if item['type'] != 'Microsoft.Compute/disks']
        vm = rendered['resources'][-1]
        vm['dependsOn'] = [nic_id]
        data = vm['properties']['storageProfile']['dataDisks'][0]
        data['name'] = existing_disk.rsplit('/', 1)[1]
        data['managedDisk']['id'] = existing_disk
        bootstrap = '''#!/bin/bash
set -euo pipefail
systemctl stop editorlm-editor editorlm-agent
DATA=/dev/disk/azure/scsi1/lun0
for attempt in $(seq 1 60); do [ -b "$DATA" ] && break; sleep 2; done
test "$(blkid -s TYPE -o value "$DATA")" = ext4
test "$(blkid -s UUID -o value "$DATA")" = '__UUID__'
# Do not run the fresh-home initializer or start the editor on retained data.
id editorlm >/dev/null
install -d -m 0755 /srv/editorlm
grep -q 'UUID=__UUID__ ' /etc/fstab || printf 'UUID=__UUID__ /srv/editorlm ext4 defaults,nodev,nosuid 0 2\\n' >> /etc/fstab
mountpoint -q /srv/editorlm || mount /srv/editorlm
test "$(findmnt -n -o UUID --target /srv/editorlm)" = '__UUID__'
systemctl stop editorlm-editor editorlm-agent
'''.replace('__UUID__', filesystem_uuid)
        if billing is not None:
            bootstrap = bootstrap.replace('set -euo pipefail\n',
                'set -euo pipefail\n' + admission_script(), 1)
        vm['properties']['osProfile']['customData'] = base64.b64encode(bootstrap.encode()).decode()
    return rendered

if __name__ == '__main__':
    Path(sys.argv[1]).write_text(json.dumps(template(), indent=2)+'\n')
