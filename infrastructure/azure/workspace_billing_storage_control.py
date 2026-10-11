"""Deliver current logical quota through the existing per-owner controller job."""
import base64
from copy import deepcopy
import hashlib
import json
from pathlib import Path

from workspace_billing import identifier
from workspace_billing_storage import request, require, observed_us, MAX_POLICY_AGE_US
from workspace_billing_funding import grant, digest
from workspace_rebuild import disk_binding

REFRESH_US=60_000_000


def context(record):
    require(record.get('bootstrapped') is True and record.get('lifecycle')=='active'
        and record.get('operation') is None and (record.get('billing') or {}).get('phase')=='running'
        and record.get('diskContract')==1)
    funding=record['billingFunding'];value=grant(funding['grant']);binding=value['binding']
    current=record['billingRegistration']['current'];activation=record['billingActivation']
    require(funding['delivered'] is True and record['billingRegistration']['pending'] is None
        and binding['userId']==record['userId']==current['account_id']
        and binding['workspaceId']==record['workspaceId']==current['workspace_id']
        and binding['instanceId']==record['billingCompute']['instanceId']==current['instance_id']==record['billingDiskInstance']
        and binding['generation']==record['generation'] and binding['cycleId']==record['billing']['cycle_id']
        and binding['activationId']==activation['activationId'] and binding['bootId']==activation['evidence']['bootId'])
    return deepcopy(binding),disk_binding(record,restore=True),deepcopy(current)


def checked_state(record):
    binding,disk,current=context(record);state=record['billingStorage']
    require(isinstance(state,dict) and set(state)=={'request','delivered'} and type(state['delivered']) is bool)
    value=request(state['request']);policy=value['policy']
    require(value['binding']==binding and value['diskBinding']==disk
        and policy['controller_id']==current['controller_id'] and policy['binding_revision']==current['revision']
        and policy['registered_disk_gib']==current['disk_gib'])
    return state


def delivery_script(value):
    request(value)
    folder=Path(__file__).parent
    hashes={name:hashlib.sha256((folder/name).read_text(encoding='utf8').encode()).hexdigest()
        for name in ('workspace_billing_storage.py','workspace_billing_funding.py','workspace_disk_usage.py')}
    payload=base64.b64encode(json.dumps({'request':value,'hashes':hashes},separators=(',',':')).encode()).decode()
    return """set -eu
umask 077
/usr/bin/python3 -I -B - <<'EDITORLM_STORAGE'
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
 from workspace_billing_storage import publish_guest,measure_guest
 reply=publish_guest(payload['request'])
 try: reply['usage']=measure_guest(payload['request'])
 except Exception: reply['usage']=None
 print('EDITORLM_STORAGE='+json.dumps(reply,sort_keys=True))
except Exception:
 print('EDITORLM_STORAGE_PENDING')
 sys.exit(1)
EDITORLM_STORAGE
""".replace('__PAYLOAD__',payload)


class StorageDelivery:
    def __init__(self,control,power):
        self.c,self.power=control,power
        require(power.c is control and control.configuration.get('deploymentTarget')=='dedicated-test')

    def sync(self,user):
        with self.c.lock:
            record=self.c.read(identifier(user))
            if not record or record.get('operation') is not None or not record.get('bootstrapped') or record.get('lifecycle')!='active':
                return {'action':'wait'}
            binding,disk,current=context(record);old=deepcopy(record.get('billingStorage'))
            now=self.power.meter.clock();value=None
            if old and old['request']['binding']==binding and old['request']['diskBinding']==disk:
                checked_state(record);at=observed_us(old['request']['policy']['observed_at'])
                if at<=now<at+REFRESH_US and old['delivered']:return {'action':'current'}
                if at<=now<at+MAX_POLICY_AGE_US and not old['delivered']:value=old['request']
        if value is None:
            policy=self.power.client.storage_policy(current['controller_id'],user,record['workspaceId'],
                binding['instanceId'],current['revision'])
            value=request(dict(schemaVersion=1,sequence=old['request']['sequence']+1 if old else 1,
                binding=binding,policy=policy,diskBinding=disk))
        with self.c.lock:
            latest=self.c.read(user)
            if context(latest)!=(binding,disk,current) or latest.get('billingStorage')!=old:return {'action':'reconcile'}
            proof=self.power.observer(latest)
            require(proof['power']=='running' and proof['infrastructure_terminal'] is True)
            latest['billingStorage']={'request':value,'delivered':False}
            self.c.save_billing_storage(latest,old)
        started=self.power.meter.clock()
        output=self.c.azure.command(latest['vmName'],delivery_script(value))
        finished=self.power.meter.clock()
        rows=[line.removeprefix('EDITORLM_STORAGE=') for line in str(output).splitlines() if line.startswith('EDITORLM_STORAGE=')]
        require(len(rows)==1 and len(rows[0])<=2048)
        reply=json.loads(rows[0])
        require(isinstance(reply,dict) and 'usage' in reply)
        usage=reply.pop('usage')
        from workspace_disk_usage import checked as checked_usage
        try:
            usage=checked_usage(usage,value)
            if usage is not None and not started<=usage['observedAtUs']<=finished:usage=None
        except (ValueError,TypeError,KeyError):usage=None
        require(isinstance(reply,dict) and type(reply.get('schemaVersion')) is int and type(reply.get('sequence')) is int
            and reply=={'schemaVersion':1,'sequence':value['sequence'],'requestHash':digest(value),'bootId':binding['bootId']})
        with self.c.lock:
            latest=self.c.read(user);pending={'request':value,'delivered':False}
            if latest.get('billingStorage')!=pending:return {'action':'reconcile'}
            latest['billingStorage']={'request':deepcopy(value),'delivered':True}
            latest['billingDiskUsage']=usage
            self.c.save_billing_storage(latest,pending)
        return {'action':'delivered'}
