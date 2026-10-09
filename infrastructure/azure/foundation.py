"""Render the dedicated Azure pilot foundation. No credentials in this template.

Usage: python foundation.py OUTPUT_JSON
Deploy in incremental mode to a dedicated EditorLM resource group only.
Workspace VMs are owned by Coder templates, not this foundation.
"""
import json
from pathlib import Path
import sys

API_NETWORK = "2024-05-01"
API_STORAGE = "2023-05-01"
TRANSFER_ACCOUNT = "editorlmtransfers"
LOCATION = "[resourceGroup().location]"
TAGS = {"product": "EditorLM", "environment": "pilot"}

def rid(kind, name):
    return "[resourceId('Microsoft." + kind + "', '" + name + "')]"

def resource(kind, name, properties, depends=(), **extra):
    provider = "Microsoft." + kind
    api = "2024-03-02" if kind == "Compute/disks" else "2024-03-01" if kind.startswith("Compute/") else API_NETWORK
    return {"type": provider, "apiVersion": api, "name": name, "location": LOCATION,
            "tags": TAGS, "dependsOn": list(depends), "properties": properties, **extra}

def subnet(name):
    return "[concat(resourceId('Microsoft.Network/virtualNetworks', 'editorlm-vnet'), '/subnets/" + name + "')]"

def transfer_storage(vnet):
    """Temporary project-transfer container: private, TLS-only, identity-only access from the pilot subnets.
    Blobs older than 62 days (the administrator's 60-day expiry ceiling plus two days) are deleted as a last fence."""
    account = rid("Storage/storageAccounts", TRANSFER_ACCOUNT)
    return [
        {"type": "Microsoft.Storage/storageAccounts", "apiVersion": API_STORAGE, "name": TRANSFER_ACCOUNT, "location": LOCATION,
         "tags": TAGS, "sku": {"name": "Standard_LRS"}, "kind": "StorageV2", "dependsOn": [vnet], "properties": {
             "minimumTlsVersion": "TLS1_2", "allowBlobPublicAccess": False, "supportsHttpsTrafficOnly": True,
             "allowSharedKeyAccess": False, "publicNetworkAccess": "Enabled",
             "networkAcls": {"defaultAction": "Deny", "bypass": "AzureServices", "ipRules": [],
                             "virtualNetworkRules": [{"id": subnet("workspaces"), "action": "Allow"}, {"id": subnet("control"), "action": "Allow"}]}}},
        {"type": "Microsoft.Storage/storageAccounts/blobServices/containers", "apiVersion": API_STORAGE,
         "name": TRANSFER_ACCOUNT + "/default/transfers", "dependsOn": [account], "properties": {"publicAccess": "None"}},
        {"type": "Microsoft.Storage/storageAccounts/managementPolicies", "apiVersion": API_STORAGE,
         "name": TRANSFER_ACCOUNT + "/default", "dependsOn": [account], "properties": {"policy": {"rules": [
             {"name": "delete-stale-transfers", "enabled": True, "type": "Lifecycle", "definition": {
                 "filters": {"blobTypes": ["blockBlob"], "prefixMatch": ["transfers/"]},
                 "actions": {"baseBlob": {"delete": {"daysAfterCreationGreaterThan": 62}}}}}]}}},
    ]

def rule(name, priority, direction, access, source, destination, ports="*", protocol="*"):
    return {"name": name, "properties": {"priority": priority, "direction": direction,
        "access": access, "protocol": protocol, "sourcePortRange": "*",
        "destinationPortRange": ports, "sourceAddressPrefix": source,
        "destinationAddressPrefix": destination}}

