"""Closed, independent test host for the approved account/billing Azure target.

Render and Supabase are not resources of this template. Service deployment,
TLS/ingress and credentials are deliberately separate from host provisioning.
"""
import base64
import json
import sys

GROUP = 'rg-editorlm-billing-test-ilc'
LOCATION = 'israelcentral'
NAME = 'editorlm-billing-test'
TAGS = {'Project': 'EditorLM', 'Environment': 'Test', 'Purpose': 'IsolatedAccountBilling'}


def rid(kind, name):
    return "[resourceId('Microsoft.%s', '%s')]" % (kind, name)


def resource(kind, name, properties, dependencies=()):
    return {'type': 'Microsoft.' + kind,
            'apiVersion': '2023-09-01' if kind.startswith('Network/') else '2024-03-01',
            'name': name, 'location': LOCATION, 'tags': dict(TAGS),
            'dependsOn': list(dependencies), 'properties': properties}


def template():
    nsg, net, pip, nic = (NAME + suffix for suffix in ('-nsg', '-vnet', '-ip', '-nic'))
    rules = [{'name': 'DenyAllInbound', 'properties': {
        'priority': 100, 'direction': 'Inbound', 'access': 'Deny', 'protocol': '*',
        'sourcePortRange': '*', 'destinationPortRange': '*',
        'sourceAddressPrefix': '*', 'destinationAddressPrefix': '*'}}]
    bootstrap = '''#cloud-config
package_update: false
package_upgrade: false
ssh_pwauth: false
disable_root: true
write_files:
  - path: /etc/editorlm-host-purpose
    owner: root:root
    permissions: '0444'
    content: |
      Isolated account and billing test host; no application deployed.
      No production data or credentials. Ingress remains closed.
'''
    resources = [
        resource('Network/networkSecurityGroups', nsg, {'securityRules': rules}),
        resource('Network/virtualNetworks', net, {
            'addressSpace': {'addressPrefixes': ['10.88.0.0/24']},
            'subnets': [{'name': 'services', 'properties': {
                'addressPrefix': '10.88.0.0/24', 'defaultOutboundAccess': False,
                'networkSecurityGroup': {'id': rid('Network/networkSecurityGroups', nsg)}}}]},
            [rid('Network/networkSecurityGroups', nsg)]),
        resource('Network/publicIPAddresses', pip, {
            'publicIPAllocationMethod': 'Static', 'publicIPAddressVersion': 'IPv4'}),
        resource('Network/networkInterfaces', nic, {
            'enableIPForwarding': False,
            'ipConfigurations': [{'name': 'primary', 'properties': {
                'privateIPAllocationMethod': 'Dynamic',
                'subnet': {'id': "[resourceId('Microsoft.Network/virtualNetworks/subnets', '%s', 'services')]" % net},
                'publicIPAddress': {'id': rid('Network/publicIPAddresses', pip)}}}]},
            [rid('Network/virtualNetworks', net), rid('Network/publicIPAddresses', pip)]),
        resource('Compute/virtualMachines', NAME, {
            'hardwareProfile': {'vmSize': 'Standard_D2as_v5'},
            'storageProfile': {
                'imageReference': {'publisher': 'Canonical', 'offer': 'ubuntu-24_04-lts', 'sku': 'server', 'version': 'latest'},
                'osDisk': {'name': NAME + '-os', 'createOption': 'FromImage', 'diskSizeGB': 32,
                           'deleteOption': 'Detach', 'managedDisk': {'storageAccountType': 'StandardSSD_LRS'}}},
            'osProfile': {'computerName': NAME, 'adminUsername': 'editorlmadmin',
                'customData': base64.b64encode(bootstrap.encode()).decode(),
                'linuxConfiguration': {'disablePasswordAuthentication': True,
                    'ssh': {'publicKeys': [{'path': '/home/editorlmadmin/.ssh/authorized_keys',
                                           'keyData': "[parameters('sshPublicKey')]"}]}}},
            'networkProfile': {'networkInterfaces': [{'id': rid('Network/networkInterfaces', nic),
                                                      'properties': {'deleteOption': 'Detach'}}]},
            'securityProfile': {'securityType': 'TrustedLaunch',
                                'uefiSettings': {'secureBootEnabled': True, 'vTpmEnabled': True}},
            'diagnosticsProfile': {'bootDiagnostics': {'enabled': True}}},
            [rid('Network/networkInterfaces', nic)])]
    resources[2]['sku'] = {'name': 'Standard'}
    return {'$schema': 'https://schema.management.azure.com/schemas/2019-04-01/deploymentTemplate.json#',
            'contentVersion': '1.0.0.0',
            'parameters': {'sshPublicKey': {'type': 'string', 'minLength': 30}},
            'resources': resources}


if __name__ == '__main__':
    json.dump(template(), sys.stdout, indent=2)
