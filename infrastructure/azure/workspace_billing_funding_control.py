"""Durable funding-grant delivery over the existing verified Azure channel."""
import base64
from copy import deepcopy
import hashlib
import json
from pathlib import Path

from workspace_billing import grace_deadline, MachineBilling, identifier, integer
from workspace_billing_funding import grant, digest, require, decision, activation_denial
from workspace_billing_identity import identity_target


def activation_seed(record, deployment_id, now_us, sequence):
    billing=record['billing']; hold=billing.get('current')
    require(billing['phase']=='running' and billing['drain'] is False and hold and hold['start'] is not None
        and integer(now_us)<integer(billing['coverage_end']))
    MachineBilling._receipt(hold['intent'],hold['receipt'],'reserved')
    return {'sequence':sequence,'deploymentId':deployment_id,'observedAtUs':now_us,
        'coveredUntilUs':billing['coverage_end'],'graceUntilUs':grace_deadline(billing)}


def funding_grant(record, deployment_id, now_us, sequence):
    billing=record['billing']; activation=record['billingActivation']; installed=activation['binding']
    require(record.get('bootstrapped') is True and record.get('lifecycle')=='active'
        and billing['phase']=='running' and activation['cycleId']==billing['cycle_id']
        and installed['instanceId']==record['billingCompute']['instanceId']==record['billingDiskInstance']
        and installed['generation']==record['generation'] and installed['userId']==record['userId']
        and installed['workspaceId']==record['workspaceId'] and integer(now_us)>=billing['last_observed_us'])
    covered=integer(billing['coverage_end']); gaps=billing['outages']
    # A controller outage cannot reset the approved grace beyond the last
    # verified paid boundary. An explicit refusal below overrides it at once.
    end=gaps[-1]['deadline'] if gaps and gaps[-1]['end'] is None else grace_deadline(billing)
    hold=billing.get('current')
    if hold:
        MachineBilling._receipt(hold['intent'],hold['receipt'],'reserved')
        require(hold['start'] is not None)
    else: require(gaps and gaps[-1]['end'] is None)
    binding={key:installed[key] for key in ('userId','workspaceId','instanceId','generation')}
    binding.update(deploymentId=deployment_id,activationId=identifier(activation['activationId']),
        cycleId=identifier(billing['cycle_id']),bootId=identifier(activation['evidence']['bootId']))
    return grant({'schemaVersion':1,'sequence':sequence,'binding':binding,'observedAtUs':now_us,
        'coveredUntilUs':covered,'graceUntilUs':end,'drain':billing['drain'] or now_us>=end,
        'reason':billing.get('drain_reason') if billing['drain'] else 'account_service_unavailable' if now_us>=end else None})


def delivery_script(value):
    grant(value)
    return _delivery_script(value,'publish_guest')


def _delivery_script(value, handler):
    require(handler in ('publish_guest','publish_activation_denial'))
    source=Path(__file__).with_name('workspace_billing_funding.py').read_text(encoding='utf-8').encode()
    payload=base64.b64encode(json.dumps(value,separators=(',',':')).encode()).decode()
    expected=hashlib.sha256(source).hexdigest()
    return '''set -eu
umask 077
/usr/bin/python3 -I -B - <<'EDITORLM_FUNDING'
import base64,hashlib,json,os,pathlib,stat,sys
try:
 assert os.geteuid()==0
 p=pathlib.Path('/opt/editorlm/provision/workspace_billing_funding.py')
 for item in (p,*p.parents):
  s=item.lstat();assert s.st_uid==0 and s.st_mode & 0o022==0
  assert stat.S_ISREG(s.st_mode) if item==p else stat.S_ISDIR(s.st_mode)
 assert p.stat().st_nlink==1 and hashlib.sha256(p.read_bytes()).hexdigest()=='__HASH__'
 sys.path.insert(0,str(p.parent))
 from workspace_billing_funding import __HANDLER__
 result=__HANDLER__(json.loads(base64.b64decode('__PAYLOAD__')))
 print('EDITORLM_FUNDING='+json.dumps(result,sort_keys=True))
except Exception:
 print('EDITORLM_FUNDING_PENDING')
 sys.exit(1)
EDITORLM_FUNDING
'''.replace('__HASH__',expected).replace('__PAYLOAD__',payload).replace('__HANDLER__',handler)


