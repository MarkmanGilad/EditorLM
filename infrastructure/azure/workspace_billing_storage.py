"""Root-owned, short-lived quota metadata. Never resize, delete or stop work."""
from datetime import datetime, timezone
import os
from pathlib import Path
import subprocess
import time

from workspace_billing_funding import (ROOT as FUNDING_ROOT, atomic, digest, grant,
    identifier, locked, number, protected, read_json)

ROOT=Path('/run/editorlm-storage')
MOUNT=Path('/srv/editorlm')
# Freshness required to publish a newly received observation. Once published,
# its deadline is the existing fixed funding/grace boundary, preserving the
# approved account-service outage window without renewing it from cache reads.
MAX_POLICY_AGE_US=300_000_000
GIB=1073741824


def require(value):
    if not value:raise ValueError('workspace_storage_policy_invalid')


def observed_us(value):
    require(isinstance(value,str) and len(value)<=40)
    parsed=datetime.fromisoformat(value.replace('Z','+00:00'))
    require(parsed.tzinfo is not None)
    elapsed=parsed.astimezone(timezone.utc)-datetime(1970,1,1,tzinfo=timezone.utc)
    return number((elapsed.days*86400+elapsed.seconds)*1000000+elapsed.microseconds)


def warning_policy(value):
    require(isinstance(value,dict) and set(value)=={'revision','first_percent','final_percent'}
        and type(value['revision']) is int and 1<=value['revision']<=2147483647
        and type(value['first_percent']) is int and type(value['final_percent']) is int
        and 1<=value['first_percent']<value['final_percent']<100)
    return value


def request(value):
    require(isinstance(value,dict) and set(value)=={'schemaVersion','sequence','binding','policy','diskBinding'}
        and type(value['schemaVersion']) is int and value['schemaVersion']==1 and number(value['sequence'])>0)
    binding=value['binding']; policy=value['policy']; disk=value['diskBinding']
    require(isinstance(binding,dict) and set(binding)=={'deploymentId','userId','workspaceId','instanceId',
        'generation','activationId','cycleId','bootId'} and number(binding['generation'])>0)
    for key in ('userId','workspaceId','instanceId','activationId','cycleId','bootId'):identifier(binding[key])
    require(isinstance(binding['deploymentId'],str) and binding['deploymentId'].startswith('credits-new-azure:')
        and len(binding['deploymentId'])<=512)
    require(isinstance(policy,dict) and set(policy)=={'controller_id','account_id','workspace_id','instance_id',
        'binding_revision','assignment_id','plan_id','plan_revision','quota_gib','registered_disk_gib','observed_at','warnings'})
    warning_policy(policy['warnings'])
    for key in ('controller_id','account_id','workspace_id','instance_id','assignment_id','plan_id'):identifier(policy[key])
    for key in ('binding_revision','plan_revision','quota_gib','registered_disk_gib'):
        require(type(policy[key]) is int and 1<=policy[key]<=2147483647)
    require((policy['account_id'],policy['workspace_id'],policy['instance_id'])==
        (binding['userId'],binding['workspaceId'],binding['instanceId']))
    observed_us(policy['observed_at'])
    require(isinstance(disk,dict) and set(disk)=={'userId','workspaceId','diskId','diskUniqueId','filesystemUuid'})
    for key in ('userId','workspaceId','diskUniqueId','filesystemUuid'):identifier(disk[key])
    require(disk['userId']==binding['userId'] and disk['workspaceId']==binding['workspaceId']
        and isinstance(disk['diskId'],str) and disk['diskId'].startswith('/subscriptions/') and len(disk['diskId'])<=1024)
    return value


