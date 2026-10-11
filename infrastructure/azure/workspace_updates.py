"""Generation-bound update leases. Guest reports are not independent health proof."""
import hashlib
from copy import deepcopy
import re
import secrets
import time
from workspace_http import Fault

PHASES = {'issued': {'downloading', 'deferred', 'failed'},
          'downloading': {'prepared', 'deferred', 'failed'},
          'prepared': {'applying', 'deferred', 'failed'},
          'applying': {'complete', 'rolled_back', 'failed'}}


class Updates:
    def __init__(self, control, *, clock=time.time):
        self.c, self.clock = control, clock

    def enroll(self, uid, *, lifetime=86400):
        """Operator-only enrollment/rotation; provision the result to guest root.

        No HTTP route calls this method. The shared image and user account never
        contain this credential, and only a verifier is persisted here.
        """
        if type(lifetime) is not int or not 60 <= lifetime <= 7 * 86400:
            raise Fault('maintenance_lifetime_invalid')
        with self.c.lock:
            r = self.c.read(uid)
            if (not r or not self.c.rebuild.eligible(r) or not r.get('bootstrapped')
                    or r.get('lifecycle') != 'active'
                    or uid not in self.c.configuration.get('updateTestUsers', [])):
                raise Fault('maintenance_enrollment_unavailable', 409)
            self.c.verified_workspace(r)
            vm = self.c.azure.owned_vm(r)
            if self.c.azure.power(r) != 'running' or not vm['properties'].get('vmId'):
                raise Fault('maintenance_enrollment_unavailable', 409)
            token = secrets.token_urlsafe(32)
            r['maintenanceIdentity'] = {'purpose': 'release-maintenance', 'generation': r['generation'],
                'userId': r['userId'], 'workspaceId': r['workspaceId'], 'vmId': vm['properties']['vmId'],
                'tokenHash': hashlib.sha256(token.encode()).hexdigest(), 'expiresAt': self.clock() + lifetime}
            self.c.save(r)
            return token

    def revoke(self, uid):
        """Operator revocation also invalidates action tickets without unblocking work."""
        with self.c.lock:
            r = self.c.read(uid)
            if not r or not self.c.rebuild.eligible(r):
                raise Fault('maintenance_enrollment_unavailable', 409)
            r.pop('maintenanceIdentity', None)
            if (r.get('operation') or {}).get('kind') == 'update':
                r['operation'].pop('tokenHash', None)
                r['operation']['expiresAt'] = 0
            self.c.save(r)

    def machine(self, token):
        """Caller holds the admission lock; this credential grants no user/Compute API."""
        if not isinstance(token, str) or not re.fullmatch(r'[A-Za-z0-9_-]{43}', token):
            raise Fault('maintenance_identity_invalid', 403)
        digest = hashlib.sha256(token.encode()).hexdigest()
        records = [r for r in self.c.records() if (r.get('maintenanceIdentity') or {}).get('tokenHash') == digest]
        if len(records) != 1:
            raise Fault('maintenance_identity_invalid', 403)
        r = records[0]; identity = r['maintenanceIdentity']
        if (not self.c.rebuild.eligible(r) or r['userId'] not in self.c.configuration.get('updateTestUsers', [])
                or not r.get('bootstrapped') or r.get('lifecycle') != 'active'
                or identity.get('purpose') != 'release-maintenance' or identity['expiresAt'] <= self.clock()
                or any(identity.get(k) != r.get(k) for k in ('generation', 'userId', 'workspaceId'))):
            raise Fault('maintenance_identity_invalid', 403)
        vm = self.c.azure.owned_vm(r)
        if vm['properties'].get('vmId') != identity['vmId'] or self.c.azure.power(r) != 'running':
            raise Fault('maintenance_identity_invalid', 403)
        return r

    def renew(self, record, ticket):
        """Renew only a known action ticket through an already authenticated machine."""
        op = record.get('operation') or {}
        if (op.get('kind') != 'update' or op.get('generation') != record['generation']
                or op.get('vmId') != record['maintenanceIdentity']['vmId']
                or not isinstance(ticket, str) or not re.fullmatch(r'[A-Za-z0-9_-]{43}', ticket)
                or hashlib.sha256(ticket.encode()).hexdigest() != op.get('tokenHash')):
            raise Fault('update_ticket_invalid', 403)
        op['expiresAt'] = self.clock() + 3600
        self.c.save(record)
        return ticket

    @staticmethod
    def blocks_editor(record):
        """Normal download/preparation must not interrupt a valid older release.

        Activation is durably recorded before permission to change software is
        acknowledged. A later failure, rollback or lost report cannot undo it.
        Unknown operations still fence access until independent reconciliation.
        """
        operation = record.get('operation')
        if not operation:
            return False
        return not (operation.get('kind') == 'update'
                    and operation.get('generation') == record.get('generation')
                    and operation.get('activationStarted') is False
                    and operation.get('phase') in {'issued', 'downloading', 'prepared', 'deferred', 'failed'})

    def authorize(self, ticket):
        """Caller holds the controller lock across authorization and its operation."""
        if not isinstance(ticket, str) or not re.fullmatch(r'[A-Za-z0-9_-]{43}', ticket):
            raise Fault('update_ticket_invalid', 403)
        digest = hashlib.sha256(ticket.encode()).hexdigest()
        records = [r for r in self.c.records() if (r.get('operation') or {}).get('tokenHash') == digest]
        if len(records) != 1:
            raise Fault('update_ticket_invalid', 403)
        r = records[0]; op = r['operation']
        if (not self.c.rebuild.eligible(r) or r['userId'] not in self.c.configuration.get('updateTestUsers', [])
                or not r.get('bootstrapped') or r.get('lifecycle') != 'active'
                or op.get('kind') != 'update' or op['generation'] != r['generation']
                or op['expiresAt'] <= self.clock()):
            raise Fault('update_ticket_invalid', 403)
        vm = self.c.azure.owned_vm(r)
        if vm['properties'].get('vmId') != op['vmId']:
            raise Fault('update_ticket_invalid', 403)
        return r

    def issue(self, uid, release_id, digest, sequence, *, assignment=None):
        if (not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', release_id or '')
                or not re.fullmatch(r'[a-f0-9]{64}', digest or '') or type(sequence) is not int or sequence < 1):
            raise Fault('update_release_invalid')
        if assignment is not None:
            if (not isinstance(assignment, dict) or set(assignment) != {'pointer', 'trust'}
                    or not isinstance(assignment['pointer'], dict) or not isinstance(assignment['trust'], dict)
                    or assignment['pointer'].get('releaseId') != release_id
                    or any(value.get('manifestSha256') != digest or type(value.get('highestSequence')) is not int
                           or value['highestSequence'] != sequence for value in assignment.values())):
                raise Fault('update_release_invalid')
        with self.c.lock:
            r = self.c.read(uid)
            if (not r or not self.c.rebuild.eligible(r) or r.get('operation') or r.get('lifecycle') != 'active'
                    or self.c.rebuild.busy(uid) or uid not in self.c.configuration.get('updateTestUsers', [])):
                raise Fault('workspace_operation_pending', 409)
            if sequence < r.get('releaseSequence', 0) or (sequence == r.get('releaseSequence') and digest != r.get('releaseSha256')):
                raise Fault('update_release_replay')
            vm = self.c.azure.owned_vm(r)
            if self.c.azure.power(r) != 'running' or not vm['properties'].get('vmId'):
                raise Fault('workspace_power_unavailable')
            ticket = secrets.token_urlsafe(32)
            r['operation'] = {'kind': 'update', 'generation': r['generation'], 'vmId': vm['properties']['vmId'],
                              'tokenHash': hashlib.sha256(ticket.encode()).hexdigest(), 'expiresAt': self.clock() + 3600,
                              'releaseId': release_id, 'manifestSha256': digest, 'sequence': sequence,
                              'phase': 'issued', 'reportNumber': 0, 'activationStarted': False}
            if assignment is not None:
                # The lease and its verified signed assignment are one durable
                # record. A lost response cannot leave an unusable half-lease.
                r['operation'].update(releasePointer=deepcopy(assignment['pointer']),
                                      releaseTrust=deepcopy(assignment['trust']))
            self.c.save(r)
            return ticket

    def report(self, ticket, body):
        if (not isinstance(ticket, str) or not re.fullmatch(r'[A-Za-z0-9_-]{43}', ticket)
                or not isinstance(body, dict) or set(body) != {'reportNumber', 'phase', 'manifestSha256'}
                or type(body['reportNumber']) is not int or body['reportNumber'] < 1
                or not isinstance(body['phase'], str) or not isinstance(body['manifestSha256'], str)
                or not re.fullmatch(r'[a-f0-9]{64}', body['manifestSha256'])):
            raise Fault('update_report_invalid', 403)
        with self.c.lock:
            r = self.authorize(ticket); op = r['operation']
            if body['manifestSha256'] != op['manifestSha256']:
                raise Fault('update_ticket_invalid', 403)
            if body['reportNumber'] == op['reportNumber'] and body == op.get('lastReport'):
                return {'accepted': True, 'independentlyVerified': False}
            if (body['reportNumber'] != op['reportNumber'] + 1
                    or body['phase'] not in PHASES.get(op['phase'], set())):
                raise Fault('update_report_order_invalid', 409)
            op.update(reportNumber=body['reportNumber'], phase=body['phase'], lastReport=body)
            if body['phase'] == 'applying':
                op['activationStarted'] = True
                r.update(releaseSequence=op['sequence'], releaseSha256=op['manifestSha256'])
                if 'releaseTrust' in op:
                    r['releaseTrust'] = op['releaseTrust']
            self.c.save(r)
            return {'accepted': True, 'independentlyVerified': False}

    def reconcile(self, uid, *, verify_receipt):
        with self.c.lock:
            r = self.c.read(uid); op = (r or {}).get('operation') or {}
            if (op.get('kind') != 'update' or op.get('generation') != r.get('generation')
                    or op.get('phase') not in {'complete', 'rolled_back', 'deferred', 'failed'}):
                raise Fault('update_operation_invalid')
            vm = self.c.azure.owned_vm(r)
            if vm['properties'].get('vmId') != op['vmId']:
                raise Fault('update_operation_invalid')
            # This is an operator-supplied ARM/filesystem verifier, never a
            # request-body value or the same guest report authenticated above.
            if verify_receipt(r, op) is not True:
                raise Fault('update_reconciliation_required')
            if self.c.azure.owned_vm(r)['properties'].get('vmId') != op['vmId']:
                raise Fault('update_operation_invalid')
            r['lastUpdate'] = {k: op[k] for k in ('releaseId', 'manifestSha256', 'sequence', 'phase',
                                               'generation', 'vmId', 'reportNumber')}
            # Retain only the verifier so the same machine can acknowledge an
            # independently reconciled attempt after losing the final response.
            r['lastUpdate']['tokenHash'] = op.get('tokenHash')
            r['lastUpdate']['independentlyVerifiedAt'] = self.clock()
            r['operation'] = None
            self.c.save(r)
