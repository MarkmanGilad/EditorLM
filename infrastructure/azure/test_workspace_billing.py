"""Controller restart, uncertain commit and verified-power billing scenarios."""
from copy import deepcopy
import json
from pathlib import Path
import tempfile
import threading
import unittest

from workspace_control import Control
from workspace_billing import MachineBilling, BillingUnavailable, BillingDenied, BillingStateError, HOUR_US

GRACE_US = 120 * 60_000_000  # The initial configuration used by this synthetic account service.

USER = 'bc000000-0000-4000-8000-000000000001'
WORKSPACE = 'bc000000-0000-4000-8000-000000000002'
INSTANCE = 'bc000000-0000-4000-8000-000000000003'
CONTROLLER = 'bc000000-0000-4000-8000-000000000004'


class Store:
    # Exercise the existing production record writer (atomic replace + fsync),
    # without constructing Azure/Coder clients or starting a controller thread.
    read = Control.read
    save = Control.save
    save_billing_fields = Control.save_billing_fields
    save_billing_closure = Control.save_billing_closure
    save_billing_deallocation = Control.save_billing_deallocation
    save_billing_warm = Control.save_billing_warm
    save_billing_power = Control.save_billing_power
    save_billing_create_retry = Control.save_billing_create_retry
    save_billing_restore = Control.save_billing_restore
    save_billing_identity = Control.save_billing_identity
    save_billing_disk = Control.save_billing_disk
    save_billing_bootstrap = Control.save_billing_bootstrap
    save_billing_software = Control.save_billing_software
    save_billing_activation = Control.save_billing_activation
    save_billing_idle = Control.save_billing_idle
    save_billing_trial_history_stop = Control.save_billing_trial_history_stop
    save_billing_trial_history_delivery = Control.save_billing_trial_history_delivery
    save_billing_resource_costs = Control.save_billing_resource_costs
    save_billing_idle_policy = Control.save_billing_idle_policy
    save_billing_grace_policy = Control.save_billing_grace_policy
    save_billing_admission = Control.save_billing_admission
    save_billing_funding = Control.save_billing_funding
    save_billing_storage = Control.save_billing_storage
    save_billing_growth_guest = Control.save_billing_growth_guest
    save_billing_disk_growth = Control.save_billing_disk_growth
    save_billing_compute_change = Control.save_billing_compute_change
    save_billing_revoke = Control.save_billing_revoke
    admit_editor = Control.admit_editor
    records = Control.records
    _write_record = Control._write_record

    def __init__(self, root):
        self.root = Path(root)
        self.lock = threading.RLock()
        self.configuration = {'deploymentTarget': 'dedicated-test', 'billingControllerId':CONTROLLER}


