"""Actual-payment normalization using synthetic provider transactions only."""
from copy import deepcopy
import json
import unittest
from uuid import uuid4, UUID
from unittest.mock import patch

import httpx

from paddle_addon_payment import addon_payment_observation,read_addon_payment
from paddle_addon_preview import addon_preview_observation,addon_request_items
from paddle_api import PaddleAPI,PaddleConfiguration
from paddle_payment import PaymentEvidenceFault,tags
from test_account_deployment import TARGET
from test_paddle_api import KEY
from test_paddle_addon_preview import fixture,AT
from test_paddle_payment import evidence


def paid_fixture(credit=0):
    context,preview=fixture();context.update(id=str(uuid4()),state='accepted')
    approved=addon_preview_observation(context,preview)
    approved.update(existing_credit_applied_minor=str(credit),due_now_minor=str(1600-credit))
    dispatch=str(uuid4())
    custom=tags(context['target'],context['intent'])|dict(editorlm_addon_id=context['id'],
        editorlm_addon_dispatch_id=dispatch,editorlm_addon_quote_sha256='a'*64)
    permit=dict(preparation_id=context['id'],dispatch_id=dispatch,quote_sha256='a'*64,context=context,
        preview_projection=approved,state='uncertain',authorized_at=AT,send_before='2026-10-25T00:00:30.123456Z',
        request=dict(items=addon_request_items(context),custom_data=custom,
            proration_billing_mode='prorated_immediately',on_payment_failure='prevent_change'))
    subscription=deepcopy(preview)|dict(custom_data=custom)
    for key in ('immediate_transaction','recurring_transaction_details','next_transaction','update_summary'):subscription.pop(key)
    _,transaction,_=evidence('base')
    transaction.update(id='txn_'+'u'*26,origin='subscription_update',custom_data=deepcopy(custom),
        billing_period=deepcopy(preview['immediate_transaction']['billing_period']),created_at=AT,updated_at=AT,billed_at=AT,
        details=deepcopy(preview['immediate_transaction']['details']))
    line=transaction['details']['line_items'][0];line['id']='txnitm_'+'u'*26
    transaction['items']=[dict(price=deepcopy(subscription['items'][-1]['price']),quantity=1,proration=deepcopy(line['proration']))]
    transaction['details']['totals'].update(balance='0',credit=str(credit),grand_total=str(1600-credit))
    transaction['payments'][0].update(amount=str(1600-credit),captured_at=AT)
    if credit==1600:transaction['payments']=[]
    return permit,transaction,subscription,[]


