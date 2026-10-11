from copy import deepcopy
import unittest

from workspace_idle_usage import observe,acknowledge,checkpoint,MAX_GAP_MS


class IdleUsageTests(unittest.TestCase):
    def setUp(self):
        self.args=dict(scope='deployment:owner:boot',selected=dict(revision=2,intervalMs=60000),activity_key='a'*64,
                       now_ms=100000,minimum_idle_ms=3600000,quiet=True)

    def step(self,previous,elapsed,**changes):
        return observe(previous,**(self.args|dict(now_ms=100000+elapsed,minimum_idle_ms=3600000+elapsed)|changes))

    def test_existing_local_idle_cannot_backdate_global_proof_and_each_interval_warns_once(self):
        state,event=self.step(None,0);self.assertIsNone(event)
        state,event=self.step(state,59999);self.assertIsNone(event)
        state,event=self.step(state,60000);self.assertEqual(event['bucket'],1)
        self.assertEqual(event['idleForMs'],60000)
        state=acknowledge(state,event)
        self.assertEqual(checkpoint(state),state)
        state,event=self.step(state,90000);self.assertIsNone(event)
        state,event=self.step(state,120000);self.assertEqual(event['bucket'],2)
        self.assertEqual(acknowledge(state,event)['acknowledgedBucket'],2)

    def test_lost_notice_reply_retries_same_episode_bucket_and_stale_ack_cannot_advance(self):
        state,_=self.step(None,0);state,first=self.step(state,60000)
        state,second=self.step(state,61000)
        self.assertEqual(first['episode'],second['episode']);self.assertEqual(first['bucket'],second['bucket'])
        with self.assertRaises(ValueError):acknowledge(state,first)
        self.assertEqual(acknowledge(state,second)['acknowledgedBucket'],1)
        for changes in (dict(episode='b'*64),dict(bucket=True),dict(revision=True),dict(bucket=2)):
            with self.assertRaises(ValueError):acknowledge(state,second|changes)

    def test_background_work_unknown_state_activity_and_another_editor_restart_interval(self):
        for changes in (dict(quiet=False),dict(activity_key='b'*64),dict(minimum_idle_ms=0),dict(scope='deployment:owner:new-boot')):
            with self.subTest(changes=changes):
                state,_=self.step(None,0);state,event=self.step(state,60000,**changes)
                self.assertIsNone(event)
                state,event=self.step(state,60001)
                self.assertIsNone(event)

    def test_long_observation_gap_and_backward_clock_cannot_be_counted(self):
        state,_=self.step(None,0)
        resumed,event=self.step(state,MAX_GAP_MS+1)
        self.assertIsNone(event);self.assertNotEqual(resumed['episode'],state['episode'])
        previous,event=self.step(state,-1)
        self.assertIsNone(previous);self.assertIsNone(event)

    def test_new_policy_applies_prospectively_and_same_version_cannot_change(self):
        state,_=self.step(None,0)
        revised,event=self.step(state,60000,selected=dict(revision=3,intervalMs=30000))
        self.assertIsNone(event);self.assertNotEqual(revised['episode'],state['episode'])
        revised,event=self.step(revised,90000,selected=dict(revision=3,intervalMs=30000))
        self.assertEqual(event['bucket'],1)
        for selected in (dict(revision=1,intervalMs=60000),dict(revision=2,intervalMs=30000)):
            with self.assertRaises(ValueError):self.step(state,60000,selected=selected)

    def test_partial_or_tampered_saved_state_starts_a_new_observation_window(self):
        original,_=self.step(None,0)
        for changes in (dict(acknowledgedBucket=10),dict(schemaVersion=True),dict(lastMs=-1),dict(episode='unknown'),dict(extra=True)):
            current,event=self.step(original|changes,60000)
            self.assertIsNone(event);self.assertNotEqual(current['episode'],original['episode'])

    def test_bad_inputs_never_produce_evidence(self):
        for changes in (dict(quiet='idle'),dict(now_ms=True),dict(minimum_idle_ms=-1),dict(activity_key='bad'),
                        dict(selected=dict(revision=True,intervalMs=60000)),dict(selected=dict(revision=1,intervalMs=0))):
            with self.subTest(changes=changes),self.assertRaises(ValueError):self.step(None,0,**changes)


if __name__=='__main__':unittest.main()
