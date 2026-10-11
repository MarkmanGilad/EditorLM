"""Generate protected credit-client configuration; never execute guest writes locally."""
import base64
from copy import deepcopy
import json

from workspace_billing_client import checked_account_origin
from workspace_billing_identity import identity_target


def service_manifest(configuration):
    target = identity_target(configuration)
    try:
        skills = checked_account_origin(configuration.get('skillsOrigin'))
        if skills == target.account_origin:
            raise ValueError()
    except ValueError:
        raise ValueError('workspace_service_target_invalid') from None
    value = {'schemaVersion': 1, 'target': 'dedicated-test',
             'accountDeployment': deepcopy(configuration['accountDeployment']),
             'publishableKey': configuration['publishableKey'], 'skillsOrigin': skills}
    if len(json.dumps(value).encode('utf-8')) > 4096:
        raise ValueError('workspace_service_target_invalid')
    return value


def configuration_source(configuration):
    """Python fragment in finish_script, after decrypting the validated payload v.

    Files are immutable within a VM bootstrap. A changed target or owner fails
    rather than adopting credentials. The marker is durable before the other
    files so an interrupted bootstrap cannot select legacy service defaults.
    """
    manifest = service_manifest(configuration)
    encoded = base64.b64encode(json.dumps(manifest, separators=(',', ':')).encode()).decode()
    ocr = ocr_manifest(configuration)
    ocr_encoded = base64.b64encode(json.dumps(ocr, separators=(',', ':')).encode()).decode()
    return '''import fcntl,stat,tempfile
manifest=json.loads(base64.b64decode('__MANIFEST__'))
ocr_manifest=json.loads(base64.b64decode('__OCR_MANIFEST__'))
target=manifest['accountDeployment']
deployment_id='credits-new-azure:'+target['projectRef']+':'+target['origin']
folder=Path('/etc/editorlm')
assert not folder.is_symlink(), 'workspace_guest_folder_invalid'
if not folder.exists():
 folder.mkdir(mode=0o750)
gid=pwd.getpwnam('editorlm').pw_gid
info=folder.stat()
assert stat.S_ISDIR(info.st_mode) and info.st_uid==0 and info.st_mode&0o022==0, 'workspace_guest_folder_invalid'
os.chown(folder,0,gid);folder.chmod(0o750)
lock=os.open(str(folder/'bootstrap.lock'),os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600)
try:
 info=os.fstat(lock)
 assert stat.S_ISREG(info.st_mode) and info.st_uid==0 and info.st_nlink==1 and info.st_mode&0o077==0, 'workspace_guest_lock_invalid'
 fcntl.flock(lock,fcntl.LOCK_EX)
 values={
  'deployment.json':json.dumps({'target':'dedicated-test'}),
  'service-deployment.json':json.dumps(manifest),
  'account-bridge.json':json.dumps({'userId':v['userId'],'key':v['key'],'deploymentId':deployment_id}),
  'agent.env':'CODER_AGENT_URL=https://test-cloud.editorlm.com\\nCODER_AGENT_TOKEN='+v['agentToken']+'\\n',
 }
 if ocr_manifest is not None:values['ocr-deployment.json']=json.dumps(ocr_manifest)
 existing=set()
 # Validate the complete existing set before modifying any configuration.
 for name,content in values.items():
  path=folder/name
  assert not path.is_symlink(), 'workspace_guest_file_invalid'
  if path.exists():
   info=path.stat()
   assert stat.S_ISREG(info.st_mode) and info.st_uid==0 and info.st_gid==gid and info.st_nlink==1 and info.st_mode&0o027==0 and info.st_size<=4096, 'workspace_guest_file_invalid'
   old=path.read_text()
   assert (old==content if name=='agent.env' else json.loads(old)==json.loads(content)), 'workspace_guest_binding_conflict'
   existing.add(name)
 for name,content in values.items():
  path=folder/name
  if name not in existing:
   temporary=None
   try:
    with tempfile.NamedTemporaryFile(mode='w',encoding='utf-8',dir=folder,prefix='.bootstrap-',delete=False) as output:
     temporary=output.name
     os.fchown(output.fileno(),0,gid);os.fchmod(output.fileno(),0o640)
     output.write(content);output.flush();os.fsync(output.fileno())
    os.replace(temporary,path);temporary=None
   finally:
    if temporary is not None:os.unlink(temporary)
  # Replays must complete durability even if the previous reply was lost.
  fd=os.open(str(path),os.O_RDONLY|os.O_NOFOLLOW)
  try:os.fsync(fd)
  finally:os.close(fd)
  fd=os.open(str(folder),os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
  try:os.fsync(fd)
  finally:os.close(fd)
 fd=os.open('/etc',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
 try:os.fsync(fd)
 finally:os.close(fd)
finally:os.close(lock)
'''.replace('__MANIFEST__', encoded).replace('__OCR_MANIFEST__', ocr_encoded)


def ocr_manifest(configuration):
    origin = configuration.get('ocrOrigin')
    if origin is None: return None
    target = identity_target(configuration)
    origin = checked_account_origin(origin)
    if origin in (target.account_origin, configuration.get('skillsOrigin'), 'https://ocr.editorlm.com'):
        raise ValueError('workspace_ocr_target_invalid')
    return dict(schemaVersion=1, deploymentId='credits-new-azure:'+target.project_ref+':'+target.account_origin,
                origin=origin)


def bootstrap_manifest(configuration):
    services = service_manifest(configuration)
    ocr = ocr_manifest(configuration)
    return services if ocr is None else {'services':services, 'ocr':ocr}
def admission_script():
    """Persistent systemd condition; every VM boot starts with admission closed."""
    return '''/usr/bin/python3 - <<'EDITORLM_ADMISSION'
import os,pathlib,tempfile
permit=pathlib.Path('/run/editorlm-admission')
assert os.geteuid()==0
def protected(p):
 assert not any(x.is_symlink() for x in [p,*p.parents])
 for x in [p,*p.parents]:
  if x.exists():
   s=x.stat();assert s.st_uid==0 and s.st_mode & 0o022==0
protected(permit)
permit.mkdir(mode=0o700,exist_ok=True)
assert not (permit/'permit').exists() and not (permit/'permit').is_symlink()
for name in ('editorlm-editor','editorlm-agent'):
 folder=pathlib.Path('/etc/systemd/system')/(name+'.service.d')
 protected(folder);folder.mkdir(mode=0o755,exist_ok=True)
 p=folder/'billing-admission.conf';protected(p)
 body=b'[Unit]\\nConditionPathExists=/run/editorlm-admission/permit\\n'
 if p.exists():assert p.read_bytes()==body
 else:
  fd,tmp=tempfile.mkstemp(dir=folder,prefix='.billing-admission-')
  try:
   with os.fdopen(fd,'wb') as f:f.write(body);f.flush();os.fsync(f.fileno())
   os.chmod(tmp,0o644);os.replace(tmp,p)
  finally:
   if os.path.exists(tmp):os.unlink(tmp)
 for parent in (folder,folder.parent):
  fd=os.open(parent,os.O_RDONLY|os.O_DIRECTORY)
  try:os.fsync(fd)
  finally:os.close(fd)
EDITORLM_ADMISSION
systemctl daemon-reload
systemctl stop editorlm-editor editorlm-agent
'''
