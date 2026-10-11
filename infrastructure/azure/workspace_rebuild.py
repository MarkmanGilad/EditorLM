"""Opt-in retained-disk lifecycle for newly provisioned dedicated-test records.

Legacy records are never adopted. A durable deletion intent precedes the
Azure request; only confirmed absence and a detached, identical disk complete
archiving. Unknown provider responses retain the intent for reconciliation.
"""
import json
import re
import time
from workspace_http import Fault

API = '?api-version=2024-03-01'
DISK_API = '?api-version=2024-03-02'
NETWORK_API = '?api-version=2024-05-01'


def disk_binding_script(record, *, restore=False):
    expected = {key: record[key] for key in ('userId', 'workspaceId', 'diskId', 'diskUniqueId')}
    if restore:
        expected['filesystemUuid'] = record['filesystemUuid']
    # All values originate in validated Azure/controller records, encoded as
    # JSON inside a single-quoted shell heredoc, not interpolated shell code.
    payload = json.dumps(expected)
    return '''set -eu
test "$(id -u)" = 0
mountpoint -q /srv/editorlm
python3 - <<'EDITORLM_DISK'
import json,os,pathlib,subprocess,re,pwd
expected=json.loads(__EXPECTED__)
root=pathlib.Path('/srv/editorlm/.editorlm-system')
assert not root.is_symlink()
root.mkdir(mode=0o700,exist_ok=True)
assert root.stat().st_uid==0 and root.stat().st_mode & 0o077 == 0
user=pwd.getpwnam('editorlm');home=pathlib.Path('/srv/editorlm/user')
assert not home.is_symlink() and home.stat().st_uid==user.pw_uid and home.stat().st_gid==user.pw_gid
uuid=subprocess.check_output(['findmnt','-n','-o','UUID','--target','/srv/editorlm'],text=True).strip()
assert re.fullmatch('[a-f0-9-]{36}',uuid)
if 'filesystemUuid' in expected: assert uuid==expected['filesystemUuid']
expected['filesystemUuid']=uuid
path=root/'disk-binding.json'
assert not path.is_symlink()
if __RESTORE__:
 assert path.is_file() and json.loads(path.read_text())==expected
else:
 assert not any(pathlib.Path('/srv/editorlm/user/Documents').iterdir())
 if path.exists(): assert json.loads(path.read_text())==expected
 else:
  with path.open('x') as output: json.dump(expected,output)
  path.chmod(0o600)
print('EDITORLM_DISK_BINDING='+json.dumps(expected,sort_keys=True))
EDITORLM_DISK
'''.replace('__EXPECTED__', repr(payload)).replace('__RESTORE__', repr(restore))


