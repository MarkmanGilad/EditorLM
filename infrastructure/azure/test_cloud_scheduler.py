"""Durable scheduling and actual signed preparation; no live provider access."""
import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import Mock

from cloud_release_installer import save_json
from cloud_release_scheduler import tick, INTERVAL, MAX_BACKOFF

VM='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'


class SchedulerTests(unittest.TestCase):
    def setUp(self):
        self.folder=Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.runtime=self.folder/'runtime';self.runtime.mkdir(mode=0o700)
        self.root=self.folder/'software';self.root.mkdir()
        self.state=self.folder/'trust';self.state.mkdir(mode=0o700)
        self.config=self.runtime/'configuration.json'
        save_json(self.config,{'vmId':VM,'generation':1})
        self.now=100000
        self.boot=VM
        self.prepare=Mock(return_value={'status':'prepared','ticket':'never-report-this'})

    def run_tick(self,**extra):
        options=dict(runtime=self.runtime,software_root=self.root,release_state=self.state,
                     preparer=self.prepare,clock=lambda:self.now,jitter=lambda:37,boot=lambda:self.boot)
        options.update(extra)
        return tick(self.config,**options)

    def saved(self):
        return json.loads((self.runtime/'schedule/next.json').read_bytes())

    def test_start_check_then_thirty_minutes_with_jitter_without_mutating_user_state(self):
        personal=self.folder/'personal';personal.write_bytes(b'preserve existing work')
        self.assertEqual(self.run_tick(),{'status':'prepared'})
        saved=self.saved();self.assertEqual(saved['nextCheckAt'],self.now+INTERVAL+37)
        self.assertEqual(saved['failures'],0)
        self.assertNotIn('ticket',json.dumps(saved))
        self.assertEqual(self.run_tick(),{'status':'scheduled'})
        self.prepare.assert_called_once()
        self.now=saved['nextCheckAt']
        self.assertEqual(self.run_tick(),{'status':'prepared'})
        self.assertEqual(self.prepare.call_count,2)
        self.assertEqual(personal.read_bytes(),b'preserve existing work')

    def test_failures_back_off_and_never_reset_the_pending_preparation(self):
        attempt=self.runtime/'attempt.json';attempt.write_bytes(b'{"opaque":"retain"}')
        self.prepare.side_effect=RuntimeError('private-token-and-signed-url')
        for number in range(1,21):
            self.assertEqual(self.run_tick(),{'status':'retry_wait'})
            saved=self.saved()
            self.assertEqual(saved['nextCheckAt']-self.now,min(MAX_BACKOFF,INTERVAL*2**(min(number,16)-1))+37)
            self.assertEqual(saved['failures'],min(number,16))
            self.assertNotIn('private-token',json.dumps(saved))
            self.assertEqual(attempt.read_bytes(),b'{"opaque":"retain"}')
            self.assertEqual(self.run_tick(),{'status':'scheduled'})
            self.now=saved['nextCheckAt']
        self.prepare.side_effect=None
        self.assertEqual(self.run_tick(),{'status':'prepared'})
        self.assertEqual(self.saved()['failures'],0)
        self.assertEqual(self.saved()['nextCheckAt']-self.now,INTERVAL+37)

    def test_interrupted_process_has_already_reserved_retry_time(self):
        self.prepare.side_effect=KeyboardInterrupt()
        with self.assertRaises(KeyboardInterrupt):self.run_tick()
        self.assertEqual(self.saved()['status'],'attempting')
        self.prepare.side_effect=None
        self.assertEqual(self.run_tick(),{'status':'scheduled'})
        self.prepare.assert_called_once()
        self.now=self.saved()['nextCheckAt']
        self.assertEqual(self.run_tick(),{'status':'prepared'})

    def test_restart_respects_durable_schedule_and_changed_generation_is_refused(self):
        self.run_tick();self.prepare.reset_mock()
        self.assertEqual(self.run_tick(),{'status':'scheduled'})
        save_json(self.config,{'vmId':VM,'generation':2})
        with self.assertRaisesRegex(ValueError,'maintenance_schedule_invalid'):self.run_tick()
        self.prepare.assert_not_called()
        self.assertEqual(self.saved()['binding']['generation'],1)

    def test_clock_rollback_and_untrusted_saved_schedule_cannot_trigger_work(self):
        self.run_tick();self.prepare.reset_mock();self.now-=1
        self.assertEqual(self.run_tick(),{'status':'clock_wait'})
        self.prepare.assert_not_called()
        self.now+=1
        path=self.runtime/'schedule/next.json';saved=self.saved()
        for changes in ({'nextCheckAt':saved['checkedAt']+1},{'failures':True},{'nextCheckAt':float('inf')},{'status':'complete'}):
            with self.subTest(changes=changes):
                save_json(path,{**saved,**changes})
                with self.assertRaises(ValueError):self.run_tick()
                self.prepare.assert_not_called()
        save_json(path,saved)

    def test_no_invalid_result_or_jitter_is_recorded_as_success(self):
        with self.assertRaises(ValueError):self.run_tick(jitter=lambda:301)
        self.prepare.assert_not_called()
        self.prepare.return_value={'status':'activated'}
        self.assertEqual(self.run_tick(),{'status':'retry_wait'})
        self.assertEqual(self.saved()['status'],'attempting')

    def test_normal_boot_rechecks_but_reboot_cannot_reset_failure_backoff(self):
        self.run_tick()
        self.boot='cccccccc-cccc-4ccc-8ccc-cccccccccccc'
        self.assertEqual(self.run_tick(),{'status':'prepared'})
        self.assertEqual(self.prepare.call_count,2)
        self.now=self.saved()['nextCheckAt']
        self.prepare.side_effect=RuntimeError('offline')
        self.assertEqual(self.run_tick(),{'status':'retry_wait'})
        self.boot=VM
        self.assertEqual(self.run_tick(),{'status':'scheduled'})
        self.assertEqual(self.prepare.call_count,3)

    def test_durability_failure_prevents_provider_work(self):
        from unittest.mock import patch
        with patch('cloud_release_scheduler.save_json',side_effect=OSError('disk full')):
            with self.assertRaises(OSError):self.run_tick()
        self.prepare.assert_not_called()


class SignedPreparationScheduleTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from test_cloud_guest import GuestPreparationTests
        GuestPreparationTests.setUpClass()

    def setUp(self):
        from test_cloud_guest import GuestPreparationTests
        self.g=GuestPreparationTests();self.g.setUp();self.addCleanup(self.g.tearDown)
        self.now=time.time()
        self.g.c.updates.clock=lambda:self.now

    def run_tick(self):
        from cloud_release_guest import prepare_guest
        from test_workspace_control import OTHER
        def actual(*args,**kwargs):
            return prepare_guest(*args,**kwargs,api=self.g.api,blob_session=self.g.blobs,machine_id=lambda:OTHER)
        return tick(self.g.config_path,runtime=self.g.runtime,software_root=self.g.f.root,
                    release_state=self.g.f.state,preparer=actual,clock=lambda:self.now,jitter=lambda:0,boot=lambda:VM)

    def test_real_signed_preparation_is_scheduled_without_activation(self):
        from test_workspace_control import USER
        before={str(p):p.read_bytes() for p in self.g.f.root.rglob('*') if p.is_file()}
        self.assertEqual(self.run_tick(),{'status':'prepared'})
        record=self.g.c.read(USER)
        self.assertEqual(record['operation']['phase'],'prepared')
        self.assertFalse(record['operation']['activationStarted'])
        self.assertFalse(self.g.c.updates.blocks_editor(record))
        self.g.http.reset_mock();self.g.blobs.reset_mock()
        self.assertEqual(self.run_tick(),{'status':'scheduled'})
        self.g.http.post.assert_not_called();self.g.blobs.get.assert_not_called()
        for path,data in before.items():self.assertEqual(Path(path).read_bytes(),data)
        for path,data in self.g.f.personal.items():self.assertEqual(Path(path).read_bytes(),data)
        self.assertFalse((self.g.f.state/'watermark.json').exists())
        created=[p for p in self.g.f.root.rglob('*') if p.is_file() and str(p) not in before]
        self.assertTrue(created)
        self.assertTrue(all(p.is_relative_to(self.g.f.root/'.release-cache') for p in created))

    def test_lost_prepared_acknowledgement_recovers_same_signed_attempt(self):
        from test_workspace_control import USER
        self.g.lose=('update-report','prepared')
        self.assertEqual(self.run_tick(),{'status':'retry_wait'})
        attempt=json.loads((self.g.runtime/'attempt.json').read_bytes())
        self.assertEqual(attempt['pendingReport']['phase'],'prepared')
        self.now+=INTERVAL
        self.assertEqual(self.run_tick(),{'status':'prepared'})
        recovered=json.loads((self.g.runtime/'attempt.json').read_bytes())
        self.assertEqual(recovered['ticket'],attempt['ticket'])
        self.assertNotIn('pendingReport',recovered)
        self.assertEqual(self.g.c.read(USER)['operation']['reportNumber'],2)
        self.assertFalse(self.g.c.read(USER)['operation']['activationStarted'])


if __name__=='__main__':unittest.main()
