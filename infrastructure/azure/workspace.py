"""Render one isolated workspace with retained document storage."""
import json
from pathlib import Path
import sys
import base64
import re
from foundation import resource

WORKSPACE_SIZE = 'Standard_D2as_v5'

def template(*, existing_disk=None, filesystem_uuid=None):
    restoring = existing_disk is not None
    if restoring and (not isinstance(existing_disk, str) or not re.fullmatch(
            r'/subscriptions/[a-f0-9-]{36}/resourceGroups/[A-Za-z0-9_.()-]+/providers/Microsoft.Compute/disks/editorlm-ws-[a-f0-9]{8}-data', existing_disk)
            or not isinstance(filesystem_uuid, str) or not re.fullmatch(r'[a-f0-9-]{36}', filesystem_uuid)):
        raise ValueError('workspace_restore_disk_invalid')
    name = "[parameters('workspaceName')]"
    nic = "[concat(parameters('workspaceName'), '-nic')]"
    disk = "[concat(parameters('workspaceName'), '-data')]"
    nic_id = "[resourceId('Microsoft.Network/networkInterfaces', concat(parameters('workspaceName'), '-nic'))]"
    disk_id = "[resourceId('Microsoft.Compute/disks', concat(parameters('workspaceName'), '-data'))]"
    result = {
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
    if restoring:
        # Deliberately omit the disk resource: an existing disk must never be
        # submitted with createOption=Empty, even on a repeated deployment.
        result['resources'] = result['resources'][1:]
        vm = result['resources'][-1]
        vm['dependsOn'] = [nic_id]
        data = vm['properties']['storageProfile']['dataDisks'][0]
        data['name'] = existing_disk.rsplit('/', 1)[1]
        data['managedDisk']['id'] = existing_disk
        # This runs before the baked home script. A blank/unexpected disk
        # fails closed before that script can consider formatting it.
        bootstrap = '''#!/bin/bash
set -euo pipefail
DATA=/dev/disk/azure/scsi1/lun0
for attempt in $(seq 1 60); do [ -b "$DATA" ] && break; sleep 2; done
test "$(blkid -s TYPE -o value "$DATA")" = ext4
test "$(blkid -s UUID -o value "$DATA")" = '__UUID__'
# Reattachment must not run the fresh-home initializer or start the editor.
# The controller verifies the disk binding and restores approved software first.
id editorlm >/dev/null
install -d -m 0755 /srv/editorlm
grep -q 'UUID=__UUID__ ' /etc/fstab || printf 'UUID=__UUID__ /srv/editorlm ext4 defaults,nodev,nosuid 0 2\\n' >> /etc/fstab
mountpoint -q /srv/editorlm || mount /srv/editorlm
test "$(findmnt -n -o UUID --target /srv/editorlm)" = '__UUID__'
systemctl stop editorlm-editor editorlm-agent
'''.replace('__UUID__', filesystem_uuid)
        vm['properties']['osProfile']['customData'] = base64.b64encode(bootstrap.encode()).decode()
    return result

if __name__ == '__main__':
    Path(sys.argv[1]).write_text(json.dumps(template(), indent=2)+'\n')
