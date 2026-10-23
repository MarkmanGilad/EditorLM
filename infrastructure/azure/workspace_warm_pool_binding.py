"""Persisted warm incarnation identity, separate from the personal disk name.

This extends only newly assigned compute records. No existing record is rewritten
or adopted. A binding is provenance, not a funding, attachment or shutdown permit.
The private assignment writer must persist the actual catalog claim first.
"""
from copy import deepcopy
import hashlib
import json
import re

from workspace_billing import BillingStateError, identifier
from workspace_target import target
from workspace_warm_pool_contract import checked_intent

FIELDS = {'schemaVersion','slotId','poolId','controllerId','accountId','workspaceId',
          'instanceId','cycleId','vmName','azureVmId','claimedAtUs','imageVersionId','catalogReceiptSha256'}


def require(value):
    if not value: raise BillingStateError('workspace_warm_binding_invalid')


def checked_binding(record, configuration, compute=None):
    compute = record.get('billingCompute') if compute is None else compute
    require(isinstance(compute, dict))
    value = compute.get('warmBinding')
    if value is None:
        require('warmBinding' not in compute)
        return None
    require(configuration.get('deploymentTarget') == 'dedicated-test'
            and isinstance(value, dict) and set(value) == FIELDS
            and type(value['schemaVersion']) is int and value['schemaVersion'] == 1)
    for key in ('slotId','poolId','controllerId','accountId','workspaceId','instanceId','cycleId','azureVmId'):
        identifier(value[key])
    selected = target(configuration)
    prefix = selected.scope + '/providers/Microsoft.Compute/galleries/' + selected.gallery + '/images/editorlmWorkspace/versions/'
    require(value['controllerId'] == configuration['billingControllerId']
            and value['accountId'] == record['userId'] and value['workspaceId'] == record['workspaceId']
            and value['instanceId'] == compute['instanceId']
            and value['vmName'] == 'editorlm-ws-' + value['slotId'][:8]
            and value['vmName'] != 'editorlm-ws-' + record['workspaceId'][:8]
            and compute['vmName'] == value['vmName']
            and compute['azureVmId'] in (None, value['azureVmId'])
            and type(value['claimedAtUs']) is int and 0 <= value['claimedAtUs'] < 2**63
            and isinstance(value['imageVersionId'], str) and value['imageVersionId'].startswith(prefix)
            and re.fullmatch(r'\d+\.\d+\.\d+', value['imageVersionId'][len(prefix):])
            and isinstance(value['catalogReceiptSha256'], str) and re.fullmatch('[a-f0-9]{64}', value['catalogReceiptSha256']))
    # The first admission cycle and image remain historical provenance after
    # normal stop/start, resize, or signed software updates of this same VM.
    return deepcopy(value)


def machine_name(record, configuration, compute=None):
    compute = record.get('billingCompute') if compute is None else compute
    binding = checked_binding(record, configuration, compute)
    expected = binding['vmName'] if binding else 'editorlm-ws-' + identifier(record.get('workspaceId'))[:8]
    require(compute.get('vmName') == expected)
    return expected


def documents_disk_id(record, configuration):
    expected = target(configuration).scope + '/providers/Microsoft.Compute/disks/editorlm-ws-' + identifier(record.get('workspaceId'))[:8] + '-data'
    require(record.get('diskId') in (None, expected))
    return expected


def from_claim(configuration, slot, record):
    """Build only from a durable, fresh catalog claim for this reserved incarnation."""
    intent = checked_intent(configuration, slot['intent'])
    if 'release' in intent:
        require((record.get('billingRelease') or {}).get('pointer') == intent['release'])
    claim, proof = slot.get('claim'), slot.get('observation')
    compute = record['billingCompute']
    require(slot.get('phase') == 'claimed' and isinstance(claim, dict) and isinstance(proof, dict)
            and set(claim) == {'userId','workspaceId','instanceId','cycleId','claimedAtUs'}
            and 'warmBinding' not in compute and compute['azureVmId'] is None
            and compute['vmName'] == 'editorlm-ws-' + record['workspaceId'][:8]
            and claim['userId'] == record['userId'] and claim['workspaceId'] == record['workspaceId']
            and claim['instanceId'] == compute['instanceId']
            and claim['cycleId'] == record['billing']['cycle_id']
            and intent['resource'] == compute['resource'] and intent['vmSize'] == compute['vmSize']
            and proof.get('slotId') == intent['slotId']
            and type(claim['claimedAtUs']) is int and type(proof.get('observedAtUs')) is int
            and intent['createdAtUs'] <= proof['observedAtUs'] <= claim['claimedAtUs'] < intent['expiresAtUs']
            and claim['claimedAtUs'] - proof['observedAtUs'] <= 30_000_000
            and isinstance(proof.get('guestReceiptSha256'), str) and re.fullmatch('[a-f0-9]{64}', proof['guestReceiptSha256']))
    value = dict(schemaVersion=1, slotId=intent['slotId'], poolId=intent['poolId'],
        controllerId=intent['controllerId'], accountId=record['userId'], workspaceId=record['workspaceId'],
        instanceId=compute['instanceId'], cycleId=claim['cycleId'], vmName=intent['vmName'],
        azureVmId=proof['azureVmId'], claimedAtUs=claim['claimedAtUs'], imageVersionId=intent['imageVersionId'],
        catalogReceiptSha256=hashlib.sha256(json.dumps(slot, sort_keys=True, separators=(',', ':')).encode()).hexdigest())
    proposed = dict(compute, vmName=intent['vmName'], warmBinding=value)
    checked_binding(record, configuration, proposed)
    return value
