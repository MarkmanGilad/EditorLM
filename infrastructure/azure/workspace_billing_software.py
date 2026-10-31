"""Signed installed-software verification before credit-workspace activation.

The caller supplies operator-selected signed documents, never a user request or
an unsigned guest report. The existing cloud installer owns installation.
"""
import base64
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import secrets
from uuid import uuid4

from cloud_release_contract import ACTIVITY_HELPERS, PROFILES, parse, require, verify_release
from cloud_release_installer import directory
from cloud_release_inspection import inventory_fingerprint
from workspace_billing_bootstrap import BillingBootstrap
from workspace_rebuild import disk_binding


def credit_manifest(manifest):
    core = [component for component in manifest['components'] if component['id'] == 'editorlm-core']
    required = {'out/src/gateway/serviceDeployment.js', 'out/src/gateway/cloudAccountConnection.js',
                'out/src/gateway/accountSnapshot.js', 'out/src/gateway/accountService.js',
                'out/src/core/cloudIdleSession.js', 'out/src/integrations/cloudIdleSession.js',
                'out/src/integrations/cloudClaudeActivity.js',
                'out/src/integrations/editorLmBridge.js'}
    require(len(core) == 1 and required <= {item['path'] for item in core[0]['files']}, 'credit_core_release_required')


def expectations(manifest, trust, record, nonce):
    credit_manifest(manifest)
    components = []
    for component in manifest['components']:
        area, folder = directory(component)
        publisher, name, _ = PROFILES[component['id']]
        value = {'area': area, 'directory': folder, 'inventory': inventory_fingerprint(component['files']),
                 'version': component['version']}
        if publisher: value['extensionId'] = publisher + '.' + name
        else: value.update(pointer='bin/pandoc' if component['id'] == 'pandoc' else 'runtime/python-3.12.10',
                           entry='bin/pandoc' if component['id'] == 'pandoc' else '')
        components.append(value)
    return {'components': components, 'trust': trust, 'releaseId': manifest['releaseId'],
            'generation': record['generation'], 'vmId': record['billingCompute']['azureVmId'],
            'diskBinding': disk_binding(record, restore=True), 'nonce': nonce}


def inspection_script(expected):
    source = Path(__file__).with_name('cloud_release_inspection.py').read_text(encoding='utf-8')
    encoded = base64.b64encode(json.dumps(expected, separators=(',', ':')).encode()).decode()
    script = "set -eu\n/usr/bin/python3 - <<'EDITORLM_INSPECTION'\n" + source + "\nimport base64,sys\ntry:\n"
    script += " result=inspect_guest(json.loads(base64.b64decode('" + encoded + "')),require_running=False)\n"
    script += " print('EDITORLM_RELEASE_INSPECTION='+json.dumps(result,sort_keys=True))\nexcept Exception:\n"
    script += " print('EDITORLM_RELEASE_INSPECTION_FAILED')\n sys.exit(1)\nEDITORLM_INSPECTION\n"
    return script, hashlib.sha256(source.encode()).hexdigest()


def inspection_result(output, expected):
    lines = [line.removeprefix('EDITORLM_RELEASE_INSPECTION=') for line in str(output).splitlines()
             if line.startswith('EDITORLM_RELEASE_INSPECTION=')]
    require(len(lines) == 1 and len(lines[0]) < 4096, 'release_inspection_failed')
    result = parse(lines[0].encode())
    checked = {key: expected[key] for key in ('nonce', 'generation', 'vmId', 'releaseId')}
    checked.update(manifestSha256=expected['trust']['manifestSha256'], activationState='stopped',
                   componentsVerified=len(expected['components']),
                   filesVerified=sum(c['inventory']['files'] for c in expected['components']))
    require(result == checked, 'release_inspection_failed')
    return result


