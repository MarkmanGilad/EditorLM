"""Pin a verified release before provisioning; renew only its short-lived read links."""
from copy import deepcopy
import hashlib
import re
import time

from cloud_release_contract import parse, require, verify_release, verify_failure_recovery
from workspace_billing import identifier
from workspace_billing_software import credit_manifest
from workspace_release_storage import ReleaseStorage, object_name


class BillingRelease:
    def __init__(self, control, configuration, *, storage=None, clock=time.time):
        require(control.configuration.get('deploymentTarget') == 'dedicated-test', 'release_target_invalid')
        require(isinstance(configuration, dict) and set(configuration) == {'trustAnchor', 'base', 'node'},
                'release_configuration_invalid')
        self.c, self.configuration, self.clock = control, deepcopy(configuration), clock
        self.storage = storage if storage is not None else ReleaseStorage(clock=clock)

    def _record(self, user):
        record = self.c.read(identifier(user))
        require(isinstance(record, dict) and record.get('userId') == user and record.get('billingEntry') is True,
                'release_owner_invalid')
        return record

    def _checked(self, pointer, state):
        required = {'releaseId', 'highestSequence', 'manifestSha256', 'manifestBlob', 'keyringBlobSha256'}
        require(isinstance(pointer, dict) and required <= set(pointer)
                and set(pointer) <= required | {'keyringVersion', 'keyringSha256'}, 'release_pointer_invalid')
        manifest_name = object_name(pointer['manifestBlob'])
        require(manifest_name.startswith('manifests/'), 'release_object_invalid')
        ring_hash = pointer['keyringBlobSha256']
        require(isinstance(ring_hash, str) and re.fullmatch('[a-f0-9]{64}', ring_hash), 'release_object_invalid')
        ring_name = 'keyrings/' + ring_hash + '.json'
        raw, ring = self.storage.read(manifest_name), self.storage.read(ring_name)
        require(hashlib.sha256(raw).hexdigest() == manifest_name[10:-5]
                and hashlib.sha256(ring).hexdigest() == ring_hash, 'release_object_hash_mismatch')
        manifest, trust = verify_release(raw, ring, self.configuration['trustAnchor'], self.configuration['node'],
            channel='sandbox', base=self.configuration['base'], state=state)
        credit_manifest(manifest)
        require(pointer['releaseId'] == manifest['releaseId'] and type(pointer['highestSequence']) is int
                and pointer['highestSequence'] == manifest['sequence']
                and pointer['manifestSha256'] == trust['manifestSha256']
                and all(pointer[key] == trust[key] for key in ('keyringVersion', 'keyringSha256') if key in pointer),
                'release_pointer_mismatch')
        return {'configuration': deepcopy(self.configuration), 'manifest': raw, 'keyring': ring,
                'checked': manifest, 'trust': trust, 'pointer': deepcopy(pointer)}

    def select(self, user):
        with self.c.lock:
            record = self._record(user)
            require(record.get('lifecycle') != 'archiving'
                    and (record.get('operation') or {}).get('kind') != 'billing-archive',
                    'release_assignment_pending')
            assignment = record.get('billingRelease')
        from workspace_billing_recovery import installed_trust
        software = record.get('billingSoftware') or {}
        if (record.get('billingRecovery') is not None and isinstance(software.get('trust'), dict)
                and software['trust'] != record.get('releaseTrust')
                and (record.get('operation') or {}).get('kind') != 'billing-software'):
            previous_trust = installed_trust(record)
            require(previous_trust is not None, 'release_recovery_invalid')
            previous = record['billingRecovery']['previousRelease']
            failed = self._checked(assignment['pointer'], record['releaseTrust'])
            selected = self._checked(previous['pointer'], previous_trust)
            _, proof = verify_failure_recovery(failed['manifest'], failed['keyring'], selected['manifest'], selected['keyring'],
                self.configuration['trustAnchor'], self.configuration['node'], channel='sandbox', base=self.configuration['base'],
                failed_state=record['releaseTrust'], previous_state=previous_trust)
            require(proof == record['billingRecovery']['proof'] and selected['trust'] == previous['trust'],
                    'release_recovery_invalid')
            with self.c.lock:
                current = self._record(user)
                require(all(current.get(key) == record.get(key) for key in ('email', 'releaseTrust', 'generation', 'lifecycle',
                    'operation', 'billingCompute', 'billingArchive', 'billingRelease', 'billingRecovery', 'billingSoftware')),
                    'release_assignment_changed')
            # Only already-restored bytes may be admitted. This does not make an
            # old manifest installable or issue new artifact download grants.
            selected['recovery'] = proof
            return selected
        pointer = assignment['pointer'] if assignment is not None else parse(self.storage.read('channels/sandbox.json'))
        selected = self._checked(pointer, record.get('releaseTrust'))
        if assignment is not None:
            require(assignment == {'schemaVersion': 1, 'pointer': pointer, 'trust': selected['trust']},
                    'release_assignment_mismatch')
        with self.c.lock:
            current = self._record(user)
            require(all(current.get(key) == record.get(key) for key in
                        ('email', 'releaseTrust', 'generation', 'lifecycle', 'operation', 'billingCompute', 'billingArchive')),
                    'release_assignment_changed')
            persisted = current.get('billingRelease')
            candidate = {'schemaVersion': 1, 'pointer': pointer, 'trust': selected['trust']}
            # Selection is immutable for the current boot, including retries
            # and ordinary wake. Verified archival or an explicit update owns
            # its replacement; a promotion cannot alter an interrupted boot.
            if persisted is None:
                current['billingRelease'] = deepcopy(candidate)
                self.c._write_record(current)
            else:
                require(persisted == candidate, 'release_assignment_changed')
        return selected

    def prepared(self, record, pointer):
        """Check a prepared candidate under one deadline, without assigning it."""
        from workspace_billing_recovery import installed_trust
        from workspace_release_check import bounded_check
        trust = installed_trust(record)
        require(trust is not None, 'release_recovery_invalid')
        recovery = record.get('billingRecovery') if trust != record.get('releaseTrust') else None
        request = {'configuration': deepcopy(self.configuration), 'assignment': deepcopy(record['billingRelease']),
            'floor': deepcopy(record['releaseTrust']),
            'previous': deepcopy(recovery['previousRelease'] if recovery else record['billingRelease']),
            'previousTrust': deepcopy(trust), 'recovery': deepcopy(recovery['proof']) if recovery else None,
            'target': deepcopy(pointer)}
        return bounded_check(request)

    def replacement(self, record, pointer=None):
        """Read-only bounded discovery; a later fenced claim owns assignment."""
        from workspace_release_check import bounded_replacement
        return bounded_replacement(self.configuration, record.get('releaseTrust'), pointer)

    def delivery(self, user, selected):
        require(isinstance(selected, dict), 'release_assignment_invalid')
        require('recovery' not in selected, 'release_recovery_requires_existing_software')
        # Reverify the stored assignment and signed bytes on every renewal;
        # a caller-held descriptor or old SAS is never authoritative.
        renewed = self.select(user)
        require(renewed == selected, 'release_assignment_changed')
        with self.c.lock:
            record = self._record(user)
            compute = record.get('billingCompute') or {}; billing = record.get('billing') or {}
            binding = (record.get('billingBootstrap') or {}).get('binding') or {}
            require(type(record.get('generation')) is int and record['generation'] > 0
                    and record.get('billingDiskInstance') == compute.get('instanceId')
                    and binding.get('instanceId') == compute.get('instanceId')
                    and binding.get('generation') == record['generation']
                    and billing.get('phase') == 'running' and billing.get('drain') is False
                    and (record.get('operation') or {}).get('kind') in {None, 'billing-software'},
                    'release_delivery_pending')
            identifier(compute.get('instanceId')); identifier(compute.get('azureVmId'))
            generation = record['generation']
        pointer = selected['pointer']; manifest = selected['checked']
        expires = self.clock() + 300
        def link(name): return self.storage.read_link(name, 300)
        result = {'schemaVersion': 1, 'releaseId': manifest['releaseId'], 'generation': generation,
                  'manifestSha256': selected['trust']['manifestSha256'], 'expiresAt': expires,
                  'manifest': {'url': link(pointer['manifestBlob']), 'sha256': pointer['manifestBlob'][10:-5]},
                  'keyring': {'url': link('keyrings/' + pointer['keyringBlobSha256'] + '.json'), 'sha256': pointer['keyringBlobSha256']},
                  'artifacts': {component['id']: {'url': link('artifacts/' + component['artifact']['sha256']),
                      'sha256': component['artifact']['sha256'], 'bytes': component['artifact']['bytes']}
                      for component in manifest['components']}}
        with self.c.lock:
            current = self._record(user)
            require(all(current.get(key) == record.get(key) for key in
                        ('billingRelease', 'billingCompute', 'generation', 'billingBootstrap', 'operation'))
                    and (current.get('billing') or {}).get('cycle_id') == billing.get('cycle_id')
                    and (current.get('billing') or {}).get('phase') == 'running'
                    and (current.get('billing') or {}).get('drain') is False and self.clock() < expires,
                    'release_delivery_pending')
        return result
