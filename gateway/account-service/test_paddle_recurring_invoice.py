"""Complete synthetic recurring invoices with independently checked line totals."""
from copy import deepcopy
from datetime import datetime,timezone
import json
import unittest
from uuid import uuid4

from paddle_payment import PaymentEvidenceFault,tags,iso
from paddle_recurring_invoice import recurring_invoice_observation
from paddle_upgrade import month_boundary
from test_paddle_payment import evidence,TARGET_DATA,START,END,SUBSCRIPTION


def invoice_fixture(credit=0,yearly=False,anchor=START):
    intent,transaction,subscription=evidence('base')
    cadence=12 if yearly else 1;cycle='year' if yearly else 'month'
    at=datetime.fromisoformat(anchor.replace('Z','+00:00'))
    start,end=iso(month_boundary(at,cadence)),iso(month_boundary(at,cadence*2))
    intent.update(subscription_id=SUBSCRIPTION,anchor=anchor,provider_anchor=anchor,addon_offers=[])
    intent['offer']['billing_cycle']=cycle
    transaction['items'][0]['price']['billing_cycle']={'interval':cycle,'frequency':1}
    subscription['items'][0]['price']['billing_cycle']={'interval':cycle,'frequency':1}
    for index,kind,amount in ((1,'capability',700),(2,'storage',300)):
        offer=intent['offer']|dict(environment='sandbox',kind=kind,credit_units='0',amount_minor=str(amount),
            provider_price_id='pri_'+str(index)*26,product_id='pro_'+str(index)*26)
        intent['addon_offers'].append(offer)
        item=deepcopy(transaction['items'][0]);item['price'].update(id=offer['provider_price_id'],product_id=offer['product_id'],
            unit_price={'amount':str(amount),'currency_code':'USD'})
        transaction['items'].append(item)
        subscription['items'].append(deepcopy(item)|dict(status='active',recurring=True,trial_dates=None))
        transaction['details']['line_items'].append(dict(id='txnitm_'+str(index)*26,price_id=offer['provider_price_id'],
            quantity=1,proration=None,product={'id':offer['product_id']},
            totals=dict(subtotal=str(amount-amount//10),tax=str(amount//10),discount='0',total=str(amount))))
    custom=tags(TARGET_DATA,intent)|dict(editorlm_addon_id=str(uuid4()),editorlm_addon_dispatch_id=str(uuid4()),editorlm_addon_quote_sha256='a'*64)
    intent['provider_custom_data']=deepcopy(custom)
    transaction.update(id='txn_'+'r'*26,origin='subscription_recurring',custom_data=deepcopy(custom),
        billing_period=dict(starts_at=start,ends_at=end),created_at=start,updated_at=start,billed_at=start)
    transaction['details']['totals'].update(subtotal='1800',tax='200',total='2000',credit=str(credit),grand_total=str(2000-credit))
    transaction['payments'][0].update(amount=str(2000-credit),captured_at=start)
    if credit==2000:transaction['payments']=[]
    subscription.update(custom_data=deepcopy(custom),first_billed_at=anchor,
        billing_cycle=dict(interval=cycle,frequency=1),current_billing_period=deepcopy(transaction['billing_period']))
    return intent,transaction,subscription


class RecurringInvoiceTests(unittest.TestCase):
    def normalize(self,*values):return recurring_invoice_observation(TARGET_DATA,*values)

    def test_one_invoice_retains_all_lines_and_unsplit_cash_credit(self):
        for credit in (0,700,2000):
            values=invoice_fixture(credit);before=deepcopy(values);result=self.normalize(*values)
            self.assertEqual((result['amount_minor'],result['cash_minor'],result['credit_minor']),('2000',str(2000-credit),str(credit)))
            self.assertEqual(len(result['items']),3)
            self.assertEqual(next(item for item in result['items'] if item['kind']=='base')['amount_minor'],'1000')
            self.assertTrue(all('cash_minor' not in item and 'credit_minor' not in item for item in result['items']))
            self.assertEqual(values,before)
            for private_key in ('method_details','cardholder_name','last4'):
                self.assertNotIn(json.dumps(private_key)+':',json.dumps(result))
            self.assertNotIn('"4242"',json.dumps(result));self.assertNotIn('Synthetic Private',json.dumps(result))

    def test_item_order_does_not_change_financial_facts(self):
        values=invoice_fixture();result=self.normalize(*values)
        values[1]['items'].reverse();values[1]['details']['line_items'].reverse();values[2]['items'].reverse()
        self.assertEqual(self.normalize(*values),result)

    def test_missing_unknown_duplicate_and_changed_lines_are_rejected(self):
        for change in ('missing','duplicate','unknown','amount','line_id','quantity','proration'):
            values=invoice_fixture();lines=values[1]['details']['line_items']
            if change=='missing':lines.pop()
            elif change=='duplicate':lines.append(deepcopy(lines[-1]))
            elif change=='unknown':lines[-1]['price_id']='pri_'+'z'*26
            elif change=='amount':lines[-1]['totals']['total']='301'
            elif change=='line_id':lines[-1]['id']=lines[0]['id']
            elif change=='quantity':lines[-1]['quantity']=True
            else:lines[-1]['proration']={}
            with self.subTest(change=change),self.assertRaises(PaymentEvidenceFault):self.normalize(*values)
        values=invoice_fixture();values[1]['items'].pop()
        with self.assertRaises(PaymentEvidenceFault):self.normalize(*values)

    def test_aggregate_money_and_captures_must_match_every_line(self):
        for field,value in (('tax','199'),('subtotal','1801'),('credit','1'),('grand_total','1999'),('balance','1'),('credit_to_balance','1')):
            values=invoice_fixture();values[1]['details']['totals'][field]=value
            with self.subTest(field=field),self.assertRaises(PaymentEvidenceFault):self.normalize(*values)
        values=invoice_fixture();values[1]['payments'][0]['amount']='1000'
        with self.assertRaises(PaymentEvidenceFault):self.normalize(*values)

    def test_historical_invoice_is_separate_from_current_subscription_terms(self):
        intent,transaction,subscription=invoice_fixture()
        current=deepcopy(intent);current['offer']['provider_price_id']='pri_'+'n'*26
        subscription['items'][0]['price']['id']=current['offer']['provider_price_id']
        current['provider_custom_data']=tags(TARGET_DATA,current)|dict(editorlm_upgrade_id=str(uuid4()),
            editorlm_upgrade_dispatch_id=str(uuid4()),editorlm_upgrade_quote_sha256='b'*64)
        subscription['custom_data']=deepcopy(current['provider_custom_data']);intent['subscription_context']=current
        self.assertEqual(self.normalize(intent,transaction,subscription)['correlation'],transaction['custom_data'])
        intent['subscription_context']['account_id']=str(uuid4())
        with self.assertRaises(PaymentEvidenceFault):self.normalize(intent,transaction,subscription)

    def test_calendar_retains_month_end_and_annual_anchor(self):
        for yearly,anchor in ((False,'2026-01-31T12:34:56.123456Z'),(True,'2024-02-29T12:34:56.123456Z')):
            values=invoice_fixture(yearly=yearly,anchor=anchor)
            result=self.normalize(*values)
            self.assertEqual(result['anchor'],anchor)
            values[1]['billing_period']['ends_at']='2028-03-01T12:34:56.123456Z'
            with self.assertRaises(PaymentEvidenceFault):self.normalize(*values)

    def test_nonrecurring_foreign_or_unpaid_transactions_cannot_be_invoices(self):
        for field,value in (('status','paid'),('origin','subscription_update'),('customer_id','ctm_'+'z'*26),
                            ('subscription_id','sub_'+'z'*26),('currency_code','EUR'),('custom_data',{})):
            values=invoice_fixture();values[1][field]=value
            with self.subTest(field=field),self.assertRaises(PaymentEvidenceFault):self.normalize(*values)


if __name__=='__main__':unittest.main()
