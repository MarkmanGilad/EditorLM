"""Disk-bound stop receipts; collection failures never block safe power-off."""
import base64
from copy import deepcopy
import hashlib
import json
from pathlib import Path

from workspace_rebuild import disk_binding
from workspace_trial_history import require, checked_receipt, identifier
from workspace_billing_editor import parse


def checked_stop(value):
    require(isinstance(value,dict) and set(value)=={'schemaVersion','idleId','ticket','binding','diskBinding','receipt'}
        and type(value['schemaVersion']) is int and value['schemaVersion']==1)
    identifier(value['idleId']);binding=value['binding']
    require(isinstance(binding,dict) and set(binding)=={'instanceId','cycleId','vmId','generation','bootId'}
        and type(binding['generation']) is int and binding['generation']>0)
    for key in ('instanceId','cycleId','vmId','bootId'):identifier(binding[key])
    ticket=value['ticket'];require(isinstance(ticket,str) and len(ticket)==64 and all(c in '0123456789abcdef' for c in ticket))
    disk=disk_binding(value['diskBinding'],restore=True);require(disk==value['diskBinding'])
    if value['receipt'] is not None:
        proof=checked_receipt(value['receipt'],disk)
        require(proof['bootId']==binding['bootId'] and proof['phase']=='sealed' and proof['sealedFor']==ticket)
    return deepcopy(value)


def stop_record(record,operation,proof):
    require(operation.get('kind')=='billing-idle' and operation.get('phase') in {'committed','submitted'})
    return checked_stop(dict(schemaVersion=1,idleId=operation['id'],ticket=operation['ticket'],
        binding=operation['binding'],diskBinding=disk_binding(record,restore=True),receipt=proof))


def stop_script(record,operation):
    value=stop_record(record,operation,None)
    names=('workspace_trial_history.py','workspace_trial_history_guest.py','workspace_trial_history_service.py',
        'workspace_trial_history_lifecycle.py','workspace_rebuild.py','workspace_target.py')
    folder=Path(__file__).parent
    hashes={name:hashlib.sha256((folder/name).read_text(encoding='utf-8').encode()).hexdigest() for name in names}
    payload=base64.b64encode(json.dumps(dict(stop=value,hashes=hashes),separators=(',',':')).encode()).decode()
    return '''set -eu
umask 077
/usr/bin/python3 -I -B - <<'EDITORLM_HISTORY_STOP'
import base64,hashlib,json,os,pathlib,sys
try:
 assert os.geteuid()==0
 payload=json.loads(base64.b64decode('__PAYLOAD__'))
 root=pathlib.Path('/opt/editorlm/provision')
 for name,digest in payload['hashes'].items():
  path=root/name
  for part in [path,*path.parents]:
   info=part.lstat();assert not part.is_symlink() and info.st_uid==0 and info.st_mode&0o022==0
  assert path.is_file() and path.stat().st_nlink==1 and hashlib.sha256(path.read_bytes()).hexdigest()==digest
 sys.path.insert(0,str(root))
 from workspace_trial_history_lifecycle import suspend
 stop=payload['stop']
 value=suspend(stop['diskBinding'],stop['binding']['bootId'],stop['ticket'])
 print('EDITORLM_TRIAL_HISTORY='+json.dumps(value,sort_keys=True))
except Exception:
 print('EDITORLM_TRIAL_HISTORY_UNAVAILABLE')
 sys.exit(1)
EDITORLM_HISTORY_STOP
'''.replace('__PAYLOAD__',payload)


def capture(control,record,operation):
    proof=None
    try:
        output=control.azure.command(record['vmName'],stop_script(record,operation))
        require(isinstance(output,str) and len(output)<=16384)
        lines=[line.removeprefix('EDITORLM_TRIAL_HISTORY=') for line in output.splitlines()
            if line.startswith('EDITORLM_TRIAL_HISTORY=')]
        require(len(lines)==1)
        proof=parse(lines[0]);stop_record(record,operation,proof)
    except Exception:
        # Root collection/transport uncertainty is not a reason to keep charging
        # a safely frozen VM. Persist unknown before the provider power request.
        proof=None
    return stop_record(record,operation,proof)


def continuity(record):
    """Only a completed committed stop can supply the guest's exact old seal.

    The guest additionally compares the entire saved journal and directory inode;
    an intervening boot/work/gap cannot be repaired by this controller receipt.
    This is activation input, not fresh stopped-history publication: publication
    must also prove the current closed cycle and present physical resource state.
    """
    value=record.get('billingTrialHistoryStop')
    if value is None:return None
    value=checked_stop(value)
    if value['diskBinding']!=disk_binding(record,restore=True) or value['receipt'] is None:return None
    last=record.get('billingIdleLast') or {};operation=last.get('operation') or {}
    if (last.get('outcome')!='deallocated' or operation.get('id')!=value['idleId']
            or operation.get('ticket')!=value['ticket'] or operation.get('binding')!=value['binding']
            or operation.get('phase') not in {'committed','submitted'}):return None
    return deepcopy(value['receipt'])
