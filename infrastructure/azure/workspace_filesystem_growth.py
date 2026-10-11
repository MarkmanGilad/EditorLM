"""Root-only ext4 growth of the already expanded, identity-bound personal disk.

This component neither creates/resizes an Azure disk nor starts a machine.
The controller owns those gates and must verify its current instance before
and after calling this step. Root verifies the mounted disk binding locally.
"""
from copy import deepcopy
import json
import os
from pathlib import Path
import re
import stat
import subprocess

from workspace_billing_funding import atomic, digest, identifier, locked, protected, read_json

MOUNT=Path('/srv/editorlm')
DEVICE='/dev/disk/azure/scsi1/lun0'
SYSTEM=MOUNT/'.editorlm-system'
GIB=1073741824


def require(value):
    if not value:raise ValueError('workspace_filesystem_growth_invalid')


def request(value):
    require(isinstance(value,dict) and set(value)=={'schemaVersion','operationId','instanceId','generation','diskBinding','targetGiB'}
        and type(value['schemaVersion']) is int and value['schemaVersion']==1
        and type(value['generation']) is int and 1<=value['generation']<=2147483647
        and type(value['targetGiB']) is int and 1<=value['targetGiB']<=2147483647)
    identifier(value['operationId']);identifier(value['instanceId'])
    binding=value['diskBinding']
    require(isinstance(binding,dict) and set(binding)=={'userId','workspaceId','diskId','diskUniqueId','filesystemUuid'})
    for key in ('userId','workspaceId','diskUniqueId','filesystemUuid'):identifier(binding[key])
    require(isinstance(binding['diskId'],str) and len(binding['diskId'])<=512
        and re.fullmatch(r'/subscriptions/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/resourceGroups/[A-Za-z0-9_.()-]{1,90}/providers/Microsoft[.]Compute/disks/editorlm-ws-'
            +re.escape(binding['workspaceId'][:8])+r'-data',binding['diskId']) is not None)
    return deepcopy(value)


