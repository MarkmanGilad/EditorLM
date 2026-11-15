"""Anonymous warm-machine contracts for the dedicated environment only.

These builders perform no cloud calls, attach no disk, and grant no admission.
The pool coordinator must persist a single-use claim before using the attach
request. An existing workspace or a VM with any personal data is never a slot.
"""
import base64
from copy import deepcopy
import hashlib
import re

from workspace import template
from workspace_billing import identifier
from workspace_billing_guest import admission_script
from workspace_target import target

HANDOFF_TIMEOUT_US = 600_000_000


def require(condition):
    if not condition:
        raise ValueError('workspace_warm_pool_contract_invalid')


def same_resource(actual, expected):
    # ARM may change resource-ID casing after a VM restart. Compare the whole
    # identifier, preserving every subscription, scope and resource-name segment.
    return isinstance(actual,str) and actual.casefold()==expected.casefold()


def continuous(policy):
    # 0 means keep the verified spare until claimed, disabled, or superseded.
    return policy.get('slotTtlSeconds') == 0


def user_eligible(selected, user, now_us):
    deadline = selected.get('userExpiresAtUs', {}).get(user, selected['expiresAtUs'])
    return user in selected['allowedUsers'] and now_us < min(deadline, selected['expiresAtUs'])


def policy(configuration):
    value = configuration.get('warmPool')
    if value is None:
        return None
    require(configuration.get('deploymentTarget') == 'dedicated-test')
    fields = {'enabled', 'poolId', 'targetReady', 'maximumUnclaimed', 'slotTtlSeconds', 'expiresAtUs', 'resource', 'allowedUsers'}
    require(isinstance(value, dict) and fields <= set(value) and set(value) <= fields | {'maximumSlots', 'userExpiresAtUs'})
    # Optional operator allocation budget over the durable catalog, including
    # claimed and retired slots. A bounded trial must not refill after a claim.
    maximum_slots = value.get('maximumSlots', 256)
    require(type(maximum_slots) is int and 1 <= maximum_slots <= 256)
    identifier(value['poolId'])
    require(type(value['enabled']) is bool
            and type(value['targetReady']) is int and value['targetReady'] == 1
            and type(value['maximumUnclaimed']) is int and value['maximumUnclaimed'] == 1
            and type(value['slotTtlSeconds']) is int and (300 <= value['slotTtlSeconds'] <= 7200
                or continuous(value) and value['expiresAtUs'] == 2**63-1 and 'maximumSlots' not in value)
            and type(value['expiresAtUs']) is int and 0 < value['expiresAtUs'] < 2**63)
    users = value['allowedUsers']
    require(isinstance(users, list) and 1 <= len(users) <= 5 and all(isinstance(u,str) for u in users) and len(set(users)) == len(users))
    for user in users:
        identifier(user)
    deadlines = value.get('userExpiresAtUs', {})
    require(isinstance(deadlines, dict) and set(deadlines) <= set(users)
            and all(type(t) is int and 0 < t < 2**63 for t in deadlines.values()))
    sizes = configuration.get('billingMachineSizes', {})
    require(isinstance(value['resource'], str) and value['resource'] in sizes)
    sku = sizes[value['resource']]
    require(isinstance(sku, str) and re.fullmatch(r'Standard_[A-Za-z0-9_]{2,60}', sku))
    return deepcopy(value)


def slot_intent(configuration, slot_id, now_us):
    selected = policy(configuration)
    require(selected is not None and selected['enabled'])
    identifier(slot_id)
    require(type(now_us) is int and 0 <= now_us < selected['expiresAtUs'])
    controller = identifier(configuration.get('billingControllerId'))
    scope = target(configuration).scope
    prefix = scope + '/providers/Microsoft.Compute/galleries/' + target(configuration).gallery + '/images/editorlmWorkspace/versions/'
    image = configuration.get('imageVersionId')
    require(isinstance(image, str) and image.startswith(prefix) and re.fullmatch(r'\d+\.\d+\.\d+', image[len(prefix):]))
    ssh = configuration.get('sshPublicKey')
    require(isinstance(ssh,str) and 30<=len(ssh)<=8192 and ssh.startswith('ssh-') and '\n' not in ssh and '\r' not in ssh)
    result = dict(schemaVersion=1, sshPublicKeySha256=hashlib.sha256(ssh.encode()).hexdigest(), slotId=slot_id, poolId=selected['poolId'], controllerId=controller,
                vmName='editorlm-ws-' + slot_id[:8], imageVersionId=image,
                vmSize=configuration['billingMachineSizes'][selected['resource']], resource=selected['resource'],
                createdAtUs=now_us, expiresAtUs=(selected['expiresAtUs'] if continuous(selected) else
                    min(selected['expiresAtUs'], now_us + selected['slotTtlSeconds'] * 1_000_000)))
    if 'warmPoolRelease' in configuration:
        from workspace_warm_pool_cache import release_pointer
        result['release'] = release_pointer(configuration['warmPoolRelease'])
    return result


