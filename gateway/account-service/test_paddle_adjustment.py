"""Authoritative adjustment reads: no provider writes and no credit decisions."""
from copy import deepcopy
import unittest

import httpx

from paddle_api import PaddleAPI, PaddleConfiguration, PaddleFault
from paddle_adjustment import adjustment_observation
from paddle_payment import PaymentEvidenceFault
from test_account_deployment import TARGET
from test_paddle_api import KEY, CUSTOMER, TRANSACTION

ADJUSTMENT = 'adj_' + 'a'*26
LINE = 'txnitm_' + 'l'*26


def adjustment():
    return dict(id=ADJUSTMENT, transaction_id=TRANSACTION, customer_id=CUSTOMER, subscription_id=None,
        action='refund', status='approved', type='partial', currency_code='USD',
        reason='private provider free text must not enter our records',
        created_at='2026-10-10T01:00:00Z', updated_at='2026-10-10T02:00:00Z',
        items=[dict(id='adjitm_' + 'i'*26, item_id=LINE, type='partial', amount='100', proration=None,
                    totals=dict(subtotal='92', tax='8', total='100'))],
        totals=dict(subtotal='92', tax='8', total='100', currency_code='USD', fee='5', earnings='87'),
        payout_totals={'private': 'omitted'})


class AdjustmentTests(unittest.TestCase):
    def test_projection_preserves_tax_and_amount_but_not_free_text(self):
        value = adjustment_observation(adjustment())
        self.assertEqual(value['total_minor'], '100')
        self.assertEqual(value['items'][0]['tax_minor'], '8')
        self.assertEqual(value['updated_at'], '2026-10-10T02:00:00.000000Z')
        self.assertNotIn('reason', value)
        self.assertNotIn('payout_totals', value)

    def test_actions_and_statuses_are_facts_not_automatic_credit_rules(self):
        for action in ('refund', 'credit', 'credit_reverse', 'chargeback', 'chargeback_reverse',
                       'chargeback_warning', 'chargeback_warning_reverse'):
            for status in ('pending_approval', 'approved', 'rejected', 'reversed'):
                value = adjustment_observation(adjustment() | dict(action=action, status=status))
                self.assertEqual((value['action'], value['status']), (action, status))
                self.assertNotIn('credit_units', value)

    def test_nullable_provider_adjustment_type_is_preserved(self):
        value=adjustment_observation(adjustment()|dict(action='chargeback_reverse',type=None))
        self.assertIsNone(value['type'])
        self.assertEqual(value['total_minor'],'100')
        with self.assertRaises(PaymentEvidenceFault):
            adjustment_observation(adjustment()|dict(type='unexpected'))

    def test_malformed_money_items_dates_and_scope_are_rejected(self):
        bad = []
        for fields in (dict(currency_code='EUR'), dict(status='unknown'), dict(updated_at='2026-10-09T00:00:00Z'),
                       dict(items=[]), dict(transaction_id='txn_bad')):
            bad.append(adjustment() | fields)
        value = adjustment(); value['totals']['tax'] = '7'; bad.append(value)
        value = adjustment(); value['items'][0]['amount'] = '99'; bad.append(value)
        value = adjustment(); value['items'][0]['totals']['total'] = 100; bad.append(value)
        value = adjustment(); value['items'] *= 2; bad.append(value)
        value = adjustment(); value['items'][0]['type'] = 'tax'; bad.append(value)
        for value in bad:
            with self.subTest(value=value), self.assertRaises(PaymentEvidenceFault):
                adjustment_observation(value)

    def test_proration_is_retained_without_becoming_a_refund_decision(self):
        value = adjustment(); value['action'] = 'credit'
        value['items'][0].update(type='proration', amount=None, proration=dict(rate='0.5', billing_period=dict(
            starts_at='2026-10-01T00:00:00Z', ends_at='2026-11-01T00:00:00Z')))
        result = adjustment_observation(value)
        self.assertEqual(result['items'][0]['proration']['rate'], '0.5')
        value['items'][0]['proration']['rate'] = '1.1'
        with self.assertRaises(PaymentEvidenceFault):
            adjustment_observation(value)

    def test_distinct_adjustment_items_can_refer_to_the_same_transaction_line(self):
        value = adjustment()
        value['items'].append(deepcopy(value['items'][0]) | {'id': 'adjitm_' + 'j'*26})
        value['totals'].update(subtotal='184', tax='16', total='200')
        result = adjustment_observation(value)
        self.assertEqual(len(result['items']), 2)
        self.assertEqual(result['total_minor'], '200')

    def test_id_filtered_read_does_not_follow_a_provider_link_or_mutate(self):
        requests = []
        def provider(request):
            requests.append(request)
            self.assertEqual(request.method, 'GET')
            self.assertEqual(request.url.host, 'sandbox-api.paddle.com')
            self.assertEqual(request.url.path, '/adjustments')
            self.assertEqual(dict(request.url.params), dict(id=ADJUSTMENT, per_page='30', order_by='id[ASC]'))
            return httpx.Response(200, json={'data': [adjustment()], 'meta': {'pagination':
                {'has_more': False, 'per_page': 30, 'estimated_total': -1, 'next': 'https://foreign.example/'}}})
        api = PaddleAPI(PaddleConfiguration(TARGET, 'sandbox', KEY), transport=httpx.MockTransport(provider))
        self.addCleanup(api.close)
        self.assertEqual(api.adjustment(ADJUSTMENT).data['id'], ADJUSTMENT)
        self.assertEqual(len(requests), 1)

    def test_missing_or_foreign_adjustment_is_not_proof(self):
        for rows in ([], [adjustment() | {'id': 'adj_' + 'b'*26}], [adjustment(), adjustment()]):
            def provider(request):
                return httpx.Response(200, json={'data': deepcopy(rows), 'meta': {'pagination':
                    {'has_more': False, 'per_page': 30, 'next': ''}}})
            api = PaddleAPI(PaddleConfiguration(TARGET, 'sandbox', KEY), transport=httpx.MockTransport(provider))
            self.addCleanup(api.close)
            with self.assertRaises(PaddleFault):
                api.adjustment(ADJUSTMENT)


if __name__ == '__main__':
    unittest.main()