class Accounts:
    """Commit receipts survive client restarts and deliberately lost responses."""
    def __init__(self):
        self.rows = {}
        self.reserve_calls = []
        self.finish_calls = []
        self.disk_calls = []
        self.disk_unavailable = False
        self.unavailable = False
        self.deny = False
        self.lose_reserve = False
        self.lose_finish = False
        self.admission_denied = False
        self.admission_unavailable = False
        self.admission_mutate = lambda value: value
        self.mutate = lambda value: value
        self.idle_revision = 1
        self.idle_definition = {'warning_minutes':30,'disconnect_minutes':45}
        self.idle_unavailable = False
        self.idle_mutate = lambda value: value
        self.grace_revision = 1
        self.grace_minutes = 120
        self.grace_unavailable = False
        self.grace_mutate = lambda value: value

    def grace_policy(self, account, workspace, instance):
        if self.unavailable or self.grace_unavailable: raise BillingUnavailable()
        return self.grace_mutate({'controller_id':CONTROLLER, 'account_id':account, 'workspace_id':workspace,
            'instance_id':instance, 'revision':self.grace_revision, 'effective_at':'1970-01-01T00:00:%02dZ' % self.grace_revision,
            'observed_at':'1970-01-01T00:01:00Z', 'definition':{'grace_minutes':self.grace_minutes}})

    def idle_policy(self, account, workspace, instance):
        if self.unavailable or self.idle_unavailable: raise BillingUnavailable()
        return self.idle_mutate({'controller_id':CONTROLLER, 'account_id':account, 'workspace_id':workspace,
            'instance_id':instance, 'revision':self.idle_revision, 'effective_at':'1970-01-01T00:00:%02dZ' % self.idle_revision,
            'observed_at':'1970-01-01T00:01:00Z', 'definition':deepcopy(self.idle_definition)})

    def retention_policy(self, account, workspace, instance, since):
        if self.unavailable: raise BillingUnavailable()
        return {'controller_id': CONTROLLER, 'account_id': account, 'workspace_id': workspace,
            'instance_id': instance, 'since_us': str(since), 'revision': 1,
            'effective_at': '1970-01-01T00:00:00Z',
            'definition': {'archive_after_hours': 48, 'trial_retention_days': 90,
                'trial_first_notice_days': 30, 'trial_final_notice_days': 7,
                'empty_trial_retention_days': 7, 'empty_trial_notice_days': 1}}

    def reserve(self, intent):
        self.reserve_calls.append(deepcopy(intent))
        if self.unavailable:
            raise BillingUnavailable()
        if self.deny:
            raise BillingDenied()
        if intent['id'] not in self.rows:
            self.rows[intent['id']] = {key: value for key,value in intent.items() if key != 'id'} | {
                'reservation_id': intent['id'], 'balance_unit': 'microcredits', 'units_per_credit': '1000000',
                'reserved_credit_units': '40000000', 'charged_credit_units': None, 'measured_microseconds': None,
                'rate_revision': 1, 'state': 'reserved'}
        if self.lose_reserve:
            self.lose_reserve = False
            raise BillingUnavailable()
        return self.mutate(deepcopy(self.rows[intent['id']]))

    def observe_disk(self, controller, observation):
        self.disk_calls.append(deepcopy(observation))
        if self.unavailable or self.disk_unavailable:raise BillingUnavailable()
        if self.deny:raise BillingDenied()
        return observation|{'controller_id':controller,'recorded_at':'2026-10-11T12:00:00+00:00'}

    def admit(self, user, reservation):
        if self.admission_unavailable:
            raise BillingUnavailable()
        if self.admission_denied:
            raise BillingDenied()
        row = self.rows[reservation]
        return self.admission_mutate({key: row[key] for key in
            ('account_id','workspace_id','instance_id','cycle_id','hour_number','resource')} | {'id':reservation,'admitted':True})

    def finish(self, user, reservation, microseconds, release):
        self.finish_calls.append((user,reservation,microseconds,release))
        if self.unavailable:
            raise BillingUnavailable()
        row = self.rows[reservation]
        if row['state'] == 'reserved':
            row.update(state='released' if release else 'settled', measured_microseconds=str(microseconds),
                       charged_credit_units='0' if release else str((microseconds*40000000+HOUR_US-1)//HOUR_US))
        if self.lose_finish:
            self.lose_finish = False
            raise BillingUnavailable()
        return self.mutate(deepcopy(row))


class MachineBillingTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = Store(self.tmp.name)
        self.store.save({'userId': USER, 'workspaceId': WORKSPACE, 'unrelated': 'preserved'})
        record=self.store.read(USER)
        record['billingRegistration']={'schemaVersion':1,'pending':None,'current':{
            'operation_id':USER,'workspace_id':WORKSPACE,'instance_id':INSTANCE,'assignment_id':USER,
            'resource':'standard','disk_gib':16,'expected_revision':0,'revision':1,
            'controller_id':CONTROLLER,'account_id':USER,'target':'dedicated-test'}}
        self.store.save_billing_fields(record,{'billingRegistration'})
        self.accounts = Accounts()
        self.now = 1_000_000_000_000
        self.proof = {'target': 'dedicated-test', 'account_id': USER, 'workspace_id': WORKSPACE,
                      'instance_id': INSTANCE, 'resource': 'standard', 'disk_gib':16, 'power': 'deallocated', 'operation_terminal': True}
        self.restart()

    def restart(self):
        self.store = Store(self.tmp.name)
        self.meter = MachineBilling(self.store, self.accounts, lambda _: deepcopy(self.proof), clock=lambda: self.now)

    def state(self):
        return self.store.read(USER)['billing']

    def start(self):
        self.assertEqual(self.meter.authorize_start(USER)['action'], 'start')
        self.proof['power'] = 'running'
        self.assertTrue(self.meter.tick(USER)['allow_new_work'])
        return self.now

    def test_no_start_without_confirmed_reservation_and_restart_reuses_unknown_intent(self):
        self.accounts.lose_reserve = True
        self.assertEqual(self.meter.authorize_start(USER), {'action':'wait'})
        pending = self.state()['pending']['id']
        self.restart()
        self.assertEqual(self.meter.authorize_start(USER)['action'], 'start')
        self.assertEqual(self.state()['current']['intent']['id'], pending)
        self.assertEqual(len(self.accounts.rows), 1)
        self.assertEqual(self.store.read(USER)['unrelated'], 'preserved')

    def test_confirmed_refusal_has_no_startup_grace(self):
        self.accounts.deny = True
        self.assertEqual(self.meter.authorize_start(USER), {'action':'denied'})
        self.assertEqual(self.state()['phase'], 'closed')
        self.assertEqual(self.state()['outages'], [])

    def test_cached_hold_requires_current_admission_and_denial_releases_without_charge(self):
        self.assertEqual(self.meter.authorize_start(USER)['action'], 'start')
        self.accounts.admission_denied = True
        self.restart()
        self.assertEqual(self.meter.authorize_start(USER), {'action':'denied'})
        self.assertEqual(self.state()['phase'], 'closed')
        self.assertEqual(len(self.accounts.reserve_calls), 1)
        self.assertEqual(next(iter(self.accounts.rows.values()))['charged_credit_units'], '0')

    def test_admission_outage_keeps_hold_and_retry_cannot_mint_another(self):
        self.accounts.admission_unavailable = True
        self.assertEqual(self.meter.authorize_start(USER), {'action':'wait'})
        reservation = self.state()['current']['intent']['id']
        self.restart()
        self.accounts.admission_unavailable = False
        self.assertEqual(self.meter.authorize_start(USER)['action'], 'start')
        self.assertEqual(self.state()['current']['intent']['id'], reservation)
        self.assertEqual(len(self.accounts.reserve_calls), 1)

    def test_denied_admission_lost_release_is_reconciled_after_restart(self):
        self.accounts.admission_denied = True
        self.accounts.lose_finish = True
        self.assertEqual(self.meter.authorize_start(USER), {'action':'wait'})
        self.restart()
        self.assertEqual(self.meter.authorize_start(USER), {'action':'wait'})
        self.assertEqual(self.meter.tick(USER), {'action':'closed'})
        self.assertEqual(len(self.accounts.rows), 1)
        self.assertEqual(len(self.accounts.finish_calls), 2)

    def test_admission_cannot_substitute_another_scope_or_ambiguous_true(self):
        for change in ({'id':WORKSPACE},{'instance_id':WORKSPACE},{'admitted':1},{'hour_number':False},{'extra':True}):
            self.accounts.admission_mutate = lambda result: result | change
            self.assertEqual(self.meter.authorize_start(USER), {'action':'wait'})
        self.assertEqual(len(self.accounts.rows), 1)

    def test_clock_starts_on_verified_running_and_stops_on_verified_deallocation(self):
        self.meter.authorize_start(USER)
        self.now += 500_000_000
        self.proof['power'] = 'running'
        self.meter.tick(USER)
        self.now += HOUR_US//2
        self.proof.update(power='deallocated', operation_terminal=False)
        self.assertEqual(self.meter.tick(USER)['action'], 'verify')
        self.assertEqual(self.accounts.finish_calls, [])
        self.now += 10_000_000
        self.proof['operation_terminal'] = True
        self.assertEqual(self.meter.tick(USER), {'action':'closed'})
        self.assertEqual(self.accounts.finish_calls[0][2], HOUR_US//2+10_000_000)

    def test_hour_renewal_retains_one_cycle_and_disjoint_hour_numbers(self):
        started = self.start()
        cycle = self.state()['cycle_id']
        self.now = started+HOUR_US
        self.assertTrue(self.meter.tick(USER)['allow_new_work'])
        self.assertEqual([row['hour_number'] for row in self.accounts.reserve_calls], [0,1])
        self.assertEqual({row['cycle_id'] for row in self.accounts.reserve_calls}, {cycle})
        self.assertEqual(self.accounts.finish_calls[0][2], HOUR_US)
        self.assertEqual(self.state()['current']['start'], self.now)

    def test_two_hour_grace_is_anchored_to_last_coverage_not_retries_or_restart(self):
        started = self.start()
        self.now = started+HOUR_US
        self.accounts.unavailable = True
        first = self.meter.tick(USER)
        self.assertTrue(first['allow_new_work'])
        self.assertEqual(first['grace_until_us'], started+HOUR_US+GRACE_US)
        incident = self.state()['outages'][0]['id']
        self.restart()
        self.now += GRACE_US-1
        self.assertTrue(self.meter.tick(USER)['allow_new_work'])
        self.now += 1
        self.assertEqual(self.meter.tick(USER)['action'], 'drain')
        self.assertFalse(self.meter.tick(USER)['allow_new_work'])
        self.assertEqual(self.state()['outages'][0]['id'], incident)

    def test_recovery_only_bills_forward_and_keeps_uncovered_time_operator_funded(self):
        started = self.start()
        self.now += HOUR_US
        self.accounts.unavailable = True
        self.meter.tick(USER)
        self.now += HOUR_US//2
        self.accounts.unavailable = False
        self.restart()
        self.assertTrue(self.meter.tick(USER)['allow_new_work'])
        self.assertEqual(self.state()['operator_microseconds'], HOUR_US//2)
        self.assertEqual(self.state()['current']['start'], self.now)
        self.now += HOUR_US//4
        self.proof['power'] = 'deallocated'
        self.meter.tick(USER)
        settled = [int(row['measured_microseconds']) for row in self.accounts.rows.values() if row['state']=='settled']
        self.assertEqual(settled, [HOUR_US, HOUR_US//4])
        self.assertEqual(self.state()['operator_microseconds'], HOUR_US//2)

    def test_lost_renewal_response_never_creates_a_second_hold_or_retroactive_charge(self):
        self.start()
        self.now += HOUR_US
        self.accounts.lose_reserve = True
        self.meter.tick(USER)
        lost = self.state()['pending']['id']
        self.now += HOUR_US//2
        self.restart()
        self.meter.tick(USER)
        self.assertEqual(self.state()['current']['intent']['id'], lost)
        self.assertEqual(len(self.accounts.rows), 2)
        self.assertEqual(self.state()['operator_microseconds'], HOUR_US//2)

    def test_known_insufficient_balance_drains_immediately_instead_of_grace(self):
        self.start()
        self.now += HOUR_US
        self.accounts.deny = True
        self.assertEqual(self.meter.tick(USER)['action'], 'drain')
        self.accounts.deny = False
        self.now += 60_000_000
        self.restart()
        self.assertEqual(self.meter.tick(USER)['action'], 'drain')
        self.assertEqual(len(self.accounts.rows), 1)

    def test_drain_completion_after_grace_is_operator_funded_without_forced_stop(self):
        started = self.start()
        self.now += HOUR_US
        self.accounts.unavailable = True
        self.meter.tick(USER)
        self.now += GRACE_US+HOUR_US
        self.assertEqual(self.meter.tick(USER)['action'], 'drain')
        self.accounts.unavailable = False
        self.assertEqual(self.meter.tick(USER)['action'], 'drain')
        self.proof['power'] = 'deallocated'
        self.assertEqual(self.meter.tick(USER), {'action':'closed'})
        self.assertEqual(self.state()['operator_microseconds'], GRACE_US+HOUR_US)
        self.assertEqual(self.state()['coverage_end'], started+HOUR_US)
        self.assertEqual(len(self.accounts.rows), 1)

    def test_final_settlement_can_retry_after_stop_without_extending_billed_or_operator_time(self):
        self.start()
        self.now += HOUR_US+90_000_000
        self.proof['power'] = 'deallocated'
        self.accounts.lose_finish = True
        self.assertEqual(self.meter.tick(USER)['action'], 'reconcile')
        self.now += GRACE_US
        self.restart()
        self.assertEqual(self.meter.tick(USER), {'action':'closed'})
        self.assertEqual(self.accounts.finish_calls[0], self.accounts.finish_calls[1])
        self.assertEqual(self.state()['operator_microseconds'], 90_000_000)

    def test_pending_renewal_after_stop_is_resolved_and_released_without_usage(self):
        self.start()
        self.now += HOUR_US
        self.accounts.lose_reserve = True
        self.meter.tick(USER)
        self.now += 60_000_000
        self.proof['power'] = 'deallocated'
        self.restart()
        self.assertEqual(self.meter.tick(USER), {'action':'closed'})
        self.assertEqual([row['state'] for row in self.accounts.rows.values()], ['settled','released'])

    def test_failed_start_requires_terminal_deallocation_and_releases_once(self):
        self.meter.authorize_start(USER)
        self.proof['operation_terminal'] = False
        self.assertEqual(self.meter.tick(USER, failed_start=True)['action'], 'verify')
        self.assertEqual(self.accounts.finish_calls, [])
        self.proof['operation_terminal'] = True
        self.assertEqual(self.meter.tick(USER, failed_start=True), {'action':'closed'})
        self.assertTrue(self.accounts.finish_calls[0][3])
        self.assertEqual(self.accounts.finish_calls[0][2], 0)

    def test_unknown_power_does_not_settle_or_allow_new_work(self):
        self.start()
        self.now += HOUR_US
        self.proof['power'] = 'unknown'
        self.assertEqual(self.meter.tick(USER), {'action':'verify','allow_new_work':False})
        self.assertEqual(self.accounts.finish_calls, [])

    def test_existing_record_cannot_be_rebound_to_a_different_instance_during_a_cycle(self):
        self.start()
        self.proof['instance_id'] = USER
        with self.assertRaises(BillingStateError):
            self.meter.tick(USER)
        self.assertEqual(len(self.accounts.reserve_calls), 1)

    def test_closed_cycle_keeps_audit_and_allows_a_new_instance_without_reusing_its_hold(self):
        self.start()
        self.now += 10_000_000
        self.proof['power'] = 'deallocated'
        self.meter.tick(USER)
        previous = self.state()['cycle_id']
        self.proof.update(instance_id=USER,power='absent')
        self.assertEqual(self.meter.authorize_start(USER), {'action':'wait'})
        record=self.store.read(USER)
        record['billingRegistration']['current'].update(instance_id=USER,expected_revision=1,revision=2)
        self.store.save_billing_fields(record,{'billingRegistration'})
        self.assertEqual(self.meter.authorize_start(USER)['action'], 'start')
        self.assertNotEqual(self.state()['cycle_id'], previous)
        self.assertEqual(self.store.read(USER)['billingHistory'][0]['cycle_id'], previous)
        self.assertEqual(len(self.accounts.rows), 2)

    def test_wrong_target_owner_workspace_or_corrupt_deadline_never_reaches_billing(self):
        for field,value in [('target','production'),('account_id',WORKSPACE),('workspace_id',USER)]:
            original = self.proof[field]
            self.proof[field] = value
            with self.assertRaises(BillingStateError): self.meter.authorize_start(USER)
            self.proof[field] = original
        self.assertEqual(self.accounts.reserve_calls, [])
        self.start()
        self.now += HOUR_US
        self.accounts.unavailable = True
        self.meter.tick(USER)
        record = self.store.read(USER)
        record['billing']['outages'][0]['deadline'] += 1
        self.store.save_billing_fields(record,{'billing','billingHistory'})
        with self.assertRaises(BillingStateError): self.meter.tick(USER)

    def test_clock_reversal_cannot_restart_a_grace_window(self):
        started = self.start()
        self.now += HOUR_US
        self.accounts.unavailable = True
        self.meter.tick(USER)
        self.now = started
        with self.assertRaises(BillingStateError): self.meter.tick(USER)

    def test_settlement_refusal_retains_the_hold_for_reconciliation_instead_of_treating_it_as_no_balance(self):
        self.start()
        self.now += HOUR_US
        original = self.accounts.finish
        def refuse(*args):
            raise BillingDenied()
        self.accounts.finish = refuse
        self.assertTrue(self.meter.tick(USER)['allow_new_work'])
        self.assertEqual(len(self.state()['queue']), 1)
        self.assertFalse(self.state()['drain'])
        self.accounts.finish = original
        self.now += 10_000_000
        self.restart()
        self.assertTrue(self.meter.tick(USER)['allow_new_work'])
        self.assertEqual(self.state()['queue'], [])

    def test_unexpected_running_machine_with_unconfirmed_initial_hold_does_not_get_grace(self):
        self.accounts.unavailable = True
        self.assertEqual(self.meter.authorize_start(USER), {'action':'wait'})
        self.proof['power'] = 'running'
        result = self.meter.tick(USER)
        self.assertFalse(result['allow_new_work'])
        self.assertIsNone(result['grace_until_us'])

    def test_wrong_units_or_response_identity_cannot_authorize_start(self):
        self.accounts.mutate = lambda value: value | {'balance_unit':'tokens'}
        self.assertEqual(self.meter.authorize_start(USER), {'action':'wait'})
        self.assertIsNotNone(self.state()['pending'])
        self.accounts.mutate = lambda value: value | {'account_id':WORKSPACE}
        self.assertEqual(self.meter.authorize_start(USER), {'action':'wait'})

    def test_slow_recovery_crossing_grace_deadline_releases_the_new_hold_and_drains(self):
        self.start()
        self.now += HOUR_US
        self.accounts.unavailable = True
        self.meter.tick(USER)
        self.now += GRACE_US-1
        self.accounts.unavailable = False
        def slow(value):
            if value['state']=='reserved': self.now += 2
            return value
        self.accounts.mutate = slow
        self.assertEqual(self.meter.tick(USER)['action'], 'drain')
        self.assertEqual([row['state'] for row in self.accounts.rows.values()], ['settled','released'])

    def test_crash_after_confirmed_renewal_preserves_grace_deadline_before_coverage_activation(self):
        self.start()
        self.now += HOUR_US
        original_save = self.store.save_billing_fields
        def crash_after_receipt(record, fields):
            original_save(record, fields)
            current = record['billing']['current']
            if current and current['intent']['hour_number']==1 and current['start'] is None:
                raise RuntimeError('synthetic process termination')
        self.store.save_billing_fields = crash_after_receipt
        with self.assertRaisesRegex(RuntimeError, 'synthetic process termination'):
            self.meter.tick(USER)
        deadline = self.state()['coverage_end']+GRACE_US
        self.now = deadline
        self.restart()
        self.assertEqual(self.meter.tick(USER)['action'], 'drain')
        self.assertEqual([row['state'] for row in self.accounts.rows.values()], ['settled','released'])

    def test_crash_after_renewal_receipt_recovers_forward_only_within_grace(self):
        self.start()
        self.now += HOUR_US
        original_save = self.store.save_billing_fields
        def crash_after_receipt(record, fields):
            original_save(record, fields)
            current = record['billing']['current']
            if current and current['intent']['hour_number']==1 and current['start'] is None:
                raise RuntimeError('synthetic process termination')
        self.store.save_billing_fields = crash_after_receipt
        with self.assertRaises(RuntimeError): self.meter.tick(USER)
        self.now += HOUR_US//2
        self.restart()
        self.assertTrue(self.meter.tick(USER)['allow_new_work'])
        self.assertEqual(self.state()['current']['start'], self.now)
        self.assertEqual(self.state()['operator_microseconds'], HOUR_US//2)
        self.restart()
        self.assertTrue(self.meter.tick(USER)['allow_new_work'])


if __name__ == '__main__':
    unittest.main()
