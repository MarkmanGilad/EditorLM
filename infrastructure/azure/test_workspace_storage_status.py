"""Real durable growth records projected through the owner-only read path."""
from copy import deepcopy
import unittest
from unittest.mock import patch

import test_workspace_billing_entry as entry_tests
from test_workspace_billing import USER
from test_workspace_billing_provisioning import EMAIL
from test_workspace_registration import OWNER
from workspace_billing import BillingDenied, BillingStateError
from workspace_storage_status import project


class StorageStatusTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):entry_tests.EntryTests.setUpClass()

    def setUp(self):
        self.e=entry_tests.EntryTests();self.addCleanup(self.e.doCleanups);self.e.setUp()
        self.s,self.store=self.e.s,self.e.store

    def read(self):return self.e.entry.storage_status(OWNER)

    def test_read_does_not_prepare_charge_mutate_or_contact_azure(self):
        original=deepcopy(self.store.read(USER));registration=deepcopy(self.s.registry.current)
        with patch.object(self.store,'_write_record',side_effect=AssertionError('status must not write')), \
                patch.object(self.store.azure,'call',side_effect=AssertionError('status must not contact Azure')):
            value=self.read()
        self.assertEqual(value,dict(schemaVersion=1,userId=USER,state='not-required',quotaGiB=16,expansionGiB=None))
        self.assertEqual(self.store.read(USER),original);self.assertEqual(self.s.registry.current,registration)
        self.store.executor.submit.assert_not_called()
        self.s.registry.offer['disk_gib']=48
        self.assertEqual(self.read()['state'],'restart-required')
        with patch.object(self.e.entry.p.client,'provisioning_offer',side_effect=BillingDenied()):
            self.assertEqual(self.read(),dict(schemaVersion=1,userId=USER,state='unavailable',quotaGiB=None,expansionGiB=None))

    def test_real_growth_progress_requires_final_filesystem_receipt_and_current_quota(self):
        self.e.growth_fixture();self.assertEqual(self.read()['state'],'restart-required')
        self.e.prepare();self.assertEqual(self.e.entry.advance(USER,EMAIL,OWNER),{'action':'reconcile'})
        self.assertEqual(self.read()|{},dict(schemaVersion=1,userId=USER,state='expanding',quotaGiB=48,expansionGiB=48))
        self.assertEqual(self.e.entry.advance(USER,EMAIL,OWNER),{'action':'wait'})
        record=self.store.read(USER)
        self.assertIsNotNone(record['billingDiskGrowth']['receipt'])
        self.assertEqual(self.read()['state'],'applied')
        saved=deepcopy(record)
        record['billingDiskGrowth']['receipt']=None
        self.store._write_record(record)
        self.assertEqual(self.read()['state'],'finishing')
        record=deepcopy(saved);record['billingDiskGrowth']['receipt']['requestHash']='a'*64
        self.store._write_record(record)
        with self.assertRaises(ValueError):self.read()
        self.store._write_record(saved);self.s.registry.offer['disk_gib']=112
        self.assertEqual(self.read()['state'],'restart-required','Earlier expansion does not prove the next purchase was applied')

    def test_scope_malformed_offers_and_concurrent_record_change_never_confirm_success(self):
        record=self.store.read(USER);offer=deepcopy(self.s.registry.offer);controller=self.e.entry.p.power.observer.controller
        for change in ({'account_id':'00000000-0000-0000-0000-000000000000'},{'disk_gib':True},{'plan_revision':True},{'extra':'secret'}):
            with self.assertRaises(BillingStateError):project(record,offer|change,USER,controller)
        self.assertEqual(project(None,offer,USER,controller)['state'],'not-created')
        def changed(_):
            current=self.store.read(USER);current['generation']+=1;self.store._write_record(current)
            return offer
        with patch.object(self.e.entry.p.client,'provisioning_offer',side_effect=changed):
            with self.assertRaises(BillingStateError):self.read()

    def test_rejected_attempt_stays_review_without_authorizing_another_send(self):
        self.e.growth_fixture()
        calls=[]
        def reject(*args):calls.append(args);return 403,{},None
        self.store.azure.grow_billing_disk=reject
        self.e.prepare();self.e.entry.advance(USER,EMAIL,OWNER)
        self.assertEqual(self.read()['state'],'review')
        self.assertEqual(self.read()['state'],'review')
        self.assertEqual(len(calls),1)
