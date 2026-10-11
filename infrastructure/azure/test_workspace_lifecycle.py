import json
from datetime import datetime,timezone
from pathlib import Path
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock,patch

from workspace_control import Azure,Control,Fault
from workspace_target import target
from workspace_lifecycle import IDLE_SECONDS,hold_script
from test_workspace_control import configuration,USER,OTHER,EMAIL,TOKEN
import idle_guard


def record(uid=USER,*,sleeping=False):
    return {'userId':uid,'email':EMAIL,'workspaceId':OTHER,'vmName':'editorlm-ws-77000000',
            'computeOwnerId':USER,'bridgeKeyHash':'a'*64,'status':'pending' if sleeping else 'ready',
            'lifecycle':'sleeping' if sleeping else 'active','bootstrapped':True,
            'computeReserved':not sleeping,'requestedAt':0,'idleEligibleSince':0,
            'url':'https://editorlm--my-workspace--owner.workspaces.editorlm.com/'}


class LifecycleTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.azure,self.coder,self.verify=Mock(),Mock(),Mock()
        self.verify.identity.return_value=(USER,EMAIL)
        def coder_call(method,path,*_):
            if path.startswith('/workspaces/'):
                return {'id':OTHER,'owner_id':OTHER,'name':'my-workspace','last_used_at':datetime.fromtimestamp(time.time()-7200,timezone.utc).isoformat(),'latest_build':{'id':OTHER}}
            if path.startswith('/users/'):
                return {'id':OTHER,'email':EMAIL,'status':'active','login_type':'oidc'}
            return [{'agents':[{'status':'connected','apps':[{'slug':'editorlm','health':'healthy'}]}]}]
        self.coder.call.side_effect=coder_call
        self.azure.power.return_value='running'
        self.c=Control(configuration(),self.tmp.name,verifier=self.verify,azure=self.azure,coder=self.coder)
        self.c.executor.shutdown();self.c.executor=Mock()
        self.c.lifecycle_manager.executor.shutdown();self.c.lifecycle_manager.executor=Mock()
        self.c.lifecycle_manager.executor.submit.return_value.done.return_value=False
        self.c.save(record())
    def tearDown(self):self.tmp.cleanup()
    def grant(self):
        self.assertTrue(self.c.lifecycle_manager.request(self.c.read(USER)))
        args=self.c.lifecycle_manager.executor.submit.call_args.args
        ticket=args[2]
        r=self.c.read(USER);path=self.c.lifecycle_manager.folder/(r['idleTicket']+'.json')
        grant=json.loads(path.read_text());grant['launchReady']=True
        self.c.lifecycle_manager.save_ticket(r['idleTicket'],grant)
        return ticket

    def test_busy_and_unknown_guests_never_stop_and_do_not_destroy_records(self):
        for state in ('busy','unknown'):
            self.c.save(record());ticket=self.grant()
            self.assertEqual(self.c.lifecycle_manager.confirm(ticket,state),{'decision':'cancel'})
            self.azure.deallocate.assert_not_called()
            self.assertEqual(self.c.read(USER)['lifecycle'],'active')
            self.assertEqual(self.c.read(USER)['bridgeKeyHash'],'a'*64)

    def test_new_user_entry_cancels_the_pending_idle_lease(self):
        ticket=self.grant()
        pending=self.c.prepare(TOKEN)
        self.assertEqual(pending['status'],'pending')
        self.assertEqual(self.c.lifecycle_manager.confirm(ticket,'held'),{'decision':'cancel'})
        self.azure.deallocate.assert_not_called()

    def test_commit_is_idempotent_and_stopping_login_waits(self):
        ticket=self.grant()
        self.assertEqual(self.c.lifecycle_manager.confirm(ticket,'held'),{'decision':'commit'})
        stop_submits=self.c.lifecycle_manager.executor.submit.call_count
        self.assertEqual(self.c.lifecycle_manager.confirm(ticket,'held'),{'decision':'commit'})
        self.assertEqual(self.c.lifecycle_manager.executor.submit.call_count,stop_submits)
        pending=self.c.prepare(TOKEN)
        self.assertEqual(pending['status'],'pending');self.assertNotIn('url',pending)
        self.assertTrue(self.c.read(USER)['wakeRequested'])

    def test_power_waits_for_azure_launch_acknowledgement(self):
        ticket=self.grant();r=self.c.read(USER)
        path=self.c.lifecycle_manager.folder/(r['idleTicket']+'.json')
        grant=json.loads(path.read_text());grant['launchReady']=False
        self.c.lifecycle_manager.save_ticket(r['idleTicket'],grant)
        with self.assertRaises(Fault):self.c.lifecycle_manager.confirm(ticket,'held')
        self.assertEqual(self.c.read(USER)['lifecycle'],'holding')
        self.azure.deallocate.assert_not_called()

    def test_replayed_committed_callback_cannot_fence_or_stop_a_woken_guest(self):
        ticket=self.grant();self.c.lifecycle_manager.confirm(ticket,'held')
        r=self.c.read(USER);r.update(lifecycle='starting');self.c.save(r)
        submits=self.c.lifecycle_manager.executor.submit.call_count
        self.assertEqual(self.c.lifecycle_manager.confirm(ticket,'held'),{'decision':'cancel'})
        self.assertEqual(self.c.lifecycle_manager.executor.submit.call_count,submits)
        self.assertEqual(self.c.read(USER)['lifecycle'],'starting')

    def test_committed_ticket_survives_crash_before_record_update(self):
        ticket=self.grant();r=self.c.read(USER)
        grant_path=self.c.lifecycle_manager.folder/(r['idleTicket']+'.json')
        grant=json.loads(grant_path.read_text());grant['state']='committed'
        self.c.lifecycle_manager.save_ticket(r['idleTicket'],grant)
        self.assertEqual(self.c.lifecycle_manager.confirm(ticket,'held'),{'decision':'commit'})
        self.assertEqual(self.c.read(USER)['lifecycle'],'stopping')
        self.c.lifecycle_manager.executor.submit.assert_called()

    def test_confirmed_deallocation_releases_compute_but_retains_binding(self):
        ticket=self.grant();self.c.lifecycle_manager.confirm(ticket,'held')
        self.c.lifecycle_manager.stop(USER)
        self.azure.deallocate.assert_called_once()
        self.azure.resize_sleeping.assert_called_once()
        saved=self.c.read(USER)
        self.assertEqual(saved['lifecycle'],'sleeping');self.assertFalse(saved['computeReserved'])
        self.assertEqual(saved['workspaceId'],OTHER);self.assertEqual(saved['bridgeKeyHash'],'a'*64)

    def test_uncertain_power_operation_stays_reserved_and_never_reports_ready(self):
        ticket=self.grant();self.c.lifecycle_manager.confirm(ticket,'held')
        self.azure.deallocate.side_effect=Fault('provider_unavailable')
        self.c.lifecycle_manager.stop(USER)
        self.assertEqual(self.c.read(USER)['lifecycle'],'stopping')
        self.assertTrue(self.c.read(USER)['computeReserved'])
        self.assertNotIn('url',self.c.prepare(TOKEN))

    def test_twenty_reserved_slots_queue_the_twenty_first_without_starting(self):
        self.c.save(record(sleeping=True))
        for n in range(2,22):
            uid=f'77000000-0000-4000-8000-{n:012d}';self.c.save(record(uid))
        result=self.c.prepare(TOKEN)
        self.assertEqual(result['reason'],'capacity');self.assertEqual(result['status'],'pending')
        self.c.executor.submit.assert_not_called()
        self.assertFalse(self.c.read(USER)['computeReserved'])
        # Free one slot; the same account/key resumes instead of creating a new environment.
        freed=self.c.read('77000000-0000-4000-8000-000000000002');freed['computeReserved']=False;freed['lifecycle']='sleeping';self.c.save(freed)
        self.c.prepare(TOKEN);self.c.executor.submit.assert_called_once()
        self.assertTrue(self.c.read(USER)['computeReserved'])

    def test_fifty_saved_records_are_separate_from_active_compute(self):
        self.c.save(record(sleeping=True))
        for n in range(2,51):
            self.c.save(record(f'77000000-0000-4000-8000-{n:012d}',sleeping=True))
        self.c.prepare(TOKEN)
        self.assertEqual(len(self.c.records()),50)
        self.c.executor.submit.assert_called_once()
        self.verify.identity.return_value=('77000000-0000-4000-8000-000000000051',EMAIL)
        with self.assertRaises(Fault):self.c.prepare(TOKEN)

    def test_power_and_editor_health_gate_resume_without_cached_url(self):
        self.azure.power.return_value='deallocated'
        result=self.c.prepare(TOKEN)
        self.assertEqual(result['status'],'pending');self.assertNotIn('url',result)
        self.c.executor.submit.assert_called_once()

    def test_other_owner_and_expired_or_unknown_ticket_fail_closed(self):
        with self.assertRaises(Fault):self.c.lifecycle_manager.confirm('b'*43,'held')
        ticket=self.grant();r=self.c.read(USER);r['workspaceId']=USER;self.c.save(r)
        with self.assertRaises(Fault):self.c.lifecycle_manager.confirm(ticket,'held')
        self.azure.deallocate.assert_not_called()


