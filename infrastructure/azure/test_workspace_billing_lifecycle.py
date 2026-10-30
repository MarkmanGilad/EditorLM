"""Real durable records, metering and Azure evidence; only providers are synthetic."""
from copy import deepcopy
import base64
import json
import re
import unittest
from unittest.mock import Mock, patch

import test_workspace_billing_observer as observations
from test_workspace_billing import USER, WORKSPACE, INSTANCE, CONTROLLER, HOUR_US, GRACE_US
from test_workspace_billing_identity import configuration
from workspace_billing import BillingStateError
from workspace_billing_lifecycle import BillingLifecycle
from workspace_billing_power import BillingPower
from workspace_control import Fault


class LifecycleTests(unittest.TestCase):
    record_compute = observations.ObservationTests.record_compute
    publish_vm = observations.ObservationTests.publish_vm
    reserve = observations.ObservationTests.reserve

    def setUp(self):
        observations.ObservationTests.setUp(self)
        identity = configuration()
        self.store.configuration.update({key: identity[key] for key in ('accountDeployment', 'publishableKey')})
        self.store.configuration.update(idleEnabled=True,
            billingIdlePolicy={'revision': 1, 'warningMs': 1800000, 'disconnectMs': 2700000})
        self.store.jobs = {}
        self.reserve(); self.publish_vm(); self.meter.tick(USER)
        record = self.store.read(USER)
        record.update(generation=1, lifecycle='active', bootstrapped=True, status='ready', computeReserved=True,
                      billingActivation={'cycleId': record['billing']['cycle_id'], 'evidence': {'bootId': USER}},
                      billingAdmission={'synthetic': True}, requestedAt=self.now / 1000000)
        record.update(diskId=self.disk_id,diskUniqueId=self.disk['properties']['uniqueId'],filesystemUuid=INSTANCE)
        self.store._write_record(record)
        self.power = BillingPower(self.store, self.accounts, clock=lambda: self.now)
        from workspace_billing_idle_policy import IdlePolicies
        IdlePolicies(self.store,self.accounts).read(USER,require_fresh=True)
        self.commands = []; self.posts = []; self.frozen = True; self.committed = True
        self.probe_state = 'idle'; self.after_probe = lambda: None; self.lose_post = False
        self.lose_launch = False; self.post_status = 202
        self.history_unavailable=False;self.after_history=lambda:None;self.history_change={}
        read = self.store.azure.call
        def transport(method, path, body=None):
            if method == 'GET': return read(method, path)
            self.assertEqual(method, 'POST')
            self.assertEqual(path, self.vm_id + '/deallocate?api-version=2024-03-01')
            self.assertIsNone(body)
            self.assertEqual(self.store.read(USER)['operation']['phase'], 'submitted')
            self.assertIn('billingTrialHistoryStop',self.store.read(USER))
            self.posts.append(path)
            if self.lose_post: raise TimeoutError('synthetic lost deallocate reply')
            return self.post_status, {}, {}
        def command(name, script):
            self.assertEqual(name, self.store.read(USER)['vmName']); self.commands.append(script)
            if ' credit-probe ' in script:
                self.after_probe()
                return json.dumps({'schemaVersion': 1, 'state': self.probe_state,
                    'blocker':{'idle':'none','busy':'editor','unknown':'unknown'}[self.probe_state]})
            if script.startswith('/usr/bin/python3 /opt/editorlm/provision/idle_guard.py status '):
                return json.dumps({'schemaVersion': 1, 'committed': self.committed, 'frozen': self.frozen})
            if "<<'EDITORLM_HISTORY_STOP'" in script:
                from workspace_trial_history import start,advance,receipt
                if self.history_unavailable:raise TimeoutError('synthetic lost history response')
                payload=json.loads(base64.b64decode(re.findall(r"base64.b64decode\('([^']+)'\)",script)[0]))
                stop=payload['stop']
                state=start(None,stop['diskBinding'],stop['binding']['bootId'],INSTANCE,17,origin=stop['diskBinding'])
                value=receipt(advance(state,action='seal',seal=stop['ticket']))|self.history_change
                self.after_history()
                return 'EDITORLM_TRIAL_HISTORY='+json.dumps(value)
            self.assertIn('systemd-run', script)
            installed = [base64.b64decode(value).decode() for value in re.findall(r"printf '%s' '([A-Za-z0-9+/=]+)'", script)]
            self.assertTrue(any("CALLBACK = 'https://test-cloud.editorlm.com/" in value for value in installed))
            if self.lose_launch: raise TimeoutError('synthetic lost guard launch reply')
            return 'EDITORLM_IDLE_GUARD_STARTED\n'
        self.store.azure.call = transport; self.store.azure.command = Mock(side_effect=command)
        self.restart()

    def restart(self):
        self.lifecycle = BillingLifecycle(self.store, Fault, self.power)
        self.addCleanup(self.lifecycle.executor.shutdown, wait=True)
        # Drive submitted worker jobs deterministically; no real daemon/thread.
        self.lifecycle._submit = Mock(return_value=True)

    def hold(self):
        self.ticket = 'x' * 43
        with patch('workspace_billing_lifecycle.secrets.token_urlsafe', return_value=self.ticket):
            self.assertEqual(self.lifecycle.probe(USER), {'action': 'holding'})
        return self.store.read(USER)['operation']

    def commit(self):
        self.hold()
        self.assertEqual(self.lifecycle.confirm(self.ticket, 'held'), {'decision': 'commit'})

    def deallocate(self):
        self.vm['properties']['instanceView']['statuses'] = [{'code': 'PowerState/deallocated'}]

    def test_history_is_durable_before_power_off_and_only_completed_stop_supplies_continuity(self):
        from workspace_trial_history_control import continuity
        self.commit();self.lifecycle.stop(USER)
        pending=self.store.read(USER)
        self.assertTrue(pending['billingTrialHistoryStop']['receipt']['completeHistory'])
        self.assertIsNone(continuity(pending))
        self.deallocate();self.lifecycle.stop(USER)
        current=self.store.read(USER)
        self.assertEqual(continuity(current),pending['billingTrialHistoryStop']['receipt'])
        self.assertEqual(len(self.posts),1)

    def test_unavailable_history_does_not_keep_charging_a_frozen_customer(self):
        from workspace_trial_history_control import continuity
        self.commit();self.history_unavailable=True;self.lifecycle.stop(USER)
        self.assertEqual(len(self.posts),1)
        self.assertIsNone(self.store.read(USER)['billingTrialHistoryStop']['receipt'])
        self.deallocate();self.lifecycle.stop(USER)
        self.assertIsNone(continuity(self.store.read(USER)))

    def test_foreign_history_is_unknown_and_cannot_supply_a_complete_stop(self):
        self.commit();self.history_change={'bootId':INSTANCE};self.lifecycle.stop(USER)
        self.assertEqual(len(self.posts),1)
        self.assertIsNone(self.store.read(USER)['billingTrialHistoryStop']['receipt'])

    def test_history_save_failure_prevents_dispatch_and_lost_save_reply_recovers(self):
        self.commit();saved=self.store.save_billing_trial_history_stop
        def lost(record,value):
            saved(record,value);raise OSError('synthetic lost durable stop receipt')
        self.store.save_billing_trial_history_stop=lost
        with self.assertRaises(OSError):self.lifecycle.stop(USER)
        first=self.store.read(USER)['billingTrialHistoryStop'];self.assertEqual(self.posts,[])
        self.store.save_billing_trial_history_stop=saved;self.restart();self.lifecycle.stop(USER)
        self.assertEqual(self.store.read(USER)['billingTrialHistoryStop'],first)
        self.assertEqual(len(self.posts),1)

    def test_stale_ordinary_writer_and_cancelled_stop_cannot_supply_history_continuity(self):
        from workspace_trial_history_control import continuity
        stale=self.store.read(USER);self.commit();self.lifecycle.stop(USER)
        value=self.store.read(USER)['billingTrialHistoryStop']
        self.store.save(stale);self.assertEqual(self.store.read(USER)['billingTrialHistoryStop'],value)
        with self.assertRaises(Fault):self.store.save_billing_trial_history_stop(stale,value)
        self.deallocate();self.lifecycle.stop(USER);record=self.store.read(USER)
        record['billingIdleLast']['outcome']='cancelled'
        self.assertIsNone(continuity(record))

    def uncertain_activation(self):
        from workspace_billing_funding import activation_denial
        self.meter.block_new_work(USER)
        record=self.store.read(USER); billing=record['billing']
        binding={'userId':record['userId'],'workspaceId':record['workspaceId'],
                 'instanceId':record['billingCompute']['instanceId'],'generation':record['generation']}
        operation={'kind':'billing-activation','id':CONTROLLER,'binding':binding,'cycleId':billing['cycle_id'],
            'funding':{'sequence':1,'deploymentId':self.lifecycle.credit['deploymentId'],
                'observedAtUs':self.now,'coveredUntilUs':billing['coverage_end'],
                'graceUntilUs':billing['coverage_end']+GRACE_US},
            'trust':{},'releaseId':'synthetic','nonce':'a'*64,'expiresAt':self.now/1000000+90}
        request={'activation':{key:operation[key] for key in ('binding','cycleId','funding')} | {'activationId':CONTROLLER},
            'revocation':{'sequence':2,'observedAtUs':self.now,'reason':'funding_denied'}}
        record.update(bootstrapped=False,lifecycle='restoring',operation=operation,billingSoftware={'binding':binding},
            billingFundingRevoke={'request':request,'delivered':True},
            billingFunding={'grant':activation_denial(request,USER),'delivered':True})
        record.pop('billingActivation',None);record.pop('billingAdmission',None)
        self.store._write_record(record)
        return deepcopy(operation)

    def recovery_hold(self):
        self.ticket='x'*43
        with patch('workspace_billing_lifecycle.secrets.token_urlsafe',return_value=self.ticket):
            self.assertEqual(self.lifecycle.probe(USER,activation_recovery=True),{'action':'holding'})
        return self.store.read(USER)['operation']

    def test_uncertain_activation_stops_only_after_safe_commit_and_physical_proof_without_becoming_ready(self):
        original=self.uncertain_activation(); held=self.recovery_hold()
        self.assertEqual(held['activation'],original)
        current=self.store.read(USER)
        self.assertFalse(current['bootstrapped']);self.assertNotIn('billingActivation',current)
        self.assertEqual(self.lifecycle.confirm(self.ticket,'held'),{'decision':'commit'})
        self.frozen=False
        self.assertEqual(self.lifecycle.stop(USER),{'action':'reconcile'});self.assertEqual(self.posts,[])
        self.frozen=True;self.now+=HOUR_US//4
        self.lifecycle.stop(USER)
        self.assertEqual(len(self.posts),1);self.assertEqual(self.accounts.finish_calls,[])
        self.restart();self.deallocate()
        self.assertEqual(self.lifecycle.stop(USER),{'action':'closed'})
        current=self.store.read(USER)
        self.assertFalse(current['bootstrapped']);self.assertNotIn('billingActivation',current)
        self.assertEqual(current['lifecycle'],'sleeping');self.assertIsNone(current['operation'])
        self.assertEqual(current['billingIdleLast']['operation']['activation'],original)
        self.assertEqual(self.accounts.finish_calls[-1][2:],(HOUR_US//4,False))

    def test_cancelled_activation_drain_restores_exact_pending_intent_and_can_retry_after_restart(self):
        original=self.uncertain_activation()
        self.probe_state='busy'
        self.assertEqual(self.lifecycle.probe(USER,activation_recovery=True),{'action':'wait'})
        self.assertEqual(self.store.read(USER)['operation'],original)
        self.probe_state='idle';self.recovery_hold()
        self.assertEqual(self.lifecycle.confirm(self.ticket,'busy'),{'decision':'cancel'})
        current=self.store.read(USER)
        self.assertEqual(current['operation'],original);self.assertEqual(current['lifecycle'],'restoring')
        self.assertFalse(current['bootstrapped']);self.assertNotIn('billingActivation',current)
        self.restart();self.recovery_hold()
        self.assertEqual(self.store.read(USER)['operation']['activation'],original)

    def test_activation_drain_rejects_missing_or_changed_revocation_and_cannot_drop_recovery_binding(self):
        self.uncertain_activation(); saved=self.store.read(USER)
        for field in ('billingFunding','billingFundingRevoke'):
            changed=deepcopy(saved);changed[field]['delivered']=False;self.store._write_record(changed)
            with self.assertRaises(BillingStateError): self.lifecycle.probe(USER,activation_recovery=True)
        changed=deepcopy(saved)
        changed['billingFunding']['grant']['sequence']+=1
        self.store._write_record(changed)
        with self.assertRaises(BillingStateError): self.lifecycle.probe(USER,activation_recovery=True)
        self.store._write_record(saved);held=self.recovery_hold()
        changed=self.store.read(USER);changed['operation']=dict(held,phase='committed')
        del changed['operation']['activation'];del changed['operation']['activationLifecycle']
        with self.assertRaises(Fault): self.store.save_billing_idle(changed,held)
        self.assertEqual(self.store.read(USER)['operation'],held)

    def test_commit_submits_only_frozen_guest_and_settles_after_verified_deallocation(self):
        self.commit()
        self.assertNotIn('billingAdmission', self.store.read(USER))
        self.now += HOUR_US // 4
        self.assertEqual(self.lifecycle.stop(USER), {'action': 'reconcile'})
        self.assertEqual(len(self.posts), 1); self.assertEqual(self.accounts.finish_calls, [])
        self.assertEqual(self.store.read(USER)['operation']['responseCode'], 202)
        self.deallocate()
        self.assertEqual(self.lifecycle.stop(USER), {'action': 'closed'})
        current = self.store.read(USER)
        self.assertEqual(current['lifecycle'], 'sleeping'); self.assertFalse(current['bootstrapped'])
        self.assertFalse(current['computeReserved']); self.assertIsNone(current['operation'])
        self.assertEqual(self.accounts.finish_calls[-1][2:], (HOUR_US // 4, False))
        self.assertEqual(current['billingIdleLast']['observedAtUs'], self.now)

    def test_funding_delivery_is_scheduled_even_when_optional_idle_stopping_is_disabled(self):
        self.lifecycle.enabled=False
        self.lifecycle.tick()
        self.assertEqual(self.lifecycle._submit.call_args.args,(USER,self.lifecycle.maintain))
        self.lifecycle.funding.sync=Mock(return_value={'action':'delivered','state':'funded'})
        self.lifecycle.storage.sync=Mock(return_value={'action':'delivered'})
        self.lifecycle.probe=Mock()
        self.assertEqual(self.lifecycle.maintain(USER),{'action':'funding-refreshed'})
        self.lifecycle.funding.sync.assert_called_once_with(USER);self.lifecycle.probe.assert_not_called()
        self.lifecycle.storage.sync.assert_called_once_with(USER)
        self.lifecycle.enabled=True
        self.lifecycle.funding.sync.side_effect=TimeoutError('unknown root delivery')
        with self.assertRaises(TimeoutError):self.lifecycle.maintain(USER)
        self.lifecycle.probe.assert_not_called()

    def test_pending_cleanup_uses_existing_lifecycle_worker_without_opening_editor(self):
        record=self.store.read(USER)
        record.update(operation={'kind':'billing-software-cleanup'},bootstrapped=False,status='pending')
        record.pop('billingAdmission',None);self.store._write_record(record)
        self.store.billing_cleanup=Mock()
        self.lifecycle._submit=Mock(return_value=True)
        self.lifecycle.tick()
        self.lifecycle._submit.assert_called_once_with(USER,self.store.billing_cleanup.resume)
        self.assertFalse(self.store.read(USER)['bootstrapped'])

    def test_software_observation_runs_after_idle_probe_and_cannot_fail_idle_result(self):
        calls=[]
        self.lifecycle.funding.sync=Mock(return_value={'action':'current'})
        self.lifecycle.storage.sync=Mock(return_value={'action':'current'})
        self.lifecycle.probe=Mock(side_effect=lambda user:calls.append('idle') or {'action':'holding'})
        self.store.billing_retention=Mock()
        def observe(user):
            calls.append('observation')
            raise TimeoutError('synthetic observation failure')
        self.store.billing_retention.observe.side_effect=observe
        self.assertEqual(self.lifecycle.maintain(USER),{'action':'holding'})
        self.assertEqual(calls,['idle','observation'])

    def test_usage_policy_is_only_in_probe_and_failure_does_not_block_idle_handoff(self):
        with patch('workspace_billing_warning_policy.read', return_value=dict(revision=9, intervalMs=420000)) as read:
            self.assertEqual(self.lifecycle.probe(USER), {'action': 'holding'})
            read.assert_called_once_with(self.store, self.power.client, USER)
        decoded = [base64.b64decode(v).decode() for v in re.findall(r"printf '%s' '([A-Za-z0-9+/=]+)'", self.commands[0])]
        requests = [json.loads(v) for v in decoded if v.startswith('{')]
        self.assertEqual(requests[-1]['usagePolicy'], dict(revision=9, intervalMs=420000))
        self.assertNotIn('usagePolicy', self.store.read(USER)['operation'])
        # New owner operation cannot inherit a notification threshold in its stop ticket.
        decoded = [base64.b64decode(v).decode() for v in re.findall(r"printf '%s' '([A-Za-z0-9+/=]+)'", self.commands[1])]
        requests = [json.loads(v) for v in decoded if v.startswith('{')]
        self.assertNotIn('usagePolicy', requests[-1]['credit'])

    def test_usage_policy_outage_preserves_independent_stop_probe(self):
        with patch('workspace_billing_warning_policy.read', side_effect=TimeoutError('policy unavailable')):
            self.assertEqual(self.lifecycle.probe(USER), {'action': 'holding'})

    def test_funding_drain_probes_safe_stop_even_when_idle_stopping_is_disabled(self):
        self.lifecycle.enabled=False
        self.lifecycle.funding.sync=Mock(return_value={'action':'current','state':'draining'})
        self.lifecycle.storage.sync=Mock(side_effect=TimeoutError('synthetic storage policy unavailable'))
        self.lifecycle.probe=Mock(return_value={'action':'holding'})
        self.assertEqual(self.lifecycle.maintain(USER),{'action':'holding'})
        self.lifecycle.probe.assert_called_once_with(USER)

    def test_denied_uncertain_activation_is_revoked_without_waiting_for_ready_or_owner_poll(self):
        self.meter.block_new_work(USER)
        record=self.store.read(USER)
        record.update(bootstrapped=False,operation={'kind':'billing-activation'})
        self.store._write_record(record)
        self.lifecycle.tick()
        self.assertEqual(self.lifecycle._submit.call_args.args,(USER,self.lifecycle.recover_activation))

    def test_authenticated_entry_handoff_survives_idle_probe_and_restart_then_expires(self):
        record = self.store.read(USER); record['billingEntry'] = True
        self.store._write_record(record)
        self.assertEqual(self.lifecycle.probe(USER), {'action': 'wait'})
        self.assertEqual(self.commands, [])
        self.now += 119000000; self.restart()
        self.assertEqual(self.lifecycle.probe(USER), {'action': 'wait'})
        self.now += 1000000
        self.assertEqual(self.lifecycle.probe(USER), {'action': 'holding'})
        self.assertEqual(self.posts, [])

    def activate_after_slow_entry(self):
        self.now += 300000000
        record = self.store.read(USER)
        binding = dict(userId=USER, workspaceId=record['workspaceId'],
                       instanceId=record['billingCompute']['instanceId'], generation=record['generation'])
        record['billingEntry'] = True
        record['billingActivation'].update(binding=binding, verifiedAtUs=self.now)
        record['billingSoftware'] = {'binding': deepcopy(binding)}
        self.store._write_record(record)

    def test_slow_activation_starts_its_own_bounded_entry_handoff(self):
        self.activate_after_slow_entry()
        self.assertEqual(self.lifecycle.probe(USER), {'action': 'wait'})
        self.assertEqual(self.commands, [])
        self.now += 119000000; self.restart()
        self.assertEqual(self.lifecycle.probe(USER), {'action': 'wait'})
        self.now += 1000000
        self.assertEqual(self.lifecycle.probe(USER), {'action': 'holding'})
        self.assertEqual(self.posts, [])

    def test_recent_activation_does_not_delay_funding_drain(self):
        self.activate_after_slow_entry(); self.meter.block_new_work(USER)
        self.assertEqual(self.lifecycle.probe(USER), {'action': 'holding'})

    def test_stale_or_unbound_activation_does_not_extend_entry(self):
        self.activate_after_slow_entry(); original = deepcopy(self.store.read(USER))
        self.probe_state = 'busy'
        for change in ('cycle', 'generation', 'instance', 'software', 'future', 'boolean'):
            with self.subTest(change=change):
                record = deepcopy(original)
                receipt = record['billingActivation']
                if change == 'cycle': receipt['cycleId'] = WORKSPACE
                elif change == 'generation': receipt['binding']['generation'] += 1
                elif change == 'instance': receipt['binding']['instanceId'] = WORKSPACE
                elif change == 'software': record['billingSoftware'] = {}
                elif change == 'future': receipt['verifiedAtUs'] = self.now + 1
                else: receipt['verifiedAtUs'] = True
                self.store._write_record(record)
                before = len(self.commands)
                self.assertEqual(self.lifecycle.probe(USER), {'action': 'wait'})
                self.assertEqual(len(self.commands), before + 1, 'Must check actual work rather than extend entry')
                self.assertEqual(self.posts, [])

    def test_entry_handoff_never_blocks_funding_drain(self):
        record = self.store.read(USER); record['billingEntry'] = True
        self.store._write_record(record)
        self.meter.block_new_work(USER)
        self.assertEqual(self.lifecycle.probe(USER), {'action': 'holding'})

    def test_new_entry_poll_renews_only_the_bounded_handoff(self):
        record = self.store.read(USER); record['billingEntry'] = True
        self.store._write_record(record)
        self.now += 119000000
        record = self.store.read(USER); record['requestedAt'] = self.now / 1000000
        self.store._write_record(record)
        self.now += 119000000
        self.assertEqual(self.lifecycle.probe(USER), {'action': 'wait'})
        self.now += 1000000
        self.assertEqual(self.lifecycle.probe(USER), {'action': 'holding'})

    def test_busy_unknown_and_activity_racing_probe_never_start_guard(self):
        for state in ('busy', 'unknown'):
            self.probe_state = state
            self.assertEqual(self.lifecycle.probe(USER), {'action': 'wait'})
        self.probe_state = 'idle'
        def wake():
            record = self.store.read(USER); record['requestedAt'] += 1; self.store.save(record)
        self.after_probe = wake
        self.assertEqual(self.lifecycle.probe(USER), {'action': 'wait'})
        self.assertIsNone(self.store.read(USER).get('operation'))
        self.assertEqual(self.posts, [])

    def test_wake_cancels_holding_but_never_undoes_committed_stop(self):
        self.hold()
        record = self.store.read(USER); record.update(idleTicketCancelled=True, requestedAt=5)
        self.store.save(record)
        self.assertEqual(self.lifecycle.confirm(self.ticket, 'held'), {'decision': 'cancel'})
        self.assertEqual(self.store.read(USER)['lifecycle'], 'active')
        self.commit()
        record = self.store.read(USER); record.update(wakeRequested=True, idleTicketCancelled=True, requestedAt=6)
        self.store.save(record)
        self.assertEqual(self.lifecycle.confirm(self.ticket, 'unknown'), {'decision': 'commit'})
        self.assertEqual(self.store.read(USER)['operation']['phase'], 'committed')

    def test_lost_guard_launch_expires_without_deallocation(self):
        self.lose_launch = True
        with self.assertRaises(TimeoutError): self.lifecycle.probe(USER)
        self.now += 301000000; self.restart(); self.lifecycle.tick()
        self.assertIsNone(self.store.read(USER)['operation'])
        self.assertEqual(self.posts, [])

    def test_committed_ticket_survives_crash_before_record_commit(self):
        self.hold(); save = self.store.save_billing_idle
        self.store.save_billing_idle = Mock(side_effect=RuntimeError('synthetic crash'))
        with self.assertRaises(RuntimeError): self.lifecycle.confirm(self.ticket, 'held')
        self.store.save_billing_idle = save
        self.now += 301000000; self.restart(); self.lifecycle.tick()
        self.assertEqual(self.store.read(USER)['operation']['phase'], 'committed')
        self.assertEqual(self.lifecycle.confirm(self.ticket, 'unknown'), {'decision': 'commit'})

    def test_cancelled_ticket_survives_crash_before_record_cancel(self):
        self.hold(); save = self.store.save_billing_idle
        self.store.save_billing_idle = Mock(side_effect=RuntimeError('synthetic crash'))
        with self.assertRaises(RuntimeError): self.lifecycle.confirm(self.ticket, 'busy')
        self.store.save_billing_idle = save
        self.restart(); self.lifecycle.tick()
        self.assertIsNone(self.store.read(USER)['operation'])
        self.assertEqual(self.posts, [])

    def test_lost_deallocate_reply_retries_only_same_frozen_instance_after_interval(self):
        self.commit(); self.lose_post = True
        self.lifecycle.stop(USER); self.restart(); self.lifecycle.stop(USER)
        self.assertEqual(len(self.posts), 1)
        self.now += 30000000; self.frozen = False
        self.lifecycle.stop(USER); self.assertEqual(len(self.posts), 1)
        self.frozen = True; self.lifecycle.stop(USER)
        self.assertEqual(len(self.posts), 2)
        self.vm['properties']['vmId'] = WORKSPACE
        self.now += 30000000
        with self.assertRaises(BillingStateError): self.lifecycle.stop(USER)
        self.assertEqual(len(self.posts), 2)

    def test_unverified_stopped_power_and_unfinished_infrastructure_do_not_settle(self):
        self.commit()
        self.vm['properties']['instanceView']['statuses'] = [{'code': 'PowerState/stopped'}]
        self.assertEqual(self.lifecycle.stop(USER), {'action': 'reconcile'})
        self.deallocate(); self.workspace['latest_build']['job']['status'] = 'running'
        self.assertEqual(self.lifecycle.stop(USER), {'action': 'reconcile'})
        self.assertEqual(self.accounts.finish_calls, [])
        self.assertEqual(self.posts, [])

    def test_stop_time_survives_crash_before_settlement_and_account_outage(self):
        self.commit(); self.now += HOUR_US // 4; self.deallocate()
        stopped = self.now
        with patch.object(self.power, 'tick', side_effect=RuntimeError('synthetic crash')):
            with self.assertRaises(RuntimeError): self.lifecycle.stop(USER)
        self.assertIsNone(self.store.read(USER)['operation'])
        self.now += HOUR_US; self.accounts.unavailable = True
        self.restart(); self.lifecycle.stop(USER)
        self.assertEqual(self.store.read(USER)['billing']['stopped_at'], stopped)
        self.accounts.unavailable = False; self.now += HOUR_US
        self.assertEqual(self.lifecycle.stop(USER), {'action': 'closed'})
        self.assertEqual(self.accounts.finish_calls[-1][2:], (HOUR_US // 4, False))

    def test_stale_writes_and_invalid_transitions_cannot_clear_intent_or_forge_stop(self):
        stale = self.store.read(USER); operation = self.hold()
        stale.update(operation=None, computeReserved=False)
        self.store.save(stale)
        self.assertEqual(self.store.read(USER)['operation'], operation)
        self.assertTrue(self.store.read(USER)['computeReserved'])
        record = self.store.read(USER); record['operation'] = None
        with self.assertRaises(Fault): self.store.save_billing_idle(record, None, outcome='cancelled')
        with self.assertRaises(Fault):
            self.store.save_billing_idle(record, operation, outcome='deallocated', proof=self.observer(record), observed_at_us=self.now)
        record['operation'] = dict(operation, phase='submitted', attempt=1, submittedAtUs=self.now)
        with self.assertRaises(Fault): self.store.save_billing_idle(record, operation)
        self.assertEqual(self.posts, [])

    def test_renewal_continues_while_committed_stop_is_pending(self):
        self.commit(); self.now += HOUR_US
        self.lifecycle.tick()
        self.assertEqual(len(self.accounts.reserve_calls), 2)
        self.assertEqual(self.store.read(USER)['operation']['phase'], 'committed')
        self.assertEqual(self.lifecycle._submit.call_args.args, (USER, self.lifecycle.stop))

    def test_cancelled_receipt_cannot_supply_stop_time_for_later_cycle(self):
        self.hold(); self.lifecycle.confirm(self.ticket, 'busy')
        self.now += HOUR_US // 4; self.deallocate()
        self.assertEqual(self.power.tick(USER), {'action': 'closed'})
        self.assertEqual(self.accounts.finish_calls[-1][2:], (HOUR_US // 4, False))

    def test_verified_external_deallocation_during_hold_releases_capacity_and_settles(self):
        self.hold(); self.now += HOUR_US // 4; self.deallocate()
        self.lifecycle.tick()
        self.assertEqual(self.lifecycle._submit.call_args.args, (USER, self.lifecycle.stop))
        self.assertEqual(self.lifecycle.stop(USER), {'action': 'closed'})
        self.assertFalse(self.store.read(USER)['computeReserved'])
        self.assertEqual(self.lifecycle.confirm(self.ticket, 'held'), {'decision': 'cancel'})
        self.assertEqual(self.posts, [])

    def test_fsync_failure_cannot_publish_commit_or_dispatch_deallocation(self):
        self.hold()
        with patch('workspace_lifecycle.os.fsync', side_effect=OSError('synthetic failed sync')):
            with self.assertRaises(OSError): self.lifecycle.confirm(self.ticket, 'held')
        operation = self.store.read(USER)['operation']
        self.assertEqual(self.lifecycle._ticket(operation['ticket'])['state'], 'holding')
        self.assertEqual(self.lifecycle.stop(USER), {'action': 'wait'})
        self.assertEqual(self.posts, [])

    def test_late_ordinary_snapshot_cannot_erase_confirmed_stop_receipt(self):
        self.commit(); stale = self.store.read(USER)
        self.now += HOUR_US // 4; self.deallocate(); self.lifecycle.stop(USER)
        receipt = self.store.read(USER)['billingIdleLast']
        self.store.save(stale)
        saved = self.store.read(USER)
        self.assertEqual(saved['billingIdleLast'], receipt)
        self.assertIsNone(saved['operation']); self.assertFalse(saved['computeReserved'])
        self.assertEqual(saved['billing']['phase'], 'closed')


class LifecycleCadenceTests(unittest.TestCase):
    def test_remote_check_time_does_not_add_another_full_refresh_interval(self):
        for duration, delay, fails in ((0, 30, False), (20, 10, False), (45, 1, False), (20, 10, True)):
            with self.subTest(duration=duration, fails=fails):
                manager = BillingLifecycle.__new__(BillingLifecycle)
                manager.thread = None
                manager.shutdown = Mock()
                manager.shutdown.is_set.return_value = False
                manager.shutdown.wait.return_value = True
                manager.tick = Mock(side_effect=RuntimeError('provider unavailable') if fails else None)
                manager.report_health = Mock()
                with patch('time.monotonic', side_effect=[100, 100 + duration]), \
                        patch('workspace_billing_lifecycle.threading.Thread') as thread:
                    manager.start()
                    thread.call_args.kwargs['target']()
                manager.tick.assert_called_once_with()
                manager.shutdown.wait.assert_called_once_with(delay)
                if fails: manager.report_health.assert_called_once_with(1)


if __name__ == '__main__': unittest.main()
