"""Crash/concurrency boundaries for anonymous slots; never use live Azure."""
from copy import deepcopy
from pathlib import Path
import tempfile
import threading
import unittest

import test_workspace_warm_pool_contract as fixtures
from workspace_target import target
from workspace_warm_pool import WarmPool
from workspace_warm_pool_catalog import WarmCatalog


class Azure:
    def __init__(self, configuration):
        self.scope = target(configuration).scope
        self.values, self.writes = {}, []
        self.fail_write = False
        self.write_status = 202

    def call(self, method, path, body=None):
        if method == 'GET':
            return (200, {}, deepcopy(self.values[path])) if path in self.values else (404, {}, None)
        self.writes.append((method, path, deepcopy(body)))
        if self.fail_write:
            raise TimeoutError()
        return self.write_status, {}, None


class WarmPoolTests(unittest.TestCase):
    def setUp(self):
        fixtures.WarmContractTests.setUp(self)
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))/'pool'
        self.catalog = WarmCatalog(self.folder, self.config, threading.RLock())
        self.azure = Azure(self.config)
        self.now = 100
        self.pool = WarmPool(self.catalog, self.azure, self.guest, clock=lambda: self.now, new_id=lambda: fixtures.SLOT)

    def guest(self, intent, vm_id, challenge):
        # Network/guest work must leave billing's shared lock available.
        acquired = []
        def check():
            ok = self.catalog.lock.acquire(timeout=1)
            acquired.append(ok)
            if ok: self.catalog.lock.release()
        worker = threading.Thread(target=check)
        worker.start(); worker.join(timeout=2)
        self.assertEqual(acquired, [True])
        return dict(schemaVersion=1, slotId=intent['slotId'], azureVmId=vm_id, challenge=challenge, state='fenced-ready')

    def create(self):
        self.assertEqual(self.pool.advance()['action'], 'planned')
        self.assertEqual(self.azure.writes, [])
        self.assertEqual(self.pool.advance()['action'], 'submitted')
        self.assertEqual(len(self.azure.writes), 1)
        self.vm['properties']['networkProfile']['networkInterfaces'][0]['properties'] = {'deleteOption':'Delete'}
        self.azure.values[self.pool._paths(self.intent)[0]] = deepcopy(self.vm)

    def test_readiness_requires_fresh_guest_and_physical_identity_outside_billing_lock(self):
        self.create()
        self.now = 101
        self.assertEqual(self.pool.advance()['action'], 'ready')
        slot = self.catalog.read()['slots'][0]
        self.assertEqual(slot['observation']['observedAtUs'], 101)
        self.assertIsNotNone(self.catalog.claim(fixtures.USER, fixtures.USER, fixtures.SLOT, fixtures.USER, 102))
        self.assertEqual(len(self.azure.writes), 1)  # No attach or user changes.

    def limited_pool(self):
        self.config['warmPool']['maximumSlots']=1
        self.catalog=WarmCatalog(self.folder,self.config,threading.RLock())
        self.pool=WarmPool(self.catalog,self.azure,self.guest,clock=lambda:self.now,new_id=lambda:fixtures.SLOT)

    def test_unavailable_ready_guest_withdraws_proof_and_recovers_same_vm(self):
        self.create()
        self.pool.advance()
        self.pool.guest_ready = lambda *args: None
        self.assertEqual(self.pool.advance()['action'], 'wait')
        self.assertIsNone(self.catalog.claim(fixtures.USER, fixtures.USER, fixtures.SLOT, fixtures.USER, self.now))
        self.pool.guest_ready = self.guest
        self.assertEqual(self.pool.advance()['action'], 'ready')
        self.assertEqual([w[0] for w in self.azure.writes], ['PUT'])

    def test_user_window_excludes_a_new_claim_at_its_deadline(self):
        self.config['warmPool']['userExpiresAtUs'] = {fixtures.USER: 103}
        self.limited_pool()
        self.create()
        self.pool.advance()
        self.assertIsNone(self.catalog.claim(fixtures.USER, fixtures.USER, fixtures.SLOT, fixtures.USER, 103))
        self.assertEqual(self.catalog.read()['slots'][0]['phase'], 'ready')

    def test_total_slot_budget_prevents_refill_after_claim_and_controller_restart(self):
        self.limited_pool();self.create();self.pool.advance()
        self.assertIsNotNone(self.catalog.claim(fixtures.USER,fixtures.USER,fixtures.SLOT,fixtures.USER,102))
        before=self.catalog.read()
        reopened=WarmPool(WarmCatalog(self.folder,self.config,self.catalog.lock),self.azure,self.guest,
                          clock=lambda:103,new_id=lambda:fixtures.USER)
        self.assertEqual(reopened.advance()['action'],'disabled')
        self.assertEqual(reopened.advance()['action'],'disabled')
        self.assertEqual(self.catalog.read(),before)
        self.assertEqual([w[0] for w in self.azure.writes],['PUT'])

    def test_total_slot_budget_preserves_expiry_cleanup_and_does_not_replace_retired_slot(self):
        self.limited_pool();self.create();self.pool.advance()
        self.now=self.intent['expiresAtUs']
        self.pool.advance()
        self.assertEqual([w[0] for w in self.azure.writes],['PUT','DELETE'])
        self.azure.values.clear()
        self.assertEqual(self.pool.advance()['action'],'retired')
        before=self.catalog.read()
        reopened=WarmPool(WarmCatalog(self.folder,self.config,self.catalog.lock),self.azure,self.guest,
                          clock=lambda:self.now,new_id=lambda:fixtures.USER)
        self.assertEqual(reopened.advance()['action'],'disabled')
        self.assertEqual(self.catalog.read(),before)
        self.assertEqual([w[0] for w in self.azure.writes],['PUT','DELETE'])

    def test_lost_create_reply_never_resubmits_or_allocates_another_slot(self):
        self.pool.advance()
        self.azure.fail_write = True
        self.assertEqual(self.pool.advance()['action'], 'wait')
        reopened = WarmPool(WarmCatalog(self.folder, self.config, self.catalog.lock), self.azure, self.guest, clock=lambda:self.now)
        self.assertEqual(reopened.advance()['action'], 'wait')
        self.now = self.intent['expiresAtUs']
        self.assertEqual(reopened.advance()['action'], 'quarantined')
        self.assertEqual(reopened.advance()['action'], 'quarantined')
        self.assertEqual(len(self.azure.writes), 1)

    def test_existing_resource_orphan_is_never_overwritten(self):
        for index, path in enumerate(self.pool._paths(self.intent)):
            with self.subTest(path=path):
                catalog = WarmCatalog(self.folder / str(index), self.config, threading.RLock())
                azure = Azure(self.config)
                pool = WarmPool(catalog, azure, self.guest, clock=lambda: self.now, new_id=lambda: fixtures.SLOT)
                pool.advance()
                azure.values[path] = {'foreign':True}
                self.assertEqual(pool.advance()['action'], 'quarantined')
                self.assertEqual(azure.writes, [])

    def test_rejected_create_is_durable_failure_not_endless_preparation_or_retry(self):
        for status in (400, 401, 403, 409, 429, 500, 503, None, True):
            with self.subTest(status=status):
                catalog = WarmCatalog(self.folder / str(status), self.config, threading.RLock())
                azure = Azure(self.config)
                azure.write_status = status
                pool = WarmPool(catalog, azure, self.guest, clock=lambda:self.now, new_id=lambda:fixtures.SLOT)
                pool.advance()
                self.assertEqual(pool.advance()['action'], 'quarantined')
                slot = catalog.read()['slots'][0]
                self.assertEqual(slot['phase'], 'quarantined')
                self.assertIsNone(slot['claim'])
                self.assertIsNone(slot['observation'])
                reopened = WarmPool(WarmCatalog(catalog.folder, self.config, catalog.lock), azure,
                                    self.guest, clock=lambda:self.now)
                self.assertEqual(reopened.advance()['action'], 'quarantined')
                self.assertIsNone(catalog.claim(fixtures.USER, fixtures.USER, fixtures.SLOT, fixtures.USER, 102))
                self.assertEqual([write[0] for write in azure.writes], ['PUT'])

    def test_guest_swap_or_expiry_never_becomes_ready(self):
        self.create()
        def swapped(intent, vm_id, challenge):
            result = self.guest(intent, vm_id, challenge)
            self.azure.values[self.pool._paths(intent)[0]]['properties']['vmId'] = fixtures.USER
            return result
        self.pool.guest_ready = swapped
        self.assertEqual(self.pool.advance()['action'], 'quarantined')
        self.assertIsNone(self.catalog.claim(fixtures.USER, fixtures.USER, fixtures.SLOT, fixtures.USER, 102))

    def test_concurrent_claim_is_not_overwritten_by_refresh(self):
        self.create(); self.pool.advance()
        def claim_during_refresh(intent, vm_id, challenge):
            self.catalog.claim(fixtures.USER, fixtures.USER, fixtures.SLOT, fixtures.USER, self.now)
            return self.guest(intent, vm_id, challenge)
        self.pool.guest_ready = claim_during_refresh
        self.assertEqual(self.pool.advance()['action'], 'wait')
        self.assertEqual(self.catalog.read()['slots'][0]['phase'], 'claimed')
        self.now = self.intent['expiresAtUs']
        # A different ID is required to replenish, never reuse the assigned VM.
        self.pool.new_id = lambda: fixtures.USER
        self.assertEqual(self.pool.advance()['action'], 'planned')
        self.assertEqual([w[0] for w in self.azure.writes], ['PUT'])

    def test_expired_anonymous_slot_delete_is_single_shot_and_all_resources_must_disappear(self):
        self.create(); self.pool.advance()
        self.now = self.intent['expiresAtUs']
        self.azure.fail_write = True
        self.assertEqual(self.pool.advance()['action'], 'wait')
        self.assertEqual(self.catalog.read()['slots'][0]['phase'], 'retiring')
        self.assertEqual(self.pool.advance()['action'], 'wait')
        self.assertEqual([w[0] for w in self.azure.writes], ['PUT','DELETE'])
        paths = self.pool._paths(self.intent)
        self.azure.values.pop(paths[0]); self.azure.values[paths[1]] = {'orphan':True}
        self.assertEqual(self.pool.advance()['action'], 'wait')
        self.azure.values.pop(paths[1])
        self.assertEqual(self.pool.advance()['action'], 'retired')

    def test_attached_or_owned_machine_is_never_deleted(self):
        self.create(); self.pool.advance()
        self.now = self.intent['expiresAtUs']
        self.azure.values[self.pool._paths(self.intent)[0]]['properties']['storageProfile']['dataDisks'] = [{'lun':0}]
        self.assertEqual(self.pool.advance()['action'], 'quarantined')
        self.assertEqual([w[0] for w in self.azure.writes], ['PUT'])

    def test_expired_unsent_intent_is_retired_without_network_or_ready_receipt(self):
        self.pool.advance(); self.now = self.intent['expiresAtUs']
        self.assertEqual(self.pool.advance()['action'], 'retired')
        self.assertEqual(self.azure.writes, [])


    def test_transient_azure_read_waits_instead_of_quarantining(self):
        self.create(); self.pool.advance()
        path = self.pool._paths(self.intent)[0]
        read = self.azure.call
        for status in (429, 503):
            with self.subTest(status=status):
                self.azure.call = lambda method, p, body=None: (status, {}, None) if p == path else read(method, p, body)
                self.assertEqual(self.pool.advance()['action'], 'wait')
                self.assertEqual(self.catalog.read()['slots'][0]['phase'], 'ready')
        self.azure.call = read
        self.assertEqual(self.pool.advance()['action'], 'ready')

    def test_retirement_ignores_volatile_instance_view_changes(self):
        self.create(); self.pool.advance()
        self.now = self.intent['expiresAtUs']
        path = self.pool._paths(self.intent)[0]
        read = self.azure.call
        count = []
        def heartbeat(method, p, body=None):
            if method == 'GET' and p == path:
                count.append(1)
                value = deepcopy(self.azure.values[path])
                value['properties'].setdefault('instanceView', {})['vmAgent'] = {'statuses': [{'time': str(len(count))}]}
                return 200, {}, value
            return read(method, p, body)
        self.azure.call = heartbeat
        self.assertEqual(self.pool.advance()['action'], 'retiring')
        self.assertEqual([w[0] for w in self.azure.writes], ['PUT', 'DELETE'])

    def test_transient_read_before_retirement_keeps_slot_retryable(self):
        self.create(); self.pool.advance()
        self.now = self.intent['expiresAtUs']
        path = self.pool._paths(self.intent)[0]
        read = self.azure.call
        calls = []
        def flaky(method, p, body=None):
            if method == 'GET' and p == path:
                calls.append(1)
                if len(calls) == 2: return 503, {}, None
            return read(method, p, body)
        self.azure.call = flaky
        self.assertEqual(self.pool.advance()['action'], 'wait')
        self.assertEqual(self.catalog.read()['slots'][0]['phase'], 'ready')
        self.assertEqual(self.pool.advance()['action'], 'retiring')
        self.assertEqual([w[0] for w in self.azure.writes], ['PUT', 'DELETE'])


if __name__ == '__main__': unittest.main()
