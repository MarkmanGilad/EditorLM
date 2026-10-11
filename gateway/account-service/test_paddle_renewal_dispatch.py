"""One-use send and reconciliation; synthetic HTTP only."""
from copy import deepcopy
import json
import unittest
from uuid import uuid4

import httpx

from paddle_api import PaddleAPI, PaddleConfiguration
from paddle_payment import PaymentEvidenceFault, tags
from paddle_renewal_dispatch import dispatch_renewal_change, renewal_change_observation, ended_before_renewal_change
from payment_store import PaymentStoreFault
from test_account_deployment import TARGET
from test_paddle_api import KEY
from test_paddle_renewal_change import fixture


def ready():
    context, original, preview = fixture()
    context.update(id=str(uuid4()),state='accepted')
    permit={'preparation_id':context['id'],'dispatch_id':str(uuid4()),'quote_sha256':'a'*64,
        'context':deepcopy(context),'should_send':True,'valid_for_seconds':20,
        'authorized_at':'2026-10-25T00:01:00.123456Z'}
    custom=tags(context['target'],context['intent'])|{'editorlm_renewal_change_id':context['id'],
        'editorlm_renewal_dispatch_id':permit['dispatch_id'],'editorlm_renewal_quote_sha256':permit['quote_sha256']}
    permit['request']={'items':[{'price_id':context['offer']['provider_price_id'],'quantity':1}],
        'next_billed_at':context['next_billed_at'],'proration_billing_mode':'do_not_bill',
        'on_payment_failure':'prevent_change','custom_data':custom}
    response=deepcopy(preview)|{'id':context['intent']['subscription_id'],'custom_data':custom,
        'updated_at':'2026-10-25T00:01:01.123456Z'}
    return context,original,preview,permit,response


class DeferredDispatchTests(unittest.TestCase):
    def test_ended_old_terms_allow_lifecycle_read_without_claiming_patch_failed(self):
        _,old,_,permit,new=ready()
        ended=old|dict(status='canceled',canceled_at='2026-10-25T00:02:00Z',updated_at='2026-10-25T00:02:01Z',
            current_billing_period=None,next_billed_at=None,scheduled_change=None)
        self.assertTrue(ended_before_renewal_change(permit,ended))
        self.assertFalse(ended_before_renewal_change(permit,old))
        self.assertFalse(ended_before_renewal_change(permit,new))
        for changes in ({'customer_id':'ctm_'+'z'*26},{'custom_data':new['custom_data']},
                {'current_billing_period':old['current_billing_period']},{'next_billed_at':old['next_billed_at']},
                {'updated_at':'2026-10-24T00:00:00Z'},{'canceled_at':None},{'status':'past_due'},
                {'id':'sub_'+'z'*26}):
            self.assertFalse(ended_before_renewal_change(permit,ended|changes),changes)

    def test_only_committed_permit_sends_one_exact_update_and_lost_result_never_resends(self):
        context,original,preview,permit,response=ready()
        sent=[]; authorized=[]; receipts=[]
        def provider(request):
            if request.method=='GET':
                return httpx.Response(200,json={'data':original})
            if request.url.path.endswith('/preview'):
                return httpx.Response(200,json={'data':preview})
            self.assertEqual(len(authorized),1)
            self.assertEqual(json.loads(request.content),permit['request'])
            sent.append(request)
            return httpx.Response(200,json={'data':response})
        api=PaddleAPI(PaddleConfiguration(TARGET,'sandbox',KEY),transport=httpx.MockTransport(provider))
        self.addCleanup(api.close)
        def authorize(projection,evidence):
            if authorized:
                return {'should_send':False}
            authorized.append((projection,evidence))
            return permit
        def record(outcome,evidence):
            receipts.append((outcome,evidence))
            raise PaymentStoreFault()
        self.assertEqual(dispatch_renewal_change(api,context,authorize,record),'uncertain')
        self.assertEqual(receipts[0][0],'observed')
        self.assertEqual(dispatch_renewal_change(api,context,authorize,record),'reconciliation_pending')
        self.assertEqual(len(sent),1)

    def test_lost_authorization_and_expired_or_corrupt_permits_do_not_send(self):
        for mode in ('lost','expired','body'):
            context,original,preview,permit,_=ready()
            calls=[]; results=[]
            def provider(request):
                calls.append(request.url.path)
                self.assertTrue(request.method=='GET' or request.url.path.endswith('/preview'))
                return httpx.Response(200,json={'data':original if request.method=='GET' else preview})
            api=PaddleAPI(PaddleConfiguration(TARGET,'sandbox',KEY),transport=httpx.MockTransport(provider))
            self.addCleanup(api.close)
            def authorize(*args):
                if mode=='lost':
                    raise PaymentStoreFault()
                if mode=='expired': permit['valid_for_seconds']=0
                if mode=='body': permit['request']['proration_billing_mode']='full_immediately'
                return permit
            def record(outcome,evidence):
                results.append(outcome)
                return {'outcome':outcome}
            self.assertEqual(dispatch_renewal_change(api,context,authorize,record),'not_sent')
            self.assertEqual(results,['not_sent'])
            self.assertEqual(len(calls),2)

    def test_transport_uncertainty_keeps_pending_and_reconciliation_requires_exact_tags(self):
        context,original,preview,permit,response=ready()
        def provider(request):
            if request.method=='GET': return httpx.Response(200,json={'data':original})
            if request.url.path.endswith('/preview'): return httpx.Response(200,json={'data':preview})
            raise httpx.ReadTimeout('synthetic timeout after update')
        api=PaddleAPI(PaddleConfiguration(TARGET,'sandbox',KEY),transport=httpx.MockTransport(provider))
        self.addCleanup(api.close)
        self.assertEqual(dispatch_renewal_change(api,context,lambda *args:permit,
            lambda outcome,evidence:{'outcome':outcome}),'unknown')
        self.assertEqual(renewal_change_observation(permit,response)['effective_at'],context['next_billed_at'])
        for changed in (original,response|{'custom_data':original['custom_data']},
                        response|{'updated_at':'2026-10-24T00:00:00Z'}):
            with self.assertRaises(PaymentEvidenceFault):
                renewal_change_observation(permit,changed)

    def test_later_billing_period_or_cancellation_is_configuration_not_payment(self):
        context,_,preview,permit,response=ready()
        response.update(current_billing_period=deepcopy(preview['next_transaction']['billing_period']),
            next_billed_at=preview['next_transaction']['billing_period']['ends_at'])
        proof=renewal_change_observation(permit,response)
        self.assertNotIn('paid_at',proof)
        self.assertNotIn('credit_units',proof)
        response.update(status='canceled',canceled_at='2026-12-10T00:00:00.123456Z',current_billing_period=None,next_billed_at=None)
        self.assertEqual(renewal_change_observation(permit,response),proof)
