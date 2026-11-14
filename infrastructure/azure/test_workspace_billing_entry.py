"""Authenticated entry with real signed activation and durable credit records."""
from concurrent.futures import Future
from copy import deepcopy
import hashlib
import threading
import unittest
from unittest.mock import Mock, patch

import test_workspace_billing_activation as activation
from test_workspace_billing import USER, WORKSPACE, INSTANCE, HOUR_US
from test_workspace_billing_provisioning import EMAIL, AGENT
from test_workspace_registration import OWNER
from workspace_billing import BillingStateError
from workspace_billing_entry import BillingEntry
from workspace_billing_lifecycle import BillingLifecycle
from workspace_control import Control, Fault


class EntryDiagnosticTests(unittest.TestCase):
    def test_terminal_coder_failure_is_reported_but_pending_build_can_continue(self):
        entry=object.__new__(BillingEntry)
        entry.release_unused=Mock()
        entry._diagnostic=Mock()
        for code in ('coder_member_creation_failed', 'coder_member_activation_failed',
                     'coder_owner_inactive', 'coder_workspace_build_failed'):
            with self.subTest(code=code):
                entry.advance=Mock(side_effect=Fault(code))
                self.assertEqual(entry.run('user','email','private-token'),
                                 {'action':'failed','reason':'coder-setup-failed'})
        entry.advance=Mock(side_effect=Fault('coder_workspace_build_pending'))
        self.assertEqual(entry.run('user','email','private-token'),{'action':'wait'})

    def test_failed_bootstrap_receipt_is_not_reported_as_progress(self):
        entry=object.__new__(BillingEntry)
        entry.release_unused=Mock()
        entry._diagnostic=Mock()
        entry.advance=Mock(side_effect=ValueError('workspace_bootstrap_receipt_invalid'))
        self.assertEqual(entry.run('user','email','private-token'),
                         {'action':'failed','reason':'bootstrap-setup-failed'})

    def test_request_failure_is_redacted_and_preserves_the_original_exception(self):
        import contextlib,io
        entry=object.__new__(BillingEntry)
        error=ValueError('private-request-token')
        entry._prepare=Mock(side_effect=error)
        output=io.StringIO()
        with contextlib.redirect_stdout(output):
            with self.assertRaises(ValueError) as raised:
                entry.prepare('private-request-token')
        self.assertIs(raised.exception,error)
        self.assertIn('EDITORLM_ENTRY_DIAGNOSTIC=',output.getvalue())
        self.assertNotIn('private-request-token',output.getvalue())

    def test_failed_release_installation_is_not_reported_as_progress(self):
        from cloud_release_contract import ReleaseError
        entry=object.__new__(BillingEntry)
        entry.release_unused=Mock()
        entry._diagnostic=Mock()
        entry.advance=Mock(side_effect=ReleaseError('release_installation_failed'))
        self.assertEqual(entry.run('user','email','private-token'),
                         {'action':'failed','reason':'software-setup-failed'})

    def test_worker_failure_redacts_tokens_and_still_releases_unused_slot(self):
        import contextlib,io
        entry=object.__new__(BillingEntry)
        entry.advance=Mock(side_effect=ValueError('private-bearer-token'))
        entry.release_unused=Mock()
        output=io.StringIO()
        with contextlib.redirect_stdout(output):
            self.assertEqual(entry.run('user','email','private-bearer-token'),{'action':'wait'})
        entry.release_unused.assert_called_once_with('user','email')
        self.assertIn('EDITORLM_ENTRY_DIAGNOSTIC=',output.getvalue())
        self.assertNotIn('private-bearer-token',output.getvalue())


class EntryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls): activation.ActivationTests.setUpClass()

    def setUp(self):
        self.a = activation.ActivationTests(); self.addCleanup(self.a.doCleanups); self.a.setUp()
        self.s = self.a.s; self.store = self.s.store
        self.store.jobs = {}; self.store.active_limit = 1
        self.future = Future()
        self.store.executor = Mock(); self.store.executor.submit.return_value = self.future
        record = self.store.read(USER)
        record.update(computeReserved=False, lifecycle='pending',
                      bridgeKeyHash=hashlib.sha256(record['key'].encode()).hexdigest())
        self.store._write_record(record)
        self.release = {'configuration': self.s.release_configuration, 'manifest': self.s.raw,
                        'keyring': self.s.f.keyring, 'delivery': None}
        self.entry = BillingEntry(self.store, self.s.provisioner, self.release)
        self.store.billing_entry = self.entry

    def prepare(self): return Control.prepare(self.store, OWNER)

    def growth_fixture(self):
        import base64,json,re
        from datetime import datetime,timezone
        from workspace_filesystem_growth import GIB,grow
        s=self.s
        s.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/deallocated'}]
        s.now+=100
        self.assertEqual(s.provisioner.power.tick(USER)['action'],'closed')
        record=self.store.read(USER);record.update(lifecycle='sleeping',bootstrapped=False)
        self.store._write_record(record)
        s.registry.offer['disk_gib']=48
        self.disk_patches=[];self.filesystem_resizes=[];self.fs_journal=None;self.growth_requests=[]
        self.fs_geometry=dict(filesystemUuid=record['filesystemUuid'],blockSize=4096,
            blockCount=16*GIB//4096,deviceBytes=48*GIB,deviceNumber=1)
        def policy(controller,user,workspace,instance,revision):
            current=s.registry.current
            return {k:current[k] for k in ('controller_id','account_id','workspace_id','instance_id','assignment_id')}|dict(
                binding_revision=revision,plan_id=USER,plan_revision=1,quota_gib=48,registered_disk_gib=48,
                warnings=dict(revision=1,first_percent=80,final_percent=95),
                observed_at=datetime.fromtimestamp(s.now/1e6,timezone.utc).isoformat())
        s.accounts.storage_policy=policy
        def resize(disk,size,request):
            self.disk_patches.append((disk,size,request));s.disk['properties']['diskSizeGB']=size
            raise TimeoutError('synthetic lost disk PATCH reply')
        self.store.azure.grow_billing_disk=resize
        original=self.store.azure.command.side_effect
        def command(name,script):
            if "<<'EDITORLM_FILESYSTEM_GROWTH'" not in script:return original(name,script)
            self.assertEqual(self.a.starts,[])
            value=json.loads(base64.b64decode(re.findall(r"base64.b64decode\('([^']+)'\)",script)[0]))['request']
            self.growth_requests.append(value)
            def save(value):self.fs_journal=deepcopy(value)
            def expand(blocks):self.filesystem_resizes.append(blocks);self.fs_geometry['blockCount']=blocks
            result=grow(value,previous=self.fs_journal,inspect=lambda:dict(self.fs_geometry),resize=expand,save=save)
            return 'EDITORLM_FILESYSTEM_GROWTH='+json.dumps(result)
        self.store.azure.command.side_effect=command

    def test_owner_entry_resumes_lost_bind_and_patch_then_grows_filesystem_before_editor(self):
        self.growth_fixture();self.s.registry.lose=True
        self.assertEqual(self.prepare()['status'],'pending')
        self.assertEqual(self.entry.advance(USER,EMAIL,OWNER),{'action':'wait'})
        self.assertEqual(self.store.read(USER)['operation']['kind'],'billing-disk-grow')
        self.assertEqual(self.disk_patches,[])
        self.future.set_result({'action':'wait'})
        self.assertEqual(self.prepare()['status'],'pending')
        self.assertEqual(self.store.executor.submit.call_count,2)
        self.assertEqual(self.entry.advance(USER,EMAIL,OWNER),{'action':'reconcile'})
        self.assertEqual(self.entry.advance(USER,EMAIL,OWNER),{'action':'wait'})
        self.assertEqual(len(self.disk_patches),1);self.assertEqual(len(self.filesystem_resizes),1)
        self.assertFalse(self.a.permit.exists())
        self.assertEqual(self.entry.advance(USER,EMAIL,OWNER),{'action':'ready'})
        self.assertEqual(self.prepare()['status'],'ready')
        self.assertEqual(len(self.disk_patches),1);self.assertEqual(len(self.filesystem_resizes),1)
        self.assertEqual(self.store.read(USER)['billingDiskGrowth']['receipt']['deviceBytes'],str(48*1073741824))

    def test_scheduler_observes_pending_growth_even_for_archived_workspace(self):
        from workspace_billing_observer import VM_API
        self.growth_fixture()
        record=self.store.read(USER);record.update(lifecycle='archived',vmName=None)
        self.store._write_record(record)
        self.store.azure.responses[self.s.vm_id+VM_API]=(404,None)
        self.s.disk['managedBy']=None;self.s.disk['properties']['diskState']='Unattached'
        self.prepare()
        self.assertEqual(self.entry.advance(USER,EMAIL,OWNER),{'action':'reconcile'})
        manager=self.lifecycle(enabled=False);manager.tick()
        manager._submit.assert_called_once_with(USER,self.s.provisioner.power.tick)
        self.assertEqual(self.s.provisioner.power.tick(USER),{'action':'grown'})
        self.assertEqual(len(self.disk_patches),1);self.assertEqual(self.filesystem_resizes,[])

    def test_combined_tier_purchase_resumes_owner_entry_and_reopens_after_filesystem_verification(self):
        from workspace_billing_provisioning import BillingProvisioner
        self.growth_fixture()
        self.store.configuration['billingMachineSizes']['large']='Standard_D4as_v5'
        self.s.registry.offer['resource']='large'
        self.s.provisioner=BillingProvisioner(self.store,self.s.accounts,clock=lambda:self.s.now)
        self.entry.p=self.s.provisioner
        resized=[]
        def resize(name,size,request):
            resized.append(request);self.s.vm['properties']['hardwareProfile']['vmSize']=size
            raise TimeoutError('synthetic lost VM resize reply')
        self.store.azure.resize_billing_vm=resize
        self.assertEqual(self.prepare()['status'],'pending')
        self.assertEqual(self.entry.advance(USER,EMAIL,OWNER),{'action':'reconcile'})
        self.assertEqual(self.store.read(USER)['operation']['kind'],'billing-compute-change')
        self.future.set_result({'action':'wait'})
        self.assertEqual(self.prepare()['status'],'pending')
        self.assertEqual(self.store.executor.submit.call_count,2)
        manager=self.lifecycle(enabled=False);manager.tick()
        manager._submit.assert_called_once_with(USER,self.s.provisioner.power.tick)
        self.assertEqual(self.s.provisioner.power.tick(USER),{'action':'wait'})
        self.assertEqual(resized,[])
        self.assertEqual(self.entry.advance(USER,EMAIL,OWNER),{'action':'reconcile'})
        self.assertEqual(len(resized),1)
        self.assertEqual(self.entry.advance(USER,EMAIL,OWNER),{'action':'wait'})
        self.assertFalse(self.a.permit.exists())
        self.assertEqual(self.entry.advance(USER,EMAIL,OWNER),{'action':'ready'})
        self.assertEqual(self.prepare()['status'],'ready')
        self.assertEqual(len(self.disk_patches),1);self.assertEqual(len(resized),1)
        self.assertEqual(len(self.filesystem_resizes),1)
        self.assertEqual(self.store.read(USER)['billing']['current']['intent']['resource'],'large')

    def test_unconfirmed_warm_assignment_returns_error_without_another_worker(self):
        self.prepare()
        self.future.set_result({'action':'failed','reason':'warm-assignment-unconfirmed'})
        count=self.store.executor.submit.call_count
        with self.assertRaises(Fault) as raised:self.prepare()
        self.assertEqual(raised.exception.code,'workspace_start_failed')
        self.assertEqual(raised.exception.status,503)
        self.assertEqual(self.store.executor.submit.call_count,count)
        with self.assertRaises(Fault):self.prepare()
        self.assertEqual(self.store.executor.submit.call_count,count)

    def test_completed_warm_handoff_can_schedule_normal_entry_after_old_failure(self):
        self.prepare();self.future.set_result({'action':'failed','reason':'warm-assignment-unconfirmed'})
        before=deepcopy(self.store.read(USER));self.store.executor.submit.return_value=Future()
        with patch.object(self.entry,'_completed_warm_assignment',return_value=True) as completed:
            self.assertEqual(self.prepare()['status'],'pending');completed.assert_called_once()
        self.assertEqual(self.store.executor.submit.call_count,2)
        self.assertEqual(self.store.read(USER)['billing'],before['billing'])
        self.assertIsNone(self.store.read(USER).get('operation'))

    def test_coder_setup_failure_stops_polling_before_retry_without_discarding_intent(self):
        self.prepare()
        before=deepcopy(self.store.read(USER))
        self.future.set_result({'action':'failed','reason':'coder-setup-failed'})
        with self.assertRaises(Fault) as raised:self.prepare()
        self.assertEqual(raised.exception.code,'workspace_start_failed')
        self.assertEqual(raised.exception.status,503)
        self.assertEqual(self.store.executor.submit.call_count,1)
        self.assertNotIn(USER,self.store.jobs)
        self.assertEqual(self.store.read(USER).get('operation'),before.get('operation'))
        self.store.executor.submit.return_value=Future()
        self.assertEqual(self.prepare()['status'],'pending')
        self.assertEqual(self.store.executor.submit.call_count,2)

    def test_expired_service_credential_stops_preparation_without_rescheduling(self):
        from workspace_control import Coder
        import contextlib,io
        coder=Coder({'deploymentTarget':'dedicated-test'},token='private-service-token',isolated=True)
        self.addCleanup(coder.http.session.close)
        coder.http.call=Mock(return_value=(401,{}, {'message':'private-provider-response'}))
        self.prepare()
        before=deepcopy(self.store.read(USER))
        output=io.StringIO()
        with patch.object(self.entry,'advance',side_effect=lambda *args:coder.call('GET','/users/me')), \
                contextlib.redirect_stdout(output):
            self.future.set_result(self.entry.run(USER,EMAIL,'private-user-token'))
        with self.assertRaises(Fault) as raised:self.prepare()
        self.assertEqual((raised.exception.code,raised.exception.status),('workspace_start_failed',503))
        self.assertEqual(self.store.executor.submit.call_count,1)
        self.assertNotIn(USER,self.store.jobs)
        self.assertEqual(self.store.read(USER).get('operation'),before.get('operation'))
        self.assertNotIn('private',output.getvalue())
        coder.http.call.assert_called_once()

    def test_bootstrap_failure_surfaces_without_restarting_the_worker(self):
        self.prepare()
        self.future.set_result({'action':'failed','reason':'bootstrap-setup-failed'})
        with self.assertRaises(Fault) as raised:self.prepare()
        self.assertEqual(raised.exception.code,'workspace_start_failed')
        self.assertEqual(self.store.executor.submit.call_count,1)
        self.assertNotIn(USER,self.store.jobs)

    def test_software_failure_surfaces_and_preserves_intent_for_explicit_retry(self):
        self.prepare()
        before=deepcopy(self.store.read(USER))
        self.future.set_result({'action':'failed','reason':'software-setup-failed'})
        with self.assertRaises(Fault) as raised:self.prepare()
        self.assertEqual(raised.exception.code,'workspace_start_failed')
        self.assertEqual(raised.exception.status,503)
        self.assertEqual(self.store.executor.submit.call_count,1)
        self.assertNotIn(USER,self.store.jobs)
        self.assertEqual(self.store.read(USER).get('operation'),before.get('operation'))
        self.store.executor.submit.return_value=Future()
        self.assertEqual(self.prepare()['status'],'pending')
        self.assertEqual(self.store.executor.submit.call_count,2)

    def test_entry_coalesces_workers_and_opens_only_after_actual_signed_activation(self):
        first = self.prepare(); second = self.prepare()
        self.assertEqual(first, second); self.assertEqual(first['status'], 'pending'); self.assertNotIn('url', first)
        self.assertEqual(self.store.executor.submit.call_count, 1)
        self.assertTrue(self.store.read(USER)['computeReserved'])
        self.assertEqual(self.entry.advance(USER, EMAIL, OWNER), {'action': 'ready'})
        self.assertTrue(all(self.a.services.values()))
        self.assertEqual(self.prepare()['status'], 'ready')
        self.assertNotIn(OWNER, repr(first)); self.assertNotIn(AGENT, repr(first))
        stored = (self.store.root / (USER + '.json')).read_text()
        self.assertNotIn(OWNER, stored); self.assertNotIn(AGENT, stored)

    def test_completed_denial_is_reported_once_before_an_explicit_retry(self):
        self.s.vm['properties']['instanceView']['statuses'] = [{'code': 'PowerState/deallocated'}]
        self.s.now += 100
        self.assertEqual(self.s.provisioner.power.tick(USER)['action'], 'closed')
        record = self.store.read(USER)
        record.update(lifecycle='sleeping', bootstrapped=False, computeReserved=False)
        self.store._write_record(record)
        self.assertEqual(self.prepare()['status'], 'pending')
        self.s.accounts.deny = True
        outcome = self.entry.run(USER, EMAIL, OWNER)
        self.assertEqual(outcome, {'action': 'denied'})
        self.assertFalse(self.a.starts)
        self.assertFalse(self.store.read(USER)['computeReserved'])
        self.future.set_result(outcome)
        with self.assertRaises(Fault) as raised:
            self.prepare()
        self.assertEqual(raised.exception.code, 'workspace_start_denied')
        self.assertEqual(raised.exception.status, 402)
        self.assertEqual(self.store.executor.submit.call_count, 1)
        self.assertNotIn(USER, self.store.jobs)
        self.s.accounts.deny = False
        self.store.executor.submit.return_value = Future()
        self.assertEqual(self.prepare()['status'], 'pending')
        self.assertEqual(self.store.executor.submit.call_count, 2)
        self.assertEqual(self.entry.run(USER, EMAIL, OWNER)['action'], 'ready')

    def test_cleanup_is_checked_before_software_update_or_editor_activation(self):
        self.prepare();self.store.billing_cleanup=Mock()
        self.store.billing_cleanup.begin.return_value={'action':'wait'}
        self.assertEqual(self.entry.advance(USER,EMAIL,OWNER),{'action':'wait'})
        self.store.billing_cleanup.begin.assert_called_once_with(USER)
        self.assertFalse(any(self.a.services.values()))
        self.store.billing_cleanup.begin.return_value=None
        self.assertEqual(self.entry.advance(USER,EMAIL,OWNER),{'action':'ready'})

    def test_pending_cleanup_resumes_before_launch_and_keeps_editor_closed(self):
        self.prepare();record=self.store.read(USER);record['operation']={'kind':'billing-software-cleanup'}
        self.store._write_record(record);self.store.billing_cleanup=Mock()
        self.store.billing_cleanup.resume.return_value={'action':'wait'}
        with patch.object(self.s.provisioner,'launch',side_effect=AssertionError('launch while cleanup pending')):
            self.assertEqual(self.entry.advance(USER,EMAIL,OWNER),{'action':'wait'})
        self.store.billing_cleanup.resume.assert_called_once_with(USER,owner_token=OWNER)
        self.assertTrue(self.entry.reserve(USER,EMAIL))
        self.assertFalse(any(self.a.services.values()))

    def test_new_warm_claim_starts_its_handoff_in_the_same_pass(self):
        self.prepare()
        from workspace_billing_provisioning import ProvisioningResult
        calls=[]
        def launch(user,email,token):
            calls.append((self.store.read(USER).get('operation') or {}).get('kind'))
            if len(calls)==1:
                record=self.store.read(USER);record['operation']={'kind':'billing-warm'}
                self.store._write_record(record)
            return ProvisioningResult({'action':'wait'})
        with patch.object(self.s.provisioner,'launch',side_effect=launch):
            self.assertEqual(self.entry.advance(USER,EMAIL,OWNER),{'action':'wait'})
        self.assertEqual(calls,[None,'billing-warm'])

    def test_entry_steps_report_only_literal_names_outcomes_and_durations(self):
        import contextlib,io,json
        self.prepare()
        output=io.StringIO()
        with contextlib.redirect_stdout(output):
            self.assertEqual(self.entry.advance(USER,EMAIL,OWNER),{'action':'ready'})
        lines=[json.loads(line.split('=',1)[1]) for line in output.getvalue().splitlines()
               if line.startswith('EDITORLM_ENTRY_STEP=')]
        self.assertEqual([line['step'] for line in lines],['launch','bootstrap','activate'])
        self.assertEqual(lines[-1]['outcome'],'ready')
        for line in lines:
            self.assertEqual(set(line),{'step','outcome','seconds'})
            self.assertIsInstance(line['seconds'],float)
        for private in (USER,EMAIL,OWNER,AGENT):
            self.assertNotIn(private,output.getvalue())

    def test_entry_step_outcome_never_echoes_an_unexpected_value(self):
        import contextlib,io
        from workspace_billing_entry import timed
        output=io.StringIO()
        with contextlib.redirect_stdout(output):
            timed('activate',lambda:{'action':'private-value'})
            with self.assertRaises(ValueError):timed('bootstrap',Mock(side_effect=ValueError('private-error')))
        self.assertIn('"outcome": "other"',output.getvalue())
        self.assertIn('"outcome": "error"',output.getvalue())
        self.assertNotIn('private',output.getvalue())

    def test_pending_warm_handoff_is_not_advanced_twice_per_pass(self):
        self.prepare()
        record=self.store.read(USER);record['operation']={'kind':'billing-warm'};self.store._write_record(record)
        from workspace_billing_provisioning import ProvisioningResult
        with patch.object(self.s.provisioner,'launch',return_value=ProvisioningResult({'action':'wait'})) as launch:
            self.assertEqual(self.entry.advance(USER,EMAIL,OWNER),{'action':'wait'})
        launch.assert_called_once()

    def test_restart_resumes_activation_with_existing_agent_without_metadata_writes(self):
        self.prepare(); self.a.lost = True
        with self.assertRaises(TimeoutError): self.entry.advance(USER, EMAIL, OWNER)
        operation = self.store.read(USER)['operation']; self.assertEqual(operation['kind'], 'billing-activation')
        writes = len(self.s.coder_writes)
        self.entry = BillingEntry(self.store, self.s.provisioner, self.release)
        self.assertEqual(self.entry.advance(USER, EMAIL, OWNER), {'action': 'ready'})
        self.assertEqual(len(self.s.coder_writes), writes)
        self.assertEqual(self.store.read(USER)['billingActivation']['activationId'], operation['id'])
        self.assertEqual(self.a.transitions, ['editorlm-editor', 'editorlm-agent'])

    def test_capacity_wait_has_no_worker_or_new_reservation_and_stale_save_cannot_free_slot(self):
        other = {'userId': WORKSPACE, 'email': 'other@example.com', 'computeReserved': True}
        self.store._write_record(other)
        result = self.prepare()
        self.assertEqual(result.get('reason'), 'capacity'); self.store.executor.submit.assert_not_called()
        self.assertFalse(self.store.read(USER)['computeReserved'])
        other['computeReserved'] = False; self.store._write_record(other)
        stale = self.store.read(USER)
        self.assertNotIn('reason', self.prepare())
        self.store.save(stale)
        self.assertTrue(self.store.read(USER)['computeReserved'])
        self.assertNotIn('capacityWaiting', self.store.read(USER))

    def test_concurrent_last_slot_requests_admit_exactly_one_worker(self):
        key = 'x' * 43
        self.store._write_record({'userId': WORKSPACE, 'email': 'other@example.com', 'key': key,
            'bridgeKeyHash': hashlib.sha256(key.encode()).hexdigest(), 'computeReserved': False, 'status': 'pending'})
        self.entry.request(USER, EMAIL); self.entry.request(WORKSPACE, 'other@example.com')
        results = []; barrier = threading.Barrier(2)
        def reserve(user, email):
            barrier.wait(); results.append(self.entry.reserve(user, email))
        workers = [threading.Thread(target=reserve, args=args) for args in ((USER, EMAIL), (WORKSPACE, 'other@example.com'))]
        for worker in workers: worker.start()
        for worker in workers: worker.join(3); self.assertFalse(worker.is_alive())
        self.assertEqual(sorted(results), [False, True])

    def test_read_only_credential_recovery_rejects_changed_build_owner_or_agent(self):
        self.prepare()
        self.assertEqual(self.s.provisioner.credentials(USER, EMAIL, OWNER).agent_token, AGENT)
        original = self.store.coder.call.side_effect
        def changed(method, path, body=None):
            value = original(method, path, body)
            if path.endswith('/state'):
                self.s.workspace['latest_build']['id'] = WORKSPACE
            return value
        self.store.coder.call.side_effect = changed
        with self.assertRaises(BillingStateError): self.s.provisioner.credentials(USER, EMAIL, OWNER)
        self.s.workspace['latest_build']['id'] = INSTANCE
        self.store.coder.call.side_effect = original
        self.s.owner['status'] = 'suspended'
        with self.assertRaises(BillingStateError): self.s.provisioner.credentials(USER, EMAIL, OWNER)

    def test_active_workspace_entry_resumes_only_its_verified_dormant_owner(self):
        self.prepare()
        self.assertEqual(self.a.advance(), {'action':'ready'})
        self.s.owner['status']='dormant'
        original=self.store.coder.call.side_effect
        activations=[]
        def coder(method,path,body=None):
            if method=='PUT' and path=='/users/'+self.s.owner['id']+'/status/activate':
                activations.append(path)
                self.s.owner['status']='active'
                return deepcopy(self.s.owner)
            return original(method,path,body)
        self.store.coder.call.side_effect=coder
        transitions=list(self.a.transitions)
        calls=self.store.executor.submit.call_count
        self.assertEqual(self.prepare()['status'],'ready')
        self.assertEqual(len(activations),1)
        self.assertEqual(self.store.executor.submit.call_count,calls)
        self.assertEqual(self.a.transitions,transitions)
        self.assertEqual(self.s.owner['roles'],[])
        self.assertEqual(self.prepare()['status'],'ready')
        self.assertEqual(len(activations),1)

    def test_active_entry_never_resumes_suspended_or_privileged_owner(self):
        self.prepare()
        self.assertEqual(self.a.advance(), {'action':'ready'})
        for change in [{'status':'suspended'}, {'status':'dormant','roles':[{'name':'owner'}]}]:
            self.s.owner.update(status='active',roles=[])
            self.s.owner.update(change)
            self.store.coder.call.reset_mock()
            with self.assertRaises(BillingStateError):self.prepare()
            self.assertFalse(any(call.args[0]=='PUT' for call in self.store.coder.call.call_args_list))

    def test_no_capacity_release_while_running_or_provider_state_unknown(self):
        self.prepare()
        self.assertFalse(self.entry.release_unused(USER, EMAIL))
        self.store.azure.unavailable = True
        self.assertFalse(self.entry.release_unused(USER, EMAIL))
        self.assertTrue(self.store.read(USER)['computeReserved'])

    def test_credit_dispatch_never_falls_back_to_legacy_without_entry(self):
        del self.store.billing_entry
        for call in (lambda: Control.prepare(self.store, OWNER), lambda: Control.reserve(self.store, self.store.read(USER)),
                     lambda: Control.provision(self.store, USER, EMAIL, OWNER)):
            with self.assertRaisesRegex(Fault, 'workspace_billing_runtime_not_ready'): call()

    def test_unverified_operator_release_is_rejected_before_entry_or_provider_calls(self):
        invalid = dict(self.release, manifest=b'{}')
        with patch.object(self.store.azure, 'call', side_effect=AssertionError('no Azure before release verification')), \
                patch.object(self.store.coder, 'call', side_effect=AssertionError('no Coder before release verification')):
            with self.assertRaisesRegex(Exception, 'signature|envelope|manifest'):
                BillingEntry(self.store, self.s.provisioner, invalid)
        self.store.executor.submit.assert_not_called()

    def test_read_only_credentials_ignore_activity_timestamps_but_reject_duplicate_agents(self):
        self.prepare()
        original = self.store.coder.call.side_effect
        count = 0
        def changing(method, path, body=None):
            nonlocal count
            value = original(method, path, body)
            count += 1
            if path == '/workspaces/' + WORKSPACE:
                value['last_used_at'] = str(count)
                value['latest_build']['updated_at'] = str(count)
            return value
        self.store.coder.call.side_effect = changing
        self.assertEqual(self.s.provisioner.credentials(USER, EMAIL, OWNER).agent_token, AGENT)
        def duplicate(method, path, body=None):
            value = original(method, path, body)
            if path.endswith('/state'): value['resources'] *= 2
            return value
        self.store.coder.call.side_effect = duplicate
        with self.assertRaises(BillingStateError): self.s.provisioner.credentials(USER, EMAIL, OWNER)

    def test_changed_identity_after_slow_launch_cannot_activate(self):
        self.prepare()
        original = self.s.provisioner.launch
        def launch(*args):
            result = original(*args)
            self.store.verify.identity.return_value = (WORKSPACE, 'other@example.com')
            return result
        with patch.object(self.s.provisioner, 'launch', side_effect=launch):
            with self.assertRaises(BillingStateError): self.entry.advance(USER, EMAIL, OWNER)
        self.assertFalse(any(self.a.services.values()))

    def test_fresh_record_contains_only_owner_bound_entry_data(self):
        self.store.verify.identity.return_value = (WORKSPACE, 'other@example.com')
        self.assertEqual(self.prepare()['userId'], WORKSPACE)
        record = self.store.read(WORKSPACE)
        self.assertTrue(record['computeReserved']); self.assertTrue(record['billingEntry'])
        self.assertNotIn('workspaceId', record); self.assertNotIn('billing', record)
        self.assertEqual(record['bridgeKeyHash'], hashlib.sha256(record['key'].encode()).hexdigest())
        self.assertTrue(self.entry.release_unused(WORKSPACE, 'other@example.com'))

    def lifecycle(self, enabled=True):
        self.store.configuration.update(idleEnabled=enabled,
            billingIdlePolicy={'revision': 1, 'warningMs': 1800000, 'disconnectMs': 2700000})
        manager = BillingLifecycle(self.store, Fault, self.s.provisioner.power)
        self.addCleanup(manager.executor.shutdown, wait=True)
        manager._submit = Mock(return_value=True)
        return manager

    def hold(self, manager):
        # Model a closed editor after the authenticated entry handoff expires.
        self.s.now = max(self.s.now, int(self.store.read(USER)['requestedAt'] * 1000000) + 120000000)
        with patch.object(self.store.azure, 'command', side_effect=[
                '{"schemaVersion":1,"state":"idle","blocker":"none"}', 'EDITORLM_IDLE_GUARD_STARTED']), \
                patch('workspace_billing_lifecycle.secrets.token_urlsafe', return_value='x' * 43):
            self.assertEqual(manager.probe(USER), {'action': 'holding'})

    def test_idle_cancel_rechecks_admission_and_restores_ready_without_reactivation(self):
        self.prepare(); self.entry.advance(USER, EMAIL, OWNER)
        manager = self.lifecycle(); self.hold(manager)
        self.assertEqual(self.prepare()['status'], 'pending')
        self.assertEqual(manager.confirm('x' * 43, 'held'), {'decision': 'cancel'})
        self.assertEqual(self.store.read(USER)['status'], 'pending')
        before = len(self.a.requests)
        self.assertEqual(self.prepare()['status'], 'ready')
        self.assertEqual(len(self.a.requests), before)

    def test_wake_reserves_new_cycle_and_reactivates_same_signed_workspace(self):
        self.prepare(); self.entry.advance(USER, EMAIL, OWNER)
        before = self.store.read(USER); cycle = before['billing']['cycle_id']
        manager = self.lifecycle(); self.hold(manager)
        self.s.now += HOUR_US // 4
        self.s.vm['properties']['instanceView']['statuses'] = [{'code': 'PowerState/deallocated'}]
        for name in self.a.services: self.a.services[name] = False
        # Both the permit and funding live under /run in the guest and are
        # cleared by the real reboot; the durable activation journal remains.
        self.a.permit.unlink(); self.a.funding_path.unlink(); self.a.boot = WORKSPACE
        self.assertEqual(manager.stop(USER), {'action': 'closed'})
        self.assertFalse(self.store.read(USER)['computeReserved'])
        self.future.set_result({'action': 'ready'})
        self.assertEqual(self.prepare()['status'], 'pending')
        self.assertTrue(self.store.read(USER)['computeReserved'])
        self.assertEqual(self.entry.advance(USER, EMAIL, OWNER), {'action': 'ready'})
        current = self.store.read(USER)
        self.assertNotEqual(current['billing']['cycle_id'], cycle)
        self.assertEqual(current['billingCompute'], before['billingCompute'])
        self.assertEqual(current['billingSoftware'], before['billingSoftware'])
        self.assertEqual(current['billingActivation']['evidence']['bootId'], WORKSPACE)
        self.assertTrue(self.s.calls[-1][1].endswith('/start?api-version=2024-03-01'))
        self.assertEqual(len(self.s.accounts.reserve_calls), 2)

    def test_scheduler_refreshes_admission_and_renewals_even_when_idle_shutdown_is_disabled(self):
        self.prepare(); self.entry.advance(USER, EMAIL, OWNER)
        manager = self.lifecycle(enabled=False)
        prior = self.store.read(USER)['billingAdmission']['untilUs']
        self.s.now += 30000000; manager.tick()
        self.assertGreater(self.store.read(USER)['billingAdmission']['untilUs'], prior)
        self.s.now += HOUR_US; manager.tick()
        self.assertEqual(len(self.s.accounts.reserve_calls), 2)
        self.assertEqual(self.prepare()['status'], 'ready')
        manager._submit.assert_not_called()


if __name__ == '__main__': unittest.main()