def installation_script(expected, configuration, delivery, *, prepared=False, action="install", previous=None, previous_boot=None, observation_seconds=None, cleanup_request=None):
    """Reuse the authenticated overlay; verify its installer before importing it."""
    retention = action in ('observe','cleanup','cleanup_recover','cleanup_cycle')
    require(type(prepared) is bool and action in ('install','preflight','recover','observe','cleanup','cleanup_recover','cleanup_cycle'), 'bootstrap_mode_invalid')
    if retention:
        require(delivery=={} and not prepared and previous is None and previous_boot is None
            and type(observation_seconds) is int and 0<observation_seconds<=2147483647,'retention_guest_policy_invalid')
    else:require(observation_seconds is None,'retention_guest_policy_invalid')
    require((action=='cleanup_cycle' and isinstance(cleanup_request,dict))
        or (action!='cleanup_cycle' and cleanup_request is None),'retention_guest_policy_invalid')
    folder = Path(__file__).parent
    names = ['cloud_release_contract.py', 'cloud-release-signature.cjs', 'cloud_release_download.py',
             'cloud_release_installer.py', 'cloud_release_generation.py', 'cloud_release_inspection.py',
             'workspace_billing_install.py', 'install-cloud-codex-update.py']
    if action == 'install':
        names += sorted(set().union(*ACTIVITY_HELPERS.values()))
    if retention:
        names += ['cloud_release_retention.py','cloud_release_references.py','cloud_release_cleanup.py','workspace_billing_cleanup.py']
    if retention or action == 'recover' and 'activationAbort' in expected:
        names += ['workspace_billing_activation_guest.py','workspace_billing_funding.py','workspace_billing_storage.py',
                  'workspace_disk_usage.py','workspace_filesystem_growth.py','workspace_trial_history.py',
                  'workspace_trial_history_guest.py','workspace_trial_history_service.py','workspace_trial_history_lifecycle.py',
                  'workspace_rebuild.py','workspace_target.py']
    from workspace_installer_delivery import bundle, GUEST, failure_report
    installer, hashes = bundle(folder, names + ['profile.py'])
    payload = {'configuration': {key: configuration[key] for key in ('trustAnchor', 'base')},
               'delivery': delivery, 'expected': expected, 'hashes': hashes, 'installer': installer}
    if retention: payload['observationSeconds'] = observation_seconds
    if action=='cleanup_cycle':payload['cleanupRequest']=cleanup_request
    if prepared: payload['prepared'] = True
    if action == 'preflight': payload.update(previous=previous, previousBootId=previous_boot)
    raw = json.dumps(payload, separators=(',', ':')).encode()
    require(len(raw) <= 128 * 1024, 'release_delivery_invalid')
    encoded = base64.b64encode(raw).decode()
    return '''set -eu
umask 077
/usr/bin/python3 -I -B - <<'EDITORLM_SIGNED_INSTALL'
import base64,hashlib,json,os,pathlib,sys
try:
 payload=json.loads(base64.b64decode('__PAYLOAD__'))
__INSTALLER__
except Exception as error:
 print('EDITORLM_RELEASE_INSTALL_FAILED')
__DIAGNOSTIC__
 sys.exit(1)
EDITORLM_SIGNED_INSTALL
'''.replace('__PAYLOAD__', encoded).replace('__DIAGNOSTIC__', '\n'.join(' '+line for line in failure_report().splitlines())).replace('__INSTALLER__', '\n'.join(' '+line for line in GUEST.strip().splitlines())).replace('__EXECUTE__', "from __MODULE__ import __ENTRY__\n  result=__ENTRY__(payload)\n  __RECEIPT__").replace('__MODULE__','workspace_billing_cleanup' if retention else 'workspace_billing_install').replace('__ENTRY__', action + '_guest').replace('__RECEIPT__',
        "print('EDITORLM_RELEASE_INSTALLED='+payload['expected']['nonce'])" if action == 'install' else
        "print('EDITORLM_RELEASE_" + action.upper() + "='+json.dumps(result,sort_keys=True))")


