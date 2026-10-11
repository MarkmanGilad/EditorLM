"""Credit idle handoff through the existing root hold/freeze/callback path.

Native receipts use the real parser; Linux processes, systemd and networking
are synthetic. No Azure, account or payment provider is contacted.
"""
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
import base64
import json
import re
import unittest

import idle_guard
import workspace_billing_agents
import workspace_billing_fence
from workspace_billing_editor import EditorClient, EditorEvidenceError
from workspace_lifecycle import credit_probe_script, hold_script

POLICY = {'revision': 3, 'warningMs': 1800000, 'disconnectMs': 2700000}
DEPLOYMENT = 'credits-new-azure:' + 'a' * 20 + ':https://new-account.editorlm.com'
CREDIT = {'deploymentId': DEPLOYMENT, 'policy': POLICY}
ORIGIN = 'https://test-cloud.editorlm.com'
TOKEN = 'a' * 43


class Client(EditorClient):
    def __init__(self, owner):
        super().__init__(DEPLOYMENT, 1000, clock=lambda: owner.now)
        self.owner = owner
        self.idle_for = 2700000
        self.background = 'idle'
        self.requested = True
        self.fail = None

    def exchange(self, pid, method, params):
        self.owner.events.append(method)
        if method == self.fail:
            raise TimeoutError('synthetic lost reply')
        if method == 'cloud_idle_disconnect':
            return dict(schemaVersion=1, scope='editor-disconnect', deploymentId=DEPLOYMENT,
                        challenge=params['challenge'], policy=params['policy'], holdId=params['holdId'], requested=self.requested,
                        **{key:params[key] for key in ('reason','ownerRequest') if key in params})
        prepared = method == 'cloud_idle_prepare'
        return dict(schemaVersion=1, scope='editor', deploymentId=DEPLOYMENT,
                    challenge=params['challenge'], policy=params['policy'], sequence=1, idleForMs=self.idle_for,
                    background=self.background, dirty=False, warningShown='reason' not in params, prepared=prepared,
                    holdId=params['holdId'] if prepared else None, holdRemainingMs=15000 if prepared else 0,
                    **{key:params[key] for key in ('reason','ownerRequest') if key in params})