def intent_configurations(configuration):
    """Validate bounded operator-pinned history, without modifying any evidence."""
    require(policy(configuration) is not None)
    verification = deepcopy(configuration)
    verification['warmPool']['enabled'] = True
    candidates = [verification]
    history = configuration.get('warmPoolHistory', [])
    require(isinstance(history, list) and len(history) <= 32)
    seen = []
    for previous in history:
        require(isinstance(previous, dict) and set(previous) == {'expiresAtUs', 'slotTtlSeconds', 'release'})
        from workspace_warm_pool_cache import release_pointer
        pointer = release_pointer(previous['release'])
        current = release_pointer(configuration.get('warmPoolRelease'))
        require(pointer['highestSequence'] <= current['highestSequence'])
        require(pointer['highestSequence'] != current['highestSequence'] or pointer == current)
        require(previous not in seen)
        seen.append(previous)
        historical = deepcopy(verification)
        historical['warmPool'].update({k: previous[k] for k in ('expiresAtUs', 'slotTtlSeconds')})
        if continuous(historical['warmPool']):
            historical['warmPool'].pop('maximumSlots', None)
        historical['warmPoolRelease'] = pointer
        policy(historical)
        candidates.append(historical)
    return candidates


def checked_intent(configuration, value):
    require(isinstance(value, dict))
    # Preserve immutable catalog evidence across an explicitly configured release
    # or window refresh. All other identity/resource/SSH constraints stay current.
    # History authorizes validation and recovery, never new creation or selection.
    for candidate in intent_configurations(configuration):
        if type(value.get('createdAtUs')) is int and 0 <= value['createdAtUs'] < candidate['warmPool']['expiresAtUs']:
            expected = slot_intent(candidate, value.get('slotId'), value['createdAtUs'])
            if value == expected:
                return expected
    require(False)


def current_intent(configuration, value):
    """Whether validated evidence belongs to the current preparation policy."""
    verification = deepcopy(configuration)
    verification['warmPool']['enabled'] = True
    if value['createdAtUs'] >= verification['warmPool']['expiresAtUs']:
        return False
    return value == slot_intent(verification, value['slotId'], value['createdAtUs'])


def slot_tags(intent):
    return dict(product='EditorLM', warmPoolId=intent['poolId'], warmSlotId=intent['slotId'],
                warmControllerId=intent['controllerId'], warmExpiresAtUs=str(intent['expiresAtUs']))


def standby_template(configuration, intent):
    intent = checked_intent(configuration, intent)
    rendered = template()
    # No owner/workspace parameter, personal disk, identity or agent credential.
    for name in ('ownerId', 'workspaceId'):
        del rendered['parameters'][name]
    rendered['resources'] = [r for r in rendered['resources'] if r['type'] != 'Microsoft.Compute/disks']
    for resource in rendered['resources']:
        resource['tags'] = slot_tags(intent)
    vm = next(r for r in rendered['resources'] if r['type'] == 'Microsoft.Compute/virtualMachines')
    vm['properties']['hardwareProfile']['vmSize'] = intent['vmSize']
    vm['properties']['storageProfile']['dataDisks'] = []
    for nic in vm['properties']['networkProfile']['networkInterfaces']:
        nic.setdefault('properties', {})['deleteOption'] = 'Delete'
    vm['dependsOn'] = [r for r in vm['dependsOn'] if 'networkInterfaces' in r]
    bootstrap = '#!/bin/bash\nset -euo pipefail\n' + admission_script()
    bootstrap += '''
# Never initialize, mount or format a personal disk during warm-up.
test ! -e /dev/disk/azure/scsi1/lun0
! mountpoint -q /srv/editorlm
test ! -e /etc/editorlm/agent.env
test ! -e /etc/editorlm/account-bridge.json
test ! -e /run/editorlm-admission/permit
'''
    vm['properties']['osProfile']['customData'] = base64.b64encode(bootstrap.encode()).decode()
    return rendered


def handoff_time(intent, now_us, claim=None, retry_at_us=None):
    """Expiry limits selection; a persisted claim has its own bounded handoff."""
    require(type(now_us) is int)
    if claim is None:
        require(retry_at_us is None)
        require(intent['createdAtUs'] <= now_us < intent['expiresAtUs'])
        return
    require(isinstance(claim,dict) and set(claim)=={'userId','workspaceId','instanceId','cycleId','claimedAtUs'})
    for key in ('userId','workspaceId','instanceId','cycleId'):identifier(claim[key])
    claimed=claim['claimedAtUs']
    require(type(claimed) is int and intent['createdAtUs']<=claimed<intent['expiresAtUs'])
    started=claimed if retry_at_us is None else retry_at_us
    require(type(started) is int and (retry_at_us is None or started>claimed+HANDOFF_TIMEOUT_US)
            and 0<=now_us-started<=HANDOFF_TIMEOUT_US)


