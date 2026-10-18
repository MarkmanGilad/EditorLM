from copy import deepcopy
from datetime import timedelta
import json
import threading
import unittest
from unittest.mock import patch
from uuid import uuid4

import test_workspace_closure_delivery as delivery_tests
from test_workspace_billing import USER,CONTROLLER
from test_workspace_billing_identity import closing_snapshot
from workspace_billing import BillingConflict,BillingStateError
from workspace_closure_execution import ClosureExecutionPreparation, incarnations
from workspace_closure_inventory import digest


class ExecutionPreparationTests(unittest.TestCase):
    def setUp(self):
        self.fixture=delivery_tests.JournalTests();self.fixture.setUp();self.addCleanup(self.fixture.doCleanups)
        f=self.fixture
        self.original=f.send()
        self.authority=dict(userId=USER,email='owner@example.invalid',closure=closing_snapshot(f.inventory_id))
        f.c.verify.closure_authority.side_effect=lambda *args:deepcopy(self.authority)
        f.fixture.fixture.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/deallocated'}]
        f.now+=timedelta(minutes=1)
        self.subject=ClosureExecutionPreparation(f.delivery)
        self.path=self.subject.root/(USER+'-'+f.inventory_id+'.json')

    def prepare(self):return self.subject.prepare(self.fixture.token,self.fixture.inventory_id)

    def test_plan_pins_all_incarnations_preserves_documents_and_never_calls_a_writer(self):
        before=self.fixture.path().read_bytes()
        self.fixture.observer.collect.reset_mock()
        value=self.prepare()
        self.assertEqual(value['state'],'prepared')
        self.assertEqual(value['plan']['manifestSha256'],self.original['manifest_sha256'])
        self.assertEqual(len(value['plan']['resources']),5)
        self.assertEqual({row['kind'] for row in value['plan']['resources'] if row['action']=='preserve'},{'documents_disk'})
        self.assertEqual(next(row['identity'] for row in value['plan']['resources'] if row['kind']=='network'),CONTROLLER)
        self.assertEqual(self.fixture.path().read_bytes(),before)
        self.fixture.client.record_closure_resources.assert_not_called()
        self.assertEqual(self.fixture.observer.collect.call_count,1)
        restarted=ClosureExecutionPreparation(self.fixture.delivery)
        self.assertEqual(restarted.prepare(self.fixture.token,self.fixture.inventory_id),value)
        self.assertEqual(self.fixture.observer.collect.call_count,1)
        self.assertNotIn(self.fixture.token,self.path.read_text())

    def test_disk_incarnations_use_physical_ids_when_azure_omits_etags(self):
        source=self.fixture.fixture
        source.fixture.disk.pop('etag')
        source.os.pop('etag')
        observation=source.collector.collect(USER)
        rows=incarnations(observation)
        self.assertEqual({row['kind'] for row in rows},
                         {'workspace','vm','documents_disk','os_disk','network'})
        self.assertTrue(all(row['identity'] for row in rows))

    def test_explicit_delete_scope_is_pinned_without_issuing_deletions(self):
        self.authority['closure']['scope']='delete_documents'
        plan=self.prepare()['plan']
        self.assertTrue(all(row['action']=='delete' for row in plan['resources']))
        self.fixture.client.record_closure_resources.assert_not_called()

    def test_financial_or_legal_blockers_and_running_compute_prevent_preparation(self):
        for blocker in ('unsettled_work','legal_hold','payment_reconciliation_pending','administrator_coordination_required'):
            self.authority['closure']['blockers']=[blocker,'resource_confirmation_pending']
            with self.subTest(blocker=blocker),self.assertRaises(BillingConflict):self.prepare()
            self.assertFalse(self.path.exists())
        self.authority['closure']['blockers']=['resource_confirmation_pending']
        self.fixture.fixture.fixture.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/running'}]
        with self.assertRaises(BillingStateError):self.prepare()
        self.assertFalse(self.path.exists())

    def test_replaced_network_and_changed_consent_are_not_adopted(self):
        self.fixture.fixture.nic['properties']['resourceGuid']=str(uuid4())
        with self.assertRaises(BillingStateError):self.prepare()
        self.assertFalse(self.path.exists())
        self.fixture.fixture.nic['properties']['resourceGuid']=CONTROLLER
        self.prepare()
        self.authority['closure']['action_id']=str(uuid4())
        with self.assertRaises(BillingConflict):self.prepare()

    def test_consent_change_during_observation_does_not_persist_a_plan(self):
        def observe(*args,**kwargs):
            result=self.fixture.fixture.collector.collect(*args,**kwargs)
            self.authority['closure']['scope']='delete_documents'
            return result
        self.fixture.observer.collect.side_effect=observe
        with self.assertRaises(BillingConflict):self.prepare()
        self.assertFalse(self.path.exists())

    def test_failed_write_has_no_external_effect_and_lost_reply_recovers_same_plan(self):
        with patch.object(self.subject,'_write',side_effect=OSError('synthetic disk failure')):
            with self.assertRaises(OSError):self.prepare()
        self.assertFalse(self.path.exists())
        write=self.subject._write
        def lost(*args):write(*args);raise OSError('synthetic committed reply lost')
        with patch.object(self.subject,'_write',side_effect=lost):
            with self.assertRaises(OSError):self.prepare()
        saved=self.path.read_bytes()
        self.prepare()
        self.assertEqual(self.path.read_bytes(),saved)
        self.fixture.client.record_closure_resources.assert_not_called()

    def test_tampered_resource_plan_cannot_be_adopted_even_with_recomputed_hash(self):
        saved=self.prepare();saved['plan']['resources'][-1]['identity']=str(uuid4())
        saved['planSha256']=digest(saved['plan'])
        self.path.write_text(json.dumps(saved))
        with self.assertRaises(BillingConflict):self.prepare()

    def test_concurrent_preparation_keeps_one_durable_plan(self):
        results=[];errors=[]
        def run():
            try:results.append(self.prepare())
            except Exception as error:errors.append(error)
        tasks=[threading.Thread(target=run) for _ in range(2)]
        for task in tasks:task.start()
        for task in tasks:task.join(10);self.assertFalse(task.is_alive())
        self.assertEqual(errors,[])
        self.assertEqual(len(results),2);self.assertEqual(results[0],results[1])


if __name__=='__main__':unittest.main()
