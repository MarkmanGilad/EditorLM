"""Pinned guest delivery contract; the power coordinator owns authorization."""
import base64
from copy import deepcopy
import hashlib
import json
from pathlib import Path

from workspace_billing_funding import digest
from workspace_filesystem_growth import GIB, request
from workspace_rebuild import disk_binding


def growth_request(record, operation_id):
    """Construct only after a controller observation of the expanded disk."""
    compute=record.get('billingCompute') or {}
    if (type(record.get('diskContract')) is not int or record['diskContract']!=1
            or compute.get('azureDiskUniqueId')!=record.get('diskUniqueId')):
        raise ValueError('workspace_filesystem_growth_invalid')
    return request(dict(schemaVersion=1,operationId=operation_id,instanceId=compute.get('instanceId'),
        generation=record.get('generation'),diskBinding=disk_binding(record,restore=True),targetGiB=compute.get('diskGiB')))


def delivery_script(value):
    value=request(value)
    folder=Path(__file__).resolve().parent
    hashes={name:hashlib.sha256((folder/name).read_text(encoding='utf8').encode()).hexdigest()
        for name in ('workspace_filesystem_growth.py','workspace_billing_funding.py')}
    payload=base64.b64encode(json.dumps({'request':value,'hashes':hashes},sort_keys=True,separators=(',',':')).encode()).decode()
    return """set -eu
/usr/bin/python3 -I -B - <<'EDITORLM_FILESYSTEM_GROWTH'
import base64,hashlib,json,os,pathlib,stat,sys
try:
 assert os.geteuid()==0
 payload=json.loads(base64.b64decode('__PAYLOAD__'))
 root=pathlib.Path('/opt/editorlm/provision')
 for name,expected in payload['hashes'].items():
  p=root/name
  for item in (p,*p.parents):
   s=item.lstat();assert s.st_uid==0 and s.st_mode & 0o022==0
   assert stat.S_ISREG(s.st_mode) if item==p else stat.S_ISDIR(s.st_mode)
  assert p.stat().st_nlink==1 and hashlib.sha256(p.read_bytes()).hexdigest()==expected
 sys.path.insert(0,str(root))
 from workspace_filesystem_growth import grow_guest
 print('EDITORLM_FILESYSTEM_GROWTH='+json.dumps(grow_guest(payload['request']),sort_keys=True))
except Exception:
 print('EDITORLM_FILESYSTEM_GROWTH_PENDING')
 sys.exit(1)
EDITORLM_FILESYSTEM_GROWTH
""".replace('__PAYLOAD__',payload)


def delivery_result(value, output):
    value=request(value)
    if not isinstance(output,str):raise ValueError('workspace_filesystem_growth_receipt_invalid')
    rows=[line.removeprefix('EDITORLM_FILESYSTEM_GROWTH=') for line in output.splitlines()
        if line.startswith('EDITORLM_FILESYSTEM_GROWTH=')]
    try:
        if len(rows)!=1:raise ValueError()
        result=json.loads(rows[0])
        if (not isinstance(result,dict) or set(result)!={'schemaVersion','operationId','requestHash','filesystemUuid',
                'deviceBytes','filesystemBytes','blockSize','blockCount'}
                or type(result['schemaVersion']) is not int or result['schemaVersion']!=1
                or result['operationId']!=value['operationId'] or result['requestHash']!=digest(value)
                or result['filesystemUuid']!=value['diskBinding']['filesystemUuid']
                or result['deviceBytes']!=str(value['targetGiB']*GIB)
                or result['filesystemBytes']!=result['deviceBytes']
                or type(result['blockSize']) is not int or result['blockSize'] not in (1024,2048,4096,8192,16384,32768,65536)
                or result['blockCount']!=str(value['targetGiB']*GIB//result['blockSize'])):
            raise ValueError()
    except (ValueError,KeyError,TypeError):
        raise ValueError('workspace_filesystem_growth_receipt_invalid') from None
    return result


def pending_growth(record, operation_id):
    """The physical-growth writer installs this gate atomically with capacity."""
    value=growth_request(record,operation_id)
    return {key:value[key] for key in ('operationId','diskBinding','targetGiB')} | {'request':None,'receipt':None}


def checked_state(record):
    if 'billingDiskGrowth' not in record:return None
    state=record['billingDiskGrowth']
    if not isinstance(state,dict) or set(state)!={'operationId','diskBinding','targetGiB','request','receipt'}:
        raise ValueError('workspace_filesystem_growth_state_invalid')
    expected=growth_request(record,state['operationId'])
    if (type(state['targetGiB']) is not int or any(state[key]!=expected[key]
            for key in ('operationId','diskBinding','targetGiB'))):
        raise ValueError('workspace_filesystem_growth_state_invalid')
    value=state['request']
    if value is None:
        if state['receipt'] is not None:raise ValueError('workspace_filesystem_growth_state_invalid')
    else:
        value=request(value)
        # A retained disk can outlive the VM that first dispatched its guest
        # journal. Preserve that exact request; current VM identity is checked
        # by the controller on both sides of every command.
        if any(value[key]!=state[key] for key in ('operationId','diskBinding','targetGiB')):
            raise ValueError('workspace_filesystem_growth_state_invalid')
        if state['receipt'] is not None:
            delivery_result(value,'EDITORLM_FILESYSTEM_GROWTH='+json.dumps(state['receipt']))
    return deepcopy(state)


def growth_complete(record):
    state=checked_state(record)
    return state is None or state['receipt'] is not None


class FilesystemGrowthDelivery:
    def __init__(self,control,power):self.c,self.power=control,power

    def _physical(self,record):
        from workspace_disk_observation import physical_disk
        proof=self.power.observer(record)
        if proof.get('power')!='running' or proof.get('infrastructure_terminal') is not True:return False
        disk=physical_disk(record,proof)
        return (proof.get('instance_id')==record['billingCompute']['instanceId']
            and disk['disk_id']==record['diskId'] and disk['disk_unique_id']==record['diskUniqueId'])

    def advance(self,user):
        with self.c.lock:
            record=self.c.read(user);state=checked_state(record)
            if state is None or state['receipt'] is not None:return True
            operation=record.get('operation') or {}
            if (operation.get('kind')!='billing-activation'
                    or (record.get('billingSoftware') or {}).get('binding')!=operation.get('binding')
                    or not self._physical(record)):return False
            if state['request'] is None:
                record['billingDiskGrowth']=dict(state,request=growth_request(record,state['operationId']))
                self.c.save_billing_growth_guest(record,state)
                state=record['billingDiskGrowth']
            value=state['request']
        # The root journal owns the single resize dispatch. Repeating this
        # exact request only observes/reconciles that same durable operation.
        output=self.c.azure.command(record['billingCompute']['vmName'],delivery_script(value))
        result=delivery_result(value,output)
        with self.c.lock:
            current=self.c.read(user)
            if (current.get('billingCompute')!=record['billingCompute']
                    or current.get('generation')!=record.get('generation')
                    or current.get('operation')!=operation or not self._physical(current)):return False
            current['billingDiskGrowth']=dict(state,receipt=result)
            self.c.save_billing_growth_guest(current,state)
        # Resizing can outlast the short activation grant. A fresh activation
        # pass must recheck funding and issue an unexpired grant before opening.
        return False
