"""Synthetic provider and permit boundary tests; never real charges."""
from copy import deepcopy
import json
import unittest
from uuid import uuid4

import httpx

from paddle_api import PaddleAPI,PaddleConfiguration
from paddle_addon_dispatch import dispatch_addon
from paddle_addon_preview import addon_request_items
from paddle_payment import tags,timestamp
from payment_store import PaymentStoreFault
from test_account_deployment import TARGET
from test_paddle_api import KEY
from test_paddle_addon_preview import fixture,AT


class AddonDispatchTests(unittest.TestCase):
    def flow(self,*,failure=None,alter=None):
        context,preview=fixture();context.update(id=str(uuid4()),state='accepted')
        original=deepcopy(preview);original['items'].pop()
        state=dict(permit=None,result=None,writes=0,calls=[],authorizations=0)
        def authorize(projection,evidence):
            state['authorizations']+=1
            if state['permit']:return {'should_send':False}
            dispatch=str(uuid4())
            permit=dict(preparation_id=context['id'],dispatch_id=dispatch,quote_sha256='a'*64,context=deepcopy(context),
                should_send=True,valid_for_seconds=30,request=dict(items=addon_request_items(context),
                proration_billing_mode='prorated_immediately',on_payment_failure='prevent_change',
                custom_data=tags(context['target'],context['intent'])|dict(editorlm_addon_id=context['id'],
                    editorlm_addon_dispatch_id=dispatch,editorlm_addon_quote_sha256='a'*64)))
            state['permit']=deepcopy(permit)
            if alter:alter(permit)
            if failure=='permission':raise PaymentStoreFault()
            return permit
        def record(outcome,evidence):
            self.assertRegex(evidence,r'^[a-f0-9]{64}$')
            state['result']=dict(outcome=outcome,evidence_sha256=evidence)
            if failure=='record':raise PaymentStoreFault()
            return state['result']
        def provider(request):
            state['calls'].append((request.method,request.url.path))
            if request.method=='GET':return httpx.Response(200,json={'data':original})
            if request.url.path.endswith('/preview'):return httpx.Response(200,json={'data':preview})
            state['writes']+=1
            self.assertIsNotNone(state['permit'])
            self.assertEqual((request.method,request.url.path),('PATCH','/subscriptions/'+context['intent']['subscription_id']))
            body=json.loads(request.content)
            self.assertEqual(body,state['permit']['request'])
            self.assertNotIn('next_billed_at',body)
            self.assertEqual(len(body['items']),3)
            if failure=='timeout':raise httpx.ReadTimeout('synthetic reply loss')
            if failure=='rejection':return httpx.Response(400,json={'error':{'code':'synthetic_decline'}})
            if failure=='malformed':return httpx.Response(400,text='not authoritative JSON')
            value=deepcopy(preview)|dict(custom_data=body['custom_data'])
            if failure=='foreign':value['customer_id']='ctm_'+'z'*26
            if failure=='missing_item':value['items'].pop(0)
            return httpx.Response(200,json={'data':value})
        api=PaddleAPI(PaddleConfiguration(TARGET,'sandbox',KEY),transport=httpx.MockTransport(provider))
        self.addCleanup(api.close)
        return api,context,authorize,record,state

    def run_flow(self,flow,**kwargs):
        api,context,authorize,record,_=flow
        return dispatch_addon(api,context,authorize,record,now=lambda:timestamp(AT),**kwargs)

    def test_one_complete_item_mutation_is_observation_not_payment(self):
        flow=self.flow()
        self.assertEqual(self.run_flow(flow),'observed')
        self.assertEqual(flow[-1]['writes'],1)
        self.assertEqual(set(flow[-1]['result']),{'outcome','evidence_sha256'})
        self.assertEqual(self.run_flow(flow),'reconciliation_pending')
        self.assertEqual(flow[-1]['writes'],1)

    def test_lost_permission_reply_never_enters_write_boundary(self):
        flow=self.flow(failure='permission')
        self.assertEqual(self.run_flow(flow),'not_sent')
        self.assertEqual(self.run_flow(flow),'reconciliation_pending')
        self.assertEqual(flow[-1]['writes'],0)

    def test_lost_provider_or_result_reply_never_resends(self):
        for failure,outcome in (('timeout','unknown'),('record','uncertain')):
            with self.subTest(failure=failure):
                flow=self.flow(failure=failure)
                self.assertEqual(self.run_flow(flow),outcome)
                self.assertEqual(self.run_flow(flow),'reconciliation_pending')
                self.assertEqual(flow[-1]['writes'],1)

    def test_expired_permit_and_changed_item_list_abort_before_write(self):
        flow=self.flow()
        ticks=iter([0,31])
        self.assertEqual(self.run_flow(flow,monotonic=lambda:next(ticks)),'not_sent')
        self.assertEqual(flow[-1]['writes'],0)
        flow=self.flow(alter=lambda permit:permit['request']['items'].pop(0))
        self.assertEqual(self.run_flow(flow),'not_sent')
        self.assertEqual(flow[-1]['writes'],0)

    def test_rejection_requires_structured_evidence_and_full_owned_items(self):
        for failure,outcome in (('rejection','rejected'),('malformed','unknown'),('foreign','unknown'),('missing_item','unknown')):
            with self.subTest(failure=failure):
                flow=self.flow(failure=failure)
                self.assertEqual(self.run_flow(flow),outcome)
                self.assertEqual(flow[-1]['writes'],1)

    def test_pending_states_and_wrong_target_never_authorize(self):
        flow=self.flow()
        for status in ('dispatching','uncertain','observed'):
            flow[1]['state']=status
            self.assertEqual(self.run_flow(flow),'reconciliation_pending')
        self.assertEqual(flow[-1]['calls'],[])
        flow[1]['state']='accepted'
        flow[1]['target']=flow[1]['target']|dict(environment='live')
        self.assertEqual(self.run_flow(flow),'preview_unavailable')
        self.assertEqual(flow[-1]['authorizations'],0)

    def test_review_older_than_a_minute_refreshes_sampling_time(self):
        flow=self.flow()
        flow[1]['calculated_at']='2026-10-25T00:00:00.123456Z'
        # The provider's fresh result still matches AT; a two-minute-old
        # original quote context must not invalidate that new observation.
        flow[1]['calculated_at']='2026-10-24T23:58:00.123456Z'
        self.assertEqual(self.run_flow(flow),'observed')