class BillingSoftware:
    def __init__(self, control, power, configuration):
        require(isinstance(configuration, dict) and set(configuration) == {'trustAnchor', 'base', 'node'},
                'release_configuration_invalid')
        self.c, self.power = control, power
        self.configuration = deepcopy(configuration)
        self.bootstrap = BillingBootstrap(control, power)

    def verify(self, user, agent_token, raw, keyring, *, delivery=None, prepared=False):
        require(type(prepared) is bool, 'bootstrap_mode_invalid')
        decision = self.power.tick(user)
        if decision.get('allow_new_work') is not True: return decision
        with self.c.lock:
            record = self.bootstrap._record(user)
            receipt = record.get('billingBootstrap')
            require(isinstance(receipt, dict) and receipt.get('state') == 'configured', 'bootstrap_configuration_required')
            binding = receipt['binding']
            require(binding == self.bootstrap._binding(record, agent_token, binding['operationId']), 'bootstrap_binding_changed')
            operation = record.get('operation')
            if operation is not None and operation.get('kind') != 'billing-software': return {'action': 'wait'}
            previous_trust = deepcopy(record.get('releaseTrust'))
        # Real signature verification launches a local verifier; never wait for
        # it while holding the controller-wide metering lock.
        manifest, trust = verify_release(raw, keyring, self.configuration['trustAnchor'], self.configuration['node'],
            channel='sandbox', base=self.configuration['base'], state=previous_trust)
        if operation is not None:
            require(operation.get('binding') == binding and operation.get('trust') == trust
                    and operation.get('releaseId') == manifest['releaseId']
                    and operation.get('prepared', False) is prepared, 'bootstrap_release_changed')
        expected = expectations(manifest, trust, record, secrets.token_hex(32))
        with self.c.lock:
            current = self.bootstrap._record(user)
            require(current.get('releaseTrust') == previous_trust and current.get('billingBootstrap') == receipt
                    and current['billingCompute'] == record['billingCompute'], 'bootstrap_binding_changed')
            proof = self.power.observer(current)
            if proof['power'] != 'running' or proof['infrastructure_terminal'] is not True: return {'action': 'wait'}
            intent = {'kind': 'billing-software', 'id': operation['id'] if operation else str(uuid4()),
                      'binding': binding, 'trust': trust, 'releaseId': manifest['releaseId'], 'nonce': expected['nonce']}
            if prepared: intent['prepared'] = True
            current['operation'] = intent
            current['releaseTrust'] = trust
            self.c.save_billing_software(current, operation)
        inspection, inspector_hash = inspection_script(expected)
        if delivery is not None:
            script = installation_script(expected, self.configuration, delivery, prepared=prepared)
            # Entry uses normal signed delivery even for a warm machine; its
            # installer reuses verified cached bytes. Both installation modes
            # keep admission closed and inspect in a separate Python process,
            # without a second ARM dispatch/poll cycle. set -e prevents this
            # read-only inspection if installation fails.
            script += '\n' + inspection
            output = self.c.azure.command(record['billingCompute']['vmName'], script)
            receipts = [line for line in str(output).splitlines() if line.startswith('EDITORLM_RELEASE_INSTALLED=')]
            require(receipts == ['EDITORLM_RELEASE_INSTALLED=' + expected['nonce']], 'release_installation_failed')
            # Reconcile coverage before accepting evidence. Inspection is
            # read-only and leaves admission closed, including after a slow
            # download. No lock spans the ARM command.
            decision = self.power.tick(user)
            if decision.get('allow_new_work') is not True: return decision
        if delivery is None:
            output = self.c.azure.command(record['billingCompute']['vmName'], inspection)
        result = inspection_result(output, expected)
        decision = self.power.tick(user)
        if decision.get('allow_new_work') is not True: return decision
        with self.c.lock:
            current = self.bootstrap._record(user)
            require(current['billingCompute'] == record['billingCompute']
                    and self.bootstrap._binding(current, agent_token, binding['operationId']) == binding,
                    'bootstrap_binding_changed')
            proof = self.power.observer(current)
            if proof['power'] != 'running' or proof['infrastructure_terminal'] is not True: return {'action': 'wait'}
            current['operation'] = None
            self.c.save_billing_software(current, intent, receipt={'binding': binding, 'trust': trust,
                'releaseId': manifest['releaseId'], 'evidence': result, 'inspectorSha256': inspector_hash})
        return {'action': 'activate'}
