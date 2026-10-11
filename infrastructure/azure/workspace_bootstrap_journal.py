"""Idempotent guest steps for the existing cloud bootstrap scripts."""
import base64
import json
import re
from uuid import UUID


def checked_binding(value):
    if (not isinstance(value, dict) or set(value) != {'operationId', 'instanceId', 'userId', 'workspaceId',
            'generation', 'manifestHash', 'overlayHash', 'credentialsHash'}
            or type(value['generation']) is not int or not 1 <= value['generation'] < 2147483647):
        raise ValueError('workspace_bootstrap_binding_invalid')
    for key in ('operationId', 'instanceId', 'userId', 'workspaceId'):
        if not isinstance(value[key], str): raise ValueError('workspace_bootstrap_binding_invalid')
        if str(UUID(value[key])) != value[key]: raise ValueError('workspace_bootstrap_binding_invalid')
    for key in ('manifestHash', 'overlayHash', 'credentialsHash'):
        if not isinstance(value[key], str) or not re.fullmatch('[0-9a-f]{64}', value[key]):
            raise ValueError('workspace_bootstrap_binding_invalid')
    return value


def step_script(binding, step, script):
    checked_binding(binding)
    if step not in ('initial', 'configure') or not isinstance(script, str) or len(script.encode()) > 300000:
        raise ValueError('workspace_bootstrap_step_invalid')
    payload = base64.b64encode(json.dumps({'binding': binding, 'step': step, 'script': script}).encode()).decode()
    return "set -eu\numask 077\ntest \"$(id -u)\" = 0\npython3 - <<'EDITORLM_BOOTSTRAP_STEP'\n" + '''import base64,fcntl,json,os,re,stat,subprocess,tempfile
from pathlib import Path
payload=json.loads(base64.b64decode('__PAYLOAD__'))
binding=payload['binding'];step=payload['step']
root=Path('/root/.editorlm-billing-bootstrap')
folder=root/binding['instanceId']
for directory in (root,folder):
 assert not directory.is_symlink(), 'bootstrap_storage_invalid'
 if not directory.exists():directory.mkdir(mode=0o700)
 info=directory.stat()
 assert stat.S_ISDIR(info.st_mode) and info.st_uid==0 and info.st_mode&0o077==0, 'bootstrap_storage_invalid'
lock=os.open(str(folder/'lock'),os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600)
try:
 info=os.fstat(lock)
 assert stat.S_ISREG(info.st_mode) and info.st_uid==0 and info.st_nlink==1 and info.st_mode&0o077==0, 'bootstrap_storage_invalid'
 fcntl.flock(lock,fcntl.LOCK_EX)
 path=folder/'state.json'
 assert not path.is_symlink(), 'bootstrap_storage_invalid'
 if path.exists():
  info=path.stat()
  assert stat.S_ISREG(info.st_mode) and info.st_uid==0 and info.st_nlink==1 and info.st_mode&0o077==0 and info.st_size<=8192, 'bootstrap_storage_invalid'
  state=json.loads(path.read_text())
  assert set(state)=={'binding','steps'} and state['binding']==binding and isinstance(state['steps'],dict), 'bootstrap_binding_conflict'
  assert set(state['steps'])<= {'initial','configure'}, 'bootstrap_state_invalid'
 else:state={'binding':binding,'steps':{}}
 def persist():
  name=None
  try:
   with tempfile.NamedTemporaryFile(mode='w',encoding='utf-8',dir=folder,prefix='.state-',delete=False) as out:
    name=out.name;os.fchmod(out.fileno(),0o600)
    json.dump(state,out,sort_keys=True);out.flush();os.fsync(out.fileno())
   os.replace(name,path);name=None
  finally:
   if name is not None:os.unlink(name)
  for directory in (folder,root,Path('/root')):
   fd=os.open(str(directory),os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
   try:os.fsync(fd)
   finally:os.close(fd)
 # Persist ownership before a command, including before a lost first reply.
 persist()
 if step not in state['steps']:
  assert step=='initial' or 'initial' in state['steps'], 'bootstrap_initial_required'
  result=subprocess.run(['/bin/bash','-s'],input=payload['script'],text=True,capture_output=True,timeout=900)
  assert result.returncode==0, 'bootstrap_command_failed'
  if step=='initial':
   keys=re.findall(r'-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\\r\\n]+-----END PUBLIC KEY-----',result.stdout)
   assert len(keys)==1 and len(keys[0])<=1024, 'bootstrap_public_key_invalid'
   value=keys[0]
  else:
   assert result.stdout.splitlines().count('EDITORLM_WORKSPACE_CONFIGURED')==1, 'bootstrap_configuration_incomplete'
   value='configured'
  state['steps'][step]=value
  persist()
 value=state['steps'][step]
 assert isinstance(value,str) and len(value)<=1024, 'bootstrap_state_invalid'
 print('EDITORLM_BOOTSTRAP_STEP='+json.dumps({'binding':binding,'step':step,'result':value},sort_keys=True))
finally:os.close(lock)
'''.replace('__PAYLOAD__', payload) + '\nEDITORLM_BOOTSTRAP_STEP\n'


def step_result(output, binding, step):
    checked_binding(binding)
    lines = [line[len('EDITORLM_BOOTSTRAP_STEP='):] for line in str(output).splitlines()
             if line.startswith('EDITORLM_BOOTSTRAP_STEP=')]
    if len(lines) != 1 or len(lines[0]) > 4096:
        raise ValueError('workspace_bootstrap_receipt_invalid')
    try: value = json.loads(lines[0])
    except ValueError: raise ValueError('workspace_bootstrap_receipt_invalid') from None
    if (not isinstance(value, dict) or set(value) != {'binding', 'step', 'result'}
            or value['binding'] != binding or value['step'] != step or not isinstance(value['result'], str)
            or step == 'configure' and value['result'] != 'configured'
            or step == 'initial' and not re.fullmatch(r'-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----', value['result'])
            or step not in ('initial', 'configure') or len(value['result']) > 1024):
        raise ValueError('workspace_bootstrap_receipt_invalid')
    return value['result']
