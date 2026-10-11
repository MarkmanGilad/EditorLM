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


def disk_binding_script(record, *, restore=False, trial_origin=False):
    expected = disk_binding(record, restore=restore)
    if type(trial_origin) is not bool or trial_origin and restore:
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
'''.replace('__EXPECTED__', repr(json.dumps(expected))).replace('__RESTORE__', repr(restore)).replace('__TRIAL_ORIGIN__', repr(trial_origin))
