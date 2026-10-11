"""Financial, physical and signed-software gates for new Azure editor admission."""
import base64
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import secrets
from uuid import uuid4

from cloud_release_contract import parse, require, verify_release
from workspace_billing import BillingDenied, BillingUnavailable, MachineBilling, identifier
from workspace_billing_bootstrap import BillingBootstrap
from workspace_billing_software import expectations
from workspace_billing_recovery import installed_trust, recovery_proof
from workspace_billing_funding import activation_funding, digest as funding_digest
from workspace_billing_funding_control import activation_seed, FundingDelivery
from workspace_billing_identity import identity_target
from workspace_filesystem_growth_control import FilesystemGrowthDelivery, growth_complete


def coder_ready(control, record):
    owner = control.coder.call('GET', '/users/' + identifier(record['coderOwnerId']))
    require(isinstance(owner, dict) and owner.get('id') == record['coderOwnerId']
            and owner.get('email', '').casefold() == record['email'] and owner.get('status') == 'active'
            and owner.get('login_type') == 'oidc' and isinstance(owner.get('roles'), list)
            and all(isinstance(role, dict) and role.get('name') not in {'owner', 'user-admin', 'template-admin'}
                    for role in owner['roles']), 'activation_owner_changed')
    workspace = control.coder.call('GET', '/workspaces/' + identifier(record['workspaceId']))
    require(isinstance(workspace, dict) and workspace.get('id') == record['workspaceId']
            and workspace.get('owner_id') == owner['id'] and workspace.get('name') == 'integration-workspace'
            and workspace.get('template_id') == control.configuration['templateId']
            and workspace.get('deleted') is False, 'activation_workspace_changed')
    build = workspace.get('latest_build')
    require(isinstance(build, dict) and build.get('workspace_id') == record['workspaceId'], 'activation_build_changed')
    build_id = identifier(build.get('id'))
    if build.get('status') != 'running' or (build.get('job') or {}).get('status') != 'succeeded': return False
    resources = control.coder.call('GET', '/workspacebuilds/' + build_id + '/resources')
    require(isinstance(resources, list) and all(isinstance(resource, dict) for resource in resources), 'activation_agents_invalid')
    agents = [agent for resource in resources for agent in (resource.get('agents') or [])]
    require(len(agents) == 1 and isinstance(agents[0], dict) and agents[0].get('name') == 'main', 'activation_agents_invalid')
    agent = agents[0]; identifier(agent.get('id'))
    apps = [app for app in agent.get('apps', []) if isinstance(app, dict) and app.get('slug') == 'editorlm']
    require(len(apps) == 1 and apps[0].get('url') == 'http://127.0.0.1:8080/', 'activation_application_invalid')
    return agent.get('status') == 'connected' and apps[0].get('health') == 'healthy'


def activation_script(expected, grant, *, continuity=None, abort_recovery=None):
    folder = Path(__file__).parent
    names = ['cloud_release_contract.py', 'cloud-release-signature.cjs', 'cloud_release_download.py',
             'cloud_release_installer.py', 'cloud_release_generation.py', 'cloud_release_inspection.py',
             'workspace_billing_install.py', 'install-cloud-codex-update.py', 'workspace_billing_activation_guest.py',
             'workspace_billing_funding.py', 'workspace_billing_storage.py', 'workspace_disk_usage.py', 'workspace_filesystem_growth.py',
             'workspace_trial_history.py', 'workspace_trial_history_guest.py', 'workspace_trial_history_service.py',
             'workspace_trial_history_lifecycle.py', 'workspace_rebuild.py', 'workspace_target.py']
    hashes = {name: hashlib.sha256((folder / name).read_text(encoding='utf-8').encode()).hexdigest() for name in names}
    if continuity is not None:
        from workspace_trial_history import checked_receipt
        checked_receipt(continuity,expected['diskBinding'])
    payload = {'expected': expected, 'grant': grant, 'hashes': hashes, 'historyContinuity':continuity}
    if abort_recovery is not None:payload['recoveryProof']=abort_recovery
    encoded = base64.b64encode(json.dumps(payload, separators=(',', ':')).encode()).decode()
    return '''set -eu
umask 077
/usr/bin/python3 -I -B - <<'EDITORLM_ACTIVATION'
import base64,hashlib,json,os,pathlib,sys
try:
 assert os.geteuid()==0
 payload=json.loads(base64.b64decode('__PAYLOAD__'))
 root=pathlib.Path('/opt/editorlm/provision')
 for name,digest in payload['hashes'].items():
  p=root/name
  for part in [p,*p.parents]:
   assert not part.is_symlink()
   s=part.stat();assert s.st_uid==0 and s.st_mode & 0o022==0
  assert p.is_file() and p.stat().st_nlink==1 and hashlib.sha256(p.read_bytes()).hexdigest()==digest
 sys.path.insert(0,str(root))
 from workspace_billing_activation_guest import __ENTRY__
 result=__ENTRY__(payload)
 print('__PREFIX__'+json.dumps(result,sort_keys=True))
except Exception:
 print('EDITORLM_WORKSPACE_ACTIVATION_PENDING')
 sys.exit(1)
EDITORLM_ACTIVATION
'''.replace('__PAYLOAD__', encoded).replace('__ENTRY__','activate_guest' if abort_recovery is None else 'abort_guest').replace(
    '__PREFIX__','EDITORLM_WORKSPACE_ACTIVATED=' if abort_recovery is None else 'EDITORLM_RELEASE_ABORT=')