def geometry(value, expected):
    require(isinstance(value,dict) and set(value)=={'filesystemUuid','blockSize','blockCount','deviceBytes','deviceNumber'})
    require(value['filesystemUuid']==expected['diskBinding']['filesystemUuid']
        and all(type(value[key]) is int and value[key]>0 for key in ('blockSize','blockCount','deviceBytes','deviceNumber'))
        and value['blockSize'] in (1024,2048,4096,8192,16384,32768,65536)
        and value['deviceBytes']==expected['targetGiB']*GIB
        and value['blockCount']<=value['deviceBytes']//value['blockSize'])
    return deepcopy(value)


def superblock(text):
    """Parse only bounded C-locale ext4 header fields, never document contents."""
    require(isinstance(text,str) and len(text)<=131072)
    fields={}
    for label in ('Filesystem UUID','Filesystem state','Block count','Block size'):
        values=re.findall(r'^'+re.escape(label)+r':[ \t]*([^\r\n]+)',text,re.MULTILINE)
        require(len(values)==1);fields[label]=values[0].strip()
    identifier(fields['Filesystem UUID'])
    require(fields['Filesystem state']=='clean')
    for key in ('Block count','Block size'):require(re.fullmatch('[1-9][0-9]{0,19}',fields[key]) is not None)
    return dict(filesystemUuid=fields['Filesystem UUID'],blockCount=int(fields['Block count']),blockSize=int(fields['Block size']))


def grow(value, *, previous, inspect, resize, save):
    """Trusted composition seam: durable intent, one dispatch, observed recovery.

    A submitted attempt is never blindly reissued. If the original process
    finished, the same mounted filesystem geometry can complete its receipt.
    Otherwise the controller must retain the unresolved operation for review.
    """
    value=request(value)
    current=geometry(inspect(),value)
    state='prepared'
    if previous is not None:
        require(isinstance(previous,dict) and set(previous)=={'request','state','result'}
            and previous['request']==value and previous['state'] in {'prepared','submitted','completed'})
        state=previous['state']
        require((previous['result'] is None)==(state!='completed'))
    else:
        save({'request':value,'state':'prepared','result':None})
    target=current['deviceBytes']//current['blockSize']
    if current['blockCount']<target:
        if state!='prepared':raise ValueError('workspace_filesystem_growth_reconciliation_required')
        save({'request':value,'state':'submitted','result':None})
        resize(target)
        after=geometry(inspect(),value)
        require(all(after[k]==current[k] for k in ('filesystemUuid','blockSize','deviceBytes','deviceNumber'))
            and after['blockCount']==target)
        current=after
    result={'schemaVersion':1,'operationId':value['operationId'],'requestHash':digest(value),
        'filesystemUuid':current['filesystemUuid'],'deviceBytes':str(current['deviceBytes']),
        'filesystemBytes':str(current['blockCount']*current['blockSize']),
        'blockSize':current['blockSize'],'blockCount':str(current['blockCount'])}
    if state=='completed':require(previous['result']==result)
    save({'request':value,'state':'completed','result':result})
    return result


def grow_guest(value):
    require(os.name=='posix' and os.geteuid()==0)
    value=request(value)
    protected(MOUNT,directory=True)
    require(read_json(SYSTEM/'disk-binding.json')==value['diskBinding'])
    for binary in ('/usr/bin/findmnt','/usr/sbin/blockdev','/usr/sbin/dumpe2fs','/usr/sbin/resize2fs'):
        protected(os.path.realpath(binary))
        require(os.access(binary,os.X_OK))
    environment=dict(os.environ,LC_ALL='C',LANG='C')
    def output(args):
        return subprocess.check_output(args,text=True,timeout=15,env=environment).strip()
    def inspect():
        require(read_json(SYSTEM/'disk-binding.json')==value['diskBinding'])
        mounted=json.loads(output(['/usr/bin/findmnt','--json','--output','TARGET,FSTYPE,UUID,SOURCE','--target',str(MOUNT)]))
        require(isinstance(mounted,dict) and set(mounted)=={'filesystems'}
            and isinstance(mounted['filesystems'],list) and len(mounted['filesystems'])==1)
        mount=mounted['filesystems'][0]
        require(isinstance(mount,dict) and set(mount)=={'target','fstype','uuid','source'}
            and mount['target']==str(MOUNT) and mount['fstype']=='ext4'
            and mount['uuid']==value['diskBinding']['filesystemUuid']
            and isinstance(mount['source'],str) and os.path.realpath(mount['source'])==os.path.realpath(DEVICE))
        device=Path(os.path.realpath(DEVICE));protected(device.parent,directory=True)
        info=device.stat()
        require(stat.S_ISBLK(info.st_mode) and info.st_uid==0 and MOUNT.stat().st_dev==info.st_rdev)
        size=output(['/usr/sbin/blockdev','--getsize64',DEVICE])
        require(re.fullmatch('[1-9][0-9]{0,19}',size) is not None)
        return superblock(output(['/usr/sbin/dumpe2fs','-h',DEVICE]))|dict(deviceBytes=int(size),deviceNumber=info.st_rdev)
    root=SYSTEM/'filesystem-growth'
    with locked(root) as descriptor:
        file=root/(value['operationId']+'.json')
        previous=read_json(file) if file.exists() or file.is_symlink() else None
        def resize(blocks):
            # The child retains the same flock if the caller dies. A second
            # helper cannot enter until the original resize process has exited.
            require(type(descriptor) is int and descriptor>=0)
            subprocess.run(['/usr/sbin/resize2fs',DEVICE,str(blocks)],check=True,
                timeout=300,env=environment,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                pass_fds=(descriptor,))
        return grow(value,previous=previous,inspect=inspect,resize=resize,save=lambda item:atomic(file,item))
