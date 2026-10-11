"""Deferred changes tested with synthetic HTTP; no provider account access."""
from copy import deepcopy
import json
import unittest

import httpx

from paddle_api import PaddleAPI, PaddleConfiguration
from paddle_payment import PaymentEvidenceFault
from paddle_renewal_change import preview_renewal_change, renewal_preview_observation
from test_account_deployment import TARGET
from test_paddle_api import KEY
from test_paddle_payment import evidence, START, END, SUBSCRIPTION


def fixture(cycle='month', paid_end=END):
    intent, _, original = evidence('base')
    intent.update(subscription_id=SUBSCRIPTION, anchor=START)
    original['next_billed_at'] = paid_end
    original['current_billing_period']['ends_at'] = paid_end
    offer = intent['offer'] | {'environment': 'sandbox', 'provider_price_id': 'pri_'+'n'*26,
        'product_id': 'pro_'+'n'*26, 'amount_minor': '500', 'billing_cycle': cycle}
    context = {'target': PaddleConfiguration(TARGET, 'sandbox', KEY).target, 'intent': intent,
        'offer': offer, 'old_billing_period': deepcopy(original['current_billing_period']),
        'calculated_at': '2026-10-25T00:00:00.123456Z', 'expires_at': '2026-10-25T00:10:00.123456Z',
        'next_billed_at': paid_end}
    preview = deepcopy(original)
    del preview['id']
    preview['billing_cycle'] = {'interval': cycle, 'frequency': 1}
    preview['items'][0]['price'].update(id=offer['provider_price_id'], product_id=offer['product_id'],
        unit_price={'amount': '500', 'currency_code': 'USD'}, billing_cycle=preview['billing_cycle'])
    totals = {'subtotal': '450', 'tax': '50', 'discount': '0', 'total': '500'}
    line = {'price_id': offer['provider_price_id'], 'quantity': 1, 'product': {'id': offer['product_id']},
        'totals': deepcopy(totals), 'proration': None}
    # Fixture dates are deliberately explicit, independent of the production
    # month-boundary helper, including year/month switching and end-of-month.
    boundaries = {(END, 'month'): '2026-12-10T00:00:00.123456Z',
        (END, 'year'): '2027-11-10T00:00:00.123456Z',
        ('2027-01-31T00:00:00.123456Z', 'month'): '2027-02-28T00:00:00.123456Z'}
    preview.update(immediate_transaction=None, update_summary=None,
        recurring_transaction_details={'line_items': [deepcopy(line)], 'totals': totals | {'currency_code': 'USD'}},
        next_transaction={'billing_period': {'starts_at': paid_end, 'ends_at': boundaries[(paid_end, cycle)]},
            'adjustments': [], 'details': {'line_items': [deepcopy(line)], 'totals': totals | {
                'currency_code': 'USD', 'credit': '0', 'credit_to_balance': '0', 'grand_total': '500', 'balance': '500'}}})
    return context, original, preview


