"""Prorated add-on quotes, with entirely synthetic provider data."""
from copy import deepcopy
from datetime import datetime
from decimal import Decimal
import json
import unittest

import httpx

from paddle_api import PaddleAPI,PaddleConfiguration,PaddleFault
from paddle_addon_preview import addon_preview_observation, addon_request_items,preview_addon
from paddle_payment import PaymentEvidenceFault
from test_paddle_payment import evidence, TARGET_DATA, START, END, SUBSCRIPTION
from test_account_deployment import TARGET
from test_paddle_api import KEY

AT='2026-10-25T00:00:00.123456Z'
AFTER='2026-12-10T00:00:00.123456Z'


def fixture():
    intent,_,value=evidence('base')
    intent.update(subscription_id=SUBSCRIPTION,anchor=START,addon_offers=[])
    old=intent['offer']|dict(environment='sandbox',kind='capability',credit_units='0',
        provider_price_id='pri_'+'o'*26,product_id='pro_'+'o'*26,amount_minor='200')
    offer=old|dict(kind='storage',provider_price_id='pri_'+'n'*26,product_id='pro_'+'n'*26,amount_minor='3100')
    intent['addon_offers']=[old]
    context=dict(target=TARGET_DATA,intent=intent,offer=offer,calculated_at=AT,
        expires_at='2026-10-25T00:10:00.123456Z',old_billing_period=dict(starts_at=START,ends_at=END),next_billed_at=END)
    def totals(amount,transaction=False):
        result=dict(subtotal=str(amount),tax='0',discount='0',total=str(amount))
        if transaction:result|=dict(currency_code='USD',credit='0',credit_to_balance='0',grand_total=str(amount),balance=str(amount))
        return result
    def line(item,amount):
        return dict(price_id=item['provider_price_id'],quantity=1,product={'id':item['product_id']},totals=totals(amount),proration=None)
    for addon in (old,offer):
        item=deepcopy(value['items'][0])
        item['price'].update(id=addon['provider_price_id'],product_id=addon['product_id'],unit_price={'amount':addon['amount_minor'],'currency_code':'USD'})
        value['items'].append(item)
    value['next_billed_at']=END
    immediate=line(offer,1600)
    immediate['proration']=dict(rate='0.516129032258064516',billing_period=dict(starts_at=AT,ends_at=END))
    value['immediate_transaction']=dict(billing_period=dict(starts_at=AT,ends_at=END),adjustments=[],
        details=dict(line_items=[immediate],totals=totals(1600,True)))
    recurring=dict(line_items=[line(item,int(item['amount_minor'])) for item in (intent['offer'],old,offer)],totals=totals(4300,True))
    value['recurring_transaction_details']=deepcopy(recurring)
    value['next_transaction']=dict(billing_period=dict(starts_at=END,ends_at=AFTER),adjustments=[],details=deepcopy(recurring))
    value['update_summary']=dict(credit=dict(amount='0',currency_code='USD'),charge=dict(amount='1600',currency_code='USD'),
        result=dict(action='charge',amount='1600',currency_code='USD'))
    return context,value


