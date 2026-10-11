import unittest
from unittest.mock import Mock

from workspace_billing import BillingDenied, BillingUnavailable, BillingConflict, BillingStateError
from workspace_billing_client import MachineBillingClient
from workspace_control import Fault

ORIGIN='https://test-account.editorlm.com'
TOKEN='a'*43


class MachineClientTests(unittest.TestCase):
    def setUp(self):
        self.http=Mock()
        self.http.call.return_value=(200,{'content-type':'application/json'},{'state':'reserved'})
        self.client=MachineBillingClient(ORIGIN,TOKEN,target='dedicated-test',http=self.http)

    def test_only_fixed_new_account_routes_receive_the_controller_secret(self):
        self.client.reserve({'id':'fixture'})
        args,kwargs=self.http.call.call_args
        self.assertEqual(args,('POST',ORIGIN+'/internal/cloud-billing/reserve'))
        self.assertEqual(kwargs['headers']['Authorization'],'Bearer '+TOKEN)
        for origin in ['https://app.editorlm.com','http://test-account.editorlm.com',ORIGIN+'/other',
                       'https://test-cloud.editorlm.com','https://other.invalid',ORIGIN+':443']:
            with self.assertRaises(ValueError): MachineBillingClient(origin,TOKEN,target='dedicated-test',http=self.http)
        with self.assertRaises(ValueError): MachineBillingClient(ORIGIN,TOKEN,target='production',http=self.http)

    def test_retention_policy_uses_fixed_controller_route_and_exact_integer_time(self):
        from test_workspace_billing import USER, WORKSPACE, INSTANCE
        self.client.retention_policy(USER, WORKSPACE, INSTANCE, 1234567890123456)
        args, kwargs = self.http.call.call_args
        self.assertEqual(args, ('POST', ORIGIN + '/internal/cloud-billing/retention-policy'))
        self.assertEqual(kwargs['body'], {'account_id': USER, 'workspace_id': WORKSPACE,
            'instance_id': INSTANCE, 'since_us': '1234567890123456'})
        self.assertNotIn('X-EditorLM-Owner-Authorization', kwargs['headers'])
        for invalid in (True, 1.5, -1, 253402300800000000):
            with self.assertRaises((ValueError, BillingStateError)):
                self.client.retention_policy(USER, WORKSPACE, INSTANCE, invalid)

    def test_only_exact_reservation_denial_ends_grace_while_failures_preserve_uncertainty(self):
        for code in ('allowance_exhausted','entitlement_required','machine_access_disabled'):
            self.http.call.return_value=(402,{'content-type':'application/json'},{'error':code})
            with self.assertRaises(BillingDenied): self.client.reserve({})
            with self.assertRaises(BillingUnavailable): self.client.finish('user','reservation',0,True)
        for status,body in [(403,{'error':'forbidden'}),(503,{}),(302,{}),(402,{'error':'unexpected'})]:
            self.http.call.return_value=(status,{'content-type':'application/json'},body)
            with self.assertRaises(BillingUnavailable): self.client.reserve({})

    def storage_fixture(self):
        from test_workspace_billing import USER,WORKSPACE,INSTANCE,CONTROLLER
        value=dict(controller_id=CONTROLLER,account_id=USER,workspace_id=WORKSPACE,instance_id=INSTANCE,
            binding_revision=1,assignment_id=USER,plan_id=WORKSPACE,plan_revision=2,
            quota_gib=16,registered_disk_gib=48,observed_at='2026-10-11T12:00:00+00:00',
            warnings=dict(revision=1,first_percent=80,final_percent=95))
        self.http.call.return_value=(200,{'content-type':'application/json'},value)
        return value,lambda:self.client.storage_policy(CONTROLLER,USER,WORKSPACE,INSTANCE,1)

    def test_storage_policy_keeps_logical_quota_separate_from_registered_capacity(self):
        value,read=self.storage_fixture()
        self.assertEqual(read(),value)
        args,kwargs=self.http.call.call_args
        self.assertEqual(args,('POST',ORIGIN+'/internal/cloud-billing/storage-policy'))
        self.assertEqual(kwargs['body'],{k:value[k] for k in ('account_id','workspace_id','instance_id','binding_revision')})
        self.assertNotIn('X-EditorLM-Owner-Authorization',kwargs['headers'])
        self.assertNotIn('controller_id',kwargs['body'])

    def test_storage_policy_rejects_foreign_or_malformed_success_responses(self):
        value,read=self.storage_fixture()
        for change in ({'controller_id':value['account_id']},{'account_id':value['workspace_id']},
                {'workspace_id':value['account_id']},{'instance_id':value['account_id']},
                {'binding_revision':2},{'binding_revision':True},{'quota_gib':True},{'quota_gib':16.0},
                {'quota_gib':0},{'registered_disk_gib':-1},{'plan_revision':True},
                {'assignment_id':'bad'},{'observed_at':'2026-10-11T12:00:00'}, {'extra':1}):
            with self.subTest(change=change):
                self.http.call.return_value=(200,{'content-type':'application/json'},value|change)
                with self.assertRaises(BillingUnavailable):read()

    def test_storage_policy_preserves_explicit_denial_and_transport_uncertainty(self):
        value,read=self.storage_fixture()
        for status,body,kind in ((402,{'error':'entitlement_required'},BillingDenied),
                (503,{'error':'machine_billing_unavailable'},BillingUnavailable),
                (403,{'error':'machine_request_not_allowed'},BillingUnavailable)):
            self.http.call.return_value=(status,{'content-type':'application/json'},body)
            with self.assertRaises(kind):read()
        for invalid in (True,0,-1,1.0,2147483648):
            self.http.reset_mock()
            with self.assertRaises(ValueError):self.client.storage_policy(value['controller_id'],value['account_id'],
                value['workspace_id'],value['instance_id'],invalid)
            self.http.call.assert_not_called()

    def test_duration_is_sent_as_exact_microseconds_and_transport_failure_is_fixed(self):
        self.client.finish('user','reservation',3600000000,False)
        self.assertEqual(self.http.call.call_args.kwargs['body']['microseconds'],'3600000000')
        self.http.call.side_effect=Fault('synthetic-private-detail')
        with self.assertRaisesRegex(BillingUnavailable,'^machine_billing_unavailable$'): self.client.reserve({})
        for invalid in (True,1.5,-1,3600000001):
            with self.assertRaises(ValueError): self.client.finish('user','reservation',invalid,False)

    def test_admission_has_its_own_route_and_denial_preserves_the_existing_hold(self):
        self.client.admit('account','reservation')
        self.assertTrue(self.http.call.call_args.args[1].endswith('/admit'))
        self.assertEqual(self.http.call.call_args.kwargs['body'], {'account_id':'account','id':'reservation'})
        self.http.call.return_value = (402,{'content-type':'application/json'},{'error':'machine_access_disabled'})
        with self.assertRaises(BillingDenied): self.client.admit('account','reservation')

    def test_invalid_http_metadata_is_unavailable_and_never_a_confirmed_denial(self):
        for reply in [('200',{},{}),(200,None,{}),(200,{'content-type':None},{}),
                      (200,{'content-type':'text/plain'},{}),(200,{'content-type':'application/json'},[])]:
            self.http.call.return_value=reply
            with self.assertRaises(BillingUnavailable): self.client.reserve({})

    def test_owner_token_goes_only_to_fixed_provisioning_routes(self):
        owner='owner_fixture_'+'b'*40
        self.client.provisioning_offer(owner)
        args,kwargs=self.http.call.call_args
        self.assertEqual(args,('POST',ORIGIN+'/internal/cloud-provisioning/offer'))
        self.assertEqual(kwargs['headers']['X-EditorLM-Owner-Authorization'],'Bearer '+owner)
        self.assertEqual(kwargs['body'],{})
        self.client.bind_workspace(owner,{'operation_id':'fixture'})
        self.assertTrue(self.http.call.call_args.args[1].endswith('/cloud-provisioning/bind'))
        self.client.reserve({})
        self.assertNotIn('X-EditorLM-Owner-Authorization',self.http.call.call_args.kwargs['headers'])
        with self.assertRaises(ValueError): self.client.provisioning_offer('bad\nowner')

    def test_only_exact_provisioning_conflicts_and_denials_are_definite(self):
        owner='owner_fixture_'+'b'*40
        self.http.call.return_value=(409,{'content-type':'application/json'},{'error':'machine_provisioning_conflict'})
        with self.assertRaises(BillingConflict): self.client.bind_workspace(owner,{})
        self.http.call.return_value=(403,{'content-type':'application/json'},{'error':'machine_provisioning_not_allowed'})
        with self.assertRaises(BillingDenied): self.client.bind_workspace(owner,{})
        for status,value in [(409,{'error':'other'}),(403,{'error':'machine_provisioning_not_allowed','revision':1}),(503,{})]:
            self.http.call.return_value=(status,{'content-type':'application/json'},value)
            with self.assertRaises(BillingUnavailable): self.client.bind_workspace(owner,{})

    def test_resource_receipt_uses_fixed_dual_authenticated_route(self):
        owner='owner_fixture_'+'b'*40
        payload={'action_id':'synthetic'}
        self.client.record_closure_resources(owner,payload)
        args,kwargs=self.http.call.call_args
        self.assertEqual(args,('POST',ORIGIN+'/internal/cloud-provisioning/closure-resources'))
        self.assertEqual(kwargs['body'],payload)
        self.assertEqual(kwargs['headers']['X-EditorLM-Owner-Authorization'],'Bearer '+owner)
        with self.assertRaises(ValueError):self.client.record_closure_resources('bad\nowner',payload)

    def test_inventory_uses_existing_dual_authentication_at_fixed_account_origin(self):
        owner='owner_fixture_'+'b'*40
        payload={'inventory_id':'synthetic'}
        self.client.record_closure_inventory(owner,payload)
        args,kwargs=self.http.call.call_args
        self.assertEqual(args,('POST',ORIGIN+'/internal/cloud-provisioning/closure-inventory'))
        self.assertEqual(kwargs['body'],payload)
        self.assertEqual(kwargs['headers']['X-EditorLM-Owner-Authorization'],'Bearer '+owner)
        for status,body,error in [(409,{'error':'machine_provisioning_conflict'},BillingConflict),
                                  (403,{'error':'machine_provisioning_not_allowed'},BillingDenied),
                                  (402,{'error':'entitlement_required'},BillingDenied),
                                  (302,{},BillingUnavailable)]:
            self.http.call.return_value=(status,{'content-type':'application/json'},body)
            with self.assertRaises(error): self.client.record_closure_inventory(owner,payload)


if __name__=='__main__': unittest.main()
