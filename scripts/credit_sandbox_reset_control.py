"""Scoped controller half of the current sandbox test-user reset profile."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from uuid import UUID

ROOT=Path('/srv/editorlm/billing-workspaces')
JOURNALS=Path('/root/editorlm-credit-test-resets')
UNIT='workspace-billing.service'
PROJECT='yjpsfrrhmjhaxqwjakgr'
EMAILS={'markman.gilad@gmail.com','markman@mt-law.co.il'}

def check(value,code):
 if not value:raise RuntimeError(code)

def read(path):
 check(not path.is_symlink() and path.is_file(),'sandbox_reset_private_path_invalid')
 return json.loads(path.read_text())

def save(path,value):
 check(not path.is_symlink() and not path.parent.is_symlink(),'sandbox_reset_private_path_invalid')
 temp=path.with_suffix('.next');check(not temp.exists(),'sandbox_reset_journal_conflict')
 with temp.open('x') as stream:
  os.fchmod(stream.fileno(),0o600);json.dump(value,stream);stream.flush();os.fsync(stream.fileno())
 os.replace(temp,path)

def resource_binding(value,uid,email):
 check(value.get('userId')==uid and value.get('email','').casefold()==email and value.get('lifecycle')=='archived'
  and value.get('operation') is None and value.get('vmName') is None,'sandbox_reset_workspace_not_archived')
 archive=value.get('billingArchive',{})
 check(isinstance(archive.get('completion'),dict) and archive.get('plan',{}).get('accountId')==uid
  and len(archive.get('steps',[]))==4 and all(step.get('state')=='done' for step in archive['steps'])
  and value.get('billing',{}).get('phase')=='closed'
  and not any(value.get('billing',{}).get(k) for k in ('current','pending','queue')),'sandbox_reset_archive_completion_required')
 disk=value.get('diskId');identity=value.get('diskUniqueId')
 check(isinstance(disk,str) and disk.startswith('/subscriptions/c05ec920-9a4d-4735-a244-dea788a58964/resourceGroups/rg-editorlm-test-ilc/providers/Microsoft.Compute/disks/')
  and disk.endswith('-data') and str(UUID(identity))==identity,'sandbox_reset_disk_binding_invalid')
 return dict(account=uid,email=email,workspace=value['workspaceId'],coder_user=value['coderOwnerId'],disk_id=disk,disk_unique_id=identity)

def run(operation,uid,email,expected=None):
 check(str(UUID(uid))==uid and email in EMAILS and os.geteuid()==0,'sandbox_reset_identity_not_authorized')
 configuration=read(Path('/etc/editorlm-billing/controller.json'))
 check(configuration.get('deploymentTarget')=='dedicated-test' and configuration['accountDeployment']['projectRef']==PROJECT,'sandbox_reset_wrong_controller')
 sys.path.insert(0,'/opt/editorlm-billing')
 from workspace_control import Coder
 credentials=read(Path('/etc/editorlm-billing/credentials.json'))
 coder=Coder(configuration,token=credentials['coderToken'],isolated=True)
 path=ROOT/(uid+'.json');journal=JOURNALS/(uid+'.json')
 JOURNALS.mkdir(mode=0o700,exist_ok=True);check(not JOURNALS.is_symlink(),'sandbox_reset_private_path_invalid')
 def call(method,route,body=None):
  status,_,value=coder.http.call(method,coder.origin+'/api/v2'+route,headers={'Coder-Session-Token':coder.token},body=body)
  return status,value
 def stable():
  for p in ROOT.glob('*.json'):
   v=read(p);check(v.get('operation') is None and v.get('lifecycle') in ('archived','sleeping') and not v.get('wakeRequested'),'sandbox_reset_fleet_busy')
 if operation=='start':
  check(expected is not None and read(journal)['binding']==expected,'sandbox_reset_journal_binding_changed')
  subprocess.run(['systemctl','start',UNIT],check=True,timeout=60)
  check(subprocess.run(['systemctl','is-active','--quiet',UNIT],capture_output=True).returncode==0,'sandbox_reset_controller_not_restored')
  return {'controller_active':True}
 if path.exists():current=resource_binding(read(path),uid,email)
 else:
  check(journal.exists(),'sandbox_reset_binding_missing');current=read(journal)['binding']
 if expected is not None:check(current==expected,'sandbox_reset_reviewed_binding_changed')
 if operation=='preview':
  stable();status,owner=call('GET','/users/'+current['coder_user'])
  check(status==200 and owner['email'].casefold()==email and owner['login_type']=='oidc' and not owner.get('is_service_account')
   and all(role['name'] in ('member','organization-member') for role in owner['roles']),'sandbox_reset_coder_owner_invalid')
  status,space=call('GET','/workspaces/'+current['workspace'])
  # Coder may retain a completed start build after the independently verified
  # VM archive. Its display status is not physical running-work evidence.
  check(status==200 and space['owner_id']==current['coder_user'] and space['latest_build']['job']['status'] in ('succeeded','failed','canceled'),
   'sandbox_reset_coder_build_in_progress')
  return current
 if operation=='stop':
  stable()
  if journal.exists():check(read(journal)['binding']==current,'sandbox_reset_journal_binding_changed')
  else:save(journal,dict(binding=current,state='reviewed'))
  subprocess.run(['systemctl','stop',UNIT],check=True,timeout=150)
  check(subprocess.run(['systemctl','is-active','--quiet',UNIT],capture_output=True).returncode!=0,'sandbox_reset_controller_not_stopped')
  stable();return {'controller_stopped':True}
 check(subprocess.run(['systemctl','is-active','--quiet',UNIT],capture_output=True).returncode!=0,'sandbox_reset_controller_must_be_stopped')
 proof=read(journal);check(proof['binding']==current,'sandbox_reset_journal_binding_changed')
 if operation=='delete-coder':
  status,space=call('GET','/workspaces/'+current['workspace'])
  if status==200 and space['latest_build']['status']!='deleted':
   check(space['owner_id']==current['coder_user'] and space['latest_build']['job']['status'] in ('succeeded','failed','canceled'),'sandbox_reset_workspace_changed')
   proof['state']='coder-delete-started';save(journal,proof)
   status,_=call('POST','/workspaces/'+current['workspace']+'/builds',{'transition':'delete'})
   check(status in (200,201),'sandbox_reset_workspace_delete_unknown')
   for _ in range(40):
    status,space=call('GET','/workspaces/'+current['workspace'])
    if status in (404,410) or status==200 and space['latest_build']['status']=='deleted':break
    time.sleep(2)
   check(status in (404,410) or status==200 and space['latest_build']['status']=='deleted','sandbox_reset_workspace_deletion_pending')
  else:check(status in (200,404,410),'sandbox_reset_workspace_inventory_unknown')
  status,owner=call('GET','/users/'+current['coder_user'])
  if status==200 and not owner.get('deleted',False):
   check(owner['email'].casefold()==email and owner['login_type']=='oidc' and not owner.get('is_service_account')
    and all(role['name'] in ('member','organization-member') for role in owner['roles']),'sandbox_reset_coder_owner_changed')
   proof['state']='coder-user-delete-started';save(journal,proof)
   status,_=call('DELETE','/users/'+current['coder_user']);check(status in (200,204,404),'sandbox_reset_coder_delete_unknown')
  users=coder.call('GET','/users?limit=0');check(users.get('count')==len(users['users']) and all(u['id']!=current['coder_user'] for u in users['users']),'sandbox_reset_coder_deletion_not_verified')
  proof['state']='cloud-cleaned';save(journal,proof);return {'coder_deleted':True}
 if operation=='finish':
  check(proof['state']=='cloud-cleaned','sandbox_reset_cloud_cleanup_not_complete')
  if path.exists():
   retired=JOURNALS/(uid+'-retired-binding.json')
   check(not retired.is_symlink(),'sandbox_reset_private_path_invalid')
   content=path.read_bytes()
   if not retired.exists():
    with retired.open('xb') as stream:
     os.fchmod(stream.fileno(),0o600);stream.write(content);stream.flush();os.fsync(stream.fileno())
   check(retired.read_bytes()==content,'sandbox_reset_retired_binding_changed')
   # /srv and /root may be separate filesystems. Keep the verified evidence
   # before unlinking only this reviewed account's controller record.
   path.unlink()
  proof['state']='complete';save(journal,proof);return {'binding_retired':True}
 raise RuntimeError('sandbox_reset_operation_not_supported')
