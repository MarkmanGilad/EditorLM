"""Durable publication plus real controller resource observations, no providers."""
from copy import deepcopy
import unittest
from unittest.mock import Mock,patch
from uuid import uuid4

import test_workspace_trial_resource_runner as runner_tests
from test_workspace_billing import USER,INSTANCE
from workspace_billing import BillingUnavailable,BillingStateError
from workspace_control import Fault
from workspace_rebuild import disk_binding
from workspace_trial_history import start,advance,receipt
from workspace_trial_history_control import stop_record
from workspace_trial_history_publication import facts,HistoryPublication


class PublicationTests(unittest.TestCase):
    def setUp(self):
        self.t=runner_tests.TrialRunnerTests();self.t.setUp();self.addCleanup(self.t.doCleanups)
        self.c,self.f,self.runner,self.client=self.t.c,self.t.f,self.t.runner,self.t.client
        self.case=str(uuid4());self.status={'state':'waiting','case_id':self.case}
        self.client.status.return_value=self.status
        self.rows={};self.lose=False
        def publish(scope,**fields):
            saved=self.c.read(USER)['billingTrialHistoryDelivery']
            self.assertEqual(saved['scope'],scope);self.assertEqual(saved['request'],fields)
            key=fields['history_id']
            if key in self.rows:self.assertEqual(self.rows[key],fields)
            self.rows[key]=deepcopy(fields)
            if self.lose:self.lose=False;raise BillingUnavailable('synthetic lost committed history reply')
            return fields|{'recorded':True}
        self.client.history.side_effect=publish

    def history(self,*,project=False,source=False,complete=True):
        record=self.c.read(USER);disk=disk_binding(record,restore=True)
        state=start(None,disk,USER,str(uuid4()),17,origin=disk)
        state=advance(state,project=project,source=source,gap=not complete,action='seal',seal='a'*64)
        operation=dict(kind='billing-idle',id=str(uuid4()),ticket='a'*64,phase='submitted',
            binding=dict(instanceId=record['billingCompute']['instanceId'],cycleId=record['billing']['cycle_id'],
                vmId=record['billingCompute']['azureVmId'],generation=record['generation'],bootId=USER))
        record['billingTrialHistoryStop']=stop_record(record,operation,receipt(state))
        record['billingIdleLast']=dict(operation=operation,outcome='deallocated',observedAtUs=self.f.now)
        self.c._write_record(record)
        return state

    def publish(self,**kwargs):return self.runner.history.publish(USER,self.status,**kwargs)

    def test_full_closed_history_is_persisted_before_send_without_file_information(self):
        self.history();self.assertTrue(self.publish())
        saved=self.c.read(USER)['billingTrialHistoryDelivery']
        self.assertTrue(saved['recorded']);self.assertTrue(saved['request']['complete_history'])
        self.assertFalse(saved['request']['project_created']);self.assertFalse(saved['request']['source_added'])
        self.assertEqual(set(saved['request']),{'history_id','project_created','source_added','complete_history','evidence_sha256','observed_at'})
        self.assertEqual(self.t.deletes,[])

    def test_missing_history_is_an_explicit_gap_not_proof_of_empty_files(self):
        self.publish();self.assertFalse(next(iter(self.rows.values()))['complete_history'])

    def test_old_cycle_cannot_prove_coverage_but_known_activity_survives(self):
        self.history(project=True);record=self.c.read(USER)
        record['billing']['cycle_id']=str(uuid4());self.c._write_record(record)
        _,value=facts(record)
        self.assertTrue(value['project_created']);self.assertFalse(value['complete_history'])

    def test_cancelled_stop_and_recorded_gap_never_become_complete(self):
        self.history();record=self.c.read(USER);record['billingIdleLast']['outcome']='cancelled'
        self.assertFalse(facts(record)[1]['complete_history'])
        self.history(complete=False);self.publish()
        self.assertFalse(next(iter(self.rows.values()))['complete_history'])

    def test_lost_reply_recovers_same_id_and_original_observation_time(self):
        self.history();self.lose=True
        with self.assertRaises(BillingUnavailable):self.publish()
        pending=deepcopy(self.c.read(USER)['billingTrialHistoryDelivery'])
        self.assertFalse(pending['recorded'])
        self.f.now+=10_000_000;self.runner.history=HistoryPublication(self.runner)
        self.publish()
        self.assertEqual(self.c.read(USER)['billingTrialHistoryDelivery'],pending|{'recorded':True})
        self.assertEqual(len(self.rows),1)
        self.assertEqual(self.client.history.call_args_list[0],self.client.history.call_args_list[1])

    def test_lost_local_request_save_acknowledgement_never_sends_before_durability(self):
        self.history();write=self.c.save_billing_trial_history_delivery
        def lost(record,value):write(record,value);raise OSError('synthetic lost durability acknowledgement')
        with patch.object(self.c,'save_billing_trial_history_delivery',side_effect=lost):
            with self.assertRaises(OSError):self.publish()
        pending=self.c.read(USER)['billingTrialHistoryDelivery'];self.client.history.assert_not_called()
        self.publish();self.assertEqual(self.c.read(USER)['billingTrialHistoryDelivery']['request'],pending['request'])

    def test_waiting_case_does_not_generate_unbounded_periodic_history_rows(self):
        self.history();self.publish();first=deepcopy(self.rows)
        self.f.now+=86_400_000_000
        self.assertFalse(self.publish());self.assertEqual(self.rows,first)
        self.assertTrue(self.publish(force=True));self.assertEqual(len(self.rows),2)
        self.assertTrue(all(self.rows[k]==v for k,v in first.items()))

    def test_expired_unacknowledged_observation_is_preserved_and_new_observation_has_new_id(self):
        self.history();self.lose=True
        with self.assertRaises(BillingUnavailable):self.publish()
        first=deepcopy(self.rows);self.f.now+=91_000_000;self.publish()
        self.assertEqual(len(self.rows),2);self.assertTrue(all(self.rows[k]==v for k,v in first.items()))
        self.assertNotEqual(self.client.history.call_args_list[0].kwargs['observed_at'],
                            self.client.history.call_args_list[1].kwargs['observed_at'])

    def test_clock_reversal_cannot_relabel_old_evidence(self):
        self.history();self.publish();first=deepcopy(self.c.read(USER)['billingTrialHistoryDelivery'])
        self.f.now-=1
        with self.assertRaises(BillingUnavailable):self.publish(force=True)
        self.assertEqual(self.c.read(USER)['billingTrialHistoryDelivery'],first)

    def test_unacknowledged_gap_or_activity_cannot_be_erased_by_a_later_source(self):
        self.history(project=True,complete=False);self.lose=True
        with self.assertRaises(BillingUnavailable):self.publish()
        first=deepcopy(self.rows)
        self.f.now+=91_000_000;self.history();self.publish(force=True)
        current=self.c.read(USER)['billingTrialHistoryDelivery']['request']
        self.assertTrue(current['project_created']);self.assertFalse(current['complete_history'])
        self.assertTrue(all(self.rows[k]==v for k,v in first.items()))

    def test_wrong_receipt_types_remain_pending(self):
        self.client.history.side_effect=lambda scope,**fields:fields|{'recorded':1}
        with self.assertRaises(BillingUnavailable):self.publish()
        self.assertFalse(self.c.read(USER)['billingTrialHistoryDelivery']['recorded'])

    def test_stale_ordinary_writer_cannot_erase_delivery_and_direct_stale_writer_is_rejected(self):
        stale=self.c.read(USER);self.publish();value=self.c.read(USER)['billingTrialHistoryDelivery']
        self.c.save(stale);self.assertEqual(self.c.read(USER)['billingTrialHistoryDelivery'],value)
        with self.assertRaises(Fault):self.c.save_billing_trial_history_delivery(stale,value)

    def test_partial_removal_refreshes_physical_evidence_without_starting_a_guest(self):
        self.history();self.status['state']='ready_for_resource_verification';self.t.begin()
        for _ in range(24):
            self.f.now+=31_000_000
            if self.t.step()['action']=='trial-removed':break
        else:self.fail('partial removal never completed')
        self.assertGreaterEqual(len(self.rows),5)
        self.assertTrue(all(row['complete_history'] for row in self.rows.values()))
        self.assertEqual([r[1] for r in self.t.deletes],['vm','os_disk','network','documents_disk','workspace'])

    def test_publication_failure_before_permit_records_non_dispatch_and_never_calls_provider(self):
        self.status['state']='ready_for_resource_verification';self.t.begin();self.f.now+=31_000_000
        with patch.object(self.runner.history,'_observe',side_effect=BillingUnavailable('synthetic physical read failure')):
            self.t.step()
        self.client.claim.assert_not_called();self.assertEqual(self.t.deletes,[])
        self.client.unsent.assert_called_once()

    def test_running_vm_is_not_fresh_stopped_history(self):
        self.history();self.f.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/running'}]
        with self.assertRaises((BillingUnavailable,BillingStateError)):self.publish()
        self.client.history.assert_not_called()


if __name__=='__main__':unittest.main()
