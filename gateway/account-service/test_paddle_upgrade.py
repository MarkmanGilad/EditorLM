"""Synthetic upgrade previews: no provider account, charge or subscription update."""
from copy import deepcopy
import json
import unittest

import httpx

from paddle_api import PaddleAPI, PaddleConfiguration, PaddleFault
from paddle_payment import PaymentEvidenceFault
from paddle_upgrade import preview_upgrade, upgrade_preview_observation
from test_account_deployment import TARGET
from test_paddle_api import KEY
from test_paddle_payment import evidence, START, END, SUBSCRIPTION

AT = '2026-10-25T00:00:00.123456Z'
NEXT = '2026-11-25T00:00:00.123456Z'
FOLLOWING = '2026-12-25T00:00:00.123456Z'


def fixture():
    intent, transaction, original = evidence('base')
    intent.update(subscription_id=SUBSCRIPTION, anchor=START)
    offer = intent['offer'] | {'environment': 'sandbox', 'provider_price_id': 'pri_'+'n'*26,
                               'product_id': 'pro_'+'n'*26, 'amount_minor': '2000'}
    context = {'target': PaddleConfiguration(TARGET, 'sandbox', KEY).target,
        'intent': intent, 'offer': offer, 'old_transaction_id': transaction['id'],
        'old_line_id': transaction['details']['line_items'][0]['id'],
        'old_billing_period': {'starts_at': START, 'ends_at': END},
        'quote': {'calculated_at': AT}, 'expires_at': '2026-10-25T00:10:00.123456Z', 'next_billed_at': NEXT}
    value = deepcopy(original)
    value.pop('id')  # Official preview schema does not return a subscription id.
    new_price = value['items'][0]['price']
    new_price.update(id=offer['provider_price_id'], product_id=offer['product_id'],
                     unit_price={'amount': '2000', 'currency_code': 'USD'})
    value['next_billed_at'] = NEXT
    value['current_billing_period']['ends_at'] = NEXT
    line_totals = {'subtotal': '1800', 'tax': '200', 'discount': '0', 'total': '2000'}
    plain = line_totals | {'currency_code': 'USD', 'credit': '0', 'credit_to_balance': '0',
                          'balance': '2000', 'grand_total': '2000'}
    line = {'price_id': offer['provider_price_id'], 'quantity': 1, 'product': {'id': offer['product_id']},
            'totals': deepcopy(line_totals), 'proration': {'rate': '1', 'billing_period': {'starts_at': AT, 'ends_at': NEXT}}}
    adjustment = {'transaction_id': transaction['id'], 'items': [{
        'item_id': context['old_line_id'], 'type': 'proration',
        'proration': {'rate': '0.516129', 'billing_period': {'starts_at': AT, 'ends_at': END}},
        'totals': {'subtotal': '464', 'tax': '52', 'total': '516'}}],
        'totals': {'subtotal': '464', 'tax': '52', 'total': '516', 'currency_code': 'USD'}}
    value['immediate_transaction'] = {'billing_period': {'starts_at': AT, 'ends_at': NEXT},
        'details': {'line_items': [deepcopy(line)],
                    'totals': plain | {'credit': '516', 'balance': '1484', 'grand_total': '1484'}},
        'adjustments': [adjustment]}
    value['recurring_transaction_details'] = {'line_items': [deepcopy(line)], 'totals': deepcopy(plain)}
    value['next_transaction'] = {'billing_period': {'starts_at': NEXT, 'ends_at': FOLLOWING}, 'adjustments': [],
                                'details': {'line_items': [deepcopy(line)], 'totals': deepcopy(plain)}}
    value['update_summary'] = {'credit': {'amount': '-516', 'currency_code': 'USD'},
        'charge': {'amount': '2000', 'currency_code': 'USD'},
        'result': {'action': 'charge', 'amount': '1484', 'currency_code': 'USD'}}
    return context, original, value