class RenewalPreviewTests(unittest.TestCase):
    def test_preserves_paid_end_across_billing_frequencies_and_month_end(self):
        for cycle, end in [('month', END), ('year', END), ('month', '2027-01-31T00:00:00.123456Z')]:
            with self.subTest(cycle=cycle, end=end):
                context, _, value = fixture(cycle, end)
                before = deepcopy((context, value))
                result = renewal_preview_observation(context, value)
                self.assertEqual(result['effective_at'], end)
                self.assertEqual(result['next_period_end'], value['next_transaction']['billing_period']['ends_at'])
                self.assertEqual(result['due_now_minor'], '0')
                self.assertEqual(result['credit_now_minor'], '0')
                self.assertEqual(result['recurring_amount_minor'], '500')
                self.assertEqual((context, value), before)

    def test_current_ownership_read_precedes_fixed_non_mutating_preview(self):
        context, original, value = fixture()
        calls = []
        def provider(request):
            calls.append((request.method, request.url.path))
            self.assertEqual(request.url.host, 'sandbox-api.paddle.com')
            if request.method == 'GET':
                self.assertEqual(request.url.path, '/subscriptions/'+SUBSCRIPTION)
                return httpx.Response(200, json={'data': original})
            self.assertEqual((request.method, request.url.path), ('PATCH', '/subscriptions/'+SUBSCRIPTION+'/preview'))
            self.assertEqual(json.loads(request.content), {'items': [{'price_id': context['offer']['provider_price_id'], 'quantity': 1}],
                'next_billed_at': END, 'proration_billing_mode': 'do_not_bill', 'on_payment_failure': 'prevent_change'})
            return httpx.Response(200, json={'data': value})
        api = PaddleAPI(PaddleConfiguration(TARGET, 'sandbox', KEY), transport=httpx.MockTransport(provider))
        self.addCleanup(api.close)
        result, digest = preview_renewal_change(api, context)
        self.assertEqual(len(calls), 2)
        self.assertRegex(digest, '^[a-f0-9]{64}$')
        self.assertEqual(result, renewal_preview_observation(context, value))
        original['customer_id'] = 'ctm_'+'z'*26
        with self.assertRaises(PaymentEvidenceFault):
            preview_renewal_change(api, context)
        self.assertEqual(len(calls), 3)  # Ownership failure never reaches preview.

    def test_foreign_fields_money_changes_and_paid_period_changes_rejected(self):
        context, _, value = fixture()
        cases = [(['id'], 'sub_'+'z'*26), (['customer_id'], 'ctm_'+'z'*26), (['custom_data'], {}),
            (['current_billing_period', 'starts_at'], '2026-10-25T00:00:00.123456Z'),
            (['current_billing_period', 'ends_at'], '2026-11-11T00:00:00.123456Z'),
            (['next_billed_at'], '2026-11-11T00:00:00.123456Z'), (['immediate_transaction'], {}),
            (['items', 0, 'quantity'], True), (['items', 0, 'price', 'unit_price', 'amount'], '501'),
            (['next_transaction', 'adjustments'], [{}]),
            (['next_transaction', 'billing_period', 'starts_at'], START),
            (['next_transaction', 'details', 'line_items', 0, 'proration'], {'rate': '0.5'}),
            (['next_transaction', 'details', 'totals', 'credit_to_balance'], '1'),
            (['next_transaction', 'details', 'totals', 'grand_total'], '499'),
            (['next_transaction', 'details', 'totals', 'currency_code'], 'EUR'),
            (['recurring_transaction_details', 'totals', 'total'], '501')]
        for path, replacement in cases:
            altered = deepcopy(value)
            node = altered
            for key in path[:-1]:
                node = node[key]
            node[path[-1]] = replacement
            with self.subTest(path=path), self.assertRaises(PaymentEvidenceFault):
                renewal_preview_observation(context, altered)
        altered = deepcopy(value)
        altered['next_transaction']['details']['line_items'] *= 2
        with self.assertRaises(PaymentEvidenceFault):
            renewal_preview_observation(context, altered)

    def test_existing_cash_credit_is_distinct_from_new_change_credit(self):
        context, _, value = fixture()
        value['next_transaction']['details']['totals'].update(credit='200', grand_total='300', balance='300')
        value['update_summary'] = {key: {'amount': '0', 'currency_code': 'USD'} for key in ('charge', 'credit', 'result')}
        value['update_summary']['result']['action'] = 'charge'
        value['next_transaction']['details']['line_items'][0]['proration'] = {
            'rate': '1.000000', 'billing_period': deepcopy(value['next_transaction']['billing_period'])}
        result = renewal_preview_observation(context, value)
        self.assertEqual(result['next_due_minor'], '300')
        self.assertEqual(result['existing_credit_applied_minor'], '200')
        self.assertEqual(result['credit_now_minor'], '0')
        for key in ('charge', 'credit', 'result'):
            changed = deepcopy(value)
            changed['update_summary'][key]['amount'] = '1'
            with self.subTest(key=key), self.assertRaises(PaymentEvidenceFault):
                renewal_preview_observation(context, changed)
        changed=deepcopy(value)
        changed['next_transaction']['details']['line_items'][0]['totals'].update(subtotal='-1', tax='501')
        with self.assertRaises(PaymentEvidenceFault):
            renewal_preview_observation(context, changed)
        changed=deepcopy(value)
        changed['next_transaction']['details']['line_items'][0]['proration']['billing_period']['starts_at']=START
        with self.assertRaises(PaymentEvidenceFault):
            renewal_preview_observation(context, changed)

    def test_expiry_boundary_and_cancellation_are_not_silently_repriced(self):
        context, _, value = fixture()
        for change in ({'expires_at': END}, {'calculated_at': context['expires_at']}, {'next_billed_at': START}):
            with self.subTest(change=change), self.assertRaises(PaymentEvidenceFault):
                renewal_preview_observation(context | change, value)
        value['scheduled_change'] = {'action': 'cancel', 'effective_at': END, 'resume_at': None}
        with self.assertRaises(PaymentEvidenceFault):
            renewal_preview_observation(context, value)
