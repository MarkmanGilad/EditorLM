"""Owned multi-item upgrade contracts; synthetic and entirely read-only."""
from copy import deepcopy
from datetime import timedelta
import unittest

from paddle_payment import PaymentEvidenceFault,timestamp
from paddle_upgrade_items import upgrade_item_contract,upgrade_item_credit
from test_paddle_upgrade import fixture,AT


def item_fixture():
    context,_,_=fixture()
    base=context['intent']['offer'];interval=context['old_billing_period']
    context['paid_items']=[dict(offer=deepcopy(base),transaction_id=context['old_transaction_id'],
        line_id=context['old_line_id'],paid_start=interval['starts_at'],paid_end=interval['ends_at'],amount_minor=base['amount_minor'])]
    context['intent']['addon_offers']=[]
    for index,kind in enumerate(('storage','capability','compute')):
        addon=base|dict(kind=kind,environment='sandbox',provider_price_id='pri_'+str(index)*26,
            product_id='pro_'+str(index)*26,credit_units='0',amount_minor='310')
        context['intent']['addon_offers'].append(addon)
        context['paid_items'].append(dict(offer=deepcopy(addon),transaction_id='txn_'+str(index)*26,
            line_id='txnitm_'+str(index)*26,paid_start='2026-10-20T00:00:00.123456Z',
            paid_end=interval['ends_at'],amount_minor='210'))
    return context


class UpgradeItemContractTests(unittest.TestCase):
    def test_preserves_all_addons_and_independent_midperiod_payments_without_mutation(self):
        context=item_fixture();before=deepcopy(context)
        result=upgrade_item_contract(context)
        self.assertEqual(result['new_cycle_amount_minor'],'2930')
        self.assertEqual(result['intent']['addon_offers'],context['intent']['addon_offers'])
        self.assertEqual(len(result['items']),4)
        self.assertEqual(context,before)
        result['intent']['addon_offers'][0]['amount_minor']='1'
        self.assertEqual(context,before)

    def test_rejects_missing_duplicate_foreign_or_repriced_paid_items(self):
        original=item_fixture()
        variants=[]
        value=deepcopy(original);value['paid_items'].pop();variants.append(value)
        value=deepcopy(original);value['paid_items'][-1]=deepcopy(value['paid_items'][1]);variants.append(value)
        for key,replacement in [('offer',original['paid_items'][1]['offer']|{'amount_minor':'1'}),
                ('transaction_id','invalid'),('line_id','invalid'),('amount_minor','311'),
                ('amount_minor','0'),('paid_start','2026-10-26T00:00:00Z'),
                ('paid_end','2026-11-11T00:00:00Z'),('cash_minor','210')]:
            value=deepcopy(original);value['paid_items'][1][key]=replacement;variants.append(value)
        for value in variants:
            with self.subTest(value=value['paid_items']),self.assertRaises(PaymentEvidenceFault):upgrade_item_contract(value)

    def test_base_payment_must_be_the_preparations_exact_paid_contract(self):
        context=item_fixture()
        for key,value in [('transaction_id','txn_'+'z'*26),('line_id','txnitm_'+'z'*26),
                ('paid_start','2026-10-20T00:00:00.123456Z'),('amount_minor','500')]:
            changed=deepcopy(context);changed['paid_items'][0][key]=value
            with self.subTest(key=key),self.assertRaises(PaymentEvidenceFault):upgrade_item_contract(changed)

    def test_cannot_silently_drop_addons_change_their_cadence_or_mint_credits(self):
        context=item_fixture()
        for update in ({'billing_cycle':'year'},{'environment':'live'},{'credit_units':'1'}):
            value=deepcopy(context);value['intent']['addon_offers'][0].update(update)
            value['paid_items'][1]['offer'].update(update)
            with self.subTest(update=update),self.assertRaises(PaymentEvidenceFault):upgrade_item_contract(value)
        context['offer']['billing_cycle']='year'
        with self.assertRaises(PaymentEvidenceFault):upgrade_item_contract(context)

    def test_annual_items_are_supported_when_every_owned_contract_matches(self):
        context=item_fixture()
        for offer in (context['intent']['offer'],context['offer'],*context['intent']['addon_offers']):offer['billing_cycle']='year'
        context['old_billing_period']['ends_at']='2027-10-10T00:00:00.123456Z'
        for record in context['paid_items']:
            record['offer']['billing_cycle']='year';record['paid_end']=context['old_billing_period']['ends_at']
        self.assertEqual(len(upgrade_item_contract(context)['items']),4)

    def test_credit_uses_the_actual_shorter_paid_interval_and_never_allocates_cash(self):
        context=item_fixture();record=context['paid_items'][1]
        start=timestamp(AT);upper=start+timedelta(seconds=60)
        proration=dict(rate='0.761904',billing_period=dict(starts_at=AT,ends_at=record['paid_end']))
        totals=dict(subtotal='150',tax='10',total='160',discount='0')
        self.assertEqual(upgrade_item_credit(record,totals,proration,start,upper),160)
        negative={key:('0' if key=='discount' else str(-int(amount))) for key,amount in totals.items()}
        self.assertEqual(upgrade_item_credit(record,negative,proration,start,upper,negative=True),160)
        for amount in (0,105,210,311):
            bad=totals|dict(subtotal=str(amount),tax='0',total=str(amount))
            with self.subTest(amount=amount),self.assertRaises(PaymentEvidenceFault):upgrade_item_credit(record,bad,proration,start,upper)

    def test_credit_rejects_foreign_periods_invalid_rates_and_inverted_tax(self):
        context=item_fixture();record=context['paid_items'][1];start=timestamp(AT)
        totals=dict(subtotal='150',tax='10',total='160',discount='0')
        proration=dict(rate='0.761904',billing_period=dict(starts_at=AT,ends_at=record['paid_end']))
        for rate in (None,'NaN','-1','1.01','0'):
            with self.subTest(rate=rate),self.assertRaises(PaymentEvidenceFault):
                upgrade_item_credit(record,totals,proration|dict(rate=rate),start,start+timedelta(seconds=60))
        for key,value in [('starts_at','2026-10-24T00:00:00Z'),('ends_at','2026-11-11T00:00:00Z')]:
            bad=deepcopy(proration);bad['billing_period'][key]=value
            with self.subTest(key=key),self.assertRaises(PaymentEvidenceFault):
                upgrade_item_credit(record,totals,bad,start,start+timedelta(seconds=60))
        with self.assertRaises(PaymentEvidenceFault):
            upgrade_item_credit(record,totals|dict(subtotal='170',tax='-10'),proration,start,start+timedelta(seconds=60))