class GuestGuardTests(unittest.TestCase):
    def fake_path(self):
        path=Mock();path.parent=idle_guard.ROOT;path.is_symlink.return_value=False
        path.stat.return_value=SimpleNamespace(st_uid=0,st_mode=0o600)
        path.read_text.return_value=json.dumps({'ticket':TOKEN,'expiresAt':time.time()+300})
        return path
    def test_quiet_cpu_work_and_unknown_work_are_retained_without_freezing(self):
        for state in ('busy','unknown'):
            with patch.object(idle_guard,'workload_state',return_value=state),patch.object(idle_guard,'freeze') as freeze,patch.object(idle_guard,'callback') as callback:
                idle_guard._hold(self.fake_path())
                freeze.assert_not_called();callback.assert_called_once_with(TOKEN,state)
    def test_separate_user_scheduler_is_not_assumed_inactive(self):
        with patch.object(idle_guard,'trusted',return_value=True):
            self.assertEqual(idle_guard.role('/usr/lib/systemd/systemd',['systemd','--user'],1,2,3),'work')

    def test_partial_freeze_failure_releases_both_units(self):
        with patch.object(idle_guard.subprocess,'run',side_effect=[None,RuntimeError('freeze failed')]),patch.object(idle_guard,'thaw') as thaw:
            with self.assertRaises(RuntimeError):idle_guard.freeze()
        thaw.assert_called_once()

    def test_job_racing_the_barrier_is_thawed_before_a_network_callback(self):
        order=[]
        with patch.object(idle_guard,'workload_state',side_effect=['idle','busy']),patch.object(idle_guard,'freeze'),patch.object(idle_guard,'thaw',side_effect=lambda:order.append('thaw')),patch.object(idle_guard,'callback',side_effect=lambda *_:order.append('callback')):
            idle_guard._hold(self.fake_path())
        self.assertEqual(order,['thaw','callback'])
    def test_helper_contains_only_fixed_product_paths_not_caller_commands(self):
        script=hold_script(TOKEN,time.time()+300)
        self.assertIn('systemd-run',script)
        self.assertIn('VSCODE_AGENT_HOST_SOCKET_PATH=',script)
        self.assertNotIn('rm -rf',script)
        with self.assertRaises(ValueError):hold_script('arbitrary command',time.time()+300)


