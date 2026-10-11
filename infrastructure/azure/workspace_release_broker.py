"""Signed, assigned release delivery. No user token, arbitrary blob or signing key access."""
import base64
import hashlib
import hmac
import json
from pathlib import Path
import re
import secrets
from urllib.parse import urlencode

from cloud_release_contract import MAX_MANIFEST_ENVELOPE, parse, require, verify_release
from workspace_http import Fault, Http
from workspace_transfers import Storage, STORAGE_VERSION, stamp
from cloud_release_contract import PROFILES
from cloud_release_installer import directory, plain, save_json
from cloud_release_inspection import inventory_fingerprint


def object_name(name):
    require(isinstance(name, str) and re.fullmatch(
        r'(artifacts/[a-f0-9]{64}|(?:manifests|keyrings)/[a-f0-9]{64}\.json)', name), 'release_object_invalid')
    return name


class ReleaseStorage(Storage):
    """Separate fixed test container; read capabilities expire in five minutes."""
    def __init__(self, **options):
        if options.get('http') is None:
            options['http'] = Http(max_bytes=MAX_MANIFEST_ENVELOPE)
        super().__init__('steditorlmtestc05ec920', **options)

    def read(self, name):
        if name != 'channels/sandbox.json':
            object_name(name)
        status, _, raw = self.request('GET', self.origin + '/releases/' + name)
        limit = MAX_MANIFEST_ENVELOPE if name.startswith('manifests/') else 3 * 1024 * 1024
        if status != 200 or not isinstance(raw, bytes) or len(raw) > limit:
            raise Fault('release_unavailable')
        return raw

    def read_link(self, name, seconds):
        object_name(name)
        require(type(seconds) is int and 1 <= seconds <= 300, 'release_link_invalid')
        key = self.current_key(); now = self.clock()
        start, expiry = stamp(now - 300), stamp(now + seconds)
        resource = '/blob/' + self.account + '/releases/' + name
        fields = ['r', start, expiry, resource, key['SignedOid'], key['SignedTid'], key['SignedStart'],
                  key['SignedExpiry'], key['SignedService'], key['SignedVersion'], '', '', '', '', 'https',
                  STORAGE_VERSION, 'b', '', '', '', '', '', '', '']
        signature = base64.b64encode(hmac.new(base64.b64decode(key['Value']), '\n'.join(fields).encode(), hashlib.sha256).digest()).decode()
        query = [('sp','r'), ('st',start), ('se',expiry), ('skoid',key['SignedOid']), ('sktid',key['SignedTid']),
                 ('skt',key['SignedStart']), ('ske',key['SignedExpiry']), ('sks',key['SignedService']),
                 ('skv',key['SignedVersion']), ('spr','https'), ('sv',STORAGE_VERSION), ('sr','b'), ('sig',signature)]
        return self.origin + '/releases/' + name + '?' + urlencode(query)


