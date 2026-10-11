import unittest
from unittest.mock import Mock

from workspace_billing import BillingUnavailable, BillingConflict, BillingDenied
from workspace_billing_client import MachineBillingClient
from workspace_trial_resource_client import TrialResourceClient

CONTROLLER='ba000000-0000-4000-8000-000000000001'
USER='ba000000-0000-4000-8000-000000000002'
WORKSPACE='ba000000-0000-4000-8000-000000000003'
INSTANCE='ba000000-0000-4000-8000-000000000004'
ACTION='ba000000-0000-4000-8000-000000000005'
REQUEST='ba000000-0000-4000-8000-000000000006'
SCOPE=dict(account_id=USER,workspace_id=WORKSPACE,instance_id=INSTANCE,binding_revision=1)


class TrialResourceClientTests(unittest.TestCase):
    def setUp(self):
        self.http=Mock()
        self.base=MachineBillingClient('https://test-account.editorlm.com','a'*43,target='dedicated-test',http=self.http)
        self.client=TrialResourceClient(self.base,CONTROLLER)

    def reply(self,operation,result,**changed):
        body=SCOPE|dict(controller_id=CONTROLLER,operation=operation,result=result)|changed
        self.http.call.return_value=(200,{'content-type':'application/json'},body)

    def permit(self):
        return dict(send_allowed=True,action_id=ACTION,request_id=REQUEST,resource_id=WORKSPACE,plan_sha256='c'*64,valid_for_seconds=30)

    def claim(self):return self.client.claim(SCOPE,ACTION,REQUEST,WORKSPACE,'c'*64)

    def test_exact_claim_uses_only_fixed_controller_route_without_owner_token(self):
        self.reply('claim',self.permit())
        self.assertTrue(self.claim()['send_allowed'])
        args,kwargs=self.http.call.call_args
        self.assertEqual(args,('POST','https://test-account.editorlm.com/internal/cloud-billing/trial-resources'))
        self.assertNotIn('X-EditorLM-Owner-Authorization',kwargs['headers'])
        self.assertEqual(kwargs['body'],SCOPE|dict(operation='claim',action_id=ACTION,request_id=REQUEST,resource_id=WORKSPACE))

    def test_old_controller_instance_revision_or_plan_never_grants_authority(self):
        for changed in (dict(controller_id=USER),dict(instance_id=REQUEST),dict(binding_revision=True),dict(account_id=REQUEST)):
            self.reply('claim',self.permit(),**changed)
            with self.assertRaises(BillingUnavailable):self.claim()
        for changed in (dict(plan_sha256='d'*64),dict(request_id=ACTION),dict(valid_for_seconds=True)):
            self.reply('claim',self.permit()|changed)
            with self.assertRaises(BillingUnavailable):self.claim()

    def test_stalled_response_and_backwards_monotonic_clock_cannot_extend_permit(self):
        for times in ([0,30],[10,9]):
            ticks=iter(times);self.client=TrialResourceClient(self.base,CONTROLLER,monotonic=lambda:next(ticks))
            self.reply('claim',self.permit())
            with self.assertRaises(BillingUnavailable):self.claim()

    def test_lost_or_expired_permission_has_no_automatic_retry(self):
        self.http.call.side_effect=TimeoutError()
        with self.assertRaises(BillingUnavailable):self.claim()
        self.http.call.assert_called_once()
        self.http.call.side_effect=None
        self.reply('claim',dict(send_allowed=False,request_id=REQUEST))
        self.assertFalse(self.claim()['send_allowed'])

    def test_denial_conflict_and_generic_outage_remain_distinct(self):
        for code,body,error in ((403,{'error':'trial_resource_not_allowed'},BillingDenied),
                                (409,{'error':'trial_resource_conflict'},BillingConflict),
                                (503,{'error':'trial_resource_unavailable'},BillingUnavailable)):
            self.http.call.return_value=(code,{'content-type':'application/json'},body)
            with self.assertRaises(error):self.claim()

    def test_abort_receipt_cannot_release_another_action_or_plan(self):
        fields=dict(action_id=ACTION,case_id=REQUEST,inventory_id=INSTANCE,plan_sha256='c'*64)
        result=fields|{'aborted':True}
        self.reply('abort',result)
        self.assertEqual(self.client.abort(SCOPE,REQUEST,ACTION,INSTANCE,'c'*64),result)
        for change in ({'case_id':ACTION},{'action_id':REQUEST},{'plan_sha256':'d'*64},{'aborted':1}):
            self.reply('abort',result|change)
            with self.assertRaises(BillingUnavailable):self.client.abort(SCOPE,REQUEST,ACTION,INSTANCE,'c'*64)

    def test_non_dispatch_receipt_requires_exact_saved_evidence(self):
        fields=dict(action_id=ACTION,request_id=REQUEST,resource_id=WORKSPACE,plan_sha256='c'*64,evidence_sha256='d'*64)
        result=fields|{'recorded':True}
        self.reply('unsent',result)
        self.assertEqual(self.client.unsent(SCOPE,ACTION,REQUEST,WORKSPACE,'c'*64,'d'*64),result)
        for change in ({'request_id':ACTION},{'evidence_sha256':'f'*64},{'recorded':1}):
            self.reply('unsent',result|change)
            with self.assertRaises(BillingUnavailable):self.client.unsent(SCOPE,ACTION,REQUEST,WORKSPACE,'c'*64,'d'*64)

    def test_history_receipt_cannot_change_flags_identity_or_evidence(self):
        fields=dict(history_id=ACTION,project_created=False,source_added=False,complete_history=True,
                    observed_at='2026-10-11T00:00:00.000000Z',evidence_sha256='d'*64)
        result=fields|{'recorded':True}
        self.reply('history',result)
        self.assertEqual(self.client.history(SCOPE,**fields),result)
        for change in ({'history_id':REQUEST},{'complete_history':False},{'source_added':0},{'recorded':1},{'evidence_sha256':'e'*64}):
            self.reply('history',result|change)
            with self.assertRaises(BillingUnavailable):self.client.history(SCOPE,**fields)


if __name__=='__main__':unittest.main()