class Rebuild:
    def __init__(self, control):
        self.c = control

    def eligible(self, record):
        return (self.c.configuration.get('deploymentTarget') == 'dedicated-test'
                and record.get('diskContract') == 1)

    def disk(self, record, *, detached=False):
        prefix = self.c.azure.scope + '/providers/Microsoft.Compute/disks/'
        disk_id = record.get('diskId', '')
        if not disk_id.startswith(prefix) or not re.fullmatch(r'editorlm-ws-[a-f0-9]{8}-data', disk_id[len(prefix):]):
            raise Fault('workspace_disk_scope_invalid')
        status, _, disk = self.c.azure.call('GET', disk_id + DISK_API)
        if (status != 200 or not isinstance(disk, dict) or disk.get('id', '').casefold() != disk_id.casefold()
                or disk.get('tags', {}).get('ownerId') != record['userId']
                or disk.get('tags', {}).get('workspaceId') != record['workspaceId']
                or disk.get('properties', {}).get('uniqueId') != record['diskUniqueId']
                or disk.get('properties', {}).get('provisioningState') != 'Succeeded'):
            raise Fault('workspace_disk_identity_mismatch')
        if detached and (disk.get('managedBy') or disk.get('managedByExtended')
                         or disk['properties'].get('diskState') != 'Unattached'):
            raise Fault('workspace_disk_not_detached')
        return disk

    def capture(self, record):
        vm = self.c.azure.owned_vm(record)
        disks = vm['properties']['storageProfile']['dataDisks']
        if len(disks) != 1 or disks[0].get('lun') != 0 or disks[0].get('deleteOption') != 'Detach':
            raise Fault('workspace_disk_contract_invalid')
        record['diskId'] = disks[0]['managedDisk']['id']
        status, _, disk = self.c.azure.call('GET', record['diskId'] + DISK_API)
        if status != 200 or not isinstance(disk, dict):
            raise Fault('workspace_disk_unavailable')
        record['diskUniqueId'] = disk.get('properties', {}).get('uniqueId')
        if not isinstance(record['diskUniqueId'], str) or not re.fullmatch(r'[a-f0-9-]{36}', record['diskUniqueId']):
            raise Fault('workspace_disk_identity_mismatch')
        self.disk(record)
        output = self.c.azure.command(record['vmName'], disk_binding_script(record))
        lines = [line.split('=', 1)[1] for line in output.splitlines() if line.startswith('EDITORLM_DISK_BINDING=')]
        if len(lines) != 1:
            raise Fault('workspace_disk_binding_unknown')
        bound = json.loads(lines[0])
        if any(bound.get(k) != record[k] for k in ('userId', 'workspaceId', 'diskId', 'diskUniqueId')):
            raise Fault('workspace_disk_identity_mismatch')
        uuid = bound.get('filesystemUuid')
        if not isinstance(uuid, str) or not re.fullmatch(r'[a-f0-9-]{36}', uuid):
            raise Fault('workspace_disk_binding_unknown')
        record.update(filesystemUuid=uuid, diskContract=1, generation=record.get('generation', 1))
        self.c.save(record)

    def busy(self, uid):
        for jobs in (self.c.jobs, self.c.lifecycle_manager.jobs):
            if jobs.get(uid) and not jobs[uid].done():
                return True
        # A ready stored transfer does not depend on either VM. A still-valid
        # upload/download capability may be in flight and conservatively blocks.
        with self.c.transfers.lock:
            from workspace_transfers import moment
            for transfer in self.c.transfers.records():
                if uid == transfer.get('senderUserId') and transfer.get('status') == 'awaiting_upload':
                    return True
                if uid in (transfer.get('senderUserId'), transfer.get('recipientUserId')):
                    for key in ('lastUploadLinkExpiresAt', 'lastDownloadLinkExpiresAt'):
                        if transfer.get(key) and moment(transfer[key]) > time.time():
                            return True
        return False

    def archive(self, uid):
        # Same lock as admission and transfer capability issuance. Holding it
        # through the request bounds races; deletion polling resumes on ticks.
        with self.c.lock:
            record = self.c.read(uid)
            if not self.eligible(record) or self.busy(uid):
                return False
            if record.get('lifecycle') == 'archiving':
                return self.reconcile(record)
            threshold = self.c.configuration.get('archiveAfterSeconds')
            if (uid not in self.c.configuration.get('archiveTestUsers', []) or not threshold
                    or record.get('lifecycle') != 'sleeping' or record.get('operation')
                    or not record.get('sleepingSince')
                    or time.time() - max(record['sleepingSince'], record.get('requestedAt', 0)) < threshold):
                return False
            self.c.verified_workspace(record)
            vm = self.c.azure.owned_vm(record)
            if self.c.azure.power(record) != 'deallocated':
                return False
            disk = self.disk(record)
            vm_id = self.c.azure.scope + '/providers/Microsoft.Compute/virtualMachines/' + record['vmName']
            if disk.get('managedBy', '').casefold() != vm_id.casefold():
                raise Fault('workspace_disk_attachment_invalid')
            profile = vm['properties']['storageProfile']
            data = profile.get('dataDisks', [])
            nics = vm['properties'].get('networkProfile', {}).get('networkInterfaces', [])
            expected_os = self.c.azure.scope + '/providers/Microsoft.Compute/disks/' + record['vmName'] + '-os'
            expected_nic = self.c.azure.scope + '/providers/Microsoft.Network/networkInterfaces/' + record['vmName'] + '-nic'
            if (len(data) != 1 or data[0].get('lun') != 0 or data[0].get('deleteOption') != 'Detach'
                    or data[0].get('managedDisk', {}).get('id', '').casefold() != record['diskId'].casefold()
                    or profile['osDisk'].get('deleteOption') != 'Delete'
                    or profile['osDisk'].get('managedDisk', {}).get('id', '').casefold() != expected_os.casefold()
                    or len(nics) != 1 or nics[0].get('id', '').casefold() != expected_nic.casefold()
                    or nics[0].get('properties', {}).get('deleteOption') != 'Delete'
                    or not vm['properties'].get('vmId')):
                raise Fault('workspace_delete_contract_invalid')
            record.update(lifecycle='archiving', status='pending', operation={
                'kind': 'archive', 'vmId': vm['properties']['vmId'], 'resourceId': vm_id,
                'osDiskId': expected_os, 'nicId': expected_nic, 'generation': record['generation']})
            self.c.save(record)
            return self.reconcile(record)

    def reconcile(self, record):
        op = record['operation']
        if op.get('kind') != 'archive' or op.get('generation') != record['generation']:
            raise Fault('workspace_operation_invalid')
        expected_vm = self.c.azure.scope + '/providers/Microsoft.Compute/virtualMachines/' + record['vmName']
        expected_os = self.c.azure.scope + '/providers/Microsoft.Compute/disks/' + record['vmName'] + '-os'
        expected_nic = self.c.azure.scope + '/providers/Microsoft.Network/networkInterfaces/' + record['vmName'] + '-nic'
        if (op.get('resourceId') != expected_vm or op.get('osDiskId') != expected_os or op.get('nicId') != expected_nic):
            raise Fault('workspace_operation_invalid')
        self.disk(record)
        status, _, vm = self.c.azure.vm(record['vmName'])
        if status == 200:
            self.c.azure.owned_vm(record)
            if vm.get('properties', {}).get('vmId') != op['vmId'] or self.c.azure.power(record) != 'deallocated':
                raise Fault('workspace_generation_mismatch')
            profile = vm['properties']['storageProfile']
            data = profile.get('dataDisks', [])
            nics = vm['properties']['networkProfile']['networkInterfaces']
            if (len(data) != 1 or data[0].get('deleteOption') != 'Detach'
                    or data[0].get('managedDisk', {}).get('id') != record['diskId']
                    or profile['osDisk'].get('deleteOption') != 'Delete'
                    or profile['osDisk'].get('managedDisk', {}).get('id') != expected_os
                    or len(nics) != 1 or nics[0].get('id') != expected_nic
                    or nics[0].get('properties', {}).get('deleteOption') != 'Delete'):
                raise Fault('workspace_delete_contract_invalid')
            result = self.c.azure.call('DELETE', op['resourceId'] + API)[0]
            if result not in (200, 202, 204, 404):
                raise Fault('workspace_archive_pending')
            return False
        if status != 404:
            raise Fault('workspace_archive_pending')
        self.disk(record, detached=True)
        for key, api in (('osDiskId', DISK_API), ('nicId', NETWORK_API)):
            if self.c.azure.call('GET', op[key] + api)[0] != 404:
                raise Fault('workspace_archive_cleanup_pending')
        record.update(lifecycle='archived', bootstrapped=False, computeReserved=False, machineReserved=False, vmName=None,
                      operation=None, archivedAt=time.time())
        record.pop('idleTicket', None)
        self.c.save(record)
        return True
