from copy import deepcopy
from pathlib import Path
import tempfile
import threading
import unittest
import test_workspace_warm_pool_contract as fixtures
USER, SLOT = fixtures.USER, fixtures.SLOT
from workspace_warm_pool_contract import observe_standby, slot_intent
from workspace_warm_pool_catalog import WarmCatalog


class WarmCatalogTests(unittest.TestCase):
    def test_standing_pool_retains_retired_evidence_before_making_room(self):
        from uuid import UUID
        config = deepcopy(self.config)
        config['warmPool'].update(slotTtlSeconds=0, expiresAtUs=2**63-1)
        store = WarmCatalog(self.folder/'standing', config, self.lock)
        old = store.read()
        rows = []
        for n in range(64):
            key = str(UUID(int=(n+1)<<96))
            item = slot_intent(config, key, 100)
            self.assertEqual(item['expiresAtUs'], 2**63-1)
            rows.append(dict(intent=item, phase='retired', observation=None, claim=None))
        snapshot = dict(old, slots=rows, revision=1)
        store._write(snapshot)
        self.assertEqual(store.compact(snapshot)['slots'], [])
        import json
        self.assertEqual(json.loads(store.archived(rows[0]['intent']['vmName']).read_bytes()), rows[0])

    def setUp(self):
        fixtures.WarmContractTests.setUp(self)
        self.folder=Path(self.enterContext(tempfile.TemporaryDirectory()))/'pool'
        self.lock=threading.RLock();self.store=WarmCatalog(self.folder,self.config,self.lock)
        old=self.store.read();planned=deepcopy(old);planned['revision']=1
        planned['slots']=[dict(intent=self.intent,phase='planned',observation=None,claim=None)]
        self.store.save(old,planned)
        creating=deepcopy(planned);creating['revision']=2;creating['slots'][0]['phase']='creating'
        self.store.save(planned,creating)
        ready=deepcopy(creating);ready['revision']=3
        proof=observe_standby(self.config,self.intent,self.vm,now_us=101)|{'guestReceiptSha256':'a'*64}
        ready['slots']=[dict(intent=self.intent,phase='ready',observation=proof,claim=None)]
        self.store.save(creating,ready)

    def test_claim_survives_restart_and_cannot_be_recycled(self):
        result=self.store.claim(USER,USER,SLOT,USER,102)
        reopened=WarmCatalog(self.folder,self.config,self.lock)
        self.assertEqual(reopened.claim(USER,USER,SLOT,USER,103),result)
        self.assertIsNone(reopened.claim(USER,USER,USER,SLOT,104))
        old=reopened.read();bad=deepcopy(old);bad['revision']+=1
        bad['slots'][0].update(phase='ready',claim=None)
        with self.assertRaises(ValueError):reopened.save(old,bad)
        self.assertEqual(reopened.read(),old)

    def test_stale_or_unknown_observation_never_claims(self):
        self.assertIsNone(self.store.claim(USER,USER,SLOT,USER,31_000_102))
        with self.assertRaises(ValueError):self.store.claim(SLOT,USER,SLOT,USER,102)
        old=self.store.read();bad=deepcopy(old);bad['revision']+=1;bad['slots'][0]['observation']=None
        with self.assertRaises(ValueError):self.store.save(old,bad)

    def test_stale_writer_and_lost_write_cannot_duplicate_assignment(self):
        old=self.store.read();self.store.claim(USER,USER,SLOT,USER,102)
        bad=deepcopy(old);bad['revision']+=1
        with self.assertRaises(ValueError):self.store.save(old,bad)
        with self.assertRaises(ValueError):self.store.claim(USER,USER,SLOT,SLOT,103)

    def test_concurrent_claims_select_the_slot_once(self):
        barrier=threading.Barrier(2);results=[];errors=[]
        def claim(instance):
            try:
                barrier.wait(timeout=2)
                results.append(self.store.claim(USER,USER,instance,USER,102))
            except Exception as error:errors.append(error)
        workers=[threading.Thread(target=claim,args=(instance,)) for instance in (USER,SLOT)]
        for worker in workers:worker.start()
        for worker in workers:worker.join(timeout=3)
        self.assertFalse(errors);self.assertTrue(all(not w.is_alive() for w in workers))
        self.assertEqual(sum(r is not None for r in results),1)

    def test_existing_claim_recovers_after_expiry_and_disable(self):
        selected=self.store.claim(USER,USER,SLOT,USER,102)
        self.assertEqual(self.store.claim(USER,USER,SLOT,USER,3_000_000_000),selected)
        config=deepcopy(self.config);config['warmPool']['enabled']=False
        reopened=WarmCatalog(self.folder,config,self.lock)
        self.assertEqual(reopened.claim(USER,USER,SLOT,USER,3_000_000_000),selected)
        self.assertIsNone(reopened.claim(USER,USER,USER,USER,103))

    def test_replaced_physical_vm_cannot_overwrite_observed_identity(self):
        old=self.store.read();changed=deepcopy(old);changed['revision']+=1
        changed['slots'][0]['observation']['azureVmId']=USER
        with self.assertRaises(ValueError):self.store.save(old,changed)
        self.assertEqual(self.store.read(),old)

    def test_unknown_unclaimed_slot_consumes_capacity(self):
        old=self.store.read();bad=deepcopy(old);bad['revision']+=1
        bad['slots'][0]['phase']='quarantined'
        self.store.save(old,bad)
        self.assertIsNone(self.store.claim(USER,USER,SLOT,USER,102))

    def test_quarantine_cannot_be_relabelled_ready(self):
        old=self.store.read();quarantined=deepcopy(old);quarantined['revision']+=1
        quarantined['slots'][0]['phase']='quarantined'
        self.store.save(old,quarantined)
        bad=deepcopy(quarantined);bad['revision']+=1;bad['slots'][0]['phase']='ready'
        with self.assertRaises(ValueError):self.store.save(quarantined,bad)
        self.assertEqual(self.store.read(),quarantined)

    def test_identity_evidence_cannot_be_erased_before_replacing_vm(self):
        old=self.store.read();bad=deepcopy(old);bad['revision']+=1
        bad['slots'][0].update(phase='retiring',observation=None)
        with self.assertRaises(ValueError):self.store.save(old,bad)
        self.assertEqual(self.store.read(),old)

    def test_observation_time_cannot_move_backwards(self):
        old=self.store.read();bad=deepcopy(old);bad['revision']+=1
        bad['slots'][0]['observation']['observedAtUs']=100
        with self.assertRaises(ValueError):self.store.save(old,bad)

    def test_new_slot_must_record_intent_before_creation_or_readiness(self):
        store=WarmCatalog(self.folder/'separate',self.config,self.lock)
        old=store.read();bad=deepcopy(old);bad['revision']=1
        bad['slots']=self.store.read()['slots']
        with self.assertRaises(ValueError):store.save(old,bad)
        self.assertEqual(store.read(),old)

    def test_claimed_machine_can_be_quarantined_after_standby_replenishment(self):
        self.store.claim(USER,USER,SLOT,USER,102)
        old=self.store.read();planned=deepcopy(old);planned['revision']+=1
        planned['slots'].append(dict(intent=slot_intent(self.config,USER,110),
                                     phase='planned',observation=None,claim=None))
        self.store.save(old,planned)
        quarantined=deepcopy(planned);quarantined['revision']+=1
        quarantined['slots'][0]['phase']='quarantined'
        self.store.save(planned,quarantined)
        reopened=WarmCatalog(self.folder,self.config,self.lock)
        self.assertEqual(reopened.read()['slots'][0]['claim'],old['slots'][0]['claim'])
        with self.assertRaises(ValueError):reopened.claim(USER,USER,SLOT,USER,111)
        self.assertEqual(reopened.read(),quarantined)


if __name__=='__main__':unittest.main()
