"""Read-only readiness of one anonymous, fenced VM in the new environment."""
import base64
import json
import re

from workspace_billing import identifier
from workspace_target import target
from workspace_warm_pool_contract import checked_intent, require
from workspace_warm_pool_identity import source as identity_source

PREFIX = 'EDITORLM_WARM_READY='


def readiness_script(configuration, intent, vm_id, challenge):
    intent = checked_intent(configuration, intent)
    require(isinstance(challenge, str) and re.fullmatch('[a-f0-9]{64}', challenge))
    selected = target(configuration)
    require(configuration.get('deploymentTarget') == 'dedicated-test')
    subscription, group = selected.scope.split('/')[2], selected.scope.split('/')[4]
    payload = dict(subscription=subscription, group=group, location=selected.location,
                   vmName=intent['vmName'], slotId=intent['slotId'], azureVmId=identifier(vm_id), challenge=challenge)
    encoded = base64.b64encode(json.dumps(payload).encode()).decode()
    return "set -eu\npython3 -B - <<'EDITORLM_WARM_PROBE'\n" + r'''
import base64,json,os,pathlib,re,stat,subprocess,urllib.request
expected=json.loads(base64.b64decode('__PAYLOAD__'))
__IDENTITY_CHECK__
assert os.geteuid()==0
opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
with opener.open(urllib.request.Request('http://169.254.169.254/metadata/instance?api-version=2021-02-01',headers={'Metadata':'true'}),timeout=5) as response:
    instance=json.load(response)['compute']
assert matches_identity(instance,{k:expected[v] for k,v in (
    ('subscriptionId','subscription'),('resourceGroupName','group'),('location','location'),('name','vmName'),('vmId','azureVmId'))})

def protected(path, directory=False):
    p=pathlib.Path(path)
    for item in (p,*p.parents):
        value=item.lstat()
        assert not stat.S_ISLNK(value.st_mode) and value.st_uid==0 and value.st_mode & 0o022==0
        assert stat.S_ISDIR(value.st_mode) if item!=p or directory else stat.S_ISREG(value.st_mode)
    return p

# Cloud-init must have completed successfully, not merely booted the VM.
instance_id=protected('/var/lib/cloud/data/instance-id').read_text().strip()
assert re.fullmatch('[A-Za-z0-9._-]{1,128}',instance_id) and instance_id not in ('.','..')
instance_directory=protected('/var/lib/cloud/instances/'+instance_id,directory=True)
link=pathlib.Path('/var/lib/cloud/instance')
assert link.lstat().st_uid==0 and link.resolve(strict=True)==instance_directory
protected(str(instance_directory/'boot-finished'))
result=protected('/var/lib/cloud/data/result.json')
assert json.loads(result.read_bytes()).get('v1',{}).get('errors')==[]
assert not os.path.ismount('/srv/editorlm')
for name in ('/dev/disk/azure/scsi1/lun0','/etc/editorlm/agent.env','/etc/editorlm/account-bridge.json','/run/editorlm-admission/permit'):
    assert not os.path.lexists(name)
permit=protected('/run/editorlm-admission',directory=True)
assert stat.S_IMODE(permit.stat().st_mode)==0o700
for name in ('editorlm-editor','editorlm-agent'):
    dropin=protected('/etc/systemd/system/'+name+'.service.d/billing-admission.conf')
    assert dropin.read_bytes()==b'[Unit]\nConditionPathExists=/run/editorlm-admission/permit\n'
    raw=subprocess.check_output(['systemctl','show',name,'--property=ActiveState,SubState,MainPID,ConditionResult'],text=True,timeout=5)
    values=dict(line.split('=',1) for line in raw.splitlines() if '=' in line)
    assert values.get('ActiveState')=='inactive' and values.get('SubState')=='dead' and values.get('MainPID')=='0'
protected('/opt/editorlm/code-server/lib/node')
print('EDITORLM_WARM_READY='+json.dumps(dict(schemaVersion=1,slotId=expected['slotId'],azureVmId=expected['azureVmId'],challenge=expected['challenge'],state='fenced-ready'),sort_keys=True))
EDITORLM_WARM_PROBE
'''.replace('__PAYLOAD__', encoded).replace('__IDENTITY_CHECK__', identity_source())


def readiness_receipt(output, intent, vm_id, challenge):
    require(isinstance(output, str) and len(output) <= 65536)
    lines = [line[len(PREFIX):] for line in output.splitlines() if line.startswith(PREFIX)]
    require(len(lines) == 1)
    def unique(pairs):
        result = {}
        for key, value in pairs:
            require(key not in result)
            result[key] = value
        return result
    value = json.loads(lines[0], object_pairs_hook=unique)
    require(value == dict(schemaVersion=1, slotId=intent['slotId'], azureVmId=vm_id,
                          challenge=challenge, state='fenced-ready') and type(value['schemaVersion']) is int)
    return value


class GuestReadiness:
    def __init__(self, configuration, azure, *, overlay=None):
        require(configuration.get('deploymentTarget') == 'dedicated-test'
                and azure.scope == target(configuration).scope)
        self.configuration, self.azure = configuration, azure
        self.cache = None
        if 'warmPoolRelease' in configuration:
            from workspace_warm_pool_cache import WarmCache
            self.cache = WarmCache(configuration, azure, overlay=overlay)

    def __call__(self, intent, vm_id, challenge):
        script = readiness_script(self.configuration, intent, vm_id, challenge)
        try:
            if 'release' in intent:
                require(self.cache is not None)
                # One ARM command includes both fence checks and cache proof;
                # repeated ARM polling must not consume the readiness window.
                cached = self.cache(intent, vm_id, challenge, probe=script)
                return dict(schemaVersion=1,slotId=intent['slotId'],azureVmId=vm_id,challenge=challenge,
                    state='fenced-ready',manifestSha256=cached['manifestSha256'])
            output = self.azure.command(intent['vmName'], script)
            return readiness_receipt(output, intent, vm_id, challenge)
        except Exception:
            # An unavailable guest cannot grant readiness. The coordinator
            # retains its existing intent and bounded expiry/retirement path.
            return None
