"""Prepare a claimed guest behind the existing admission fence.

Only an attachment-verified assignment can render this script. Retries carry the
same protected journal. Retained disks use the existing UUID-bound restore code;
no fresh initializer is ever rendered for them. This installs no credentials.
"""
import base64
import json

from workspace import template
from workspace_target import target
from workspace_warm_pool_assignment import checked, require
from workspace_warm_pool_identity import source as identity_source

PREFIX='EDITORLM_WARM_HOME='


def expected_receipt(operation):
    return dict(schemaVersion=1,assignmentId=operation['id'],slotId=operation['binding']['slotId'],
        azureVmId=operation['binding']['azureVmId'],diskUniqueId=operation['diskUniqueId'],state='fenced-home-ready')


def script(configuration,record,operation):
    operation=checked(configuration,record,operation)
    require(operation['phase'] in ('attached','guest-ready'))
    selected=target(configuration)
    compute=operation['originalCompute']; binding=operation['binding']
    restore={}
    if 'diskId' in record:restore=dict(existing_disk=record['diskId'],filesystem_uuid=record['filesystemUuid'])
    rendered=template(billing={key:compute[key] for key in ('instanceId','vmSize','diskGiB')},**restore)
    vm=next(r for r in rendered['resources'] if r['type']=='Microsoft.Compute/virtualMachines')
    home=base64.b64decode(vm['properties']['osProfile']['customData']).decode()
    payload=dict(subscription=selected.scope.split('/')[2],group=selected.scope.split('/')[4],location=selected.location,
        vmName=binding['vmName'],azureVmId=binding['azureVmId'],slotId=binding['slotId'],assignmentId=operation['id'],
        diskUniqueId=operation['diskUniqueId'],workspaceId=record['workspaceId'],accountId=record['userId'],
        home=home,receipt=expected_receipt(operation))
    encoded=base64.b64encode(json.dumps(payload).encode()).decode()
    return "set -eu\npython3 -B - <<'EDITORLM_WARM_HOME_SCRIPT'\n"+r'''
import base64,fcntl,json,os,pathlib,stat,subprocess,tempfile,urllib.request
expected=json.loads(base64.b64decode('__PAYLOAD__'))
__IDENTITY_CHECK__
assert os.geteuid()==0
opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
with opener.open(urllib.request.Request('http://169.254.169.254/metadata/instance?api-version=2021-02-01',headers={'Metadata':'true'}),timeout=5) as response:
    instance=json.load(response)['compute']
assert matches_identity(instance,{k:expected[v] for k,v in (
    ('subscriptionId','subscription'),('resourceGroupName','group'),('location','location'),('name','vmName'),('vmId','azureVmId'))})

def protected(path,directory=False):
    p=pathlib.Path(path)
    for item in (p,*p.parents):
        info=item.lstat()
        assert not stat.S_ISLNK(info.st_mode) and info.st_uid==0 and info.st_mode&0o022==0
        assert stat.S_ISDIR(info.st_mode) if item!=p or directory else stat.S_ISREG(info.st_mode)
    return p

def fenced():
    protected('/run',True)
    for path in ('/run/editorlm-admission/permit','/etc/editorlm/agent.env','/etc/editorlm/account-bridge.json'):
        assert not os.path.lexists(path)
    for service in ('editorlm-editor','editorlm-agent'):
        dropin=protected('/etc/systemd/system/'+service+'.service.d/billing-admission.conf')
        assert dropin.read_bytes()==b'[Unit]\nConditionPathExists=/run/editorlm-admission/permit\n'
        output=subprocess.check_output(['systemctl','show',service,'--property=ActiveState,SubState,MainPID'],text=True,timeout=5)
        state=dict(line.split('=',1) for line in output.splitlines() if '=' in line)
        assert state==dict(ActiveState='inactive',SubState='dead',MainPID='0')
    # /run is volatile. A restarted anonymous VM retains the closed systemd
    # conditions, but loses this empty directory. Recreate no admission permit.
    runtime=pathlib.Path('/run/editorlm-admission')
    runtime.mkdir(mode=0o700,exist_ok=True)
    protected(runtime,True)
    assert stat.S_IMODE(runtime.stat().st_mode)==0o700

fenced()
root=pathlib.Path('/var/lib/editorlm-warm-assignment')
protected('/var/lib',True)
root.mkdir(mode=0o700,exist_ok=True);protected(root,True)
assert stat.S_IMODE(root.stat().st_mode)==0o700
lock=os.open(root/'lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600)
try:
    info=os.fstat(lock)
    assert stat.S_ISREG(info.st_mode) and info.st_uid==0 and info.st_nlink==1 and info.st_mode&0o077==0
    fcntl.flock(lock,fcntl.LOCK_EX)
    binding={k:v for k,v in expected.items() if k not in ('home','receipt')}
    journal=root/'binding.json'
    assert not journal.is_symlink()
    if journal.exists():
        protected(journal)
        info=journal.stat()
        assert info.st_nlink==1 and info.st_mode&0o077==0 and info.st_size<=4096
        assert json.loads(journal.read_bytes())==binding
    else:
        # First execution has never mounted a disk or prepared user files.
        assert not os.path.ismount('/srv/editorlm')
        with tempfile.NamedTemporaryFile(dir=root,prefix='.binding-',delete=False) as output:
            temporary=output.name;os.fchmod(output.fileno(),0o600)
            output.write(json.dumps(binding,sort_keys=True).encode());output.flush();os.fsync(output.fileno())
        os.replace(temporary,journal)
    for path in (journal,root):
        fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
        try:os.fsync(fd)
        finally:os.close(fd)
    fenced()
    protected('/opt/editorlm/provision/home.sh')
    protected('/opt/editorlm/provision/profile.py')
    subprocess.run(['bash','-s'],input=expected['home'],text=True,check=True,timeout=180,stdout=subprocess.DEVNULL)
    fenced()
    assert os.path.ismount('/srv/editorlm')
    result=subprocess.check_output(['findmnt','-n','-o','FSTYPE,SOURCE','--target','/srv/editorlm'],text=True,timeout=5).split()
    assert len(result)==2 and result[0]=='ext4' and os.path.realpath(result[1])==os.path.realpath('/dev/disk/azure/scsi1/lun0')
    print('EDITORLM_WARM_HOME='+json.dumps(expected['receipt'],sort_keys=True))
finally:
    os.close(lock)
EDITORLM_WARM_HOME_SCRIPT
'''.replace('__PAYLOAD__',encoded).replace('__IDENTITY_CHECK__',identity_source())


def receipt(output,operation):
    require(isinstance(output,str) and len(output)<=65536)
    lines=[line[len(PREFIX):] for line in output.splitlines() if line.startswith(PREFIX)]
    require(len(lines)==1)
    def unique(pairs):
        result={}
        for key,value in pairs:require(key not in result);result[key]=value
        return result
    value=json.loads(lines[0],object_pairs_hook=unique)
    require(value==expected_receipt(operation) and type(value['schemaVersion']) is int)
    return value
