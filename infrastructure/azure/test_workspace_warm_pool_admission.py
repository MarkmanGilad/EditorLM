from copy import deepcopy
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import test_workspace_warm_pool_assignment as journal
from test_workspace_billing import USER, WORKSPACE
from workspace_billing_power import BillingPower
from workspace_warm_pool_catalog import WarmCatalog
from workspace_warm_pool_admission import select


class AdmissionTests(unittest.TestCase):
    def setUp(self):
        self.f=journal.AssignmentTests('runTest');self.f.setUp();self.addCleanup(self.f.doCleanups)
        self.c=self.f.c;self.now=103
        self.c.azure.calls.clear()
        self.power=BillingPower(self.c,self.f.f.accounts,clock=lambda:self.now)
        self.catalog=WarmCatalog(self.c.root/'ready-pool',self.c.configuration,self.c.lock)
        self.c.warm_pool=SimpleNamespace(pool=SimpleNamespace(catalog=self.catalog))
        for phase in ('planned','creating','ready'):
            previous=self.catalog.read();value=deepcopy(previous);value['revision']+=1
            value['slots']=[dict(intent=self.f.slot['intent'],phase=phase,claim=None,
                observation=self.f.slot['observation'] if phase=='ready' else None)]
            self.catalog.save(previous,value)

    def test_reservation_and_live_admission_precede_the_durable_single_use_claim(self):
        self.assertEqual(select(self.power,USER),{'action':'wait'})
        record=self.c.read(USER);slot=self.catalog.read()['slots'][0]
        self.assertEqual(record['operation']['kind'],'billing-warm')
        self.assertEqual(record['operation']['slot'],slot)
        self.assertEqual(slot['claim']['cycleId'],record['billing']['cycle_id'])
        self.assertEqual(record['billingCompute'],self.f.original['billingCompute'])
        self.assertIn('billingIdlePolicy',record)
        self.assertEqual(len(self.f.f.accounts.reserve_calls),1)
        self.assertEqual(self.c.azure.calls,[])

    def test_denied_unavailable_or_malformed_admission_never_consumes_ready_vm(self):
        accounts=self.f.f.accounts
        for failure in ('denied','unavailable','malformed','policy'):
            accounts.admission_denied=failure=='denied'
            accounts.admission_unavailable=failure=='unavailable'
            accounts.idle_unavailable=failure=='policy'
            accounts.admission_mutate=(lambda v:dict(v,admitted=False)) if failure=='malformed' else (lambda v:v)
            with self.subTest(failure=failure):
                result=select(self.power,USER)
                self.assertEqual(result['action'],'denied' if failure=='denied' else 'wait')
                self.assertEqual(self.catalog.read()['slots'][0]['phase'],'ready')
                self.assertIsNone(self.c.read(USER).get('operation'))

    def test_no_pool_unauthorized_user_and_machine_mismatch_keep_cold_path(self):
        runtime=self.c.warm_pool
        self.c.warm_pool=None;self.assertIsNone(select(self.power,USER));self.c.warm_pool=runtime
        self.catalog.selected['allowedUsers']=[WORKSPACE]
        self.assertIsNone(select(self.power,USER))
        self.catalog.selected['allowedUsers']=[USER]
        self.catalog.selected['enabled']=False
        self.assertIsNone(select(self.power,USER))
        self.catalog.selected['enabled']=True
        original=self.c.read(USER);changed=deepcopy(original);changed['billingCompute']['resource']='other'
        self.c._write_record(changed)
        self.assertIsNone(select(self.power,USER));self.c._write_record(original)
        self.assertEqual(self.catalog.read()['slots'][0]['phase'],'ready')
        self.assertEqual(self.c.azure.calls,[])

    def test_crash_between_catalog_claim_and_owner_journal_recovers_exact_slot(self):
        with patch.object(self.c,'save_billing_warm',side_effect=OSError('simulated crash')):
            with self.assertRaises(OSError):select(self.power,USER)
        claimed=self.catalog.read()['slots'][0]
        self.assertEqual(claimed['phase'],'claimed')
        self.now+=100
        self.assertEqual(select(self.power,USER),{'action':'wait'})
        self.assertEqual(self.c.read(USER)['operation']['slot'],claimed)
        self.assertEqual(self.catalog.read()['slots'],[claimed])

    def test_recent_standby_waits_for_fresh_proof_instead_of_cold_allocation(self):
        before=self.catalog.read();owner=self.c.read(USER)
        self.now=before['slots'][0]['observation']['observedAtUs']+31_000_000
        self.assertEqual(select(self.power,USER),{'action':'wait'})
        self.assertEqual(self.catalog.read(),before)
        self.assertEqual(self.c.read(USER),owner)
        self.assertEqual(self.c.azure.calls,[])
        # Only the existing pool worker's new proof can authorize the claim.
        refreshed=deepcopy(before);refreshed['revision']+=1
        refreshed['slots'][0]['observation']['observedAtUs']=self.now
        self.catalog.save(before,refreshed)
        self.assertEqual(select(self.power,USER),{'action':'wait'})
        self.assertEqual(self.c.read(USER)['operation']['kind'],'billing-warm')
        self.assertEqual(self.catalog.read()['slots'][0]['claim']['claimedAtUs'],self.now)

    def test_stale_standby_wait_is_bounded_and_never_consumes_an_old_proof(self):
        before=self.catalog.read()
        observed=before['slots'][0]['observation']['observedAtUs']
        self.now=observed+120_000_000
        self.assertIsNone(select(self.power,USER))
        self.assertEqual(self.catalog.read(),before)
        self.assertIsNone(self.c.read(USER).get('operation'))
        self.assertEqual(self.c.azure.calls,[])

    def test_quarantined_standby_does_not_hold_entry_in_refresh_wait(self):
        before=self.catalog.read();failed=deepcopy(before);failed['revision']+=1
        failed['slots'][0]['phase']='quarantined';self.catalog.save(before,failed)
        self.now=before['slots'][0]['observation']['observedAtUs']+31_000_000
        self.assertIsNone(select(self.power,USER))
        self.assertIsNone(self.c.read(USER).get('operation'))

    def test_proof_aging_during_account_admission_does_not_start_a_cold_vm(self):
        accounts=self.f.f.accounts;admit=accounts.admit
        before=self.catalog.read()
        def slow_admission(*args):
            result=admit(*args)
            self.now=before['slots'][0]['observation']['observedAtUs']+31_000_000
            return result
        with patch.object(accounts,'admit',side_effect=slow_admission):
            self.assertEqual(select(self.power,USER),{'action':'wait'})
        self.assertEqual(self.catalog.read(),before)
        self.assertIsNone(self.c.read(USER).get('operation'))
        self.assertEqual(self.c.azure.calls,[])


if __name__=='__main__':unittest.main()
