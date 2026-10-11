"""Actual inventory and durable executor; all provider I/O is synthetic."""
from concurrent.futures import Future
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import json
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

import test_workspace_closure_reconciliation as fixtures
from test_workspace_closure_unprovisioned import EMAIL
from test_workspace_billing import USER, WORKSPACE, CONTROLLER
from test_workspace_billing_identity import closing_snapshot
from workspace_billing import BillingStateError, BillingUnavailable
from workspace_closure_delivery import ClosureInventoryDelivery
from workspace_closure_execution import ClosureExecutionPreparation
from workspace_closure_runner import ClosureRunner


class CoderOnlyTests(unittest.TestCase):
    def setUp(self):
        self.f = fixtures.ReconciliationTests(); self.f.setUp(); self.addCleanup(self.f.doCleanups)
        self.c, self.provider = self.f.c, self.f.fixture
        owner = self.provider.owner()
        record = self.c.read(USER)
        operation = dict(kind='billing-identity', id=str(uuid4()), templateId=WORKSPACE)
        record['operation'] = operation; self.c.save_billing_identity(record, None)
        record['operation'] = None
        self.c.save_billing_identity(record, operation, binding=dict(workspaceId=WORKSPACE,
            coderOwnerId=owner['id'], url='https://test-cloud.editorlm.com/workspace'))
        self.provider.workspaces = [self.provider.workspace(owner, WORKSPACE)]
        self.detail = self.provider.workspaces[0] | dict(deleted=False, latest_build=dict(id=str(uuid4()),
            workspace_id=WORKSPACE, transition='start', status='running', job={'status': 'succeeded'}))
        self.deletes = 0; self.unknown = False; self.lost_reply = False
        self.c.coder.closure_workspace = self.workspace
        self.c.verify = Mock()
        self.c.verify.identity.return_value = self.c.verify.closure_identity.return_value = (USER, EMAIL)
        self.inventory = str(uuid4())
        self.c.verify.closure_receipt_identity.return_value = dict(userId=USER,email=EMAIL,accountState='closing')
        self.c.verify.closure_authority.return_value = dict(userId=USER,email=EMAIL,closure=closing_snapshot(self.inventory))
        self.client = Mock()
        def receipt(token, payload):
            return dict(account_id=USER,controller_id=CONTROLLER,workspace_id=WORKSPACE,binding_revision=0,
                id=payload['inventory_id'],manifest_sha256='a'*64,
                expires_at=(datetime.fromisoformat(payload['observed_at'])+timedelta(minutes=10)).isoformat())
        self.client.record_closure_inventory.side_effect = receipt
        self.client.record_closure_resources.side_effect = lambda token, payload: dict(recorded=True,
            account_id=USER,controller_id=CONTROLLER,action_id=payload['action_id'],inventory_id=self.inventory)
        self.delivery = ClosureInventoryDelivery(self.c, self.f.collector, self.client,
            clock=lambda: datetime(2026,10,11,tzinfo=timezone.utc))
        self.preparation = ClosureExecutionPreparation(self.delivery)
        self.runner = ClosureRunner(self.preparation)

    def workspace(self, workspace, *, delete=False):
        self.assertEqual(workspace, WORKSPACE)
        if delete:
            self.deletes += 1
            progress = json.loads((self.preparation.root/(USER+'-'+self.inventory+'.progress.json')).read_text())
            self.assertEqual(progress['steps'][0]['state'], 'submitted')
            self.assertEqual(self.c.read(USER)['operation']['kind'], 'billing-closure')
            if self.unknown: raise RuntimeError('unknown provider outcome')
            self.detail['deleted'] = True
            self.detail['latest_build'].update(id=str(uuid4()),transition='delete',status='deleted',job={'status':'succeeded'})
            self.provider.workspaces = []
            if self.lost_reply: raise RuntimeError('reply lost after deletion')
            return 201, {}, deepcopy(self.detail['latest_build'])
        return 200, {}, deepcopy(self.detail)

    def prepare(self): return self.delivery.prepare('synthetic-owner', self.inventory)
    def step(self): return self.runner.step('synthetic-owner', self.inventory)
    def finish(self):
        for _ in range(5):
            result = self.step()
            if result.get('recorded'): return result
        self.fail('closure did not complete')

    def test_exact_saved_identity_closes_without_admin_and_without_azure_writes(self):
        self.prepare(); result = self.finish()
        self.assertTrue(result['recorded']); self.assertEqual(self.deletes, 1)
        self.assertEqual(self.c.read(USER)['lifecycle'], 'closed')
        self.assertFalse(self.c.read(USER)['computeReserved'])
        self.assertEqual(self.step(), result); self.assertEqual(self.deletes, 1)

    def test_lost_delete_reply_recovers_without_resending(self):
        self.prepare(); self.lost_reply = True
        with self.assertRaises(BillingUnavailable): self.step()
        self.runner = ClosureRunner(ClosureExecutionPreparation(self.delivery))
        self.finish(); self.assertEqual(self.deletes, 1)

    def test_unknown_outcome_stays_fenced_and_never_repeats(self):
        self.prepare(); self.unknown = True
        with self.assertRaises(BillingUnavailable): self.step()
        for _ in range(3): self.assertEqual(self.step()['state'], 'pending')
        self.assertEqual(self.deletes, 1)
        self.client.record_closure_resources.assert_not_called()

    def test_new_cloud_resource_after_consent_blocks_deletion(self):
        self.prepare()
        self.provider.items = [self.provider.resource('unexpected', {'ownerId': USER})]
        with self.assertRaises(BillingStateError): self.step()
        self.assertEqual(self.deletes, 0)

    def test_additional_workspace_and_active_provider_build_block_inventory(self):
        self.provider.workspaces.append(self.provider.workspace(self.provider.users[-1]))
        with self.assertRaises(BillingStateError): self.prepare()
        self.provider.workspaces.pop(); self.detail['latest_build']['job']['status'] = 'running'
        with self.assertRaises(BillingStateError): self.prepare()
        self.assertEqual(self.deletes, 0)

    def test_unknown_records_and_active_local_jobs_are_not_adopted(self):
        original = self.c.read(USER)
        for change in ({'billingRegistration': {}}, {'diskId':'unknown'}, {'unknownProgress':True},
                       {'billingIdentity':original['billingIdentity'] | {'workspaceId':str(uuid4())}}):
            self.c._write_record(original | change)
            with self.assertRaises(BillingStateError): self.prepare()
        self.c._write_record(original); self.c.jobs = {USER:Future()}
        with self.assertRaises(BillingStateError): self.prepare()
        self.assertEqual(self.deletes, 0)

    def test_progress_write_failure_prevents_provider_delete(self):
        self.prepare(); self.preparation.prepare('synthetic-owner', self.inventory)
        with patch.object(self.preparation, '_write', side_effect=OSError('disk full')):
            with self.assertRaises(OSError): self.step()
        self.assertEqual(self.deletes, 0)


if __name__ == '__main__': unittest.main()
