from copy import deepcopy
import unittest
from workspace_billing_entry import BillingEntry
from workspace_warm_pool_assignment import save
from workspace_warm_pool_guest_assignment import expected_receipt
import test_workspace_warm_pool_assignment as journal


class WarmFailureRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.fixture=journal.AssignmentTests('runTest');self.fixture.setUp();self.addCleanup(self.fixture.doCleanups)
        self.c=self.fixture.c;self.entry=object.__new__(BillingEntry);self.entry.c=self.c
        operation=self.fixture.until_attached();self.user=operation['slot']['claim']['userId']
        self.attached=self.c.read(self.user)
        operation=self.fixture.advance('guest-ready',guestReceipt=expected_receipt(operation))
        supplied=self.c.read(self.user);supplied['operation']=None
        save(self.c,supplied,operation,complete=True)
        self.completed=self.c.read(self.user);self.completed['billing']['phase']='running'

    def test_only_completed_pinned_current_cycle_supersedes_error(self):
        self.assertFalse(self.entry._completed_warm_assignment(self.attached))
        self.assertTrue(self.entry._completed_warm_assignment(self.completed))
        for change in ('operation','cycle','vm','disk','retained-disk','phase','missing-binding'):
            value=deepcopy(self.completed)
            if change=='operation':value['operation']=self.attached['operation']
            elif change=='cycle':value['billing']['cycle_id']=self.user
            elif change=='vm':value['billingCompute']['azureVmId']=None
            elif change=='disk':value['billingCompute']['azureDiskUniqueId']=None
            elif change=='retained-disk':value['diskUniqueId']='00000000-0000-4000-8000-000000000001'
            elif change=='phase':value['billing']['phase']='starting'
            else:value['billingCompute'].pop('warmBinding')
            with self.subTest(change=change):self.assertFalse(self.entry._completed_warm_assignment(value))