def observe_standby(configuration, intent, vm, *, now_us, claim=None, retry_at_us=None, claimed_vm_id=None):
    """Return physical proof, or None while the pinned claimed VM is updating."""
    intent = checked_intent(configuration, intent)
    handoff_time(intent,now_us,claim,retry_at_us)
    selected = target(configuration)
    root = selected.scope + '/providers/'
    require(isinstance(vm, dict) and same_resource(vm.get('id'),root + 'Microsoft.Compute/virtualMachines/' + intent['vmName'])
            and vm.get('location') == selected.location and not vm.get('identity')
            and vm.get('tags') == slot_tags(intent))
    p = vm.get('properties')
    require(isinstance(p, dict) and p.get('hardwareProfile', {}).get('vmSize') == intent['vmSize'])
    actual = identifier(p.get('vmId'))
    if claimed_vm_id is not None:
        require(claim is not None and claimed_vm_id == actual)
    storage = p.get('storageProfile', {})
    require(storage.get('dataDisks') == [] and same_resource(storage.get('imageReference', {}).get('id'),intent['imageVersionId']))
    os_disk = storage.get('osDisk', {})
    require(same_resource(os_disk.get('managedDisk', {}).get('id'),root + 'Microsoft.Compute/disks/' + intent['vmName'] + '-os')
            and os_disk.get('deleteOption') == 'Delete')
    nics = p.get('networkProfile', {}).get('networkInterfaces')
    require(isinstance(nics, list) and len(nics) == 1 and isinstance(nics[0], dict)
            and same_resource(nics[0].get('id'),root + 'Microsoft.Network/networkInterfaces/' + intent['vmName'] + '-nic'))
    states = p.get('instanceView', {}).get('statuses', [])
    require(isinstance(states, list) and all(isinstance(s, dict) for s in states))
    require([s.get('code') for s in states if str(s.get('code', '')).startswith('PowerState/')] == ['PowerState/running'])
    etag = vm.get('etag')
    require(isinstance(etag, str) and 1 <= len(etag) <= 256 and not any(c in etag for c in '\r\n') and etag!='*')
    # A readiness Run Command may still be finishing when the slot is claimed.
    # It can put the unchanged VM in Updating. A later read must supply proof.
    if claimed_vm_id is not None and p.get('provisioningState') == 'Updating':
        return None
    require(p.get('provisioningState') == 'Succeeded')
    return dict(slotId=intent['slotId'], azureVmId=actual, etag=etag, observedAtUs=now_us)


def creation_request(configuration, intent, *, now_us):
    intent = checked_intent(configuration,intent)
    selected = policy(configuration)
    require(selected['enabled'] and current_intent(configuration, intent)
            and type(now_us) is int and intent['createdAtUs']<=now_us<intent['expiresAtUs'])
    parameters = dict(workspaceName=intent['vmName'],imageVersionId=intent['imageVersionId'],sshPublicKey=configuration['sshPublicKey'])
    return dict(method='PUT',path=target(configuration).scope+'/providers/Microsoft.Resources/deployments/editorlm-warm-'+intent['slotId'].replace('-','')+'?api-version=2022-09-01',
                body={'properties':{'mode':'Incremental','template':standby_template(configuration,intent),
                                    'parameters':{key:{'value':value} for key,value in parameters.items()}}})


def claim_request(configuration, intent, observation, binding, *, now_us, claim=None, retry_at_us=None):
    """Build only. Caller must hold a durable claim, admission and detached-disk proof."""
    intent=checked_intent(configuration,intent)
    require(isinstance(binding,dict) and set(binding)=={'userId','workspaceId','instanceId','cycleId'})
    for value in binding.values():identifier(value)
    handoff_time(intent,now_us,claim,retry_at_us)
    if claim is not None:require(all(claim[k]==v for k,v in binding.items()))
    require(isinstance(observation,dict) and observation.get('slotId')==intent['slotId'])
    identifier(observation.get('azureVmId'))
    observed=observation.get('observedAtUs');etag=observation.get('etag')
    require(type(observed) is int and type(now_us) is int and 0<=now_us-observed<=30_000_000
            and intent['createdAtUs']<=observed<=now_us
            and isinstance(etag,str) and 1<=len(etag)<=256 and '\n' not in etag and '\r' not in etag and etag!='*')
    if claim is not None:require(observed>=claim['claimedAtUs'])
    root=target(configuration).scope+'/providers/Microsoft.Compute/'
    disk='editorlm-ws-'+binding['workspaceId'][:8]+'-data'
    tags=slot_tags(intent)|dict(ownerId=binding['userId'],workspaceId=binding['workspaceId'],billingInstanceId=binding['instanceId'])
    return dict(method='PATCH',path=root+'virtualMachines/'+intent['vmName']+'?api-version=2024-03-01',
                headers={'If-Match':etag},body={'tags':tags,'properties':{'storageProfile':{'dataDisks':[
                    {'lun':0,'name':disk,'createOption':'Attach','deleteOption':'Detach','managedDisk':{'id':root+'disks/'+disk}}
                ]}}})