class ReleaseBroker:
    def __init__(self, control, configuration, *, storage=None):
        require(control.configuration.get('deploymentTarget') == 'dedicated-test', 'release_target_invalid')
        require(set(configuration) == {'trustAnchor', 'base', 'node'}, 'release_configuration_invalid')
        self.c, self.configuration = control, configuration
        self.storage = storage or ReleaseStorage()

    def checked(self, pointer, state=None):
        manifest_name = object_name(pointer.get('manifestBlob'))
        require(manifest_name.startswith('manifests/'), 'release_object_invalid')
        ring_hash = pointer.get('keyringBlobSha256')
        require(isinstance(ring_hash, str) and re.fullmatch('[a-f0-9]{64}', ring_hash), 'release_object_invalid')
        ring_name = 'keyrings/' + ring_hash + '.json'
        raw, ring = self.storage.read(manifest_name), self.storage.read(ring_name)
        require(hashlib.sha256(raw).hexdigest() == manifest_name[10:-5]
                and hashlib.sha256(ring).hexdigest() == ring_hash, 'release_object_hash_mismatch')
        manifest, trust = verify_release(raw, ring, self.configuration['trustAnchor'], self.configuration['node'],
            channel='sandbox', base=self.configuration['base'], state=state)
        require(pointer.get('releaseId') == manifest['releaseId']
                and pointer.get('manifestSha256') == trust['manifestSha256']
                and pointer.get('highestSequence') == manifest['sequence'], 'release_pointer_mismatch')
        return manifest, trust, manifest_name, ring_name

    def issue(self, uid):
        # The channel pointer can select only a valid signed object. Ticket issuance
        # and persistence share the admission lock with provisioning and archiving.
        with self.c.lock:
            r = self.c.read(uid)
            if not r:
                raise Fault('workspace_operation_pending',409)
            pointer = parse(self.storage.read('channels/sandbox.json'))
            manifest, trust, _, _ = self.checked(pointer, r.get('releaseTrust'))
            ticket = self.c.updates.issue(uid, manifest['releaseId'], trust['manifestSha256'], manifest['sequence'])
            r = self.c.read(uid)
            r['operation']['releasePointer'] = pointer
            r['operation']['releaseTrust'] = trust
            self.c.save(r)
            return ticket

    def poll(self, identity, body):
        """Machine-authenticated check/renewal; the caller cannot select a release."""
        if not isinstance(body, dict) or set(body) not in (set(), {'ticket'}):
            raise Fault('request_invalid', 400)
        with self.c.lock:
            r = self.c.updates.machine(identity)
            op = r.get('operation')
            if op:
                if (op.get('kind') != 'update' or op.get('generation') != r['generation']
                        or op.get('vmId') != r['maintenanceIdentity']['vmId']):
                    raise Fault('workspace_operation_pending', 409)
                if op.get('phase') in {'complete', 'rolled_back', 'failed', 'deferred'}:
                    return {'schemaVersion': 1, 'status': 'verification_pending', 'phase': op['phase']}
                if op.get('phase') not in {'issued', 'downloading', 'prepared', 'applying'}:
                    raise Fault('workspace_operation_pending', 409)
                if 'ticket' in body:
                    ticket = self.c.updates.renew(r, body['ticket'])
                elif op['phase'] == 'issued' and op.get('reportNumber') == 0:
                    # Recover a lost initial response only before any guest work
                    # was acknowledged. Invalidate the unreceived action token.
                    ticket = secrets.token_urlsafe(32)
                    op.update(tokenHash=hashlib.sha256(ticket.encode()).hexdigest(),
                              expiresAt=self.c.updates.clock() + 3600)
                    self.c.save(r)
                else:
                    return {'schemaVersion': 1, 'status': 'recovery_required'}
            else:
                if body:
                    last = r.get('lastUpdate') or {}
                    ticket = body['ticket']
                    if (not isinstance(ticket, str) or not re.fullmatch(r'[A-Za-z0-9_-]{43}', ticket)
                            or hashlib.sha256(ticket.encode()).hexdigest() != last.get('tokenHash')
                            or last.get('generation') != r['generation']
                            or last.get('vmId') != r['maintenanceIdentity']['vmId']
                            or last.get('phase') not in {'complete', 'rolled_back', 'failed', 'deferred'}
                            or last.get('independentlyVerifiedAt') is None):
                        raise Fault('update_ticket_invalid', 403)
                    # No channel lookup or new assignment until the guest has
                    # durably acknowledged this exact, independently checked attempt.
                    return dict(schemaVersion=1, status='reconciled', **{k: last[k] for k in
                        ('generation', 'vmId', 'releaseId', 'manifestSha256', 'phase',
                         'reportNumber', 'independentlyVerifiedAt')})
                pointer = parse(self.storage.read('channels/sandbox.json'))
                manifest, trust, _, _ = self.checked(pointer, r.get('releaseTrust'))
                last = r.get('lastUpdate') or {}
                if (last.get('phase') == 'complete' and last.get('independentlyVerifiedAt') is not None
                        and last.get('generation') == r['generation']
                        and last.get('vmId') == r['maintenanceIdentity']['vmId']
                        and last.get('manifestSha256') == trust['manifestSha256']):
                    return {'schemaVersion': 1, 'status': 'current', 'releaseId': manifest['releaseId']}
                # The same lock protects assignment and subsequent renewal.
                ticket = self.c.updates.issue(r['userId'], manifest['releaseId'],
                                             trust['manifestSha256'], manifest['sequence'])
                r = self.c.read(r['userId']); op = r['operation']
                op.update(releasePointer=pointer, releaseTrust=trust)
                self.c.save(r)
            return {'schemaVersion': 1, 'status': 'assigned', 'ticket': ticket, 'phase': op['phase'],
                    'generation': op['generation'], 'releaseId': op['releaseId'],
                    'manifestSha256': op['manifestSha256'], 'reportNumber': op['reportNumber'],
                    'expiresAt': op['expiresAt']}

    def delivery(self, ticket):
        with self.c.lock:
            r = self.c.updates.authorize(ticket); op = r['operation']
            if op['phase'] not in {'issued','downloading','prepared'} or 'releasePointer' not in op:
                raise Fault('update_delivery_unavailable',409)
            manifest, trust, manifest_name, ring_name = self.checked(op['releasePointer'], r.get('releaseTrust'))
            require(trust == op['releaseTrust'] and trust['manifestSha256'] == op['manifestSha256']
                    and manifest['sequence'] == op['sequence'] and manifest['releaseId'] == op['releaseId'], 'release_assignment_mismatch')
            seconds = min(300, int(op['expiresAt'] - self.c.updates.clock()))
            if seconds < 1:
                raise Fault('update_ticket_invalid',403)
            def link(name):
                return self.storage.read_link(name,seconds)
            return {'schemaVersion':1, 'releaseId':manifest['releaseId'], 'generation':op['generation'],
                    'manifestSha256':trust['manifestSha256'], 'expiresAt':self.c.updates.clock()+seconds,
                    'manifest':{'url':link(manifest_name), 'sha256':manifest_name[10:-5]},
                    'keyring':{'url':link(ring_name), 'sha256':op['releasePointer']['keyringBlobSha256']},
                    'artifacts':{c['id']:{'url':link('artifacts/'+c['artifact']['sha256']),
                        'sha256':c['artifact']['sha256'],'bytes':c['artifact']['bytes']} for c in manifest['components']}}

    def inspect_complete(self, record, operation):
        """Recheck signed expectations, then inspect via ARM, independently of reports."""
        require(operation.get('phase') == 'complete', 'release_inspection_not_ready')
        manifest, trust, _, _ = self.checked(operation['releasePointer'], record.get('releaseTrust'))
        require(trust == operation['releaseTrust'] and trust['manifestSha256'] == operation['manifestSha256']
                and manifest['releaseId'] == operation['releaseId'] and manifest['sequence'] == operation['sequence'],
                'release_assignment_mismatch')
        def check_machine():
            vm = self.c.azure.owned_vm(record)
            require(vm['properties'].get('vmId') == operation['vmId'], 'release_machine_changed')
            disk = self.c.rebuild.disk(record)
            vm_id = self.c.azure.scope + '/providers/Microsoft.Compute/virtualMachines/' + record['vmName']
            disks = vm['properties']['storageProfile']['dataDisks']
            require(disk.get('managedBy') == vm_id and not disk.get('managedByExtended')
                    and disk['properties'].get('diskState') == 'Attached'
                    and len(disks) == 1 and disks[0].get('lun') == 0
                    and disks[0].get('deleteOption') == 'Detach'
                    and disks[0].get('managedDisk', {}).get('id') == record['diskId'], 'release_disk_changed')
        check_machine()
        components = []
        for component in manifest['components']:
            area, folder = directory(component)
            publisher, name, _ = PROFILES[component['id']]
            value = {'area': area, 'directory': folder, 'inventory': inventory_fingerprint(component['files']),
                     'version': component['version']}
            if publisher:
                value['extensionId'] = publisher + '.' + name
            else:
                value.update(pointer='bin/pandoc' if component['id'] == 'pandoc' else 'runtime/python-3.12.10',
                             entry='bin/pandoc' if component['id'] == 'pandoc' else '')
            components.append(value)
        expected = {'components': components, 'trust': trust, 'releaseId': manifest['releaseId'],
                    'generation': operation['generation'], 'vmId': operation['vmId'], 'nonce': secrets.token_hex(32),
                    'diskBinding': {k: record[k] for k in ('userId', 'workspaceId', 'diskId', 'diskUniqueId', 'filesystemUuid')}}
        # Execute this reviewed source, not an updater or inspection module loaded
        # from the guest. A fingerprint covers the entire signed inventory; the
        # guest independently hashes every installed file to reproduce it.
        source = Path(__file__).with_name('cloud_release_inspection.py').read_text()
        encoded = base64.b64encode(json.dumps(expected, separators=(',', ':')).encode()).decode()
        script = "set -eu\n/usr/bin/python3 - <<'EDITORLM_INSPECTION'\n" + source + "\nimport base64,sys\ntry:\n"
        script += " result=inspect_guest(json.loads(base64.b64decode('" + encoded + "')))\n"
        script += " print('EDITORLM_RELEASE_INSPECTION='+json.dumps(result,sort_keys=True))\nexcept Exception:\n"
        script += " print('EDITORLM_RELEASE_INSPECTION_FAILED')\n sys.exit(1)\nEDITORLM_INSPECTION\n"
        output = self.c.azure.command(record['vmName'], script)
        lines = [line.removeprefix('EDITORLM_RELEASE_INSPECTION=') for line in output.splitlines()
                 if line.startswith('EDITORLM_RELEASE_INSPECTION=')]
        require(len(lines) == 1 and len(lines[0]) < 4096, 'release_inspection_failed')
        result = parse(lines[0].encode())
        checked = {k: expected[k] for k in ('nonce', 'generation', 'vmId', 'releaseId')}
        checked.update(manifestSha256=trust['manifestSha256'], componentsVerified=len(components),
                       filesVerified=sum(c['inventory']['files'] for c in components))
        require(result == checked, 'release_inspection_failed')
        check_machine()
        return dict(result, inspectorSha256=hashlib.sha256(source.encode()).hexdigest())

    def reconcile(self, uid):
        """Operator entry point; no public success/verification bypass endpoint."""
        evidence = {}
        def verify(record, operation):
            evidence.update(self.inspect_complete(record, operation))
            evidence['verifiedAt'] = self.c.updates.clock()
            folder = plain(self.c.root / 'update-receipts')
            folder.mkdir(mode=0o700, exist_ok=True)
            path = folder / (record['workspaceId'] + '-' + evidence['nonce'] + '.json')
            save_json(path, evidence)
            require(parse(path.read_bytes()) == evidence, 'release_receipt_unavailable')
            return True
        self.c.updates.reconcile(uid, verify_receipt=verify)
        return evidence