class AddonPreviewTests(unittest.TestCase):
    def test_annual_addon_uses_admin_yearly_price_and_original_renewal(self):
        context, value = fixture()
        start, end, added, next_end = ('2026-10-10T00:00:00.123456Z',
            '2027-10-10T00:00:00.123456Z', '2027-04-10T00:00:00.123456Z',
            '2028-10-10T00:00:00.123456Z')
        context.update(calculated_at=added, expires_at='2027-04-10T00:10:00.123456Z',
            old_billing_period=dict(starts_at=start, ends_at=end), next_billed_at=end)
        context['intent']['anchor'] = start
        for offer in [context['intent']['offer'], *context['intent']['addon_offers'], context['offer']]:
            offer['billing_cycle'] = 'year'
        # 3100 is the independently configured annual price, not 12 times it.
        for item in value['items']: item['price']['billing_cycle'] = dict(interval='year', frequency=1)
        value.update(current_billing_period=dict(starts_at=start, ends_at=end), next_billed_at=end,
            billing_cycle=dict(interval='year', frequency=1))
        duration = datetime.fromisoformat(end) - datetime.fromisoformat(start)
        remaining = datetime.fromisoformat(end) - datetime.fromisoformat(added)
        ratio = Decimal(remaining.days) / Decimal(duration.days)
        amount = str(int(Decimal(context['offer']['amount_minor']) * ratio))
        immediate = value['immediate_transaction']
        immediate['billing_period'] = dict(starts_at=added, ends_at=end)
        line = immediate['details']['line_items'][0]
        line['proration'] = dict(rate=format(ratio, '.18f'), billing_period=deepcopy(immediate['billing_period']))
        line['totals'].update(subtotal=amount, total=amount)
        immediate['details']['totals'].update(subtotal=amount, total=amount, grand_total=amount, balance=amount)
        value['update_summary']['charge']['amount'] = value['update_summary']['result']['amount'] = amount
        value['next_transaction']['billing_period'] = dict(starts_at=end, ends_at=next_end)
        result = addon_preview_observation(context, value)
        self.assertEqual((result['charge_minor'], result['paid_end'], result['next_period_end']), (amount, end, next_end))
        self.assertEqual(result['recurring_amount_minor'], '4300')
        value['next_transaction']['billing_period']['ends_at'] = '2027-11-10T00:00:00.123456Z'
        with self.assertRaises(PaymentEvidenceFault): addon_preview_observation(context, value)

    def test_owned_read_precedes_full_preview_and_never_sends_a_mutation(self):
        context,value=fixture();current=deepcopy(value);current['items'].pop()
        calls=[]
        def provider(request):
            calls.append((request.method,request.url.path))
            if request.method=='GET':return httpx.Response(200,json={'data':current})
            self.assertEqual((request.method,request.url.path),('PATCH','/subscriptions/'+SUBSCRIPTION+'/preview'))
            self.assertEqual(json.loads(request.content),dict(items=addon_request_items(context),
                proration_billing_mode='prorated_immediately',on_payment_failure='prevent_change'))
            return httpx.Response(200,json={'data':value})
        api=PaddleAPI(PaddleConfiguration(TARGET,'sandbox',KEY),transport=httpx.MockTransport(provider));self.addCleanup(api.close)
        result,digest=preview_addon(api,context)
        self.assertEqual(result,addon_preview_observation(context,value));self.assertRegex(digest,r'^[a-f0-9]{64}$')
        self.assertEqual(len(calls),2)
        current['customer_id']='ctm_'+'z'*26
        with self.assertRaises(PaymentEvidenceFault):preview_addon(api,context)
        self.assertEqual(len(calls),3)

    def test_api_rejects_incomplete_duplicate_and_caller_controlled_request_fields(self):
        context,_=fixture();items=addon_request_items(context);calls=[]
        def provider(request):calls.append(request);raise AssertionError('invalid request reached provider')
        api=PaddleAPI(PaddleConfiguration(TARGET,'sandbox',KEY),transport=httpx.MockTransport(provider));self.addCleanup(api.close)
        for changed in (None,[],items[:1],items+[items[0]],items*34,
                [items[0],items[1]|{'quantity':True}],[items[0],items[1]|{'next_billed_at':END}]):
            with self.subTest(items=changed),self.assertRaises(PaddleFault):api.preview_subscription_addon(SUBSCRIPTION,changed)
        self.assertEqual(calls,[])

    def test_complete_request_and_prorated_quote_preserve_existing_items(self):
        context,value=fixture();before=deepcopy((context,value))
        self.assertEqual(addon_request_items(context),[dict(price_id=item['price']['id'],quantity=1) for item in value['items']])
        result=addon_preview_observation(context,value)
        self.assertEqual((result['charge_minor'],result['due_now_minor'],result['recurring_amount_minor']),('1600','1600','4300'))
        self.assertEqual(result['paid_end'],END)
        self.assertEqual((context,value),before)
        value['items'].reverse();value['next_transaction']['details']['line_items'].reverse()
        self.assertEqual(addon_preview_observation(context,value),result)

    def test_existing_provider_credit_reduces_cash_without_becoming_editorlm_credits(self):
        for credit in (600,1600):
            context,value=fixture()
            value['immediate_transaction']['details']['totals'].update(credit=str(credit),grand_total=str(1600-credit),balance=str(1600-credit))
            result=addon_preview_observation(context,value)
            self.assertEqual(result['due_now_minor'],str(1600-credit))
            self.assertEqual(result['existing_credit_applied_minor'],str(credit))
            self.assertNotIn('credit_units',result)

    def test_repricing_removal_duplicate_or_rebilling_old_items_is_rejected(self):
        for section in ('items','recurring_transaction_details','next_transaction','immediate_transaction'):
            for mutation in ('remove','duplicate','foreign'):
                context,value=fixture()
                items=value[section] if section=='items' else (value[section] if section=='recurring_transaction_details' else value[section]['details'])['line_items']
                if mutation=='remove':items.pop()
                elif mutation=='duplicate':items.append(deepcopy(items[0]))
                elif section=='items':items[0]['price']['id']='pri_'+'x'*26
                else:items[0]['price_id']='pri_'+'x'*26
                with self.subTest(section=section,mutation=mutation),self.assertRaises(PaymentEvidenceFault):addon_preview_observation(context,value)

    def test_reset_period_old_credit_adjustment_and_nonprorated_rate_are_rejected(self):
        for mutation in ('period','rate','old_credit','adjustment','expired','cycle','money'):
            context,value=fixture()
            if mutation=='period':value['next_billed_at']=AFTER
            elif mutation=='rate':value['immediate_transaction']['details']['line_items'][0]['proration']['rate']='1'
            elif mutation=='old_credit':value['update_summary']['credit']['amount']='200'
            elif mutation=='adjustment':value['immediate_transaction']['adjustments']=[{}]
            elif mutation=='expired':context['expires_at']=AT
            elif mutation=='cycle':context['offer']['billing_cycle']='year'
            else:value['immediate_transaction']['details']['line_items'][0]['totals'].update(total='3100',subtotal='3100')
            with self.subTest(mutation=mutation),self.assertRaises(PaymentEvidenceFault):addon_preview_observation(context,value)

    def test_malformed_or_foreign_provider_data_never_returns_a_quote(self):
        for field in ('customer_id','custom_data','immediate_transaction','items','update_summary'):
            context,value=fixture();value[field]=None
            with self.subTest(field=field),self.assertRaises(PaymentEvidenceFault):addon_preview_observation(context,value)
        context,value=fixture();context['intent']['addon_offers'].append(context['offer'])
        with self.assertRaises(PaymentEvidenceFault):addon_preview_observation(context,value)


if __name__=='__main__':unittest.main()
