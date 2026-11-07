"""Guest disk-binding contract shared with the parallel Azure rebuild lifecycle.

This module currently provides the guest/receipt boundary only. Archive/delete
execution remains owned by the existing Azure lifecycle, not a billing worker.
"""
import json
from uuid import UUID

from workspace_target import TARGETS


def disk_binding(record, *, restore=False):
    if not isinstance(record, dict) or type(restore) is not bool:
        raise ValueError('workspace_disk_binding_invalid')
    expected = {key: record.get(key) for key in ('userId', 'workspaceId', 'diskId', 'diskUniqueId')}
    if restore:
        expected['filesystemUuid'] = record.get('filesystemUuid')
    for key in ('userId', 'workspaceId', 'diskUniqueId', *(['filesystemUuid'] if restore else [])):
        value = expected[key]
        try:
            if not isinstance(value, str) or str(UUID(value)) != value:
                raise ValueError()
        except ValueError:
            raise ValueError('workspace_disk_binding_invalid') from None
    disk = TARGETS['dedicated-test'].scope + '/providers/Microsoft.Compute/disks/editorlm-ws-' + expected['workspaceId'][:8] + '-data'
    if expected['diskId'] != disk:
        raise ValueError('workspace_disk_binding_invalid')
    return expected


def disk_binding_result(output, record, *, restore=False):
    expected = disk_binding(record, restore=restore)
    if not isinstance(output, str):
        raise ValueError('workspace_disk_binding_invalid')
    lines = [line[len('EDITORLM_DISK_BINDING='):] for line in output.splitlines() if line.startswith('EDITORLM_DISK_BINDING=')]
    if len(lines) != 1:
        raise ValueError('workspace_disk_binding_invalid')
    try:
        result = json.loads(lines[0])
    except ValueError:
        raise ValueError('workspace_disk_binding_invalid') from None
    if (not isinstance(result, dict) or set(result) != set(expected) | {'filesystemUuid'}
            or any(result[key] != value for key, value in expected.items())):
        raise ValueError('workspace_disk_binding_invalid')
    disk_binding(result, restore=True)
    return result


def disk_binding_script(record, *, restore=False, trial_origin=False, first_project=False):
    expected = disk_binding(record, restore=restore)
    if type(trial_origin) is not bool or type(first_project) is not bool or (trial_origin or first_project) and restore:
        raise ValueError('workspace_disk_binding_invalid')
    # JSON inside a quoted heredoc; validated identity/resource values cannot
    # inject shell syntax or select a different file/device. Never format a disk.
    return '''set -eu
test "$(id -u)" = 0
mountpoint -q /srv/editorlm
python3 - <<'EDITORLM_DISK'
import fcntl,json,os,pathlib,pwd,stat,subprocess,tempfile
from uuid import UUID
expected=json.loads(__EXPECTED__)
def mounted(field):
 return subprocess.check_output(['findmnt','-n','-o',field,'--target','/srv/editorlm'],text=True).strip()
uuid=mounted('UUID');assert str(UUID(uuid))==uuid
assert mounted('FSTYPE')=='ext4'
assert os.path.realpath(mounted('SOURCE'))==os.path.realpath('/dev/disk/azure/scsi1/lun0')
if 'filesystemUuid' in expected: assert uuid==expected['filesystemUuid']
expected['filesystemUuid']=uuid
root=pathlib.Path('/srv/editorlm/.editorlm-system')
assert not root.is_symlink() and not root.parent.is_symlink()
user=pwd.getpwnam('editorlm');home=pathlib.Path('/srv/editorlm/user')
assert not home.is_symlink() and home.stat().st_uid==user.pw_uid and home.stat().st_gid==user.pw_gid
documents=home/'Documents'
assert not documents.is_symlink() and documents.is_dir()
root.mkdir(mode=0o700,exist_ok=True)
assert root.stat().st_uid==0 and root.stat().st_mode & 0o077 == 0
path=root/'disk-binding.json'
def private_file(path):
 assert not path.is_symlink()
 info=path.stat()
 assert stat.S_ISREG(info.st_mode) and info.st_uid==0 and info.st_nlink==1 and info.st_mode & 0o077==0
def write_private(path):
 temporary=None
 try:
  with tempfile.NamedTemporaryFile(mode='w',dir=root,prefix='.disk-binding-',delete=False) as output:
   temporary=output.name
   os.fchmod(output.fileno(),0o600)
   json.dump(expected,output);output.flush();os.fsync(output.fileno())
  os.replace(temporary,path);temporary=None
 finally:
  if temporary is not None: os.unlink(temporary)
lock=os.open(root/'disk-binding.lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600)
try:
 private_file(root/'disk-binding.lock')
 fcntl.flock(lock,fcntl.LOCK_EX)
 assert not path.is_symlink()
 if __RESTORE__:
  private_file(path)
  assert json.loads(path.read_text())==expected
 else:
  assert not any(documents.iterdir())
  if path.exists():
   private_file(path)
   assert json.loads(path.read_text())==expected
  else:
   if __FIRST_PROJECT__:
    write_private(root/'first-project-pending.json')
   if __TRIAL_ORIGIN__:
    # The billing bootstrap runs under the admission fence installed before
    # fresh-home initialization. Never infer origin for an existing binding.
    origin=root/'trial-history-origin.json'
    assert not origin.is_symlink()
    if origin.exists():
     private_file(origin);assert json.loads(origin.read_text())==expected
    else: write_private(origin)
    descriptor=os.open(origin,os.O_RDONLY|os.O_NOFOLLOW)
    try: os.fsync(descriptor)
    finally: os.close(descriptor)
    descriptor=os.open(root,os.O_RDONLY|os.O_DIRECTORY)
    try: os.fsync(descriptor)
    finally: os.close(descriptor)
   write_private(path)
 # Retrying after a lost fsync result must finish durability before a receipt.
 descriptor=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
 try: os.fsync(descriptor)
 finally: os.close(descriptor)
 for folder in (root,root.parent):
  directory=os.open(folder,os.O_RDONLY|os.O_DIRECTORY)
  try: os.fsync(directory)
  finally: os.close(directory)
 print('EDITORLM_DISK_BINDING='+json.dumps(expected,sort_keys=True))
finally:
 os.close(lock)
EDITORLM_DISK
'''.replace('__EXPECTED__', repr(json.dumps(expected))).replace('__RESTORE__', repr(restore)).replace('__TRIAL_ORIGIN__', repr(trial_origin)).replace('__FIRST_PROJECT__', repr(first_project))


import re
import time
from workspace_http import Fault
API = '?api-version=2024-03-01'
DISK_API = '?api-version=2024-03-02'
NETWORK_API = '?api-version=2024-05-01'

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