class PowerBoundaryTests(unittest.TestCase):
    def vm(self):
        return {'tags':{'ownerId':USER,'workspaceId':OTHER},'properties':{'hardwareProfile':{'vmSize':'Standard_D2as_v5'},'storageProfile':{'osDisk':{'id':'os'},'dataDisks':[{'id':'documents'}]},'provisioningState':'Succeeded'}}
    def test_verified_owner_binding_accepts_only_the_two_proven_identity_domains(self):
        for tag in (USER, OTHER, '77000000-0000-4000-8000-000000000003'):
            with self.subTest(tag=tag), tempfile.TemporaryDirectory() as directory:
                azure, coder = Mock(), Mock()
                vm=self.vm();vm['tags']['ownerId']=tag;azure.vm.return_value=(200,{},vm)
                coder.call.side_effect=[{'id':OTHER,'name':'my-workspace','owner_id':OTHER},
                    {'id':OTHER,'email':EMAIL,'status':'active','login_type':'oidc'}]
                c=Control(configuration(),directory,azure=azure,coder=coder,verifier=Mock())
                r=record();r.pop('computeOwnerId');c.save(r)
                try:
                    if tag in (USER,OTHER):
                        c.verified_workspace(r)
                        self.assertEqual(c.read(USER)['computeOwnerId'],tag)
                    else:
                        with self.assertRaises(Fault):c.verified_workspace(r)
                        self.assertNotIn('computeOwnerId',c.read(USER))
                        azure.owned_vm.assert_not_called()
                finally:c.executor.shutdown();c.lifecycle_manager.executor.shutdown()

    def test_bound_coder_owner_cannot_be_replaced_by_another_tag(self):
        a=object.__new__(Azure);vm=self.vm();vm['tags']['ownerId']=USER
        a.vm=Mock(return_value=(200,{},vm));r=record();r['computeOwnerId']=OTHER
        with self.assertRaises(Fault):a.owned_vm(r)
        vm['tags']['ownerId']=OTHER
        self.assertIs(a.owned_vm(r),vm)

    def test_deallocation_is_owner_bound_and_never_deletes_a_disk(self):
        a=object.__new__(Azure);a.owned_vm=Mock(return_value=self.vm());a.power=Mock(return_value='deallocated');a.call=Mock(return_value=(202,{},{}))
        a.scope=target().scope
        a.deallocate(record());a.owned_vm.assert_called_once();self.assertEqual(a.call.call_args.args[0],'POST');self.assertIn('/deallocate?',a.call.call_args.args[1]);self.assertNotIn('/disks/',a.call.call_args.args[1])
    def test_resize_requires_sleep_and_patches_only_hardware(self):
        a=object.__new__(Azure);a.power=Mock(return_value='running');a.call=Mock()
        a.scope=target().scope
        with self.assertRaises(Fault):a.resize_sleeping(record())
        a.call.assert_not_called()
        a.power.return_value='deallocated'
        before=self.vm();before['properties']['hardwareProfile']['vmSize']='Standard_D4as_v5';after=self.vm()
        a.owned_vm=Mock(side_effect=[before,after]);a.call.return_value=(202,{},{})
        a.resize_sleeping(record());self.assertEqual(a.call.call_args.args[2],{'properties':{'hardwareProfile':{'vmSize':'Standard_D2as_v5'}}})

if __name__=='__main__':unittest.main()
