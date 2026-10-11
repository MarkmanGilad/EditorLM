from uuid import uuid4
import unittest
from unittest.mock import Mock

from workspace_billing import BillingDenied, BillingUnavailable
from workspace_billing_client import MachineBillingClient


class DiskObservationClientTests(unittest.TestCase):
    def setUp(self):
        self.controller,self.owner,self.workspace,self.instance,self.unique=[str(uuid4()) for _ in range(5)]
        self.value=dict(account_id=self.owner,workspace_id=self.workspace,instance_id=self.instance,
            binding_revision=1,disk_gib=48,disk_unique_id=self.unique,
            disk_id='/subscriptions/'+self.controller+'/resourceGroups/synthetic-test/providers/Microsoft.Compute/disks/editorlm-ws-'+self.workspace[:8]+'-data')
        self.receipt=self.value|dict(controller_id=self.controller,recorded_at='2026-10-11T12:00:00+00:00')
        self.http=Mock()
        self.http.call.return_value=(200,{'content-type':'application/json'},self.receipt)
        self.client=MachineBillingClient('https://test-account.editorlm.com','a'*43,target='dedicated-test',http=self.http)

    def test_exact_observation_uses_fixed_route_without_owner_or_provider_credentials(self):
        self.assertEqual(self.client.observe_disk(self.controller,self.value),self.receipt)
        args,kwargs=self.http.call.call_args
        self.assertEqual(args,('POST','https://test-account.editorlm.com/internal/cloud-billing/observe-disk'))
        self.assertEqual(kwargs['body'],self.value)
        self.assertNotIn('X-EditorLM-Owner-Authorization',kwargs['headers'])
        for changes in ({'disk_gib':True},{'binding_revision':0},{'controller_id':self.controller},
                        {'disk_id':self.value['disk_id']+'/other'}):
            self.http.call.reset_mock()
            with self.assertRaises(ValueError):self.client.observe_disk(self.controller,self.value|changes)
            self.http.call.assert_not_called()

    def test_conflicting_receipts_and_transport_uncertainty_never_become_success(self):
        for changes in ({'disk_unique_id':str(uuid4())},{'controller_id':str(uuid4())},
                        {'binding_revision':True},{'recorded_at':'2026-10-11T12:00:00'},
                        {'recorded_at':'invalid'},{'secret':'unexpected'}):
            self.http.call.return_value=(200,{'content-type':'application/json'},self.receipt|changes)
            with self.assertRaises(BillingUnavailable):self.client.observe_disk(self.controller,self.value)
        self.http.call.side_effect=RuntimeError('synthetic-private-transport')
        with self.assertRaisesRegex(BillingUnavailable,'^machine_billing_unavailable$'):
            self.client.observe_disk(self.controller,self.value)
        self.http.call.side_effect=None
        self.http.call.return_value=(402,{'content-type':'application/json'},{'error':'machine_access_disabled'})
        with self.assertRaises(BillingDenied):self.client.observe_disk(self.controller,self.value)
