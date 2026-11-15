"""Activation drives the real signed fixture and durable journals; providers are synthetic."""
import base64
from copy import deepcopy
import json
import os
from pathlib import Path
import re
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from urllib.parse import urlsplit
from uuid import uuid4
import requests

import test_workspace_billing_software as software
from test_workspace_billing_bootstrap import USER, EMAIL, AGENT, CONTROLLER
from test_workspace_billing import WORKSPACE, INSTANCE, HOUR_US, GRACE_US
from cloud_release_contract import ReleaseError
from cloud_release_inspection import inspect_installation, inventory_fingerprint
from cloud_release_installer import directory
from cloud_release_installer import save_json
from workspace_billing_funding import publish, decision, activation_funding, activation_denial, deny_activation, digest as funding_digest
from workspace_billing import BillingStateError
from workspace_billing_activation_guest import activate
from workspace_billing_activation import coder_ready
import workspace_billing_activation_guest as guest
from workspace_software_readahead import UNIT, prepare_next_boot, unit_body
from workspace_billing_guest import service_manifest
from workspace_trial_history import start as history_start, receipt as history_receipt
from workspace_control import Control, Server


class ActivationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls): software.SoftwareTests.setUpClass()

    def setUp(self):
        self.s = software.SoftwareTests(); self.addCleanup(self.s.doCleanups); self.s.setUp()
        self.assertEqual(self.s.verify(), {'action': 'activate'})
        s = self.s; f = s.f
        self.services = {'editorlm-editor': False, 'editorlm-agent': False}
        self.transitions = []; self.starts = []; self.requests = []; self.boot = USER
        self.healthy = True; self.coder_healthy = True; self.lost = False; self.bad_receipt = False
        self.before_guest = lambda: None; self.after_guest = lambda: None
        self.permit = f.base / 'run/admission/permit'; self.runtime = f.base / 'activation-journal'
        self.funding_path=f.base/'funding.json'; self.funding_calls=[]; self.funding_failure=False; self.funding_lost=False
        original_coder = s.store.coder.call.side_effect
        def coder(method, path, body=None):
            if path == '/workspacebuilds/' + INSTANCE + '/resources':
                return [{'agents': [{'id': USER, 'name': 'main', 'status': 'connected' if self.services['editorlm-agent'] else 'disconnected',
                    'apps': [{'slug': 'editorlm', 'url': 'http://127.0.0.1:8080/',
                              'health': 'healthy' if self.coder_healthy else 'unhealthy'}]}]}]
            return original_coder(method, path, body)
        s.store.coder.call.side_effect = coder
        self.closed = Mock(side_effect=self.check_closed)
        self.configuration = Mock()
        self.identity = Mock()
        self.history=Mock(side_effect=lambda binding,boot:history_receipt(
            history_start(None,binding,boot,INSTANCE,17,origin=binding)))
        def command(name, script):
            self.assertIn('/usr/bin/python3 -I -B', script)
            if "<<'EDITORLM_FUNDING'" in script:
                source=script.split("<<'EDITORLM_FUNDING'\n",1)[1].rsplit('\nEDITORLM_FUNDING',1)[0]
                compile(source,'<funding-revocation>','exec')
                payload=json.loads(base64.b64decode(re.findall(r"base64.b64decode\('([^']+)'\)",script)[0]))
                return 'EDITORLM_FUNDING='+json.dumps(deny_activation(payload,runtime=self.runtime,
                    boot=lambda:self.boot,publish=self.publish_funding))
            source = script.split("<<'EDITORLM_ACTIVATION'\n", 1)[1].rsplit('\nEDITORLM_ACTIVATION', 1)[0]
            compile(source, '<guest-activation>', 'exec')
            payload = json.loads(base64.b64decode(re.findall(r"base64.b64decode\('([^']+)'\)", script)[0]))
            self.requests.append(deepcopy(payload)); self.before_guest()
            expected = deepcopy(payload['expected'])
            if os.name == 'nt':
                for item, signed in zip(expected['components'], f.manifest['components']):
                    item['inventory'] = inventory_fingerprint(signed['files'], posix=False)
            result = activate(expected, payload['grant'], runtime=self.runtime, permit=self.permit,
                root=f.root, home=f.home, state=f.state, configuration=self.configuration, identity=self.identity,
                closed=self.closed, inspect=self.inspect, start=self.start, health=self.health,
                running=lambda: all(self.services.values()),
                boot=lambda: self.boot, funding=self.publish_funding, history=self.history,
                clock=lambda: s.now / 1000000, sleep=lambda _: None)
            self.after_guest()
            if self.lost:
                self.lost = False; raise TimeoutError('synthetic lost activation reply')
            if self.bad_receipt: result['nonce'] = 'old-challenge'
            return 'EDITORLM_WORKSPACE_ACTIVATED=' + json.dumps(result)
        s.store.azure.command = Mock(side_effect=command)
        s.store.billing_provisioner = s.provisioner

    def check_closed(self):
        self.assertFalse(self.permit.exists()); self.assertFalse(any(self.services.values()))
        return False

    def publish_funding(self,value):
        self.funding_calls.append(deepcopy(value))
        if self.funding_failure: raise TimeoutError('synthetic funding publication failure')
        claim=json.loads((self.runtime/'state.json').read_bytes())['claim']
        previous=json.loads(self.funding_path.read_bytes()) if self.funding_path.exists() else None
        result=publish(value,permit=claim,deployment_id='credits-new-azure:'+'a'*20+':https://test-account.editorlm.com',
            boot_id=self.boot,previous=previous,now_us=self.s.now,save=lambda value:save_json(self.funding_path,value))
        if self.funding_lost:
            self.funding_lost=False; raise TimeoutError('synthetic lost funding publication receipt')
        return result

    def start(self, name):
        self.assertTrue(self.permit.exists())
        self.assertTrue(self.history.called,'History must be attached before user services start')
        funding=json.loads(self.funding_path.read_bytes())
        self.assertEqual(decision(funding,self.s.now),'funded','Both services require published funding before a start')
        self.assertEqual(funding['binding']['bootId'],self.boot)
        claim = json.loads(self.permit.read_bytes())
        self.assertEqual(claim['cycleId'], self.s.store.read(USER)['billing']['cycle_id'])
        self.assertEqual(claim['bootId'], self.boot)
        self.starts.append(name)
        if not self.services[name]: self.transitions.append(name)
        self.services[name] = True

    def health(self):
        if not self.healthy: self.s.now += 5_000_000
        return self.services['editorlm-editor'] and self.healthy

    def inspect(self, expected, *, require_running):
        self.assertTrue(require_running); self.assertTrue(all(self.services.values())); self.assertTrue(self.healthy)
        f = self.s.f
        value = inspect_installation(expected, root=f.root, home=f.home, state=f.state, recovery=expected.get('recovery'))
        value.update({key: expected[key] for key in ('nonce', 'generation', 'vmId', 'releaseId')})
        value['manifestSha256'] = expected['trust']['manifestSha256']
        return value

    def advance(self):
        s = self.s
        return s.provisioner.activate(USER, EMAIL, AGENT, s.release_configuration, s.raw, s.f.keyring)

    def test_initial_activation_and_replay_each_scan_once_before_the_running_inspection(self):
        with patch.object(guest, 'inspect_installation', wraps=inspect_installation) as before:
            for attempt in range(2):
                self.assertEqual(self.advance(), {'action': 'ready'})
                self.assertEqual(before.call_count, attempt + 1)

    def test_readahead_only_enables_signed_software_directories_on_subsequent_boots(self):
        components = [{'area': 'runtime', 'directory': 'python-3.12.15'}]
        units = self.runtime / 'units'
        units.mkdir(parents=True)
        with patch('workspace_software_readahead.subprocess.run') as systemctl:
            prepare_next_boot(components, units=units)
            self.assertEqual(systemctl.call_args.args[0], ['systemctl', '--no-reload', 'enable', UNIT])
            unit = units / UNIT
            self.assertEqual(unit.read_text(), unit_body(components))
            self.assertIn('DynamicUser=yes', unit.read_text())
            for area, folder in [('runtime', '../Documents'), ('runtime', 'x y'), ('work', 'file')]:
                with self.assertRaises(ValueError):
                    prepare_next_boot([{'area': area, 'directory': folder}], units=units)
            unit.write_text('custom unit')
            with self.assertRaises(ValueError):
                prepare_next_boot(components, units=units)
            self.assertEqual(unit.read_text(), 'custom unit')

    def test_stopped_activation_preserves_installer_pins_and_profile_bytes(self):
        path = self.s.f.user_registry
        rows = json.loads(path.read_bytes())
        self.assertIs(rows[0]['metadata']['pinned'], True)
        rows[0]['metadata']['customPreference'] = 'preserved'
        unrelated = {'identifier': {'id': 'user.custom'}, 'version': '9.0.0', 'metadata': {'pinned': False}}
        rows.append(unrelated); path.write_text(json.dumps(rows))
        before_mode = path.stat().st_mode
        before_bytes = path.read_bytes()
        self.assertEqual(self.advance(), {'action': 'ready'})
        self.assertEqual(path.read_bytes(), before_bytes)
        current = json.loads(path.read_bytes())
        self.assertIs(current[0]['metadata']['pinned'], True)
        self.assertEqual(current[0]['metadata']['customPreference'], 'preserved')
        self.assertEqual(current[-1], unrelated)
        self.assertEqual(path.stat().st_mode, before_mode)
        for name, data in self.s.f.personal.items(): self.assertEqual(Path(name).read_bytes(), data)
        unchanged = path.read_bytes(); self.advance()
        self.assertEqual(path.read_bytes(), unchanged)

    def test_unpinned_registration_cannot_be_silently_rewritten_after_installation(self):
        path = self.s.f.user_registry; rows = json.loads(path.read_bytes())
        rows[0]['metadata']['pinned'] = False; path.write_text(json.dumps(rows)); before = path.read_bytes()
        with self.assertRaisesRegex(ValueError, 'activation_registration_unpinned'): self.advance()
        self.assertEqual(path.read_bytes(), before)
        self.assertFalse(self.permit.exists()); self.assertEqual(self.starts, [])

    def test_marketplace_version_drift_stays_blocked_before_pin_or_admission(self):
        path = self.s.f.user_registry; rows = json.loads(path.read_bytes())
        rows[0]['version'] = '99.0.0'; path.write_text(json.dumps(rows)); before = path.read_bytes()
        with self.assertRaisesRegex(ValueError, 'installed_release_unverified'): self.advance()
        self.assertEqual(path.read_bytes(), before)
        self.assertFalse(self.permit.exists()); self.assertEqual(self.starts, [])

    def test_pending_cleanup_cannot_open_admission_or_start_services(self):
        folder=self.s.f.state/'generations/1'
        save_json(folder/'cleanup-current.json',{'schemaVersion':1,'kind':'signed-software-cleanup','phase':'committed'})
        with self.assertRaisesRegex(ReleaseError,'cleanup_recovery_required'):self.advance()
        self.assertFalse(self.permit.exists());self.assertEqual(self.starts,[])
        self.assertEqual(self.funding_calls,[])

    def prior_history(self,*,completed=True):
        from workspace_rebuild import disk_binding
        from workspace_trial_history import advance
        from workspace_trial_history_control import stop_record
        record=self.s.store.read(USER);binding=disk_binding(record,restore=True)
        old=advance(history_start(None,binding,INSTANCE,str(uuid4()),17,origin=binding),action='seal',seal='a'*64)
        operation=dict(kind='billing-idle',id=str(uuid4()),ticket='a'*64,phase='submitted',
            binding=dict(instanceId=record['billingCompute']['instanceId'],cycleId=str(uuid4()),
                vmId=record['billingCompute']['azureVmId'],generation=record['generation'],bootId=INSTANCE))
        record['billingTrialHistoryStop']=stop_record(record,operation,history_receipt(old))
        record['billingIdleLast']=dict(operation=operation,outcome='deallocated' if completed else 'cancelled',
            observedAtUs=self.s.now-1)
        self.s.store._write_record(record)
        self.observed_history=None
        def observe(binding,boot):
            if self.observed_history is None:
                self.observed_history=history_start(old,binding,boot,str(uuid4()),17,
                    continuity=self.requests[-1]['historyContinuity'])
            return history_receipt(self.observed_history)
        self.history.side_effect=observe
        return history_receipt(old)

    def test_completed_stop_continuity_reaches_monitor_and_lost_activation_reply_reuses_it(self):
        previous=self.prior_history();self.lost=True
        with self.assertRaises(TimeoutError):self.advance()
        value=deepcopy(self.observed_history)
        self.assertTrue(value['completeHistory'])
        self.s.provisioner=self.s.service();self.assertEqual(self.advance(),{'action':'ready'})
        self.assertEqual(self.observed_history,value)
        self.assertTrue(all(p['historyContinuity']==previous for p in self.requests))
        self.assertEqual(self.transitions,['editorlm-editor','editorlm-agent'])

    def test_cancelled_stop_never_supplies_continuity_even_if_disk_has_an_old_seal(self):
        self.prior_history(completed=False)
        self.assertEqual(self.advance(),{'action':'ready'})
        self.assertIsNone(self.requests[-1]['historyContinuity'])
        self.assertFalse(self.observed_history['completeHistory'])

    def test_activation_requires_current_funding_then_guest_and_coder_health(self):
        self.assertFalse(Control.ready(self.s.store, self.s.store.read(USER)))
        self.assertEqual(self.advance(), {'action': 'ready'})
        record = self.s.store.read(USER)
        self.assertTrue(record['bootstrapped']); self.assertEqual(record['status'], 'ready')
        self.assertEqual(record['lifecycle'], 'active'); self.assertIsNone(record['operation'])
        self.assertEqual(record['billingActivation']['evidence']['bootId'], self.boot)
        self.assertEqual(record['billingFunding'],{'grant':json.loads(self.funding_path.read_bytes()),'delivered':True})
        self.assertTrue(Control.ready(self.s.store, record))
        self.assertEqual(self.transitions, ['editorlm-editor', 'editorlm-agent'])
        calls = self.s.store.azure.command.call_count
        self.assertEqual(self.s.launch().decision['action'], 'continue')
        self.assertEqual(self.s.store.azure.command.call_count, calls)
        for path, data in self.s.f.personal.items(): self.assertEqual(Path(path).read_bytes(), data)

    def test_ready_accepts_omitted_deleted_flag_only_for_healthy_running_workspace(self):
        self.assertEqual(self.advance(), {'action': 'ready'})
        record=self.s.store.read(USER)
        self.s.workspace.pop('deleted')
        self.assertTrue(coder_ready(self.s.store,record))
        self.s.workspace['deleted']=True
        with self.assertRaisesRegex(ReleaseError,'activation_workspace_changed'):
            coder_ready(self.s.store,record)

    def test_lost_reply_and_controller_restart_do_not_restart_a_working_editor(self):
        self.lost = True
        with self.assertRaises(TimeoutError): self.advance()
        intent = self.s.store.read(USER)['operation']
        self.assertEqual(intent['kind'], 'billing-activation')
        self.s.provisioner = self.s.service()
        self.assertEqual(self.advance(), {'action': 'ready'})
        self.assertEqual(self.transitions, ['editorlm-editor', 'editorlm-agent'])
        self.assertEqual(len(self.starts), 2)
        self.assertEqual(self.requests[0]['grant']['activationId'], self.requests[1]['grant']['activationId'])
        self.assertNotEqual(self.requests[0]['expected']['nonce'], self.requests[1]['expected']['nonce'])
        self.assertEqual(self.requests[0]['grant']['funding'],self.requests[1]['grant']['funding'])
        self.assertTrue(all(value==self.funding_calls[0] for value in self.funding_calls))

    def test_funding_failure_before_start_keeps_systemd_permit_and_tunnel_closed(self):
        self.funding_failure=True
        with self.assertRaises(TimeoutError):self.advance()
        self.assertFalse(self.permit.exists());self.assertEqual(self.starts,[])
        self.assertFalse(self.s.store.read(USER)['bootstrapped'])
        self.funding_failure=False
        self.assertEqual(self.advance(),{'action':'ready'})

    def test_history_failure_keeps_initial_admission_closed_and_retry_does_not_restart_work(self):
        observer=self.history.side_effect
        self.history.side_effect=OSError('synthetic monitor unavailable')
        with self.assertRaises(OSError):self.advance()
        self.assertFalse(self.permit.exists());self.assertFalse(any(self.services.values()))
        self.history.side_effect=observer
        self.assertEqual(self.advance(),{'action':'ready'})
        self.assertEqual(self.transitions,['editorlm-editor','editorlm-agent'])

    def test_foreign_or_still_sealed_history_cannot_open_initial_admission(self):
        for change in ({'bootId':INSTANCE},{'phase':'sealed','sealedFor':'a'*64}):
            self.history.side_effect=lambda binding,boot:dict(history_receipt(
                history_start(None,binding,boot,INSTANCE,17,origin=binding)),**change)
            with self.subTest(change=change),self.assertRaises(ReleaseError):self.advance()
            self.assertFalse(self.permit.exists());self.assertFalse(any(self.services.values()))

    def test_lost_funding_reply_reuses_exact_grant_without_opening_early(self):
        self.funding_lost=True
        with self.assertRaises(TimeoutError):self.advance()
        first=json.loads(self.funding_path.read_bytes())
        self.assertFalse(self.permit.exists());self.assertEqual(self.starts,[])
        self.s.now+=10_000_000
        self.s.provisioner=self.s.service()
        self.assertEqual(self.advance(),{'action':'ready'})
        self.assertEqual(json.loads(self.funding_path.read_bytes()),first)
        self.assertEqual(self.s.store.read(USER)['billingFunding']['grant'],first)

    def test_new_paid_hour_during_pending_activation_advances_funding_without_resetting_same_hour(self):
        self.funding_lost=True
        with self.assertRaises(TimeoutError):self.advance()
        first=json.loads(self.funding_path.read_bytes())
        self.s.now=first['coveredUntilUs']
        self.assertEqual(self.advance(),{'action':'ready'})
        current=json.loads(self.funding_path.read_bytes())
        self.assertEqual(current['sequence'],first['sequence']+1)
        self.assertEqual(current['coveredUntilUs'],first['coveredUntilUs']+HOUR_US)
        self.assertEqual(current['graceUntilUs'],current['coveredUntilUs']+GRACE_US)
        self.assertEqual(self.s.store.read(USER)['billingFunding']['grant'],current)

    def test_funding_failure_after_editor_health_never_opens_the_agent(self):
        original=self.publish_funding
        def funding(value):
            if self.services['editorlm-editor']: raise TimeoutError('synthetic second funding check failed')
            return original(value)
        self.publish_funding=funding
        with self.assertRaises(TimeoutError):self.advance()
        self.assertTrue(self.services['editorlm-editor']);self.assertFalse(self.services['editorlm-agent'])
        self.assertEqual(json.loads((self.runtime/'state.json').read_bytes())['phase'],'editor')
        self.publish_funding=original
        self.assertEqual(self.advance(),{'action':'ready'})
        self.assertEqual(self.transitions,['editorlm-editor','editorlm-agent'])

    def test_foreign_or_unfunded_publication_receipt_cannot_open_permit(self):
        original=self.publish_funding
        for change in ({'state':'grace'},{'state':'draining'},{'grantHash':'0'*64},{'bootId':CONTROLLER},{'sequence':True}):
            self.publish_funding=lambda value,change=change:original(value)|change
            with self.subTest(change=change),self.assertRaisesRegex(ReleaseError,'activation_funding_pending'):self.advance()
            self.assertFalse(self.permit.exists());self.assertEqual(self.starts,[])
        self.publish_funding=original
        self.assertEqual(self.advance(),{'action':'ready'})

    def test_coder_health_is_a_required_separate_gate_and_retry_preserves_services(self):
        self.coder_healthy = False
        self.assertEqual(self.advance(), {'action': 'wait'})
        self.assertTrue(all(self.services.values()))
        self.assertFalse(self.s.store.read(USER)['bootstrapped'])
        self.coder_healthy = True
        self.assertEqual(self.advance(), {'action': 'ready'})
        self.assertEqual(len(self.starts), 2)

    def test_revocation_and_account_outage_before_admission_never_open_the_tunnel(self):
        self.s.accounts.admission_unavailable = True
        self.assertEqual(self.advance(), {'action': 'wait'})
        self.s.accounts.admission_unavailable = False; self.s.accounts.admission_denied = True
        self.assertEqual(self.advance(), {'action': 'drain', 'allow_new_work': False})
        self.s.store.azure.command.assert_not_called(); self.assertFalse(self.permit.exists())
        state = self.s.store.read(USER)['billing']
        self.assertTrue(state['drain']); self.assertEqual(state['phase'], 'running')
        self.assertEqual(state['current']['receipt']['state'], 'reserved')
        self.assertEqual(self.s.accounts.finish_calls, [])

    def test_refusal_after_guest_opening_drains_without_force_stopping_existing_work(self):
        self.after_guest = lambda: setattr(self.s.accounts, 'admission_denied', True)
        self.assertEqual(self.advance(), {'action': 'drain', 'allow_new_work': False})
        self.assertTrue(all(self.services.values()))
        self.assertFalse(self.s.store.read(USER)['bootstrapped'])
        self.assertTrue(self.s.store.read(USER)['billing']['drain'])
        funding=json.loads(self.funding_path.read_bytes())
        self.assertTrue(funding['drain']);self.assertEqual(funding['reason'],'funding_denied')
        self.assertEqual(self.s.store.read(USER)['billingFunding']['grant'],funding)

    def test_refusal_after_lost_activation_reply_revokes_without_needing_its_boot_receipt(self):
        self.lost=True
        with self.assertRaises(TimeoutError):self.advance()
        self.assertTrue(all(self.services.values()))
        self.assertNotIn('billingActivation',self.s.store.read(USER))
        self.s.accounts.admission_denied=True
        self.assertEqual(self.advance(),{'action':'drain','allow_new_work':False})
        self.assertTrue(json.loads(self.funding_path.read_bytes())['drain'])
        self.assertTrue(self.s.store.read(USER)['billingFundingRevoke']['delivered'])
        self.assertEqual(self.transitions,['editorlm-editor','editorlm-agent'])

    def test_revocation_cannot_acknowledge_between_funding_check_and_late_service_start(self):
        from workspace_billing_funding_control import FundingDelivery
        from workspace_billing_activation import activation_script
        start=self.start; pending=[]
        def racing_start(name):
            if name=='editorlm-editor':
                self.s.accounts.admission_denied=True
                self.s.provisioner.power.meter.block_new_work(USER)
                with self.assertRaisesRegex(ReleaseError,'update_locked'):
                    FundingDelivery(self.s.store,self.s.provisioner.power).revoke_activation(USER)
                pending.append(deepcopy(self.s.store.read(USER)['billingFundingRevoke']))
                self.assertFalse(pending[-1]['delivered'])
                self.assertFalse(json.loads(self.funding_path.read_bytes())['drain'])
            start(name)
        self.start=racing_start
        result=self.advance()
        self.assertEqual(result['action'],'drain')
        self.assertEqual(len(pending),1)
        current=self.s.store.read(USER)
        self.assertTrue(current['billingFundingRevoke']['delivered'])
        self.assertEqual(current['billingFundingRevoke']['request'],pending[0]['request'])
        self.assertTrue(json.loads(self.funding_path.read_bytes())['drain'])
        self.assertFalse(current['bootstrapped']);self.assertNotIn('billingActivation',current)
        before=list(self.starts)
        original=self.requests[0]
        with self.assertRaises(ValueError):
            self.s.store.azure.command(current['billingCompute']['vmName'],activation_script(original['expected'],original['grant']))
        self.assertEqual(self.starts,before,'A late activation replay cannot start services after acknowledged revocation')
        self.assertTrue(all(self.services.values()),'Revocation must not force-stop already admitted work')

    def test_lost_revocation_reply_is_retried_after_restart_without_new_deadlines(self):
        self.lost=True
        with self.assertRaises(TimeoutError):self.advance()
        self.s.accounts.admission_denied=True;self.funding_lost=True
        with self.assertRaises(TimeoutError):self.advance()
        first=json.loads(self.funding_path.read_bytes())
        intent=deepcopy(self.s.store.read(USER)['billingFundingRevoke'])
        self.assertFalse(intent['delivered']);self.assertTrue(first['drain'])
        self.s.now+=10_000_000;self.s.provisioner=self.s.service()
        self.assertEqual(self.advance(),{'action':'drain','allow_new_work':False,'grace_until_us':None})
        self.assertEqual(json.loads(self.funding_path.read_bytes()),first)
        self.assertEqual(self.s.store.read(USER)['billingFundingRevoke']['request'],intent['request'])
        self.assertTrue(all(self.services.values()))

    def test_lost_activation_reply_and_real_revocation_enter_safe_stop_without_creating_ready_receipt(self):
        from workspace_billing_lifecycle import BillingLifecycle
        from workspace_control import Fault
        self.lost=True
        with self.assertRaises(TimeoutError): self.advance()
        self.s.accounts.admission_denied=True
        self.assertEqual(self.advance()['action'],'drain')
        store=self.s.store; original=deepcopy(store.read(USER)['operation'])
        store.configuration.update(idleEnabled=False,
            billingIdlePolicy={'revision':1,'warningMs':1800000,'disconnectMs':2700000})
        store.jobs={}
        lifecycle=BillingLifecycle(store,Fault,self.s.provisioner.power)
        self.addCleanup(lifecycle.executor.shutdown,wait=True)
        lifecycle._submit=Mock(return_value=True)
        def command(_name,script):
            if ' credit-probe ' in script: return json.dumps({'schemaVersion':1,'state':'idle','blocker':'none'})
            self.assertIn('systemd-run',script)
            return 'EDITORLM_IDLE_GUARD_STARTED\n'
        store.azure.command=Mock(side_effect=command)
        ticket='x'*43
        with patch('workspace_billing_lifecycle.secrets.token_urlsafe',return_value=ticket):
            self.assertEqual(lifecycle.recover_activation(USER),{'action':'holding'})
        current=store.read(USER)
        self.assertFalse(current['bootstrapped']);self.assertNotIn('billingActivation',current)
        self.assertEqual(current['operation']['activation'],original)
        self.assertEqual(lifecycle.confirm(ticket,'busy'),{'decision':'cancel'})
        current=store.read(USER)
        self.assertEqual(current['operation'],original);self.assertFalse(current['bootstrapped'])
        self.assertNotIn('billingAdmission',current)
        self.assertNotIn('lifecycle',current,'Initial activation with no lifecycle field must retain that absence after cancellation')

    def test_denial_before_lost_initial_funding_ack_never_opens_a_service(self):
        self.funding_lost=True
        with self.assertRaises(TimeoutError):self.advance()
        self.assertFalse(self.permit.exists())
        self.s.accounts.admission_denied=True
        self.assertEqual(self.advance(),{'action':'drain','allow_new_work':False})
        self.assertTrue(json.loads(self.funding_path.read_bytes())['drain'])
        self.assertFalse(self.permit.exists());self.assertEqual(self.starts,[])

    def test_expired_queued_grant_and_tampered_signed_bytes_fail_before_permit(self):
        self.before_guest = lambda: setattr(self.s, 'now', self.s.now + 91_000_000)
        with self.assertRaisesRegex(ReleaseError, 'activation_grant_expired'): self.advance()
        self.assertFalse(self.permit.exists()); self.assertEqual(self.starts, [])
        self.before_guest = lambda: None
        area, folder = directory(self.s.core)
        (self.s.f.root / area / folder / 'out/src/gateway/serviceDeployment.js').write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError, 'installed_release_unverified'): self.advance()
        self.assertFalse(self.permit.exists()); self.assertEqual(self.starts, [])

    def test_editor_health_failure_does_not_open_agent_and_can_resume_without_rollback(self):
        self.healthy = False
        with self.assertRaisesRegex(ReleaseError, 'activation_health_pending'): self.advance()
        self.assertTrue(self.services['editorlm-editor']); self.assertFalse(self.services['editorlm-agent'])
        self.assertEqual(json.loads((self.runtime / 'state.json').read_bytes())['phase'], 'editor')
        self.healthy = True
        self.assertEqual(self.advance(), {'action': 'ready'})
        self.assertEqual(self.transitions, ['editorlm-editor', 'editorlm-agent'])

    def test_reboot_requires_a_fresh_grant_and_rechecks_the_persistent_signed_state(self):
        self.advance(); first = self.s.store.read(USER)['billingActivation']
        self.permit.unlink(); self.services = dict.fromkeys(self.services, False); self.boot = CONTROLLER
        self.funding_path.unlink()  # The real /run filesystem is lost on reboot.
        self.assertFalse(Control.ready(self.s.store, self.s.store.read(USER)))
        self.assertEqual(self.advance(), {'action': 'ready'})
        second = self.s.store.read(USER)['billingActivation']
        self.assertEqual(first['activationId'], second['activationId'])
        self.assertNotEqual(first['evidence']['bootId'], second['evidence']['bootId'])
        self.assertEqual(self.closed.call_count, 2)

    def test_stale_receipt_physical_vm_change_and_owner_role_change_cannot_commit_ready(self):
        self.bad_receipt = True
        with self.assertRaisesRegex(ReleaseError, 'activation_receipt_invalid'): self.advance()
        self.assertFalse(self.s.store.read(USER)['bootstrapped'])
        self.bad_receipt = False
        self.after_guest = lambda: self.s.owner.update(roles=[{'name': 'owner'}])
        with self.assertRaisesRegex(ReleaseError, 'activation_owner_changed'): self.advance()
        self.assertFalse(self.s.store.read(USER)['bootstrapped'])
        self.s.owner['roles'] = []
        self.after_guest = lambda: self.s.vm['properties'].update(vmId=CONTROLLER)
        with self.assertRaises(BillingStateError): self.advance()
        self.assertFalse(self.s.store.read(USER)['bootstrapped'])

    def test_stale_ordinary_writer_cannot_undo_activation_or_forge_health(self):
        stale = self.s.store.read(USER); self.advance()
        ready = self.s.store.read(USER)
        stale.update(status='pending', lifecycle='sleeping', bootstrapped=False, operation=None)
        self.s.store.save(stale)
        current = self.s.store.read(USER)
        self.assertEqual(current['billingActivation'], ready['billingActivation'])
        self.assertEqual(current['status'], 'ready'); self.assertTrue(current['bootstrapped'])
        self.coder_healthy = False
        self.assertFalse(Control.ready(self.s.store, current))

    def test_inactive_service_recovers_with_fresh_admission_without_restarting_the_other_service(self):
        self.advance()
        self.services['editorlm-agent'] = False
        self.assertEqual(self.advance(), {'action': 'ready'})
        self.assertEqual(self.transitions, ['editorlm-editor', 'editorlm-agent', 'editorlm-agent'])
        self.assertEqual(self.closed.call_count, 1)

    def test_existing_admitted_work_keeps_coverage_and_bounded_account_outage_grace(self):
        self.advance()
        self.s.accounts.admission_unavailable = True; self.s.accounts.unavailable = True
        self.assertTrue(Control.ready(self.s.store, self.s.store.read(USER)))
        self.s.now += HOUR_US + 1
        self.assertTrue(Control.ready(self.s.store, self.s.store.read(USER)))
        self.assertEqual(self.advance(), {'action': 'wait'})
        self.s.now += GRACE_US
        self.assertFalse(Control.ready(self.s.store, self.s.store.read(USER)))
        self.assertTrue(self.s.store.read(USER)['billing']['drain'])
        self.assertTrue(all(self.services.values()))

    def test_fast_proxy_lease_expires_cannot_be_extended_by_an_ordinary_writer_and_tracks_refusal(self):
        self.advance(); host = urlsplit(self.s.store.read(USER)['url']).hostname
        with patch.object(self.s.accounts, 'admit', side_effect=AssertionError('proxy must not call account')), \
                patch.object(self.s.store.azure, 'call', side_effect=AssertionError('proxy must not call Azure')), \
                patch.object(self.s.store.coder, 'call', side_effect=AssertionError('proxy must not call Coder')):
            self.assertTrue(self.s.store.admit_editor(host))
            origin = self.s.store.configuration['skillsOrigin']
            self.s.store.configuration['skillsOrigin'] = 'https://another-skills.editorlm.com'
            self.assertFalse(self.s.store.admit_editor(host))
            self.s.store.configuration['skillsOrigin'] = origin
            self.assertTrue(self.s.store.admit_editor(host))
            stale = self.s.store.read(USER)
            self.s.now += 60_000_000
            self.assertFalse(self.s.store.admit_editor(host))
            stale['billingAdmission']['untilUs'] += HOUR_US
            self.s.store.save(stale)
            self.assertFalse(self.s.store.admit_editor(host))
        self.assertTrue(Control.ready(self.s.store, self.s.store.read(USER)))
        self.assertTrue(self.s.store.admit_editor(host))
        self.s.accounts.admission_denied = True
        self.assertFalse(Control.ready(self.s.store, self.s.store.read(USER)))
        self.assertFalse(self.s.store.admit_editor(host))

    def test_proxy_admission_binds_the_complete_ocr_bootstrap_configuration(self):
        from workspace_billing_guest import bootstrap_manifest
        from workspace_billing_bootstrap import digest
        from workspace_billing import admission_current
        self.advance()
        self.s.store.configuration['ocrOrigin']='https://test-ocr.editorlm.com'
        record=self.s.store.read(USER)
        # Model the complete bootstrap binding produced for an OCR-enabled
        # deployment; the admitted software and activation share that binding.
        complete=digest(bootstrap_manifest(self.s.store.configuration))
        for field in ('billingBootstrap','billingSoftware','billingActivation'):
            record[field]['binding']['manifestHash']=complete
        self.s.store._write_record(record)
        host=urlsplit(record['url']).hostname
        self.assertTrue(admission_current(record,self.s.now))
        self.assertTrue(self.s.store.admit_editor(host))
        self.s.store.configuration['ocrOrigin']='https://other-ocr.editorlm.com'
        self.assertFalse(self.s.store.admit_editor(host))
        self.s.store.configuration['ocrOrigin']='https://test-ocr.editorlm.com'
        for field in ('billingBootstrap','billingSoftware','billingActivation'):
            record[field]['binding']['manifestHash']=digest(service_manifest(self.s.store.configuration))
        self.s.store._write_record(record)
        self.assertFalse(self.s.store.admit_editor(host))

    def test_proxy_reads_published_admission_without_waiting_for_cloud_transactions(self):
        self.advance()
        host = urlsplit(self.s.store.read(USER)['url']).hostname
        # Billing transactions hold this lock while calling remote providers.
        # Static webview requests must read the atomically published lease,
        # including its revocation, without waiting for that unrelated I/O.
        for revoked in (False, True):
            completed = threading.Event()
            answers = []
            def request():
                try:
                    answers.append(self.s.store.admit_editor(host))
                finally:
                    completed.set()
            with self.s.store.lock:
                if revoked:
                    record = self.s.store.read(USER)
                    record['billing']['drain'] = True
                    self.s.store._write_record(record)
                reader = threading.Thread(target=request, daemon=True)
                reader.start()
                responded = completed.wait(1)
            reader.join(2)
            self.assertTrue(responded, 'proxy waited for the cloud transaction lock')
            self.assertEqual(answers, [not revoked])

    def test_real_loopback_admission_endpoint_rejects_unknown_apps_and_browser_origins(self):
        self.advance(); host = urlsplit(self.s.store.read(USER)['url']).hostname
        server = Server(('127.0.0.1', 0), self.s.store)
        worker = threading.Thread(target=server.serve_forever, daemon=True); worker.start()
        client = requests.Session(); client.trust_env = False
        url = 'http://127.0.0.1:' + str(server.server_port) + '/internal/editor-admission'
        try:
            response = client.get(url, headers={'X-EditorLM-Host': host}, timeout=5)
            self.assertEqual(response.status_code, 200); self.assertEqual(response.json(), {})
            for selected in ('unknown.test-workspaces.editorlm.com', host + '.', 'owner.workspaces.editorlm.com'):
                self.assertEqual(client.get(url, headers={'X-EditorLM-Host': selected}, timeout=5).status_code, 403)
            self.assertEqual(client.get(url, headers={'X-EditorLM-Host': host, 'Origin': 'https://test-account.editorlm.com'}, timeout=5).status_code, 403)
            self.s.now += 60_000_000
            self.assertEqual(client.get(url, headers={'X-EditorLM-Host': host}, timeout=5).status_code, 403)
            self.assertIn('no-store', response.headers['Cache-Control'])
        finally:
            server.shutdown(); server.server_close(); client.close(); worker.join()

    def test_guest_rechecks_service_target_bridge_owner_and_agent_secret_binding(self):
        record = self.s.store.read(USER); binding = record['billingBootstrap']['binding']
        manifest = service_manifest(self.s.store.configuration)
        values = {'deployment.json': {'target': 'dedicated-test'}, 'service-deployment.json': manifest,
                  'account-bridge.json': {'userId': USER, 'key': record['key'],
                    'deploymentId': 'credits-new-azure:' + 'a' * 20 + ':https://test-account.editorlm.com'}}
        env = Mock(); env.is_file.return_value = True
        env.stat.return_value = SimpleNamespace(st_uid=0, st_nlink=1, st_mode=0o640, st_size=200)
        env.read_text.return_value = 'CODER_AGENT_URL=https://test-cloud.editorlm.com\nCODER_AGENT_TOKEN=' + AGENT + '\n'
        with patch.object(guest, 'plain', side_effect=lambda p: env if p.name == 'agent.env' else p), \
                patch.object(guest, 'protected_json', side_effect=lambda p: values[p.name]):
            guest.check_configuration(binding)
            values['account-bridge.json']['userId'] = CONTROLLER
            with self.assertRaisesRegex(ReleaseError, 'activation_configuration_changed'): guest.check_configuration(binding)
            values['account-bridge.json']['userId'] = USER
            env.read_text.return_value = env.read_text.return_value.replace(AGENT, AGENT + '-rotated')
            with self.assertRaisesRegex(ReleaseError, 'activation_configuration_changed'): guest.check_configuration(binding)
            values['service-deployment.json']['skillsOrigin'] = 'https://another-skills.editorlm.com'
            with self.assertRaisesRegex(ReleaseError, 'activation_configuration_changed'): guest.check_configuration(binding)

    def test_financial_renewal_continues_while_the_activation_command_waits(self):
        failures = []
        def during():
            def renew():
                try: self.s.provisioner.power.tick(USER)
                except Exception as error: failures.append(error)
            worker = threading.Thread(target=renew); worker.start(); worker.join(2)
            self.assertFalse(worker.is_alive(), 'ARM wait must not hold the metering lock')
        self.before_guest = during
        self.assertEqual(self.advance(), {'action': 'ready'}); self.assertEqual(failures, [])


if __name__ == '__main__': unittest.main()