class CreditIdleTests(unittest.TestCase):
    def setUp(self):
        self.now = 100.0
        self.events = []
        self.client = Client(self)
        self.hosts = {20: '101'}
        self.funding='funded'
        self.context = dict(client=self.client, policy=POLICY, hosts={}, hold=None, deadline=None,
                            funding=lambda:self.funding,reason=None)
        self.path = Mock()
        self.path.parent = idle_guard.ROOT
        self.path.is_symlink.return_value = False
        self.path.stat.return_value = SimpleNamespace(st_uid=0, st_mode=0o600)
        self.path.read_text.return_value = json.dumps({'ticket': TOKEN, 'expiresAt': 200, 'credit': CREDIT})
        def sleep(seconds): self.now += seconds
        self.patch(idle_guard.time, 'monotonic', side_effect=lambda: self.now)
        self.patch(idle_guard.time, 'time', return_value=100)
        self.patch(idle_guard.time, 'sleep', side_effect=sleep)
        self.patch(idle_guard, 'credit_context', return_value=self.context)
        self.inventory = self.patch(idle_guard, 'editor_hosts', side_effect=lambda: dict(self.hosts))
        self.agents = self.patch(workspace_billing_agents, 'collect_agents', side_effect=lambda *args, **kwargs:
            {'hosts':dict(self.hosts),'processes':{},'sequences':{pid:1 for pid in self.hosts},
             'fences':{pid:['claude'] for pid in self.hosts},
             'remainingMs':14000 if kwargs.get('hold_id') else None})
        self.fences=Mock(); self.fences.quiet.return_value=True
        self.patch(workspace_billing_fence,'NativeFences',return_value=self.fences)
        self.patch(idle_guard,'pwd',getpwnam=Mock(return_value=SimpleNamespace(pw_gid=1000)))
        self.workload = self.patch(idle_guard, 'workload_state', return_value='idle')
        self.connected = self.patch(idle_guard, 'editor_connected', return_value=False)
        self.freeze = self.patch(idle_guard, 'freeze', side_effect=lambda: self.events.append('freeze'))
        self.frozen_unit = self.patch(idle_guard, 'unit', return_value={'FreezerState':'frozen'})
        self.thaw = self.patch(idle_guard, 'thaw', side_effect=lambda: self.events.append('thaw'))
        self.saved = []
        self.patch(idle_guard, 'save', side_effect=lambda _path, value: self.saved.append(deepcopy(value)))
        self.callback = self.patch(idle_guard, 'callback', side_effect=self.committed)
        self.patch(Path, 'read_text', return_value='synthetic-boot-id')

    def patch(self, owner, name, **kwargs):
        item = patch.object(owner, name, **kwargs)
        result = item.start(); self.addCleanup(item.stop)
        return result

    def committed(self, _ticket, state):
        self.events.append('callback:' + state)
        return 'commit'

    def test_prepared_editor_requests_disconnect_before_freeze_and_durable_commit(self):
        idle_guard._hold(self.path)
        self.assertEqual(self.events, ['cloud_idle_warn', 'cloud_idle_prepare', 'cloud_idle_disconnect', 'freeze', 'callback:held'])
        self.thaw.assert_not_called()
        self.assertEqual([value['committed'] for value in self.saved], [False, True])
        self.assertEqual(self.workload.call_args.kwargs, {'check_native': False, 'prepared_hosts': self.hosts,'prepared_agents':{}})
        self.assertIn('check_connections', self.workload.call_args_list[0].kwargs)
        self.path.unlink.assert_not_called()

    def test_funding_drain_at_zero_idle_uses_the_same_save_disconnect_freeze_commit_order(self):
        self.funding='draining'; self.client.idle_for=0
        idle_guard._hold(self.path)
        self.assertEqual(self.client.reason,'funding')
        self.assertEqual(self.events,['cloud_idle_warn','cloud_idle_prepare','cloud_idle_disconnect','freeze','callback:held'])
        self.assertEqual([value['committed'] for value in self.saved],[False,True])
        self.thaw.assert_not_called()

    def test_owner_stop_uses_full_save_disconnect_freeze_commit_path_without_idle_wait(self):
        self.client.idle_for=0
        self.context.update(ownerRequest='c'*64,ownerAllowed=lambda:True)
        idle_guard._hold(self.path)
        self.assertEqual(self.client.reason,'owner')
        self.assertEqual(self.client.owner_request,'c'*64)
        self.assertEqual(self.events,['cloud_idle_warn','cloud_idle_prepare','cloud_idle_disconnect','freeze','callback:held'])
        self.assertEqual([value['committed'] for value in self.saved],[False,True])
        self.thaw.assert_not_called()

    def test_owner_stop_never_overrides_work_and_revocation_blocks_disconnect_or_freeze(self):
        self.client.idle_for=0
        self.context.update(ownerRequest='c'*64,ownerAllowed=lambda:True)
        for state in ('busy','unknown'):
            self.client.background=state
            self.assertNotEqual(idle_guard.credit_probe(self.context),'idle')
        self.client.background='idle'
        self.assertEqual(idle_guard.credit_prepare(self.context),'idle')
        self.context['ownerAllowed']=lambda:False
        self.assertFalse(idle_guard.credit_disconnect(self.context))
        self.assertFalse(idle_guard.credit_frozen(self.context))
        self.freeze.assert_not_called()
        import workspace_owner_stop
        with patch.object(workspace_owner_stop,'revoke_guest') as revoke:
            idle_guard.credit_cancel(self.context)
            revoke.assert_called_once_with('c'*64)

    def test_funding_drain_never_overrides_busy_unknown_or_missing_funding_evidence(self):
        self.funding='draining'; self.client.idle_for=0
        for state in ('busy','unknown'):
            self.client.background=state
            self.assertNotEqual(idle_guard.credit_probe(self.context),'idle')
        self.client.background='idle'; self.funding='unknown'
        self.assertEqual(idle_guard.credit_probe(self.context),'unknown')
        del self.context['funding']
        self.assertEqual(idle_guard.credit_probe(self.context),'unknown')
        self.freeze.assert_not_called()

    def test_funding_restoration_cancels_prepared_drain_before_freeze(self):
        self.funding='draining'; self.client.idle_for=0
        self.assertEqual(idle_guard.credit_prepare(self.context),'idle')
        self.funding='funded'
        self.assertFalse(idle_guard.credit_disconnect(self.context))
        self.assertFalse(idle_guard.credit_frozen(self.context))
        self.freeze.assert_not_called()

    def test_probe_report_distinguishes_editor_background_unknown_and_clear_without_stopping(self):
        self.client.idle_for=0
        self.assertEqual(idle_guard.credit_probe_report(self.context),dict(schemaVersion=1,state='busy',blocker='editor'))
        self.client.background='busy'
        self.assertEqual(idle_guard.credit_probe_report(self.context),dict(schemaVersion=1,state='busy',blocker='background'))
        self.client.background='unknown'
        self.assertEqual(idle_guard.credit_probe_report(self.context),dict(schemaVersion=1,state='unknown',blocker='unknown'))
        self.client.background='idle';self.client.idle_for=2700000
        self.workload.return_value='busy'
        self.assertEqual(idle_guard.credit_probe_report(self.context),dict(schemaVersion=1,state='busy',blocker='background'))
        self.workload.return_value='idle'
        self.assertEqual(idle_guard.credit_probe_report(self.context),dict(schemaVersion=1,state='idle',blocker='none'))
        self.freeze.assert_not_called();self.callback.assert_not_called()

    def test_warning_window_or_unknown_editor_cannot_prepare_or_disconnect(self):
        for mode in ('early', 'unknown'):
            self.events.clear()
            self.client.idle_for = 2000000 if mode == 'early' else 2700000
            self.client.background = 'unknown' if mode == 'unknown' else 'idle'
            idle_guard._hold(self.path)
            self.assertNotIn('cloud_idle_prepare', self.events)
            self.assertNotIn('cloud_idle_disconnect', self.events)
        self.freeze.assert_not_called()

    def test_unknown_agent_or_untracked_work_blocks_before_input_preparation(self):
        self.workload.return_value = 'unknown'
        idle_guard._hold(self.path)
        self.assertEqual(self.events, ['cloud_idle_warn', 'callback:unknown'])
        self.freeze.assert_not_called()

    def test_changed_native_sequence_after_prepare_prevents_navigation(self):
        original=self.agents.side_effect
        def changed(*args,**kwargs):
            result=original(*args,**kwargs)
            if self.agents.call_count==3: result['sequences'][20]=2
            return result
        self.agents.side_effect=changed
        idle_guard._hold(self.path)
        self.assertNotIn('cloud_idle_disconnect',self.events)
        self.assertIn('cloud_idle_cancel',self.events)
        self.freeze.assert_not_called()

    def test_browser_navigation_acknowledgement_with_live_connection_never_freezes(self):
        self.connected.return_value = True
        idle_guard._hold(self.path)
        self.freeze.assert_not_called()
        self.assertIn('cloud_idle_disconnect', self.events)
        self.assertIn('cloud_idle_cancel', self.events)
        self.assertNotIn('callback:held', self.events)

    def test_rejected_disconnect_or_lost_reply_releases_input_without_freezing(self):
        self.client.requested = False
        idle_guard._hold(self.path)
        self.assertIn('cloud_idle_cancel', self.events)
        self.client.requested = True; self.client.fail = 'cloud_idle_disconnect'
        with self.assertRaises(TimeoutError): idle_guard._hold(self.path)
        self.freeze.assert_not_called()
        self.assertEqual(self.events[-1], 'cloud_idle_cancel')

    def test_activity_racing_freeze_thaws_before_contacting_controller(self):
        self.workload.side_effect = ['idle', 'idle', 'busy']
        idle_guard._hold(self.path)
        self.assertLess(self.events.index('thaw'), self.events.index('callback:busy'))
        self.assertNotIn('callback:held', self.events)
        self.assertEqual(self.saved, [])

    def test_native_veto_between_last_read_and_freeze_thaws_without_committing(self):
        self.fences.quiet.return_value=False
        idle_guard._hold(self.path)
        self.assertLess(self.events.index('thaw'),self.events.index('callback:busy'))
        self.assertNotIn('callback:held',self.events)
        self.assertIn('cloud_idle_cancel',self.events)
        self.assertEqual(self.saved,[])
        self.assertTrue(self.fences.close.called)

    def test_a_unit_thawed_before_final_veto_check_cannot_commit(self):
        self.frozen_unit.return_value={'FreezerState':'running'}
        idle_guard._hold(self.path)
        self.assertNotIn('callback:held',self.events)
        self.thaw.assert_called_once()

    def test_slow_freeze_outliving_input_lease_cannot_commit(self):
        def freeze(): self.events.append('freeze'); self.now += 16
        self.freeze.side_effect = freeze
        idle_guard._hold(self.path)
        self.thaw.assert_called_once()
        self.assertNotIn('callback:held', self.events)
        self.assertIn('cloud_idle_cancel', self.events)

    def test_lost_commit_reply_never_thaws_into_an_uncertain_stop(self):
        attempts = 0
        def reply(ticket, state):
            nonlocal attempts
            attempts += 1
            self.events.append('callback:' + state)
            if attempts == 1: raise TimeoutError('commit may have succeeded')
            return 'commit'
        self.callback.side_effect = reply
        idle_guard._hold(self.path)
        self.thaw.assert_not_called()
        self.assertNotIn('cloud_idle_cancel', self.events)
        self.assertTrue(self.saved[-1]['committed'])

    def test_controller_cancel_thaws_then_releases_the_native_input_hold(self):
        self.callback.return_value = 'cancel'; self.callback.side_effect = None
        idle_guard._hold(self.path)
        self.thaw.assert_called_once()
        self.assertLess(self.events.index('thaw'), self.events.index('cloud_idle_cancel'))
        self.path.unlink.assert_called_once_with(missing_ok=True)

    def test_new_window_during_preparation_cancels_every_partial_hold(self):
        def hosts():
            if 'cloud_idle_prepare' in self.events: return {20: '101', 21: '102'}
            return {20: '101'}
        self.inventory.side_effect = hosts
        idle_guard._hold(self.path)
        self.freeze.assert_not_called()
        self.assertIn('callback:unknown', self.events)
        self.assertIn('cloud_idle_cancel', self.events)

    def test_already_closed_editors_do_not_add_another_idle_hour(self):
        self.hosts = {}
        idle_guard._hold(self.path)
        self.assertEqual(self.events, ['freeze', 'callback:held'])
        self.assertIsNone(self.context['deadline'])


