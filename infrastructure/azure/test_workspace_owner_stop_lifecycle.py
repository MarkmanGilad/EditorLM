from copy import deepcopy
import json
import unittest
from unittest.mock import Mock, patch

import test_workspace_billing_entry as entry_tests
from test_workspace_billing_entry import USER, EMAIL, OWNER, WORKSPACE
from workspace_control import Fault
from workspace_billing import BillingStateError


class OwnerStopLifecycleTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):entry_tests.EntryTests.setUpClass()

    def setUp(self):
        self.f=entry_tests.EntryTests();self.addCleanup(self.f.doCleanups);self.f.setUp()
        self.f.prepare();self.f.entry.advance(USER,EMAIL,OWNER)
        self.f.future.set_result(None)
        self.store=self.f.store;self.manager=self.f.lifecycle()
        self.store.lifecycle_manager=self.manager

    def request(self):
        result=self.f.entry.owner_stop(OWNER)
        self.assertEqual(result,dict(schemaVersion=1,userId=USER,action='accepted'))
        user,method,consent,requested=self.manager._submit.call_args.args
        self.assertEqual(user,USER);self.assertEqual(method,self.manager.owner_probe)
        return consent,requested

    def probe(self,consent,requested,state='idle',after=None):
        def command(_name,script):
            if ' credit-probe ' in script:
                if after:after()
                return json.dumps(dict(schemaVersion=1,state=state,blocker='none' if state=='idle' else 'background' if state=='busy' else 'unknown'))
            self.assertIn('systemd-run',script)
            return 'EDITORLM_IDLE_GUARD_STARTED'
        with patch.object(self.store.azure,'command',side_effect=command), \
                patch('workspace_billing_lifecycle.secrets.token_urlsafe',return_value='x'*43):
            return self.manager.owner_probe(USER,consent,requested)

    def test_owner_request_creates_one_bound_ticket_and_preserves_it_after_restart(self):
        before=deepcopy(self.store.read(USER));consent,requested=self.request()
        self.assertEqual(self.store.read(USER),before,'Accepting a worker attempt does not manufacture a financial or idle receipt')
        self.assertEqual(self.probe(consent,requested),{'action':'holding'})
        held=self.store.read(USER)['operation'];self.assertEqual(held['ownerStop'],consent)
        self.assertEqual(self.manager._ticket(held['ticket'])['expiresAt'],consent['expiresAtUs']/1000000)
        self.manager=self.f.lifecycle();self.store.lifecycle_manager=self.manager
        self.assertEqual(self.f.entry.owner_stop(OWNER)['action'],'busy')
        self.manager._submit.assert_not_called()
        self.assertEqual(self.manager.confirm('x'*43,'held'),{'decision':'commit'})
        self.assertEqual(self.store.read(USER)['operation']['ownerStop'],consent)
        self.assertEqual(self.store.read(USER)['billing'],before['billing'])
        with patch.object(self.store.azure,'command',return_value='{"schemaVersion":1,"committed":true,"frozen":false}'):
            self.assertEqual(self.manager.stop(USER),{'action':'reconcile'})
        self.assertEqual(self.store.read(USER)['billing'],before['billing'],'Acceptance/commit alone cannot settle charges')
        self.f.s.now=consent['expiresAtUs']+1
        self.f.s.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/deallocated'}]
        self.assertEqual(self.manager.stop(USER),{'action':'closed'})
        final=self.store.read(USER)
        self.assertIsNone(final['operation']);self.assertEqual(final['lifecycle'],'sleeping')
        self.assertEqual(final['billing']['phase'],'closed')
        self.assertEqual(final['billingIdleLast']['operation']['ownerStop'],consent)

    def test_owner_consent_is_immutable_during_stop_and_cannot_extend_ticket(self):
        consent,requested=self.request();self.probe(consent,requested)
        record=self.store.read(USER);expected=deepcopy(record['operation'])
        record['operation']['phase']='committed'
        record['operation']['ownerStop']['expiresAtUs']-=1
        with self.assertRaises(Fault):self.store.save_billing_idle(record,expected)
        self.assertEqual(self.store.read(USER)['operation'],expected)

    def test_background_unknown_expiry_and_new_owner_activity_never_queue_a_future_stop(self):
        consent,requested=self.request()
        for state in ('busy','unknown'):
            self.assertEqual(self.probe(consent,requested,state),{'action':'wait'})
            self.assertIsNone(self.store.read(USER).get('operation'))
        record=self.store.read(USER);record['requestedAt']+=1;self.store._write_record(record)
        with patch.object(self.store.azure,'command',side_effect=AssertionError('New owner activity invalidates queued consent')):
            self.assertEqual(self.manager.owner_probe(USER,consent,requested),{'action':'wait'})
        record['requestedAt']=requested;self.store._write_record(record)
        self.f.s.now=consent['expiresAtUs']
        with patch.object(self.store.azure,'command',side_effect=AssertionError('Expired consent must not reach guest')):
            self.assertEqual(self.manager.owner_probe(USER,consent,requested),{'action':'wait'})

    def test_activity_during_probe_prevents_claiming_ticket(self):
        consent,requested=self.request()
        def activity():
            record=self.store.read(USER);record['requestedAt']+=1;self.store._write_record(record)
        self.assertEqual(self.probe(consent,requested,after=activity),{'action':'wait'})
        self.assertIsNone(self.store.read(USER).get('operation'))

    def test_foreign_owner_and_busy_worker_cannot_start_another_attempt(self):
        self.manager._submit.return_value=False
        self.assertEqual(self.f.entry.owner_stop(OWNER)['action'],'busy')
        self.manager._submit.reset_mock()
        self.store.verify.identity.return_value=(WORKSPACE,'foreign@example.invalid')
        with self.assertRaises(BillingStateError):self.f.entry.owner_stop(OWNER)
        self.manager._submit.assert_not_called()


if __name__=='__main__':unittest.main()