class AddonPaymentTests(unittest.TestCase):
    def test_cash_and_credit_funding_preserve_only_prorated_addon_facts(self):
        for credit in (0,700,1600):
            with self.subTest(credit=credit):
                # Deliberately include card-like digits in legitimate IDs.
                with patch(__name__+'.uuid4',side_effect=[UUID('11111111-1111-4111-8111-111111114242'),
                        UUID('22222222-2222-4222-8222-222222224242')]):
                    parts=paid_fixture(credit)
                before=deepcopy(parts)
                value=addon_payment_observation(*parts)
                self.assertEqual(value['full_amount_minor'],'3100')
                self.assertEqual(value['charge_minor'],'1600')
                self.assertEqual(value['existing_credit_applied_minor'],str(credit))
                self.assertEqual(value['due_minor'],str(1600-credit))
                self.assertEqual(value['paid_end'],parts[0]['context']['next_billed_at'])
                self.assertEqual(value['paid_at'],AT)
                self.assertNotIn('credit_units',value)
                # Four card digits can occur by chance inside a valid UUID.
                # Check the closed public projection and the whole private
                # value, rather than rejecting legitimate identifier bytes.
                self.assertEqual(set(value),{'preparation_id','dispatch_id','quote_sha256','transaction_id',
                    'subscription_id','customer_id','invoice_id','line_id','provider_price_id','product_id','currency',
                    'full_amount_minor','charge_minor','existing_credit_applied_minor','due_minor','paid_at',
                    'provider_first_billed_at','paid_start','paid_end'})
                self.assertNotIn('"4242"',json.dumps(value))
                self.assertNotIn('Synthetic Private',json.dumps(value))
                self.assertEqual(parts,before)

    def test_wrong_identity_timing_money_or_proration_never_qualifies(self):
        changes=[(['status'],'paid'),(['origin'],'subscription_recurring'),(['customer_id'],'ctm_'+'z'*26),
            (['subscription_id'],'sub_'+'z'*26),(['custom_data','editorlm_addon_quote_sha256'],'b'*64),
            (['currency_code'],'EUR'),(['discount_id'],'dsc_'+'z'*26),(['collection_mode'],'manual'),
            (['created_at'],'2026-10-24T00:00:00Z'),(['created_at'],'2026-10-26T00:00:00Z'),
            (['billing_period','ends_at'],'2026-11-26T00:00:00Z'),
            (['details','totals','grand_total'],'1599'),(['details','totals','balance'],'1'),
            (['details','totals','credit'],'1'),(['details','totals','credit_to_balance'],'1'),
            (['details','totals','tax'],'1'),(['details','line_items',0,'quantity'],True),
            (['details','line_items',0,'proration','rate'],'1'),(['items',0,'price','tax_mode'],'external'),
            (['items',0,'price','unit_price','amount'],'3000'),(['payments',0,'amount'],'1599'),
            (['payments',0,'captured_at'],'2026-10-24T00:00:00Z')]
        for path,replacement in changes:
            with self.subTest(path=path):
                parts=paid_fixture();node=parts[1]
                for key in path[:-1]:node=node[key]
                node[path[-1]]=replacement
                with self.assertRaises(PaymentEvidenceFault):addon_payment_observation(*parts)

    def test_extra_transaction_items_and_adjustments_require_review(self):
        for field in ('lines','items','adjustments','captures'):
            with self.subTest(field=field):
                parts=paid_fixture()
                if field=='lines':parts[1]['details']['line_items'].append(deepcopy(parts[1]['details']['line_items'][0]))
                elif field=='items':parts[1]['items'].append(deepcopy(parts[1]['items'][0]))
                elif field=='adjustments':parts[3].append(dict(action='refund',status='pending_approval'))
                else:parts[1]['payments'].append(deepcopy(parts[1]['payments'][0]))
                with self.assertRaises(PaymentEvidenceFault):addon_payment_observation(*parts)

    def test_subscription_must_keep_all_existing_items_and_paid_dates(self):
        for change in ('item','date','correlation','owner'):
            parts=paid_fixture()
            if change=='item':parts[2]['items'].pop(0)
            elif change=='date':parts[2]['next_billed_at']='2026-12-10T00:00:00.123456Z'
            elif change=='correlation':parts[2]['custom_data']={}
            else:parts[2]['customer_id']='ctm_'+'z'*26
            with self.subTest(change=change),self.assertRaises(PaymentEvidenceFault):addon_payment_observation(*parts)

    def test_authoritative_reader_uses_only_gets_and_all_adjustment_statuses(self):
        permit,transaction,subscription,adjustments=paid_fixture(700);calls=[]
        def provider(request):
            calls.append((request.method,request.url.path))
            self.assertEqual(request.method,'GET')
            if request.url.path.startswith('/transactions/'):return httpx.Response(200,json={'data':transaction})
            if request.url.path.startswith('/subscriptions/'):return httpx.Response(200,json={'data':subscription})
            self.assertEqual(request.url.path,'/adjustments')
            self.assertEqual(request.url.params['transaction_id'],transaction['id'])
            self.assertNotIn('status',request.url.params)
            return httpx.Response(200,json={'data':adjustments,'meta':{'pagination':{'per_page':30,'has_more':False,'next':''}}})
        api=PaddleAPI(PaddleConfiguration(TARGET,'sandbox',KEY),transport=httpx.MockTransport(provider));self.addCleanup(api.close)
        value,hashes=read_addon_payment(api,permit,transaction['id'])
        self.assertEqual(value,addon_payment_observation(permit,transaction,subscription,[]))
        self.assertEqual(len(calls),3)
        self.assertEqual(len(hashes),3)
        for digest in hashes:self.assertRegex(digest,r'^[a-f0-9]{64}$')
        permit['context']['target']=permit['context']['target']|dict(environment='live')
        with self.assertRaises(PaymentEvidenceFault):read_addon_payment(api,permit,transaction['id'])
        self.assertEqual(len(calls),3)
