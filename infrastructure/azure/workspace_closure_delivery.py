"""Durable observation -> account-service receipt. No deletion or consent here.

Each caller operation has an immutable observation file under the controller's
protected state directory. Only a matching receipt may be added. Ordinary user
record saves cannot overwrite it, and retries never recollect under that ID.
"""
from copy import deepcopy
from datetime import datetime, timezone, timedelta
import json
import os
import re
import tempfile

from workspace_billing import BillingStateError, BillingConflict, identifier
from workspace_closure_inventory import CONTEXT, digest
from workspace_control import Fault, sync_record_directory


def require(value):
    if not value: raise BillingStateError('closure_inventory_journal_invalid')


def context(record, owner):
    from workspace_closure_reconciliation import entry_only
    if isinstance(record, dict) and 'billingIdentity' in record and 'billingCompute' not in record:
        from workspace_closure_coder_only import coder_only_context
        return digest(coder_only_context(record, *owner))
    if record is None or entry_only(record, *owner):
        from workspace_closure_unprovisioned import empty_context
        return digest(empty_context(record, *owner))
    return digest({field: record.get(field) for field in CONTEXT})


def check_receipt(value, journal):
    payload = journal['payload']
    require(isinstance(value, dict) and set(value) == {'account_id', 'controller_id', 'workspace_id',
        'binding_revision', 'id', 'manifest_sha256', 'expires_at'}
        and value['account_id'] == journal['accountId'] and value['controller_id'] == journal['controllerId']
        and value['workspace_id'] == payload['workspace_id'] and value['id'] == payload['inventory_id']
        and type(value['binding_revision']) is int and value['binding_revision'] == payload['binding_revision']
        and isinstance(value['manifest_sha256'], str) and re.fullmatch('[a-f0-9]{64}', value['manifest_sha256'])
        and isinstance(value['expires_at'], str))
    try:
        expiry = datetime.fromisoformat(value['expires_at'].replace('Z', '+00:00'))
        observed = datetime.fromisoformat(payload['observed_at'].replace('Z', '+00:00'))
        require(expiry == observed + timedelta(minutes=10))
    except (ValueError, TypeError):
        raise BillingStateError('closure_inventory_journal_invalid') from None


