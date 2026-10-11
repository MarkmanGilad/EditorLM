"""Diagnostic evidence for interrupted entry; never a closure inventory.

Every result keeps closureAllowed false. This reader does not clear an intent,
release capacity, register/adopt a workspace, or call the account service. The
ordinary collector independently checks the approved initial-entry case;
later partial records still require reconciliation.
"""
import hashlib
import math
import re

from workspace_closure_inventory import digest, require
from workspace_closure_unprovisioned import UnprovisionedInventory, absent_context


def entry_only(record, user, email):
    required = {'userId', 'email', 'key', 'bridgeKeyHash', 'billingEntry', 'requestedAt',
                'computeReserved', 'status', 'lifecycle', 'bootstrapped'}
    allowed = required | {'operation', 'capacityWaiting', 'wakeRequested', 'billingRelease'}
    return (isinstance(record, dict) and required <= set(record) <= allowed
            and record['userId'] == user and record['email'] == email and record['billingEntry'] is True
            and record['status'] == 'pending' and record['lifecycle'] in ('pending', 'starting')
            and record['bootstrapped'] is False and type(record['computeReserved']) is bool
            and record.get('operation') is None
            and isinstance(record['key'], str) and re.fullmatch('[A-Za-z0-9_-]{43}', record['key']) is not None
            and record['bridgeKeyHash'] == hashlib.sha256(record['key'].encode()).hexdigest()
            and type(record['requestedAt']) in (int, float) and math.isfinite(record['requestedAt'])
            and record['requestedAt'] >= 0
            and all(type(record[key]) is bool for key in ('capacityWaiting', 'wakeRequested') if key in record)
            and ('billingRelease' not in record or isinstance(record['billingRelease'], dict)))


class ClosureReconciliation:
    def __init__(self, collector):
        self.collector, self.c = collector, collector.c

    def inspect(self, user, email):
        absent_context(user, email)
        with self.c.lock:
            record = self.c.read(user)
            require(isinstance(record, dict) and record.get('userId') == user and record.get('email') == email)
            result = {'schemaVersion': 1, 'kind': 'partial_provisioning_diagnostic', 'accountId': user,
                      'closureAllowed': False, 'recordSha256': digest(record)}
            job = getattr(self.c, 'jobs', {}).get(user)
            if job is not None and not job.done():
                return result | {'classification': 'worker_active'}
            if record.get('operation') is not None:
                return result | {'classification': 'operation_unresolved'}
            if any(key in record for key in ('billingCompute', 'billingRegistration', 'billing', 'diskId', 'generation')):
                return result | {'classification': 'compute_or_billing_reconciliation_required'}
            if any(key in record for key in ('workspaceId', 'coderOwnerId', 'billingIdentity')):
                return result | {'classification': 'workspace_reconciliation_required'}
            if not entry_only(record, user, email):
                return result | {'classification': 'unrecognized_entry_record'}
            reader = UnprovisionedInventory(self.collector)
            # These bounded read helpers check complete Coder lists/authority
            # and ARM ownership/orphans. Even a clean result remains diagnostic.
            coder = reader._coder(user, email)
            azure = reader._azure(user)
            require(reader._coder(user, email) == coder and reader._azure(user) == azure)
            current = self.c.read(user)
            require(current == record)
            job = getattr(self.c, 'jobs', {}).get(user)
            require(job is None or job.done())
            return result | {'classification': 'entry_only_no_resources_observed',
                             'evidence': {'coderSha256': digest(coder), 'azureSha256': digest(azure),
                                          'coderUsers': len(coder['users']), 'coderWorkspaces': len(coder['workspaces']),
                                          'azureResources': len(azure)}}
