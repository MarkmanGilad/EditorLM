"""Real local fences and physical observations with synthetic provider replies."""
from copy import deepcopy
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

import test_workspace_billing_archive as preparation
from test_workspace_billing import USER
from workspace_billing import BillingUnavailable, BillingStateError, BillingConflict
from workspace_billing_observer import VM_API, DISK_API
from workspace_closure_inventory import NIC_API
from workspace_trial_resource_runner import TrialResourceRunner


class TrialRunnerTests(unittest.TestCase):
    def setUp(self):
        self.fixture = preparation.ArchivePreparationTests()
        self.fixture.setUp(); self.addCleanup(self.fixture.doCleanups)
        self.c, self.f = self.fixture.c, self.fixture.f
        self.inventory = self.fixture.fixture
        self.client = Mock()
        self.client.status.return_value = {'state':'ready_for_resource_verification','case_id':str(uuid4())}
        self.client.inventory.side_effect = lambda scope, ident, *args: {
            'id':ident,'manifest_sha256':'a'*64,'expires_at':'2030-01-01T00:00:00Z'}
        self.client.claim.side_effect = self.claim
        self.client.abort.return_value = {'aborted':False}
        self.client.history.side_effect=lambda scope,**fields:fields|{'recorded':True}
        self.runner = TrialResourceRunner(self.c, self.fixture.power, self.client)
        self.deletes = []; self.permits = []; self.lose_delete = False; self.pending = False
        self.c.azure.delete_billing_resource = self.delete
        self.c.azure.read_delete_activity = Mock(return_value=None)
        self.c.coder.closure_workspace = self.workspace

    def claim(self, scope, action, request, resource, plan):
        journal = self.c.read(USER)['billingTrialRemoval']
        row = next(r for r in journal['steps'] if r['resource']['id'] == resource)
        self.assertEqual((row['state'], row['requestId']), ('submitted', request))
        self.assertEqual((scope, action, plan), (journal['plan']['binding'], journal['id'], journal['planSha256']))
        self.permits.append((resource, request))
        return {'send_allowed':True}

    def delete(self, resource, kind, request):
        self.assertIn((resource, request), self.permits)
        self.assertEqual(self.c.read(USER)['operation']['kind'], 'billing-trial-removal')
        self.deletes.append((resource, kind, request))
        if self.pending: return 202, {}, None
        api = VM_API if kind == 'vm' else NIC_API if kind == 'network' else DISK_API
        self.c.azure.responses[resource+api] = (404, None)
        if kind == 'vm':
            self.f.disk.pop('managedBy', None); self.f.disk['properties']['diskState'] = 'Unattached'
            self.inventory.os.pop('managedBy', None)
            self.inventory.nic['properties'].pop('virtualMachine', None)
        self.inventory.refresh_collection()
        if self.lose_delete:
            self.lose_delete = False
            raise RuntimeError('synthetic lost acknowledgement')
        return 202, {}, None

    def workspace(self, workspace, *, delete=False):
        self.assertEqual(workspace, self.f.workspace['id'])
        if delete:
            self.assertTrue(any(r == workspace for r, _ in self.permits))
            self.deletes.append((workspace, 'workspace', None))
            self.f.workspace['deleted'] = True
            self.f.workspace['latest_build'].update(id=str(uuid4()), status='deleted', transition='delete')
            self.f.workspace['latest_build']['job']['status'] = 'succeeded'
            return 201, {}, deepcopy(self.f.workspace['latest_build'])
        return 200, {}, deepcopy(self.f.workspace)

    def step(self): return self.runner.step(USER)

    def begin(self):
        self.step(); self.step(); self.step()
        self.assertTrue(self.c.read(USER)['billingTrialRemoval']['started'])
        self.assertEqual(self.deletes, [])

    def complete(self):
        for _ in range(22):
            value = self.step()
            if value['action'] == 'trial-removed': return value
        self.fail('trial removal did not complete')

    def test_all_resources_physically_removed_before_financial_completion(self):
        before = self.c.read(USER)
        self.complete()
        after = self.c.read(USER)
        self.assertEqual([r[1] for r in self.deletes], ['vm','os_disk','network','documents_disk','workspace'])
        self.assertTrue(after['billingTrialRemoval']['recorded'])
        self.assertFalse(after['computeReserved'])
        self.assertEqual(after['billing'], before['billing'])
        self.assertEqual(after['userId'], before['userId'])
        self.client.complete.assert_called_once()
        self.assertTrue(all(r['state'] == 'deleted' for r in self.client.complete.call_args.args[4]))
        self.complete(); self.client.complete.assert_called_once()

    def test_protected_or_not_due_does_not_claim_local_fence(self):
        case=str(uuid4())
        for state in ('protected','waiting','notice_pending'):
            self.client.status.return_value = {'state':state,'case_id':case}
            before = self.c.read(USER)
            self.assertEqual(self.step(), {'action':'wait'})
            current=self.c.read(USER)
            self.assertIsNone(current.get('operation'));self.assertEqual(self.deletes,[])
            self.assertEqual({k:v for k,v in current.items() if k!='billingTrialHistoryDelivery'},
                {k:v for k,v in before.items() if k!='billingTrialHistoryDelivery'})
        self.client.inventory.assert_not_called()

    def test_archived_trial_removes_retained_disk_and_workspace_only(self):
        import test_workspace_billing_archive_runner as archived
        fixture = archived.ArchiveRunnerTests()
        fixture.setUp(); self.addCleanup(fixture.doCleanups)
        fixture.complete()
        self.fixture, self.c, self.f = fixture.fixture, fixture.c, fixture.f
        self.inventory = fixture.inventory
        self.c.azure.delete_billing_resource = self.delete
        self.c.coder.closure_workspace = self.workspace
        self.runner = TrialResourceRunner(self.c, self.fixture.power, self.client)
        self.complete()
        self.assertEqual([r[1] for r in self.deletes], ['documents_disk','workspace'])
        self.assertEqual(len(self.c.read(USER)['billingTrialRemoval']['plan']['resources']), 2)

    def test_permit_is_obtained_after_final_physical_observation(self):
        self.begin()
        observe = self.runner.resources.observe
        readings = []
        def observed(plan, item):
            self.assertEqual(self.permits, [])
            readings.append(item['id'])
            return observe(plan, item)
        with patch.object(self.runner.resources, 'observe', side_effect=observed):
            self.step()
        self.assertEqual(len(readings), 2)
        self.assertEqual(len(self.permits), 1)

    def test_lost_begin_response_recovers_identical_action_without_provider_dispatch(self):
        self.step(); self.step()
        self.client.begin.side_effect = [BillingUnavailable('lost'), {'completed':False}]
        with self.assertRaises(BillingUnavailable): self.step()
        self.assertEqual(self.deletes, [])
        self.runner = TrialResourceRunner(self.c, self.fixture.power, self.client)
        self.complete()
        self.assertEqual(self.client.begin.call_args_list[0], self.client.begin.call_args_list[1])

    def test_crash_before_non_dispatch_evidence_never_manufactures_it_after_restart(self):
        self.begin()
        self.client.claim.side_effect = BillingUnavailable('lost committed permit')
        write = self.c._write_record
        def fail_proof(record):
            if record['billingTrialRemoval']['pendingNonDispatch'] is not None: raise OSError('lost non-dispatch proof')
            return write(record)
        with patch.object(self.c, '_write_record', side_effect=fail_proof):
            with self.assertRaises(OSError): self.step()
        self.runner = TrialResourceRunner(self.c, self.fixture.power, self.client)
        for _ in range(3): self.assertEqual(self.step()['state'], 'pending')
        self.client.claim.assert_called_once()
        self.assertEqual(self.deletes, [])
        self.client.complete.assert_not_called()
        self.client.unsent.assert_not_called()

    def test_lost_non_dispatch_receipt_recovers_same_evidence_before_abort(self):
        self.begin()
        self.client.claim.side_effect = BillingUnavailable('lost committed permit')
        self.client.unsent.side_effect = [BillingUnavailable('lost unsent receipt'), {'recorded':True}]
        self.client.abort.return_value = {'aborted':True}
        with self.assertRaises(BillingUnavailable): self.step()
        self.assertIsNotNone(self.c.read(USER)['billingTrialRemoval']['pendingNonDispatch'])
        self.client.abort.assert_not_called()
        self.runner = TrialResourceRunner(self.c, self.fixture.power, self.client)
        self.assertEqual(self.step()['action'], 'trial-removal-aborted')
        self.assertEqual(self.client.unsent.call_args_list[0], self.client.unsent.call_args_list[1])
        self.client.claim.assert_called_once(); self.assertEqual(self.deletes, [])

    def test_non_dispatch_after_a_real_delete_retries_only_the_unsent_step(self):
        self.begin(); self.step(); self.step()
        self.client.claim.side_effect = BillingUnavailable('claim response lost for OS disk')
        self.assertEqual(self.step()['state'], 'requires_attention')
        self.assertEqual([x[1] for x in self.deletes], ['vm'])
        self.client.unsent.assert_called_once()
        self.assertEqual(self.c.read(USER)['billingTrialRemoval']['steps'][1]['state'], 'pending')
        self.client.claim.side_effect = self.claim
        self.complete()
        self.assertEqual(len([x for x in self.deletes if x[1]=='vm']), 1)

    def test_protected_late_permit_never_dispatches(self):
        self.begin(); self.client.claim.side_effect = None
        self.client.claim.return_value = {'send_allowed':False,'state':'protected'}
        self.assertEqual(self.step()['state'], 'requires_attention')
        self.assertEqual(self.deletes, [])
        journal = self.c.read(USER)['billingTrialRemoval']
        self.assertEqual(journal['steps'][0]['state'], 'pending')
        self.assertEqual(next(iter(journal['denials'].values()))['reason'], 'protected')
        self.client.claim.side_effect = self.claim
        self.complete()

    def test_expired_preparation_is_aborted_before_local_fence_is_released(self):
        before = self.c.read(USER); self.step()
        self.f.now += 91_000_000
        self.client.abort.side_effect = [BillingUnavailable('lost abort'), {'aborted':True}]
        with self.assertRaises(BillingUnavailable): self.step()
        self.assertEqual(self.c.read(USER)['operation']['kind'], 'billing-trial-removal')
        self.runner = TrialResourceRunner(self.c, self.fixture.power, self.client)
        self.assertEqual(self.step(), {'action':'trial-removal-aborted'})
        after = self.c.read(USER)
        self.assertEqual(after['lifecycle'], before['lifecycle'])
        self.assertIsNone(after['operation'])
        self.assertTrue(after['billingTrialRemovalHistory'][-1]['aborted'])
        self.assertEqual(self.client.abort.call_args_list[0], self.client.abort.call_args_list[1])
        self.client.begin.assert_not_called(); self.assertEqual(self.deletes, [])
        self.c.save(before)
        self.assertEqual(self.c.read(USER)['billingTrialRemovalHistory'], after['billingTrialRemovalHistory'])

    def test_rejected_begin_and_unknown_uncommitted_claim_can_abort_without_dispatch(self):
        self.step(); self.step()
        self.client.begin.side_effect = BillingConflict('changed eligibility')
        self.client.abort.return_value = {'aborted':True}
        self.assertEqual(self.step()['action'], 'trial-removal-aborted')
        self.client.begin.side_effect = None
        self.begin()
        self.client.claim.side_effect = BillingUnavailable('claim never reached service')
        self.assertEqual(self.step()['action'], 'trial-removal-aborted')
        self.assertEqual(self.deletes, [])

    def test_abort_receipt_survives_failed_final_local_write(self):
        self.step(); self.f.now += 91_000_000
        self.client.abort.return_value = {'aborted':True}
        write = self.c._write_record
        def fail_release(record):
            if record.get('operation') is None: raise OSError('lost local release')
            return write(record)
        with patch.object(self.c, '_write_record', side_effect=fail_release):
            with self.assertRaises(OSError): self.step()
        self.assertTrue(self.c.read(USER)['billingTrialRemoval']['aborted'])
        self.assertEqual(self.step()['action'], 'trial-removal-aborted')
        self.client.abort.assert_called_once()

    def test_lost_provider_response_observed_without_duplicate_delete(self):
        self.begin(); self.lose_delete = True
        with self.assertRaises(BillingUnavailable): self.step()
        self.runner = TrialResourceRunner(self.c, self.fixture.power, self.client)
        self.complete()
        self.assertEqual(len([x for x in self.deletes if x[1] == 'vm']), 1)
        self.client.unsent.assert_not_called()

    def test_unknown_provider_outcome_preserves_fence_and_does_not_repeat(self):
        self.begin(); self.pending = True; self.step()
        for _ in range(3): self.assertEqual(self.step()['state'], 'pending')
        self.assertEqual(len(self.deletes), 1)
        self.client.complete.assert_not_called()

    def test_stale_worker_cannot_clear_fence_or_restart_meter(self):
        old = self.c.read(USER); self.begin(); current = self.c.read(USER)
        old.update(operation=None, lifecycle='active', bootstrapped=True)
        self.c.save(old)
        self.assertEqual(self.fixture.power.tick(USER), {'action':'trial-removing'})
        self.assertEqual(self.c.read(USER), current)

    def test_changed_physical_identity_blocks_dispatch_before_claim(self):
        self.begin(); self.inventory.os['properties']['uniqueId'] = str(uuid4())
        with self.assertRaises(BillingStateError): self.step()
        self.client.claim.assert_not_called()
        self.assertEqual(self.deletes, [])

    def test_failed_intent_write_never_claims_or_sends(self):
        self.begin()
        with patch.object(self.c, '_write_record', side_effect=OSError('disk unavailable')):
            with self.assertRaises(OSError): self.step()
        self.client.claim.assert_not_called()
        self.assertEqual(self.deletes, [])

    def test_lost_completion_replays_same_receipt_without_more_deletes(self):
        self.client.complete.side_effect = [BillingUnavailable('lost finish'), {'recorded':True}]
        with self.assertRaises(BillingUnavailable): self.complete()
        count = len(self.deletes)
        self.runner = TrialResourceRunner(self.c, self.fixture.power, self.client)
        self.complete()
        self.assertEqual(len(self.deletes), count)
        self.assertEqual(self.client.complete.call_args_list[0], self.client.complete.call_args_list[1])

    def test_existing_per_owner_scheduler_resumes_and_stops_after_receipt(self):
        from workspace_billing_lifecycle import BillingLifecycle
        from workspace_control import Fault
        from test_workspace_billing_identity import configuration
        identity = configuration()
        self.c.configuration.update({k:identity[k] for k in ('accountDeployment','publishableKey')})
        lifecycle = BillingLifecycle(self.c, Fault, self.fixture.power)
        self.addCleanup(lifecycle.executor.shutdown, wait=True)
        lifecycle.trial_runner = self.runner
        lifecycle._submit = Mock(return_value=True)
        self.begin(); lifecycle.tick()
        lifecycle._submit.assert_called_once_with(USER, lifecycle.retain_trial)
        self.complete(); lifecycle._submit.reset_mock(); lifecycle.tick()
        lifecycle._submit.assert_not_called()
