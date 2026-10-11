"""Full upgrade invoice previews with separate old addon payments."""
from copy import deepcopy
import json
import unittest
from uuid import uuid4

import httpx

from paddle_api import PaddleAPI,PaddleConfiguration,PaddleFault
from paddle_payment import PaymentEvidenceFault,tags
from paddle_upgrade import preview_upgrade,upgrade_preview_observation
from paddle_upgrade_items import upgrade_item_contract
from paddle_upgrade_items_preview import upgrade_items_preview_observation
from test_paddle_upgrade import fixture,AT,NEXT
from test_paddle_upgrade_items import item_fixture
from test_account_deployment import TARGET
from test_paddle_api import KEY


def preview_fixture():
    context=item_fixture();_,_,value=fixture()
    for details in (value['recurring_transaction_details'],value['next_transaction']['details']):
        details['line_items'][0]['proration']=None
    for offer,record in zip(context['intent']['addon_offers'],context['paid_items'][1:]):
        item=deepcopy(value['items'][0]);item['price'].update(id=offer['provider_price_id'],product_id=offer['product_id'],
            unit_price=dict(amount='310',currency_code='USD'))
        value['items'].append(item)
        line=dict(price_id=offer['provider_price_id'],quantity=1,product={'id':offer['product_id']},
            totals=dict(subtotal='300',tax='10',total='310',discount='0'),
            proration=dict(rate='1',billing_period=dict(starts_at=AT,ends_at=NEXT)))
        value['immediate_transaction']['details']['line_items'].append(deepcopy(line))
        for details in (value['recurring_transaction_details'],value['next_transaction']['details']):
            details['line_items'].append(line|{'proration':None})
        value['immediate_transaction']['adjustments'].append(dict(transaction_id=record['transaction_id'],
            items=[dict(item_id=record['line_id'],type='proration',totals=dict(subtotal='150',tax='10',total='160'),
                proration=dict(rate='0.761904',billing_period=dict(starts_at=AT,ends_at=record['paid_end'])))],
            totals=dict(subtotal='150',tax='10',total='160',currency_code='USD')))
    for details in (value['immediate_transaction']['details'],value['recurring_transaction_details'],value['next_transaction']['details']):
        details['totals'].update(subtotal='2700',tax='230',total='2930',balance='2930',grand_total='2930')
    value['immediate_transaction']['details']['totals'].update(credit='996',balance='1934',grand_total='1934')
    value['update_summary']['credit']['amount']='996'
    value['update_summary']['charge']['amount']='2930'
    value['update_summary']['result']['amount']='1934'
    return context,value


