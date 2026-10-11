"""Display evidence is fresh and scoped, with no authority over safe shutdown."""
from copy import deepcopy
from unittest.mock import patch
import unittest

import test_workspace_billing_lifecycle as fixtures
from test_workspace_billing import USER
from workspace_idle_observation import MAX_AGE_US,read,save,report
from workspace_billing import BillingStateError


class IdleObservationTests(unittest.TestCase):
    def setUp(self):
        self.f=fixtures.LifecycleTests();self.addCleanup(self.f.doCleanups);self.f.setUp()
        self.c=self.f.store;self.f.probe_state='busy'

    def probe(self):return self.f.lifecycle.probe(USER)
    def read(self):return read(self.c.read(USER),self.f.now)

    def test_lifecycle_records_busy_reason_without_starting_stop_or_changing_money(self):
        before=deepcopy(self.c.read(USER)['billing'])
        self.assertEqual(self.probe(),{'action':'wait'})
        self.assertEqual(self.read(),dict(blocker='editor',observedAtUs=str(self.f.now)))
        self.assertEqual(self.c.read(USER)['billing'],before)
        self.assertIsNone(self.c.read(USER).get('operation'))
        self.assertFalse(self.f.posts)

    def test_restart_preserves_snapshot_but_expiry_future_clock_or_changed_identity_invalidates(self):
        self.probe();original=self.c.read(USER)
        self.f.restart();self.assertEqual(self.read()['blocker'],'editor')
        self.assertEqual(read(original,self.f.now+MAX_AGE_US+1)['blocker'],'unknown')
        self.assertEqual(read(original,self.f.now-1)['blocker'],'unknown')
        for change in ('generation','boot','requestedAt','previous-stop','operation','policy'):
            record=deepcopy(original)
            if change=='generation':record['generation']+=1
            elif change=='boot':record['billingActivation']['evidence']['bootId']='bc000000-0000-4000-8000-000000000009'
            elif change=='requestedAt':record['requestedAt']+=1
            elif change=='previous-stop':record['billingIdleLast']={'operation':{'id':USER}}
            elif change=='operation':record['operation']={'kind':'billing-idle'}
            else:record['billingIdlePolicy']['revision']+=1
            with self.subTest(change=change):
                self.assertEqual(read(record,self.f.now),dict(blocker='unknown',observedAtUs=None))

    def test_unknown_report_or_failed_probe_replaces_old_clear_or_busy_message(self):
        self.probe();self.f.probe_state='unknown';self.f.now+=1
        self.probe();self.assertEqual(self.read(),dict(blocker='unknown',observedAtUs=None))
        self.f.probe_state='busy';self.f.now+=1;self.probe()
        with patch.object(self.c.azure,'command',side_effect=TimeoutError('guest unavailable')):
            with self.assertRaises(TimeoutError):self.probe()
        self.assertEqual(self.read(),dict(blocker='unknown',observedAtUs=None))

    def test_snapshot_write_cannot_replace_newer_financial_state_or_newer_observation(self):
        before=self.c.read(USER);selected=self.f.lifecycle.idle_policies.read(USER)
        self.f.now+=1000;self.f.meter.tick(USER)
        money=deepcopy(self.c.read(USER)['billing'])
        editor=dict(schemaVersion=1,state='busy',blocker='editor')
        self.assertTrue(save(self.c,before,selected,editor,self.f.now))
        self.assertEqual(self.c.read(USER)['billing'],money)
        self.assertFalse(save(self.c,before,selected,dict(schemaVersion=1,state='idle',blocker='none'),self.f.now-1))
        self.assertEqual(self.read()['blocker'],'editor')

    def test_record_change_during_probe_discards_result(self):
        def change():
            current=self.c.read(USER);current['requestedAt']+=1;self.c._write_record(current)
        self.f.after_probe=change
        self.probe();self.assertNotIn('billingIdleObservation',self.c.read(USER))
        self.assertEqual(self.read()['blocker'],'unknown')

    def test_failed_display_write_does_not_block_independent_idle_handoff(self):
        self.f.probe_state='idle';write=self.c._write_record
        def failing(record):
            if 'billingIdleObservation' in record:raise OSError('display storage failed')
            return write(record)
        with patch.object(self.c,'_write_record',side_effect=failing):
            self.assertEqual(self.probe(),{'action':'holding'})
        self.assertEqual(self.c.read(USER)['operation']['phase'],'holding')

    def test_report_rejects_false_idle_unknown_and_private_fields(self):
        for value in (dict(schemaVersion=True,state='idle',blocker='none'),dict(schemaVersion=1,state='idle',blocker='background'),
                dict(schemaVersion=1,state='busy',blocker='none'),dict(schemaVersion=1,state='unknown',blocker='editor'),
                dict(schemaVersion=1,state='idle',blocker='none',path='private')):
            with self.assertRaises(BillingStateError):report(value)


if __name__=='__main__':unittest.main()
