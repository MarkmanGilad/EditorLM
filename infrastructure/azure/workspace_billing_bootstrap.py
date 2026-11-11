"""Durable preparation of a metered new VM, before software readiness/admission."""
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import re
from uuid import uuid4

from workspace_billing import BillingStateError, identifier
from workspace_billing_guest import bootstrap_manifest
from workspace_billing_identity import identity_target
from workspace_bootstrap import initial_script, encrypted_credentials, finish_script
from workspace_bootstrap_journal import step_script, step_result
from workspace_rebuild import disk_binding
from workspace_target import target


def require(value):
    if not value: raise BillingStateError('billing_bootstrap_invalid')


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


class BillingBootstrap:
    def __init__(self, control, power):
        self.c, self.power = control, power
        self.configuration = deepcopy(control.configuration)
        self.target = target(self.configuration)
        require(self.configuration.get('deploymentTarget') == 'dedicated-test')
        identity = identity_target(self.configuration)
        require(getattr(control.verify, 'credit_target', None) == identity
                and getattr(power.client, 'origin', None) == identity.account_origin)
        self.manifest_hash = digest(bootstrap_manifest(self.configuration))
        self.overlay_hash = self.configuration.get('overlayHash')
        require(isinstance(self.overlay_hash, str) and re.fullmatch('[0-9a-f]{64}', self.overlay_hash))

    def _record(self, user):
        record = self.c.read(identifier(user))
        require(isinstance(record, dict) and record.get('userId') == user)
        compute = record.get('billingCompute')
        require(isinstance(compute, dict) and record.get('billingDiskInstance') == compute.get('instanceId'))
        identifier(compute.get('azureVmId')); identifier(compute.get('instanceId'))
        require(type(record.get('generation')) is int and 1 <= record['generation'] < 2147483647)
        disk_binding(record, restore=True)
        return record

    def _binding(self, record, agent_token, operation_id):
        require(isinstance(agent_token, str) and re.fullmatch('[A-Za-z0-9_-]{20,256}', agent_token))
        key = record.get('key')
        require(isinstance(key, str) and re.fullmatch('[A-Za-z0-9_-]{43}', key))
        return {'operationId': operation_id, 'instanceId': record['billingCompute']['instanceId'],
                'userId': record['userId'], 'workspaceId': identifier(record.get('workspaceId')),
                'generation': record['generation'], 'manifestHash': self.manifest_hash,
                'overlayHash': self.overlay_hash,
                'credentialsHash': digest({'userId': record['userId'], 'agentToken': agent_token, 'key': key})}

    def advance(self, user, agent_token):
        decision = self.power.tick(user)
        if decision.get('allow_new_work') is not True: return decision
        with self.c.lock:
            record = self._record(user)
            receipt = record.get('billingBootstrap')
            if receipt is not None:
                require(isinstance(receipt, dict) and set(receipt) == {'binding', 'state'} and receipt['state'] == 'configured')
                if receipt['binding'].get('instanceId') == record['billingCompute']['instanceId']:
                    require(receipt['binding'] == self._binding(record, agent_token, receipt['binding']['operationId']))
                    return {'action': 'verify-software'}
            operation = record.get('operation')
            if operation is not None and operation.get('kind') != 'billing-bootstrap': return {'action': 'wait'}
            proof = self.power.observer(record)
            if proof['power'] != 'running' or proof['infrastructure_terminal'] is not True: return {'action': 'wait'}
            if operation is None:
                operation_id = str(uuid4())
                operation = {'kind': 'billing-bootstrap', 'id': operation_id,
                             'binding': self._binding(record, agent_token, operation_id), 'step': 'initial', 'cipher': None}
                record['operation'] = operation
                self.c.save_billing_bootstrap(record, None)
            else:
                require(set(operation) == {'kind', 'id', 'binding', 'step', 'cipher'}
                        and operation['binding'] == self._binding(record, agent_token, identifier(operation['id']))
                        and operation['step'] in ('initial', 'configure')
                        and (operation['cipher'] is None if operation['step'] == 'initial'
                             else isinstance(operation['cipher'], str) and re.fullmatch('[A-Za-z0-9+/]{512}', operation['cipher'])))
            operation = deepcopy(operation)
        # No provider or guest wait holds the financial lock. The guest's
        # durable per-incarnation lock/receipts serialize duplicate dispatches.
        nonce = None
        if operation['step'] == 'initial':
            nonce = self.c.issue_download(user)
            script = initial_script(Path(self.configuration['assets']), self.overlay_hash, nonce,
                                    control_origin=self.target.control_origin, restore_record=record, defer_signed_release=True)
        else:
            script = finish_script(operation['cipher'], control_origin=self.target.control_origin,
                                   service_configuration=self.configuration, activate=False)
        try:
            output = self.c.azure.command(record['billingCompute']['vmName'], step_script(operation['binding'], operation['step'], script))
        finally:
            # A prepared standby skips the download, so never leave the grant open.
            revoke = getattr(self.c, 'revoke_download', None)
            if nonce is not None and revoke is not None: revoke(nonce)
        result = step_result(output, operation['binding'], operation['step'])
        cipher = encrypted_credentials(result, user, agent_token, record['key']) if operation['step'] == 'initial' else None
        # A completed configuration still does not permit editor activation.
        # Refresh financial coverage and physical identity after the slow step.
        decision = self.power.tick(user)
        if decision.get('allow_new_work') is not True: return decision
        with self.c.lock:
            current = self._record(user)
            require(current['billingCompute'] == record['billingCompute'] and current['generation'] == record['generation'])
            require(self._binding(current, agent_token, operation['id']) == operation['binding'])
            proof = self.power.observer(current)
            if proof['power'] != 'running' or proof['infrastructure_terminal'] is not True: return {'action': 'wait'}
            if operation['step'] == 'initial':
                current['operation'] = dict(operation, step='configure', cipher=cipher)
                self.c.save_billing_bootstrap(current, operation)
                return {'action': 'bootstrap'}
            current['operation'] = None
            self.c.save_billing_bootstrap(current, operation, receipt={'binding': operation['binding'], 'state': 'configured'})
            return {'action': 'verify-software'}