def publication(value,*,permit,funding,disk_binding,device,boot_id,now_us,previous,save):
    """Trusted composition seam; filesystem/permit evidence is root-supplied."""
    request(value);grant(funding);number(now_us)
    binding=value['binding'];at=observed_us(value['policy']['observed_at'])
    require(binding==funding['binding'] and binding['bootId']==boot_id==permit['bootId']
        and all(binding[k]==permit['binding'][k] for k in ('userId','workspaceId','instanceId','generation'))
        and all(binding[k]==permit[k] for k in ('activationId','cycleId'))
        and value['diskBinding']==disk_binding and type(device) is int and device>=0
        and at<=now_us<at+MAX_POLICY_AGE_US)
    end=number(funding['graceUntilUs'])
    require(now_us<end)
    result={'request':value,'device':str(device),'quotaBytes':str(value['policy']['quota_gib']*GIB),
        'observedAtUs':at,'expiresAtUs':end}
    if previous is not None:
        require(isinstance(previous,dict) and set(previous)==set(result))
        old=request(previous['request'])
        require(old['binding']==binding and old['diskBinding']==disk_binding
            and previous['device']==str(device) and value['sequence']>=old['sequence'])
        if value['sequence']==old['sequence']:
            # A retry after funding renewed cannot lengthen the old policy.
            require(at<number(previous['expiresAtUs'])<=end and now_us<previous['expiresAtUs'])
            result['expiresAtUs']=previous['expiresAtUs']
            require(previous==result)
        else:require(at>=observed_us(old['policy']['observed_at']))
    save(result)
    return {'schemaVersion':1,'sequence':value['sequence'],'requestHash':digest(value),'bootId':boot_id}


def publish_guest(value):
    require(os.name=='posix' and os.geteuid()==0)
    request(value)
    with locked(ROOT):
        protected(MOUNT,directory=True)
        def mounted(field):
            return subprocess.check_output(['/usr/bin/findmnt','-n','-o',field,'--target',str(MOUNT)],
                text=True,timeout=10).strip()
        require(mounted('TARGET')==str(MOUNT) and mounted('FSTYPE')=='ext4'
            and mounted('UUID')==value['diskBinding']['filesystemUuid']
            and os.path.realpath(mounted('SOURCE'))==os.path.realpath('/dev/disk/azure/scsi1/lun0'))
        disk=read_json(MOUNT/'.editorlm-system/disk-binding.json')
        permit=read_json('/run/editorlm-admission/permit')
        funding=read_json(FUNDING_ROOT/'state.json')
        bridge=read_json('/etc/editorlm/account-bridge.json')
        require(bridge['userId']==value['binding']['userId'] and bridge['deploymentId']==value['binding']['deploymentId'])
        boot=Path('/proc/sys/kernel/random/boot_id').read_text(encoding='ascii').strip()
        path=ROOT/'state.json'
        previous=read_json(path) if path.exists() or path.is_symlink() else None
        return publication(value,permit=permit,funding=funding,disk_binding=disk,device=MOUNT.stat().st_dev,
            boot_id=boot,now_us=time.time_ns()//1000,previous=previous,save=lambda v:atomic(path,v))


def usage_receipt(value, *, state, device, disk, boot, geometry, now_us):
    request(value)
    require(state['request'] == value and state['device'] == str(device)
            and disk == value['diskBinding'] and boot == value['binding']['bootId'])
    blocks, free, size = geometry.f_blocks, geometry.f_bfree, geometry.f_frsize
    require(all(type(v) is int for v in (blocks, free, size)) and 0 <= free <= blocks and size > 0)
    from workspace_disk_usage import checked
    return checked(dict(requestHash=digest(value), observedAtUs=now_us,
                        usedBytes=str((blocks-free)*size), filesystemBytes=str(blocks*size)), value)


def measure_guest(value):
    """Read the mounted filesystem's aggregate allocation; never inspect files."""
    require(os.name == 'posix' and os.geteuid() == 0)
    request(value)
    with locked(ROOT):
        protected(MOUNT, directory=True)
        state = read_json(ROOT/'state.json')
        disk = read_json(MOUNT/'.editorlm-system/disk-binding.json')
        boot = Path('/proc/sys/kernel/random/boot_id').read_text(encoding='ascii').strip()
        descriptor = os.open(MOUNT, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            return usage_receipt(value, state=state, device=os.fstat(descriptor).st_dev,
                                 disk=disk, boot=boot, geometry=os.fstatvfs(descriptor), now_us=time.time_ns()//1000)
        finally: os.close(descriptor)