class FundingDelivery:
    def __init__(self,control,power):
        self.c,self.power=control,power
        require(power.c is control and control.configuration.get('deploymentTarget')=='dedicated-test')
        account=identity_target(control.configuration)
        self.deployment_id='credits-new-azure:'+account.project_ref+':'+account.account_origin

    def revoke_activation(self,user):
        with self.c.lock:
            record=self.c.read(identifier(user)); operation=(record or {}).get('operation') or {}
            billing=(record or {}).get('billing') or {}
            if operation.get('kind')!='billing-activation' or billing.get('drain') is not True: return {'action':'wait'}
            proof=self.power.observer(record)
            require(proof['power']=='running' and proof['infrastructure_terminal'] is True)
            activation={key:operation[key] for key in ('binding','cycleId','funding')}
            activation['activationId']=operation['id']
            old=record.get('billingFundingRevoke')
            if old and old['request']['activation']==activation and old['request']['revocation']['reason']==billing['drain_reason']:
                request=old['request']
                if old['delivered']: return {'action':'current','state':'draining'}
            else:
                previous=(record.get('billingFunding') or {}).get('grant') or {}
                sequence=max(operation['funding']['sequence'],previous.get('sequence',0),
                    old['request']['revocation']['sequence'] if old else 0)+1
                request={'activation':activation,'revocation':{'sequence':sequence,
                    'observedAtUs':self.power.meter.clock(),'reason':billing['drain_reason']}}
            record['billingFundingRevoke']={'request':request,'delivered':False}
            self.c.save_billing_revoke(record,old)
        output=self.c.azure.command(record['vmName'],_delivery_script(request,'publish_activation_denial'))
        rows=[line.removeprefix('EDITORLM_FUNDING=') for line in str(output).splitlines() if line.startswith('EDITORLM_FUNDING=')]
        require(len(rows)==1 and len(rows[0])<=2048)
        reply=json.loads(rows[0]); value=activation_denial(request,reply.get('bootId'))
        require(type(reply.get('schemaVersion')) is int and type(reply.get('sequence')) is int and reply=={
            'schemaVersion':1,'sequence':value['sequence'],'grantHash':digest(value),'bootId':value['binding']['bootId'],'state':'draining'})
        with self.c.lock:
            current=self.c.read(user); expected={'request':request,'delivered':False}
            if current.get('billingFundingRevoke')!=expected: return {'action':'reconcile'}
            current['billingFundingRevoke']={'request':request,'delivered':True}
            self.c.save_billing_revoke(current,expected,receipt=value)
        return {'action':'delivered','state':'draining'}

    def sync(self,user):
        with self.c.lock:
            record=self.c.read(identifier(user))
            if (not record or record.get('bootstrapped') is not True or record.get('lifecycle')!='active'
                or record.get('operation') is not None or (record.get('billing') or {}).get('phase')!='running'):
                return {'action':'wait'}
            proof=self.power.observer(record)
            require(proof['power']=='running' and proof['infrastructure_terminal'] is True)
            old=record.get('billingFunding')
            sequence=old['grant']['sequence']+1 if old else 1
            candidate=funding_grant(record,self.deployment_id,self.power.meter.clock(),sequence)
            # Retry the exact durable intent while nothing material changed.
            if old and all(candidate[key]==old['grant'][key] for key in candidate if key not in {'sequence','observedAtUs'}):
                candidate=old['grant']
                if old.get('delivered') is True: return {'action':'current','state':decision(candidate,self.power.meter.clock())}
            record['billingFunding']={'grant':candidate,'delivered':False}
            self.c.save_billing_funding(record,old)
        output=self.c.azure.command(record['vmName'],delivery_script(candidate))
        rows=[line.removeprefix('EDITORLM_FUNDING=') for line in str(output).splitlines() if line.startswith('EDITORLM_FUNDING=')]
        require(len(rows)==1 and len(rows[0])<=2048)
        reply=json.loads(rows[0])
        require(isinstance(reply,dict) and set(reply)=={'schemaVersion','sequence','grantHash','bootId','state'}
            and type(reply['schemaVersion']) is int and reply['schemaVersion']==1
            and type(reply['sequence']) is int and reply['sequence']==candidate['sequence']
            and reply['grantHash']==digest(candidate) and reply['bootId']==candidate['binding']['bootId']
            and reply['state'] in {'funded','grace','draining'}
            and (not candidate['drain'] or reply['state']=='draining'))
        with self.c.lock:
            current=self.c.read(user)
            expected={'grant':candidate,'delivered':False}
            if current.get('billingFunding')!=expected: return {'action':'reconcile'}
            current['billingFunding']={'grant':deepcopy(candidate),'delivered':True}
            self.c.save_billing_funding(current,expected)
        return {'action':'delivered','state':reply['state']}