class UpgradeItemsPreviewTests(unittest.TestCase):
    def test_public_preview_reads_ownership_and_sends_the_complete_set_only_to_preview(self):
        context,value=preview_fixture();_,original,_=fixture()
        original['items'].extend(deepcopy(value['items'][1:]));calls=[]
        def provider(request):
            calls.append((request.method,request.url.path))
            if request.method=='GET':return httpx.Response(200,json={'data':original})
            self.assertTrue(request.url.path.endswith('/preview'))
            body=json.loads(request.content)
            self.assertEqual(body['items'],upgrade_item_contract(context)['items'])
            self.assertEqual(body['next_billed_at'],NEXT)
            self.assertEqual(body['proration_billing_mode'],'prorated_immediately')
            return httpx.Response(200,json={'data':value})
        api=PaddleAPI(PaddleConfiguration(TARGET,'sandbox',KEY),transport=httpx.MockTransport(provider))
        self.addCleanup(api.close)
        result,evidence=preview_upgrade(api,context)
        self.assertEqual(result,upgrade_preview_observation(context,value))
        self.assertEqual(len(calls),2);self.assertRegex(evidence,r'^[a-f0-9]{64}$')
        del context['paid_items']
        with self.assertRaises(PaymentEvidenceFault):preview_upgrade(api,context)
        self.assertEqual(len(calls),2,'missing paid evidence must fail before any HTTP request')

    def test_upgrade_api_rejects_malformed_full_item_requests_before_transport(self):
        context,value=preview_fixture();calls=[]
        def provider(request):calls.append(request);return httpx.Response(200,json={'data':value})
        api=PaddleAPI(PaddleConfiguration(TARGET,'sandbox',KEY),transport=httpx.MockTransport(provider))
        self.addCleanup(api.close)
        valid=upgrade_item_contract(context)['items'];price=context['offer']['provider_price_id']
        for items in ([],valid*2,list(reversed(valid)),[valid[0]|{'quantity':True}],
                [valid[0]|{'extra':'unexpected'}],[valid[0],{'price_id':'invalid','quantity':1}]):
            with self.subTest(items=items),self.assertRaises(PaddleFault):
                api.preview_subscription_upgrade(context['intent']['subscription_id'],price,NEXT,items=items)
        self.assertEqual(calls,[])

    def test_low_level_mutation_preserves_all_explicit_items_and_exact_correlation(self):
        context,value=preview_fixture();items=upgrade_item_contract(context)['items'];calls=[]
        custom=tags(context['target'],context['intent'])|dict(editorlm_upgrade_id=str(uuid4()),
            editorlm_upgrade_dispatch_id=str(uuid4()),editorlm_upgrade_quote_sha256='a'*64)
        def provider(request):
            calls.append(json.loads(request.content))
            self.assertEqual(request.url.path,'/subscriptions/'+context['intent']['subscription_id'])
            return httpx.Response(200,json={'data':value|{'id':context['intent']['subscription_id']}})
        api=PaddleAPI(PaddleConfiguration(TARGET,'sandbox',KEY),transport=httpx.MockTransport(provider))
        self.addCleanup(api.close)
        api.apply_subscription_upgrade(context['intent']['subscription_id'],context['offer']['provider_price_id'],NEXT,custom,items=items)
        self.assertEqual(calls,[dict(items=items,next_billed_at=NEXT,custom_data=custom,
            proration_billing_mode='prorated_immediately',on_payment_failure='prevent_change')])

    def test_complete_reset_binds_every_old_paid_item_without_inventing_cash_allocation(self):
        context,value=preview_fixture();before=deepcopy((context,value))
        result=upgrade_items_preview_observation(context,value)
        self.assertEqual(result['new_cycle_amount_minor'],'2930')
        self.assertEqual(result['old_credit_minor'],'996')
        self.assertEqual(result['due_minor'],'1934')
        self.assertEqual(len(result['paid_item_credits']),4)
        self.assertEqual({item['credit_minor'] for item in result['paid_item_credits']},{'516','160'})
        self.assertNotIn('cash_minor',str(result['paid_item_credits']))
        self.assertEqual((context,value),before)

    def test_same_addon_price_can_have_a_positive_reset_line_and_a_negative_unused_line(self):
        context,value=preview_fixture();expected=upgrade_items_preview_observation(context,value)
        immediate=value['immediate_transaction']
        for record,adjustment in zip(context['paid_items'],immediate['adjustments']):
            part=adjustment['items'][0];offer=record['offer']
            immediate['details']['line_items'].append(dict(price_id=offer['provider_price_id'],quantity=-1,
                product={'id':offer['product_id']},proration=part['proration'],
                totals={key:str(-int(amount)) for key,amount in part['totals'].items()}|{'discount':'0'}))
        immediate['adjustments']=[]
        immediate['details']['totals'].update(subtotal='1786',tax='148',total='1934',credit='0')
        self.assertEqual(upgrade_items_preview_observation(context,value),expected)
        immediate['details']['line_items'].append(deepcopy(immediate['details']['line_items'][-1]))
        with self.assertRaises(PaymentEvidenceFault):upgrade_items_preview_observation(context,value)

    def test_existing_customer_credit_stays_at_invoice_level(self):
        context,value=preview_fixture()
        value['immediate_transaction']['details']['totals'].update(credit='1096',balance='1834',grand_total='1834')
        result=upgrade_items_preview_observation(context,value)
        self.assertEqual(result['existing_credit_applied_minor'],'100')
        self.assertEqual(sum(int(item['credit_minor']) for item in result['paid_item_credits']),996)

    def test_rejects_missing_unknown_duplicated_repriced_or_unpaid_items(self):
        context,original=preview_fixture();variants=[]
        for details in ('immediate_transaction','next_transaction'):
            value=deepcopy(original);value[details]['details']['line_items'].pop();variants.append(value)
        value=deepcopy(original);value['items'].pop();variants.append(value)
        value=deepcopy(original);value['immediate_transaction']['adjustments'].pop();variants.append(value)
        for path,replacement in [(['immediate_transaction','adjustments',1,'transaction_id'],'txn_'+'z'*26),
                (['immediate_transaction','adjustments',1,'items',0,'item_id'],'txnitm_'+'z'*26),
                (['immediate_transaction','details','line_items',1,'quantity'],True),
                (['immediate_transaction','details','line_items',1,'price_id'],'pri_'+'z'*26),
                (['recurring_transaction_details','line_items',1,'totals','total'],'309'),
                (['immediate_transaction','details','totals','tax'],'229'),
                (['update_summary','result','amount'],'1933')]:
            value=deepcopy(original);position=value
            for key in path[:-1]:position=position[key]
            position[path[-1]]=replacement;variants.append(value)
        for value in variants:
            with self.subTest(value=value),self.assertRaises(PaymentEvidenceFault):upgrade_items_preview_observation(context,value)

    def test_multiple_paid_lines_in_one_old_invoice_remain_independently_bound(self):
        context,value=preview_fixture();adjustments=value['immediate_transaction']['adjustments']
        common=context['old_transaction_id']
        for record in context['paid_items'][1:]:record['transaction_id']=common
        all_parts=[part for adjustment in adjustments for part in adjustment['items']]
        value['immediate_transaction']['adjustments']=[dict(transaction_id=common,items=all_parts,
            totals=dict(subtotal='914',tax='82',total='996',currency_code='USD'))]
        result=upgrade_items_preview_observation(context,value)
        self.assertEqual({item['transaction_id'] for item in result['paid_item_credits']},{common})
        self.assertEqual(len({item['line_id'] for item in result['paid_item_credits']}),4)