def template():
    control_nsg = rid("Network/networkSecurityGroups", "editorlm-control-nsg")
    workspace_nsg = rid("Network/networkSecurityGroups", "editorlm-workspace-nsg")
    vnet = rid("Network/virtualNetworks", "editorlm-vnet")
    public_ip = rid("Network/publicIPAddresses", "editorlm-control-ip")
    nat_ip = rid("Network/publicIPAddresses", "editorlm-egress-ip")
    nat = rid("Network/natGateways", "editorlm-egress")
    nic = rid("Network/networkInterfaces", "editorlm-control-nic")
    disk = rid("Compute/disks", "editorlm-control-data")
    control_rules = [
        rule("Allow-HTTPS", 100, "Inbound", "Allow", "Internet", "*", "443", "Tcp"),
        rule("Allow-HTTP-challenge", 110, "Inbound", "Allow", "Internet", "*", "80", "Tcp"),
        rule("Deny-private-inbound", 200, "Inbound", "Deny", "VirtualNetwork", "*"),
        rule("Deny-private-outbound", 200, "Outbound", "Deny", "*", "VirtualNetwork"),
    ]
    workspace_rules = [
        rule("Deny-all-inbound", 100, "Inbound", "Deny", "*", "*"),
        rule("Deny-private-outbound", 100, "Outbound", "Deny", "*", "VirtualNetwork"),
    ]
    resources = [
        {"type": "Microsoft.Network/dnsZones", "apiVersion": "2018-05-01", "name": "workspaces.editorlm.com",
         "location": "global", "tags": TAGS, "properties": {"zoneType": "Public"}},
        {"type": "Microsoft.Network/dnsZones/A", "apiVersion": "2018-05-01", "name": "workspaces.editorlm.com/*",
         "dependsOn": [rid("Network/dnsZones", "workspaces.editorlm.com"), public_ip],
         "properties": {"TTL": 300, "ARecords": [{"ipv4Address": "[reference(resourceId('Microsoft.Network/publicIPAddresses', 'editorlm-control-ip')).ipAddress]"}]}},
        resource("Network/networkSecurityGroups", "editorlm-control-nsg", {"securityRules": control_rules}),
        resource("Network/networkSecurityGroups", "editorlm-workspace-nsg", {"securityRules": workspace_rules}),
        resource("Network/publicIPAddresses", "editorlm-control-ip", {"publicIPAllocationMethod": "Static", "publicIPAddressVersion": "IPv4"}, sku={"name": "Standard"}),
        resource("Network/publicIPAddresses", "editorlm-egress-ip", {"publicIPAllocationMethod": "Static", "publicIPAddressVersion": "IPv4"}, sku={"name": "Standard"}),
        resource("Network/natGateways", "editorlm-egress", {"publicIpAddresses": [{"id": nat_ip}], "idleTimeoutInMinutes": 10}, [nat_ip], sku={"name": "Standard"}),
        resource("Network/virtualNetworks", "editorlm-vnet", {
            "addressSpace": {"addressPrefixes": ["10.87.0.0/16"]},
            "subnets": [
                {"name": "control", "properties": {"addressPrefix": "10.87.0.0/24", "defaultOutboundAccess": False, "networkSecurityGroup": {"id": control_nsg},
                                                   "serviceEndpoints": [{"service": "Microsoft.Storage"}]}},
                {"name": "workspaces", "properties": {"addressPrefix": "10.87.1.0/24", "defaultOutboundAccess": False, "networkSecurityGroup": {"id": workspace_nsg}, "natGateway": {"id": nat},
                                                      "serviceEndpoints": [{"service": "Microsoft.Storage"}]}},
            ]}, [control_nsg, workspace_nsg, nat]),
        resource("Network/networkInterfaces", "editorlm-control-nic", {
            "ipConfigurations": [{"name": "primary", "properties": {
                "privateIPAllocationMethod": "Static", "privateIPAddress": "10.87.0.4",
                "subnet": {"id": "[concat(resourceId('Microsoft.Network/virtualNetworks', 'editorlm-vnet'), '/subnets/control')]"},
                "publicIPAddress": {"id": public_ip}}}]}, [vnet, public_ip]),
        resource("Compute/disks", "editorlm-control-data", {"creationData": {"createOption": "Empty"}, "diskSizeGB": 64}, sku={"name": "StandardSSD_LRS"}),
        resource("Compute/virtualMachines", "editorlm-control", {
            "hardwareProfile": {"vmSize": "[parameters('controlSize')]"},
            "storageProfile": {
                "imageReference": {"publisher": "Canonical", "offer": "ubuntu-24_04-lts", "sku": "server", "version": "latest"},
                "osDisk": {"name": "editorlm-control-os", "createOption": "FromImage", "diskSizeGB": 64, "deleteOption": "Detach", "managedDisk": {"storageAccountType": "StandardSSD_LRS"}},
                "dataDisks": [{"lun": 0, "name": "editorlm-control-data", "createOption": "Attach", "deleteOption": "Detach", "managedDisk": {"id": disk}}]},
            "osProfile": {"computerName": "editorlm-control", "adminUsername": "editorlmadmin", "customData": "[parameters('bootstrapBase64')]",
                "linuxConfiguration": {"disablePasswordAuthentication": True, "ssh": {"publicKeys": [{"path": "/home/editorlmadmin/.ssh/authorized_keys", "keyData": "[parameters('sshPublicKey')]"}]}}},
            "networkProfile": {"networkInterfaces": [{"id": nic, "properties": {"deleteOption": "Detach"}}]},
            "securityProfile": {"securityType": "TrustedLaunch", "uefiSettings": {"secureBootEnabled": True, "vTpmEnabled": True}},
            "diagnosticsProfile": {"bootDiagnostics": {"enabled": True}},
        }, [nic, disk], identity={"type": "SystemAssigned"}),
        *transfer_storage(vnet),
    ]
    return {"$schema": "https://schema.management.azure.com/schemas/2019-04-01/deploymentTemplate.json#",
        "contentVersion": "1.0.0.0", "parameters": {
            "sshPublicKey": {"type": "string", "minLength": 30},
            "bootstrapBase64": {"type": "string"},
            "controlSize": {"type": "string", "defaultValue": "Standard_B2s", "allowedValues": ["Standard_B2s", "Standard_D2as_v5"]}},
        "resources": resources, "outputs": {
            "controlIp": {"type": "string", "value": "[reference(resourceId('Microsoft.Network/publicIPAddresses', 'editorlm-control-ip')).ipAddress]"},
            "controlPrincipal": {"type": "string", "value": "[reference(resourceId('Microsoft.Compute/virtualMachines', 'editorlm-control'), '2024-03-01', 'Full').identity.principalId]"}}}

if __name__ == "__main__":
    Path(sys.argv[1]).write_text(json.dumps(template(), indent=2) + "\n", encoding="utf-8")