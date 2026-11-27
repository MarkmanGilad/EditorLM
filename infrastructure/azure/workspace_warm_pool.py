"""Bounded anonymous-slot reconciliation, separate from user admission.

The controller owns one process lease and this coordinator has one worker.
Network and guest checks never hold the shared account/catalog lock. Submitted
creates/deletes are observed after lost replies, never blindly resubmitted.
No method here attaches a personal disk or changes a user workspace.
"""
from copy import deepcopy
import hashlib
import json
import secrets
import threading
import time
from uuid import uuid4

from workspace_http import Fault
from workspace_target import target
from workspace_warm_pool_contract import continuous, creation_request, current_intent, observe_standby, require, slot_intent

# Throttling or a provider outage on a read is not evidence about a slot.
TRANSIENT_STATUSES = frozenset({408, 429, 500, 502, 503, 504})


class ReadUnavailable(OSError):
    """A transient ARM read; the caller waits and observes again."""


def _model(vm):
    # Instance-view statuses (agent heartbeat times) change continuously and
    # are not part of the VM model that etag/tags/disks identify.
    if not isinstance(vm, dict):
        return vm
    value = deepcopy(vm)
    if isinstance(value.get('properties'), dict):
        value['properties'].pop('instanceView', None)
    return value


class WarmPool:
    def __init__(self, catalog, azure, guest_ready, *, clock=lambda: time.time_ns() // 1000, new_id=lambda: str(uuid4()), availability=None):
        self.catalog, self.azure, self.guest_ready = catalog, azure, guest_ready
        self.clock, self.new_id = clock, new_id
        self.availability = availability
        self.configuration = catalog.configuration
        self.scope = target(self.configuration).scope
        require(getattr(azure, 'scope', None) == self.scope)
        self.worker = threading.Lock()

    def _paths(self, intent):
        root = self.scope + '/providers/'
        name = intent['vmName']
        return [root + 'Microsoft.Compute/virtualMachines/' + name + '?api-version=2024-03-01&$expand=instanceView',
                root + 'Microsoft.Compute/disks/' + name + '-os?api-version=2024-03-02',
                root + 'Microsoft.Network/networkInterfaces/' + name + '-nic?api-version=2024-05-01',
                root + 'Microsoft.Resources/deployments/editorlm-warm-' + intent['slotId'].replace('-', '') + '?api-version=2022-09-01']

    def _get(self, path):
        code, _, value = self.azure.call('GET', path)
        if type(code) is int and code in TRANSIENT_STATUSES:
            raise ReadUnavailable('warm_pool_read_unavailable')
        require(type(code) is int and code in (200, 404))
        return code, value

    def _change(self, slot, **changes):
        with self.catalog.lock:
            previous = self.catalog.read()
            value = deepcopy(previous)
            found = next(s for s in value['slots'] if s['intent']['slotId'] == slot['intent']['slotId'])
            if found != slot:
                return False
            found.update(changes)
            value['revision'] += 1
            self.catalog.save(previous, value)
            return True

    def _plan(self, previous, now):
        selected = self.catalog.selected
        if (not selected['enabled'] or now >= selected['expiresAtUs']
                or not continuous(selected) and len(previous['slots']) >= selected.get('maximumSlots', 256)):
            return {'action': 'disabled'}
        # Quarantine occupies capacity. Never create another resource to hide
        # uncertainty about a prior deployment or deletion.
        if any(s['claim'] is None and s['phase'] != 'retired' for s in previous['slots']):
            return {'action': 'wait'}
        intent = slot_intent(self.configuration, self.new_id(), now)
        with self.catalog.lock:
            if self.catalog.read() != previous:
                return {'action': 'wait'}
            if continuous(selected):
                previous = self.catalog.compact(previous)
                if self.catalog.archived(intent['vmName']).exists():
                    return {'action': 'wait'}
            value = deepcopy(previous)
            value['slots'].append(dict(intent=intent, phase='planned', observation=None, claim=None))
            value['revision'] += 1
            self.catalog.save(previous, value)
        return {'action': 'planned', 'slotId': intent['slotId']}

    def advance(self):
        if not self.worker.acquire(blocking=False):
            return {'action': 'wait'}
        try:
            available = self.availability() if self.availability is not None else True
            previous = self.catalog.read()
            slot = next((s for s in previous['slots'] if s['claim'] is None and s['phase'] != 'retired'), None)
            if slot is None:
                if not available: return {'action': 'disabled'}
                return self._plan(previous, self.clock())
            return self._advance(slot, service_disabled=not available)
        except (OSError, TimeoutError, Fault):
            # Transport failures change nothing durable; observe again later.
            return {'action': 'wait'}
        finally:
            self.worker.release()

    def _advance(self, slot, *, service_disabled=False):
        intent, phase = slot['intent'], slot['phase']
        now = self.clock()
        expired = (service_disabled or now >= intent['expiresAtUs'] or not self.catalog.selected['enabled']
                   or not current_intent(self.configuration, intent))
        paths = self._paths(intent)
        if phase == 'quarantined':
            return {'action': 'quarantined', 'slotId': intent['slotId']}
        if phase == 'planned':
            if expired:
                self._change(slot, phase='retired')
                return {'action': 'retired'}  # No request was ever submitted.
            if any(self._get(p)[0] != 404 for p in paths):
                self._change(slot, phase='quarantined')
                return {'action': 'quarantined'}
            request = creation_request(self.configuration, intent, now_us=self.clock())
            if not self._change(slot, phase='creating'):
                return {'action': 'wait'}
            # This durable boundary also covers a crash before the network call.
            # A subsequent 404 is uncertainty, not authority to repeat PUT.
            status, _, _ = self.azure.call(request['method'], request['path'], body=request['body'])
            if type(status) is not int or status not in (200, 201, 202):
                # A rejected deployment (for example exhausted quota) is not
                # preparation progress. Preserve its intent, expose failure
                # through the existing pool health path, and never resubmit or
                # assume that an unsuccessful response proves resource absence.
                if not self._change(dict(slot, phase='creating'), phase='quarantined'):
                    return {'action': 'wait'}
                return {'action': 'quarantined', 'slotId': intent['slotId']}
            return {'action': 'submitted'}
        if phase == 'retiring':
            # ARM deployment records are retained as evidence, not deleted.
            if all(self._get(p)[0] == 404 for p in paths[:3]):
                self._change(slot, phase='retired')
                return {'action': 'retired'}
            return {'action': 'wait'}
        require(phase in ('creating', 'ready'))
        code, vm = self._get(paths[0])
        if code == 404:
            if expired:
                self._change(slot, phase='quarantined')
                return {'action': 'quarantined'}
            return {'action': 'wait'}
        # Nonterminal deployments must never supply ready or deletion evidence.
        if vm.get('properties', {}).get('provisioningState') != 'Succeeded':
            if expired:
                self._change(slot, phase='quarantined')
                return {'action': 'quarantined'}
            return {'action': 'wait'}
        try:
            # Expiry bars assignment, not verification of the exact anonymous
            # object for retirement. This synthetic time is never saved as a
            # fresh readiness observation and never passed to claim().
            proof = observe_standby(self.configuration, intent, vm, now_us=min(now, intent['expiresAtUs'] - 1))
            old = slot['observation']
            require(old is None or old['azureVmId'] == proof['azureVmId'])
            if expired:
                return self._retire(slot, vm)
            challenge = secrets.token_hex(32)
            receipt = self.guest_ready(intent, proof['azureVmId'], challenge)
            if receipt is None:
                if phase == 'ready':
                    # Withdraw the stale proof from selection. The creating
                    # phase rechecks this exact VM without submitting a PUT.
                    self._change(slot, phase='creating')
                return {'action': 'wait'}
            expected = dict(schemaVersion=1, slotId=intent['slotId'], azureVmId=proof['azureVmId'],
                            challenge=challenge, state='fenced-ready')
            if 'release' in intent: expected['manifestSha256'] = intent['release']['manifestSha256']
            require(receipt == expected)
            # Guest verification may take time. Recheck physical identity and
            # expiry afterwards, without extending the original slot lifetime.
            code, fresh = self._get(paths[0])
            require(code == 200)
            if self.clock() >= intent['expiresAtUs']:
                return {'action': 'wait'}
            final = observe_standby(self.configuration, intent, fresh, now_us=self.clock())
            require(final['azureVmId'] == proof['azureVmId'] and final['etag'] == proof['etag'])
            final['guestReceiptSha256'] = hashlib.sha256(json.dumps(receipt, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
            if not self._change(slot, phase='ready', observation=final):
                return {'action': 'wait'}
            return {'action': 'ready', 'slotId': intent['slotId']}
        except (ValueError, KeyError, TypeError):
            self._change(slot, phase='quarantined')
            return {'action': 'quarantined'}

    def _retire(self, slot, vm):
        # No personal disk, owner tags or assignment may enter this path.
        # Azure deletes the anonymous OS disk and NIC with this VM. There are
        # no individual disk/NIC deletes and no force-delete option.
        require(slot['claim'] is None)
        interfaces = vm['properties']['networkProfile']['networkInterfaces']
        require(interfaces[0].get('properties', {}).get('deleteOption') == 'Delete')
        # Re-read before the durable 'retiring' boundary, so a transient read
        # failure leaves the slot retryable rather than retiring forever.
        code, fresh = self._get(self._paths(slot['intent'])[0])
        if code != 200 or _model(fresh) != _model(vm):
            self._change(slot, phase='quarantined')
            return {'action': 'quarantined'}
        if not self._change(slot, phase='retiring'):
            return {'action': 'wait'}
        self.azure.call('DELETE', vm['id'] + '?api-version=2024-03-01')
        return {'action': 'retiring'}