def activation_result(output, expected, grant):
    lines = [line.removeprefix('EDITORLM_WORKSPACE_ACTIVATED=') for line in str(output).splitlines()
             if line.startswith('EDITORLM_WORKSPACE_ACTIVATED=')]
    require(len(lines) == 1 and len(lines[0]) <= 4096, 'activation_receipt_invalid')
    result = parse(lines[0].encode())
    boot = identifier(result.get('bootId'))
    checked = {key: expected[key] for key in ('nonce', 'generation', 'vmId', 'releaseId')}
    checked.update(activationState='active', activationId=grant['activationId'], cycleId=grant['cycleId'], bootId=boot,
                   manifestSha256=expected['trust']['manifestSha256'], componentsVerified=len(expected['components']),
                   filesVerified=sum(c['inventory']['files'] for c in expected['components']))
    value=activation_funding(grant,boot)
    checked['funding']={'schemaVersion':1,'sequence':value['sequence'],'grantHash':funding_digest(value),'bootId':boot,'state':'funded'}
    require(isinstance(result.get('funding'),dict) and type(result['funding'].get('schemaVersion')) is int
        and type(result['funding'].get('sequence')) is int,'activation_receipt_invalid')
    require(result == checked, 'activation_receipt_invalid')
    return result


class BillingActivation:
    def __init__(self, control, power):
        self.c, self.power = control, power
        self.bootstrap = BillingBootstrap(control, power)
        account=identity_target(control.configuration)
        self.deployment_id='credits-new-azure:'+account.project_ref+':'+account.account_origin

    def _admit(self, user):
        decision = self.power.tick(user)
        if decision.get('allow_new_work') is not True: return decision, None
        with self.c.lock:
            record = self.bootstrap._record(user)
            billing = record.get('billing') or {}; hold = billing.get('current')
            # Grace protects existing work but is not permission to open a new
            # editor session without a positively rechecked reservation.
            if billing.get('phase') != 'running' or not hold or hold.get('start') is None:
                return {'action': 'wait'}, None
            MachineBilling._receipt(hold['intent'], hold['receipt'], 'reserved')
            intent = deepcopy(hold['intent'])
        try:
            response = self.power.client.admit(user, intent['id'])
            if (not isinstance(response, dict) or response.get('admitted') is not True or type(response.get('hour_number')) is not int
                    or response != dict(intent, admitted=True)):
                raise BillingUnavailable('billing_admission_invalid')
        except BillingDenied:
            self.power.meter.block_new_work(user)
            return {'action': 'drain', 'allow_new_work': False}, None
        except BillingUnavailable:
            return {'action': 'wait'}, None
        with self.c.lock:
            current = self.bootstrap._record(user)
            billing = current.get('billing') or {}
            if ((billing.get('current') or {}).get('intent') != intent or billing.get('drain') is not False
                    or billing.get('coverage_end', 0) <= self.power.meter.clock()):
                return {'action': 'wait'}, None
        return {'action': 'continue'}, current

    def advance(self, user, agent_token, configuration, raw, keyring):
        decision, record = self._admit(user)
        if record is None:
            if decision.get('action')=='drain': FundingDelivery(self.c,self.power).revoke_activation(user)
            return decision
        software = record.get('billingSoftware') or {}; binding = software.get('binding')
        require(isinstance(binding, dict) and binding == (record.get('billingBootstrap') or {}).get('binding')
                and binding == self.bootstrap._binding(record, agent_token, binding['operationId'])
                and installed_trust(record) is not None and software.get('trust') == installed_trust(record), 'activation_software_required')
        require(isinstance(configuration, dict) and set(configuration) == {'trustAnchor', 'base', 'node'}, 'release_configuration_invalid')
        manifest, trust = verify_release(raw, keyring, configuration['trustAnchor'], configuration['node'],
            channel='sandbox', base=configuration['base'], state=installed_trust(record))
        require(trust == software['trust'] and manifest['releaseId'] == software['releaseId'], 'activation_release_changed')
        expected = expectations(manifest, trust, record, secrets.token_hex(32))
        recovery = recovery_proof(record)
        if recovery is not None: expected['recovery'] = recovery
        with self.c.lock:
            current = self.bootstrap._record(user)
            require(current['billingCompute'] == record['billingCompute'] and current.get('billingSoftware') == software
                    and current.get('releaseTrust') == record.get('releaseTrust')
                    and current.get('billingRecovery') == record.get('billingRecovery'),
                    'activation_binding_changed')
            billing = current['billing']; cycle = billing['cycle_id']
            require(cycle == record['billing']['cycle_id'] and billing['drain'] is False, 'activation_billing_changed')
            if (billing.get('current') or {}).get('intent') != (record['billing'].get('current') or {}).get('intent'):
                return {'action': 'wait'}
            operation = current.get('operation')
            if operation is not None and operation.get('kind') != 'billing-activation': return {'action': 'wait'}
            previous = current.get('billingActivation') or {}
            activation_id = operation['id'] if operation else (
                previous['activationId'] if previous.get('cycleId') == cycle and previous.get('binding') == binding else str(uuid4()))
            if operation:
                require(operation['binding'] == binding and operation['cycleId'] == cycle and operation['trust'] == trust,
                        'activation_operation_changed')
            now_us = self.power.meter.clock(); now = now_us / 1000000
            expires = min(now + 90, billing['coverage_end'] / 1000000)
            if expires <= now: return {'action': 'wait'}
            proof = self.power.observer(current)
            if proof['power'] != 'running' or proof['infrastructure_terminal'] is not True: return {'action': 'wait'}
            stored=(current.get('billingFunding') or {}).get('grant')
            previous_seed=operation['funding'] if operation else (
                {key:stored[key] for key in ('sequence','observedAtUs','coveredUntilUs','graceUntilUs')}
                | {'deploymentId':stored['binding']['deploymentId']} if stored else None)
            seed=activation_seed(current,self.deployment_id,now_us,previous_seed['sequence']+1 if previous_seed else 1)
            same_activation=operation is not None or stored and stored['binding']['activationId']==activation_id and stored['binding']['cycleId']==cycle
            if previous_seed and same_activation and all(seed[key]==previous_seed[key] for key in seed if key not in ('sequence','observedAtUs')):
                seed=previous_seed
            intent = {'kind': 'billing-activation', 'id': activation_id, 'binding': binding, 'cycleId': cycle,
                      'trust': trust, 'releaseId': manifest['releaseId'], 'nonce': expected['nonce'], 'expiresAt': expires,'funding':seed}
            current['operation'] = intent
            self.c.save_billing_activation(current, operation)
        if not FilesystemGrowthDelivery(self.c,self.power).advance(user):return {'action':'wait'}
        grant = {'activationId': activation_id, 'binding': binding, 'cycleId': cycle, 'expiresAt': expires,'funding':seed}
        from workspace_trial_history_control import continuity as history_continuity
        output = self.c.azure.command(record['billingCompute']['vmName'],
            activation_script(expected, grant, continuity=history_continuity(record)))
        result = activation_result(output, expected, grant)
        decision, current = self._admit(user)
        if current is None:
            if decision.get('action')=='drain': FundingDelivery(self.c,self.power).revoke_activation(user)
            return decision
        if not coder_ready(self.c, current): return {'action': 'wait'}
        with self.c.lock:
            current = self.bootstrap._record(user)
            require(current['billingCompute'] == record['billingCompute'] and current.get('billingSoftware') == software
                    and current.get('releaseTrust') == record.get('releaseTrust')
                    and current.get('billingRecovery') == record.get('billingRecovery')
                    and self.bootstrap._binding(current, agent_token, binding['operationId']) == binding,
                    'activation_binding_changed')
            billing = current['billing']
            if (billing['cycle_id'] != cycle or billing.get('phase') != 'running' or billing['drain'] is not False
                    or billing.get('coverage_end', 0) <= self.power.meter.clock()): return {'action': 'wait'}
            proof = self.power.observer(current)
            if proof['power'] != 'running' or proof['infrastructure_terminal'] is not True: return {'action': 'wait'}
            current['operation'] = None
            self.c.save_billing_activation(current, intent, receipt={'activationId': activation_id, 'binding': binding,
                'trust': trust, 'releaseId': manifest['releaseId'], 'cycleId': cycle, 'evidence': result,
                'verifiedAtUs': self.power.meter.clock()})
        return {'action': 'ready'}

    def ready(self, user):
        # Already admitted work keeps its paid coverage/outage grace. A failed
        # account RPC must not close the proxy while the approved meter still
        # permits work; activating a stopped editor uses the stricter gate.
        decision = self.power.tick(user)
        if decision.get('allow_new_work') is not True: return False
        with self.c.lock:
            record = self.bootstrap._record(user)
        if not growth_complete(record):return False
        receipt = record.get('billingActivation') or {}; software = record.get('billingSoftware') or {}
        binding = receipt.get('binding')
        if (not isinstance(binding, dict) or binding.get('manifestHash') != self.bootstrap.manifest_hash
                or binding.get('overlayHash') != self.bootstrap.overlay_hash
                or binding.get('instanceId') != record['billingCompute']['instanceId']
                or binding.get('generation') != record['generation']
                or record.get('bootstrapped') is not True or record.get('operation') is not None
                or record.get('lifecycle') != 'active' or receipt.get('binding') != software.get('binding')
                or installed_trust(record) is None or receipt.get('trust') != installed_trust(record)
                or receipt.get('cycleId') != record['billing']['cycle_id']): return False
        hold = record['billing'].get('current')
        if hold is not None:
            intent = hold['intent']
            MachineBilling._receipt(intent, hold['receipt'], 'reserved')
            try:
                response = self.power.client.admit(user, intent['id'])
                if (not isinstance(response, dict) or response.get('admitted') is not True
                        or type(response.get('hour_number')) is not int or response != dict(intent, admitted=True)):
                    raise BillingUnavailable('billing_admission_invalid')
            except BillingDenied:
                self.power.meter.block_new_work(user)
                return False
            except BillingUnavailable:
                pass
        # Time/provider checks can overlap a reservation renewal or drain. Use
        # the newest persisted meter before serving the existing editor URL.
        decision = self.power.tick(user)
        if decision.get('allow_new_work') is not True: return False
        with self.c.lock:
            current = self.bootstrap._record(user)
            if (current.get('billingActivation') != receipt or current.get('operation') is not None
                    or current.get('releaseTrust') != record.get('releaseTrust')
                    or current.get('billingRecovery') != record.get('billingRecovery')
                    or not growth_complete(current)
                    or current.get('bootstrapped') is not True or current.get('lifecycle') != 'active'
                    or current['billing']['cycle_id'] != receipt['cycleId']): return False
            record = current
        proof = self.power.observer(record)
        if not (proof['power'] == 'running' and proof['infrastructure_terminal'] is True and coder_ready(self.c, record)):
            return False
        self.c.save_billing_admission(record, receipt, self.power.meter.clock())
        return True