class CreditIdleScriptTests(unittest.TestCase):
    def test_explicit_new_target_includes_native_reader_and_exact_policy(self):
        for script in (hold_script(TOKEN, 200, control_origin=ORIGIN, credit=CREDIT), credit_probe_script(CREDIT, control_origin=ORIGIN)):
            self.assertIn('/opt/editorlm/provision/workspace_billing_editor.py', script)
            self.assertIn('/opt/editorlm/provision/workspace_billing_agents.py', script)
            self.assertIn('/opt/editorlm/provision/workspace_billing_fence.py', script)
            blobs = re.findall("printf '%s' '([A-Za-z0-9+/=]+)'", script)
            request = json.loads(base64.b64decode(blobs[-1]))
            self.assertEqual(request.get('credit', request), CREDIT)
        self.assertIn('credit-probe', credit_probe_script(CREDIT, control_origin=ORIGIN))
        self.assertNotIn('/opt/editorlm/provision/workspace_billing_editor.py', hold_script(TOKEN, 200))
        self.assertNotIn('/opt/editorlm/provision/workspace_billing_agents.py', hold_script(TOKEN, 200))

    def test_legacy_target_missing_policy_or_command_injection_cannot_generate_credit_scripts(self):
        for credit, origin in ((CREDIT, 'https://cloud.editorlm.com'), ({}, ORIGIN),
            (dict(CREDIT, deploymentId=DEPLOYMENT + ';echo injected'), ORIGIN),
            (dict(CREDIT, policy=dict(POLICY, warningMs=0)), ORIGIN)):
            with self.subTest(credit=credit, origin=origin), self.assertRaises(ValueError):
                hold_script(TOKEN, 200, control_origin=origin, credit=credit)

    def test_root_context_rejects_legacy_callback_and_invalid_policy_before_creating_client(self):
        with patch.object(idle_guard, 'pwd', SimpleNamespace(getpwnam=lambda _: SimpleNamespace(pw_uid=1000))):
            with self.assertRaises(EditorEvidenceError): idle_guard.credit_context(CREDIT)
            with patch.object(idle_guard, 'CALLBACK', ORIGIN + '/api/editorlm/workspace/idle-ready'):
                self.assertEqual(idle_guard.credit_context(CREDIT)['client'].deployment, DEPLOYMENT)
                with self.assertRaises(EditorEvidenceError): idle_guard.credit_context(dict(CREDIT, policy={}))


if __name__ == '__main__': unittest.main()