class ClosureInventoryDelivery:
    def __init__(self, control, observer, client, *, clock=None, read_only=False):
        from workspace_billing_runtime import directory
        self.c, self.observer, self.client = control, observer, client
        require(type(read_only) is bool)
        self.read_only=read_only
        self.controller = identifier(control.configuration.get('billingControllerId'))
        self.root = directory(control.root / 'closure-inventories',create=not read_only)
        self.clock = clock or (lambda: datetime.now(timezone.utc))

    def _read(self, path):
        from workspace_billing_runtime import protected_json
        require(not path.is_symlink())
        if not path.exists(): return None
        try: return protected_json(path, 131072)
        except (ValueError, OSError):
            raise BillingStateError('closure_inventory_journal_invalid') from None

    def _write(self, path, value, expected):
        require(not self.read_only)
        # The enclosing controller lock and process lease serialize these
        # compare-and-replace writes with every request and lifecycle worker.
        require(self._read(path) == expected)
        raw = json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=True, allow_nan=False).encode()
        require(len(raw) <= 131072)
        temporary = None
        try:
            with tempfile.NamedTemporaryFile(dir=self.root, prefix='.inventory-', suffix='.new', delete=False) as stream:
                temporary = stream.name
                stream.write(raw); stream.flush(); os.fsync(stream.fileno())
            os.chmod(temporary, 0o600)
            os.replace(temporary, path); temporary = None
            sync_record_directory(self.root)
        finally:
            if temporary is not None: os.unlink(temporary)

    def _owner(self, token, inventory_id, expected=None, *, active=False):
        user, email = (self.c.verify.identity(token) if active else
                       self.c.verify.closure_identity(token, inventory_id))
        if expected is not None and (user, email) != expected:
            raise Fault('workspace_owner_mismatch', 403)
        record = self.c.read(identifier(user))
        if record is None and (self.c.root / (user + '.json')).exists():
            raise Fault('workspace_storage_invalid')
        if record is not None and (not isinstance(record, dict) or record.get('userId') != user or record.get('email') != email):
            raise Fault('workspace_owner_mismatch', 403)
        return (user, email), record

    def _validate(self, journal, user, inventory_id):
        require(isinstance(journal, dict) and set(journal) == {'schemaVersion', 'accountId', 'controllerId',
            'contextSha256', 'payload', 'evidence', 'receipt'} and type(journal['schemaVersion']) is int
            and journal['schemaVersion'] == 1 and journal['accountId'] == user
            and journal['controllerId'] == self.controller and isinstance(journal['contextSha256'], str)
            and re.fullmatch('[a-f0-9]{64}', journal['contextSha256']))
        payload = journal['payload']
        require(isinstance(payload, dict) and set(payload) == {'inventory_id', 'workspace_id', 'binding_revision',
            'resources', 'evidence_sha256', 'observed_at'} and payload['inventory_id'] == inventory_id
            and isinstance(journal['evidence'], dict) and digest(journal['evidence']) == payload['evidence_sha256']
            and journal['evidence'].get('controllerId') == self.controller
            and isinstance(journal['evidence'].get('context'), dict)
            and journal['evidence']['context'].get('userId') == user
            and digest(journal['evidence']['context']) == journal['contextSha256']
            and isinstance(payload['observed_at'], str)
            and re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z', payload['observed_at']))
        if payload['workspace_id'] is None:
            self._validate_absence(journal)
        else:
            self._validate_workspace(journal)
        try: datetime.fromisoformat(payload['observed_at'].replace('Z', '+00:00'))
        except ValueError: raise BillingStateError('closure_inventory_journal_invalid') from None
        if journal['receipt'] is not None: check_receipt(journal['receipt'], journal)

    def _validate_workspace(self, journal):
        payload = journal['payload']
        identifier(payload['workspace_id'])
        if journal['evidence']['context'].get('coderOnly') is True:
            from workspace_closure_coder_only import validate_context
            validate_context(journal['evidence']['context'], journal['accountId'])
            require(type(payload['binding_revision']) is int and payload['binding_revision'] == 0
                    and payload['workspace_id'] == journal['evidence']['context']['workspaceId']
                    and payload['resources'] == [{'id': payload['workspace_id'], 'kind': 'workspace'}]
                    and journal['evidence'].get('resources') == [] and journal['evidence'].get('power') == 'absent')
            return
        require(payload['workspace_id'] == journal['evidence']['context'].get('workspaceId')
                and type(payload['binding_revision']) is int and payload['binding_revision'] > 0
                and isinstance(payload['resources'], list) and 1 <= len(payload['resources']) <= 32)
        registration = journal['evidence']['context'].get('billingRegistration')
        require(isinstance(registration, dict) and isinstance(registration.get('current'), dict)
                and registration.get('pending') is None
                and registration['current'].get('revision') == payload['binding_revision']
                and isinstance(journal['evidence'].get('resources'), list)
                and all(isinstance(item, dict) and {'id', 'kind'} <= set(item) for item in journal['evidence']['resources']))
        expected = [{'id': payload['workspace_id'], 'kind': 'workspace'}] + [
            {key: item[key] for key in ('id', 'kind')} for item in journal['evidence']['resources']]
        require(payload['resources'] == expected)

    def _validate_absence(self, journal):
        from workspace_closure_unprovisioned import validate_empty_context, MAX_ITEMS
        payload, evidence = journal['payload'], journal['evidence']
        validate_empty_context(evidence['context'], journal['accountId'])
        require(type(payload['binding_revision']) is int and payload['binding_revision'] == 0
                and payload['resources'] == [] and evidence.get('resources') == []
                and evidence.get('power') == 'absent' and type(evidence.get('schemaVersion')) is int
                and evidence['schemaVersion'] == 1)
        absence = evidence.get('absence')
        require(isinstance(absence, dict) and set(absence) == {'coderOperatorId', 'coderOwnerId', 'coderUsers',
                'coderWorkspaces', 'coderSha256', 'azureResources', 'azureSha256'})
        identifier(absence['coderOperatorId'])
        if absence['coderOwnerId'] is not None: identifier(absence['coderOwnerId'])
        require(all(type(absence[key]) is int and 0 <= absence[key] <= MAX_ITEMS
                    for key in ('coderUsers', 'coderWorkspaces', 'azureResources')) and absence['coderUsers'] >= 1
                and all(isinstance(absence[key], str) and re.fullmatch('[a-f0-9]{64}', absence[key])
                        for key in ('coderSha256', 'azureSha256')))

    def prepare(self, token, inventory_id):
        identifier(inventory_id)
        with self.c.lock:
            owner, record = self._owner(token, inventory_id)
            user, _ = owner
            path = self.root / (user + '-' + inventory_id + '.json')
            journal = self._read(path)
            if journal is None:
                # Closing permits replay of existing evidence only. A lost
                # journal must not silently become a new cloud observation.
                owner, record = self._owner(token, inventory_id, owner, active=True)
                observed = self.clock()
                require(isinstance(observed, datetime) and observed.tzinfo is not None)
                observation = self.observer.collect(user, email=owner[1])
                owner, current = self._owner(token, inventory_id, owner, active=True)
                require(context(current, owner) == context(record, owner))
                payload = {key: observation[key] for key in ('workspace_id', 'binding_revision', 'resources', 'evidence_sha256')}
                payload.update(inventory_id=inventory_id, observed_at=observed.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%fZ'))
                journal = {'schemaVersion': 1, 'accountId': user, 'controllerId': self.controller,
                           'contextSha256': context(current, owner), 'payload': payload,
                           'evidence': observation['evidence'], 'receipt': None}
                self._validate(journal, user, inventory_id)
                self._write(path, journal, None)
            else:
                self._validate(journal, user, inventory_id)
            if context(record, owner) != journal['contextSha256']:
                raise BillingConflict('closure_inventory_context_changed')
            job = getattr(self.c, 'jobs', {}).get(user)
            if job is not None and not job.done(): raise BillingConflict('closure_inventory_context_changed')
            if journal['receipt'] is not None:
                return deepcopy(journal['receipt'])
            # Tokens stay on the stack. Persisting this intent precedes any
            # outbound request; uncertainty keeps its exact observation/time.
            receipt = self.client.record_closure_inventory(token, deepcopy(journal['payload']))
            check_receipt(receipt, journal)
            saved = deepcopy(journal); saved['receipt'] = receipt
            self._write(path, saved, journal)
            _, current = self._owner(token, inventory_id, owner)
            if context(current, owner) != journal['contextSha256']:
                raise BillingConflict('closure_inventory_context_changed')
            return deepcopy(receipt)