class UpgradePreviewTests(unittest.TestCase):
    def test_optional_preview_id_cannot_contradict_the_owned_request(self):
        context, _, value = fixture()
        result = upgrade_preview_observation(context, value)
        value['id'] = SUBSCRIPTION
        self.assertEqual(upgrade_preview_observation(context, value), result)
        value['id'] = 'sub_'+'z'*26
        with self.assertRaises(PaymentEvidenceFault):
            upgrade_preview_observation(context, value)

    def test_documented_negative_line_credit_is_counted_once(self):
        context, _, value = fixture()
        expected = upgrade_preview_observation(context, value)
        immediate = value['immediate_transaction']
        adjustment = immediate['adjustments'].pop()
        old = adjustment['items'][0]
        old_line = {'price_id': context['intent']['offer']['provider_price_id'], 'quantity': -1,
                    'product': {'id': context['intent']['offer']['product_id']},
                    'totals': {key: str(-int(amount)) for key, amount in old['totals'].items()},
                    'proration': old['proration']}
        old_line['totals']['discount'] = '0'
        immediate['details']['line_items'].append(old_line)
        immediate['details']['totals'].update(subtotal='1336', tax='148', total='1484', credit='0')
        # The official example samples line periods a few milliseconds apart.
        old_line['proration']['billing_period']['starts_at'] = '2026-10-25T00:00:00.124456Z'
        self.assertEqual(upgrade_preview_observation(context, value), expected)
        immediate['details']['totals'].update(credit='300', balance='1184', grand_total='1184')
        result = upgrade_preview_observation(context, value)
        self.assertEqual(result['existing_credit_applied_minor'], '300')
        self.assertEqual(result['due_minor'], '1184')
        immediate['adjustments'].append(adjustment)
        with self.assertRaises(PaymentEvidenceFault):
            upgrade_preview_observation(context, value)

    def test_only_fixed_get_and_non_mutating_preview_are_called(self):
        context, original, preview = fixture()
        calls = []
        def provider(request):
            calls.append((request.method, request.url.path))
            self.assertEqual(request.url.host, 'sandbox-api.paddle.com')
            if request.method == 'GET':
                self.assertEqual(request.url.path, '/subscriptions/' + SUBSCRIPTION)
                return httpx.Response(200, json={'data': original})
            self.assertEqual(request.method, 'PATCH')
            self.assertEqual(request.url.path, '/subscriptions/' + SUBSCRIPTION + '/preview')
            self.assertEqual(json.loads(request.content), {'items': [{'price_id': context['offer']['provider_price_id'], 'quantity': 1}],
                'next_billed_at': NEXT, 'proration_billing_mode': 'prorated_immediately', 'on_payment_failure': 'prevent_change'})
            return httpx.Response(200, json={'data': preview})
        api = PaddleAPI(PaddleConfiguration(TARGET, 'sandbox', KEY), transport=httpx.MockTransport(provider))
        self.addCleanup(api.close)
        result, evidence_hash = preview_upgrade(api, context)
        self.assertEqual(result['due_minor'], '1484')
        self.assertEqual(result['old_credit_minor'], '516')
        self.assertEqual(result['new_cycle_amount_minor'], '2000')
        self.assertEqual(result['recurring_amount_minor'], '2000')
        self.assertRegex(evidence_hash, r'^[a-f0-9]{64}$')
        self.assertEqual(len(calls), 2)
        self.assertNotIn('items', result)

    def test_credit_sign_examples_and_preexisting_cash_credit_reconcile(self):
        context, _, value = fixture()
        expected = upgrade_preview_observation(context, value)
        value['update_summary']['credit']['amount'] = '516'
        self.assertEqual(upgrade_preview_observation(context, value), expected)
        value['immediate_transaction']['details']['totals'].update(credit='816', grand_total='1184', balance='1184')
        result = upgrade_preview_observation(context, value)
        self.assertEqual(result['existing_credit_applied_minor'], '300')
        self.assertEqual(result['old_credit_minor'], '516')
        self.assertEqual(result['due_minor'], '1184')

    def test_mismatched_financial_and_identity_fields_are_not_offers(self):
        context, _, original = fixture()
        cases = [(['customer_id'], 'ctm_'+'z'*26), (['custom_data'], {}),
            (['items',0,'quantity'], 2), (['next_billed_at'], END),
            (['immediate_transaction','billing_period','starts_at'], START),
            (['immediate_transaction','details','line_items',0,'totals','total'], '1999'),
            (['immediate_transaction','details','totals','grand_total'], '1485'),
            (['immediate_transaction','details','totals','currency_code'], 'EUR'),
            (['immediate_transaction','adjustments',0,'transaction_id'], 'txn_'+'z'*26),
            (['immediate_transaction','adjustments',0,'items',0,'item_id'], 'txnitm_'+'z'*26),
            (['update_summary','credit','amount'], '500'),
            (['update_summary','result','action'], 'credit'),
            (['recurring_transaction_details','totals','total'], '3000'),
            (['next_transaction','adjustments'], [{}]),
            (['next_transaction','details','totals','currency_code'], 'EUR'),
            (['immediate_transaction','details','line_items',0,'quantity'], True)]
        for path, changed in cases:
            value = deepcopy(original)
            location = value
            for part in path[:-1]:
                location = location[part]
            location[path[-1]] = changed
            with self.subTest(path=path), self.assertRaises(PaymentEvidenceFault):
                upgrade_preview_observation(context, value)

    def test_matched_but_non_prorated_credit_is_rejected(self):
        context, _, value = fixture()
        adjustment = value['immediate_transaction']['adjustments'][0]
        adjustment['totals'].update(subtotal='900', tax='100', total='1000')
        adjustment['items'][0]['totals'].update(subtotal='900', tax='100', total='1000')
        value['immediate_transaction']['details']['totals'].update(credit='1000', balance='1000', grand_total='1000')
        value['update_summary']['credit']['amount'] = '-1000'
        value['update_summary']['result']['amount'] = '1000'
        with self.assertRaisesRegex(PaymentEvidenceFault, 'upgrade_credit_not_prorated'):
            upgrade_preview_observation(context, value)

    def test_unused_annual_payment_credit_remains_money_not_usage_credits(self):
        context, _, value = fixture()
        context['intent']['offer'].update(amount_minor='10000', billing_cycle='year')
        context['old_billing_period']['ends_at'] = '2027-10-10T00:00:00.123456Z'
        adjustment = value['immediate_transaction']['adjustments'][0]
        adjustment['items'][0]['proration']['billing_period']['ends_at'] = context['old_billing_period']['ends_at']
        adjustment['items'][0]['totals'].update(subtotal='8630', tax='959', total='9589')
        adjustment['totals'].update(subtotal='8630', tax='959', total='9589')
        value['immediate_transaction']['details']['totals'].update(credit='2000', balance='0', grand_total='0')
        value['update_summary']['credit']['amount'] = '9589'
        value['update_summary']['result'].update(action='credit', amount='7589')
        result = upgrade_preview_observation(context, value)
        self.assertEqual(result['future_credit_minor'], '7589')
        self.assertEqual(result['due_minor'], '0')
        self.assertNotIn('grant_credit_units', result)
        immediate = value['immediate_transaction']
        immediate['adjustments'] = []
        immediate['details']['line_items'].append({
            'price_id': context['intent']['offer']['provider_price_id'], 'quantity': -1,
            'product': {'id': context['intent']['offer']['product_id']},
            'totals': {'subtotal': '-8630', 'tax': '-959', 'total': '-9589', 'discount': '0'},
            'proration': deepcopy(adjustment['items'][0]['proration'])})
        immediate['details']['totals'].update(subtotal='-6830', tax='-759', total='-7589',
                                               credit='0', credit_to_balance='7589')
        self.assertEqual(upgrade_preview_observation(context, value), result)
        for field, wrong in [('price_id', 'pri_'+'z'*26), ('quantity', -2), ('quantity', True)]:
            changed = deepcopy(value)
            changed['immediate_transaction']['details']['line_items'][1][field] = wrong
            with self.subTest(field=field, wrong=wrong), self.assertRaises(PaymentEvidenceFault):
                upgrade_preview_observation(context, changed)

    def test_zero_rounded_proration_does_not_require_a_fictitious_adjustment(self):
        context, _, value = fixture()
        at, next_at, following = ('2026-11-09T23:59:59.123456Z', '2026-12-09T23:59:59.123456Z', '2027-01-09T23:59:59.123456Z')
        context['quote']['calculated_at'] = at
        context.update(expires_at=END, next_billed_at=next_at)
        value['next_billed_at'] = next_at
        value['current_billing_period']['ends_at'] = next_at
        immediate = value['immediate_transaction']
        immediate['billing_period'] = {'starts_at': at, 'ends_at': next_at}
        immediate['details']['line_items'][0]['proration']['billing_period'] = deepcopy(immediate['billing_period'])
        immediate['adjustments'] = []
        immediate['details']['totals'].update(credit='0', balance='2000', grand_total='2000')
        value['update_summary']['credit']['amount'] = '0'
        value['update_summary']['result']['amount'] = '2000'
        value['next_transaction']['billing_period'] = {'starts_at': next_at, 'ends_at': following}
        self.assertEqual(upgrade_preview_observation(context, value)['old_credit_minor'], '0')

    def test_foreign_current_read_stops_before_preview_and_bad_dates_are_local(self):
        context, original, _ = fixture()
        original['customer_id'] = 'ctm_'+'z'*26
        calls = []
        def provider(request):
            calls.append(request.method)
            return httpx.Response(200, json={'data': original})
        api = PaddleAPI(PaddleConfiguration(TARGET, 'sandbox', KEY), transport=httpx.MockTransport(provider))
        self.addCleanup(api.close)
        with self.assertRaises(PaymentEvidenceFault):
            preview_upgrade(api, context)
        self.assertEqual(calls, ['GET'])
        with self.assertRaises(PaddleFault):
            api.preview_subscription_upgrade(SUBSCRIPTION, context['offer']['provider_price_id'], 'not-a-date')
        self.assertEqual(calls, ['GET'])

    def test_preview_timeout_never_retries_or_calls_a_mutating_endpoint(self):
        context, original, _ = fixture()
        calls = []
        def provider(request):
            calls.append((request.method, request.url.path))
            if request.method == 'GET':
                return httpx.Response(200, json={'data': original})
            self.assertTrue(request.url.path.endswith('/preview'))
            raise httpx.ReadTimeout('synthetic preview timeout')
        api = PaddleAPI(PaddleConfiguration(TARGET, 'sandbox', KEY), transport=httpx.MockTransport(provider))
        self.addCleanup(api.close)
        with self.assertRaises(PaddleFault):
            preview_upgrade(api, context)
        self.assertEqual(len(calls), 2)


if __name__ == '__main__':
    unittest.main()
