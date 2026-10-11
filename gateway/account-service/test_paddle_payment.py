"""Authoritative provider payload normalization, with all financial data synthetic."""
from copy import deepcopy
import json
import unittest

from paddle_payment import PaymentEvidenceFault, payment_observation, tags
from test_account_deployment import TARGET, USER
from test_paddle_api import CUSTOMER, TRANSACTION, PRODUCT, PRICE, OFFER, price
from test_paddle_checkout import INTENT

SUBSCRIPTION = 'sub_' + 's' * 26
START = '2026-10-10T00:00:00.123456Z'
END = '2026-11-10T00:00:00.123456Z'
TARGET_DATA = {'environment': 'sandbox', 'project_ref': TARGET.project_ref, 'account_origin': TARGET.web_origin}


def evidence(kind='service'):
    offer = OFFER | {'kind': kind, 'billing_cycle': 'month' if kind == 'base' else 'once',
                     'subscription_id': SUBSCRIPTION if kind == 'topup' else None}
    intent = {'id': INTENT, 'account_id': USER, 'environment': 'sandbox', 'dispatch_id': 'ca000000-0000-4000-8000-000000000002',
              'transaction_id': TRANSACTION, 'customer_id': CUSTOMER, 'offer': offer}
    line_total = {'subtotal': '900', 'tax': '100', 'discount': '0', 'total': '1000'}
    cycle = {'interval': 'month', 'frequency': 1} if kind == 'base' else None
    item = {'quantity': 1, 'proration': None, 'price': price() | {'billing_cycle': cycle}}
    txn = {'id': TRANSACTION, 'status': 'completed', 'origin': 'api', 'customer_id': CUSTOMER,
           'custom_data': tags(TARGET_DATA, intent), 'currency_code': 'USD', 'collection_mode': 'automatic',
           'discount_id': None, 'invoice_id': None, 'invoice_number': '123-45678', 'items': [item],
           'subscription_id': SUBSCRIPTION if kind == 'base' else None, 'billing_period': None,
           'details': {'totals': line_total | {'currency_code': 'USD', 'balance': '0', 'credit': '0', 'credit_to_balance': '0', 'grand_total': '1000'},
                       'line_items': [{'id': 'txnitm_' + 'i' * 26, 'price_id': PRICE, 'quantity': 1, 'proration': None,
                                       'product': {'id': PRODUCT}, 'totals': deepcopy(line_total)}]},
           'payments': [{'payment_attempt_id': 'ca000000-0000-4000-8000-000000000003', 'status': 'captured', 'amount': '1000',
                         'captured_at': START, 'method_details': {'card': {'last4': '4242', 'cardholder_name': 'Synthetic Private'}}}]}
    sub = None if kind != 'base' else {'id': SUBSCRIPTION, 'customer_id': CUSTOMER, 'custom_data': tags(TARGET_DATA, intent),
        'status': 'active', 'currency_code': 'USD', 'collection_mode': 'automatic', 'first_billed_at': START,
        'billing_cycle': cycle, 'current_billing_period': {'starts_at': START, 'ends_at': END},
        'discount': None, 'scheduled_change': None, 'canceled_at': None, 'paused_at': None,
        'items': [deepcopy(item) | {'status': 'active', 'recurring': True, 'trial_dates': None}]}
    return intent, txn, sub


class PaymentEvidenceTests(unittest.TestCase):
    def normalize(self, intent, txn, sub=None, **kwargs):
        return payment_observation(TARGET_DATA, intent, txn, sub, **kwargs)

    def test_service_and_topup_preserve_approved_association_without_copying_card_data(self):
        for kind in ('service', 'topup'):
            intent, txn, sub = evidence(kind)
            result = self.normalize(intent, txn, sub)
            self.assertEqual(result['subscription_id'], SUBSCRIPTION if kind == 'topup' else None)
            self.assertEqual(result['amount_minor'], '1000')
            self.assertEqual(result['invoice_id'], '123-45678')
            self.assertIsNone(result['anchor'])
            for private_key in ('method_details','cardholder_name','last4'):
                self.assertNotIn(json.dumps(private_key)+':',json.dumps(result))
            self.assertNotIn('"4242"', json.dumps(result))
            self.assertNotIn('Synthetic Private', json.dumps(result))

    def test_initial_base_binds_provider_period_and_maps_dunning_without_inventing_credit(self):
        intent, txn, sub = evidence('base')
        for status, mapped in [('active', 'active'), ('past_due', 'retrying'), ('canceled', 'ended')]:
            result = self.normalize(intent, txn, sub | {'status': status})
            self.assertEqual(result['subscription_state'], mapped)
            self.assertEqual((result['anchor'], result['paid_start'], result['paid_end']), (START, START, END))
        for status in ('paused', 'trialing', 'other'):
            with self.assertRaisesRegex(PaymentEvidenceFault, 'payment_subscription_review'):
                self.normalize(intent, txn, sub | {'status': status})

    def test_completed_required_and_identity_changes_rejected(self):
        intent, txn, sub = evidence()
        for change in ({'status': 'paid'}, {'status': 'ready'}, {'customer_id': 'ctm_' + 'x' * 26},
                       {'id': 'txn_' + 'x' * 26}, {'origin': 'web'}, {'currency_code': 'EUR'},
                       {'custom_data': txn['custom_data'] | {'editorlm_account_id': INTENT}}):
            with self.subTest(change=change), self.assertRaises(PaymentEvidenceFault):
                self.normalize(intent, txn | change)

    def test_partial_duplicate_or_only_authorized_payment_never_proves_full_capture(self):
        intent, txn, sub = evidence()
        capture = txn['payments'][0]
        for payments in ([capture | {'amount': '999'}], [capture, deepcopy(capture)],
                         [capture | {'status': 'authorized', 'captured_at': None}],
                         [capture | {'captured_at': '2026-02-31T00:00:00Z'}],
                         [capture | {'amount': 1000}], []):
            with self.subTest(payments=payments), self.assertRaises(PaymentEvidenceFault):
                self.normalize(intent, txn | {'payments': payments})
        split = [capture | {'amount': '600'}, capture | {'payment_attempt_id': 'ca000000-0000-4000-8000-000000000004',
                 'amount': '400', 'captured_at': '2026-10-10T00:00:01.123456Z'}]
        self.assertEqual(self.normalize(intent, txn | {'payments': split})['paid_at'], '2026-10-10T00:00:01.123456Z')

    def test_authoritative_totals_reject_discounts_credit_underpayment_and_extra_lines(self):
        intent, txn, sub = evidence()
        for key, value in [('balance', '1'), ('discount', '1'), ('credit', '1000'), ('credit_to_balance', '1'),
                           ('total', '999'), ('grand_total', '900'), ('currency_code', 'EUR'), ('tax', '101')]:
            altered = deepcopy(txn)
            altered['details']['totals'][key] = value
            with self.subTest(key=key), self.assertRaises(PaymentEvidenceFault):
                self.normalize(intent, altered)
        altered = deepcopy(txn)
        altered['details']['line_items'].append(deepcopy(altered['details']['line_items'][0]))
        with self.assertRaises(PaymentEvidenceFault):
            self.normalize(intent, altered)
        for changed in ({'quantity': True}, {'price_id': 'pri_' + 'x' * 26}, {'proration': {'rate': '0.5'}}):
            altered = deepcopy(txn)
            altered['details']['line_items'][0].update(changed)
            with self.assertRaises(PaymentEvidenceFault):
                self.normalize(intent, altered)

    def test_paid_price_may_be_archived_but_cannot_change_financial_terms(self):
        intent, txn, sub = evidence()
        txn['items'][0]['price']['status'] = 'archived'
        self.assertEqual(self.normalize(intent, txn)['status'], 'paid')
        txn['items'][0]['price']['unit_price']['amount'] = '1001'
        with self.assertRaises(PaymentEvidenceFault):
            self.normalize(intent, txn)

    def test_renewal_uses_paid_transaction_window_not_current_subscription_window(self):
        intent, txn, sub = evidence('base')
        intent.update(subscription_id=SUBSCRIPTION, anchor=START)
        txn.update(id='txn_' + 'n' * 26, origin='subscription_recurring', billing_period={'starts_at': END, 'ends_at': '2026-12-10T00:00:00.123456Z'})
        sub['current_billing_period'] = {'starts_at': '2027-01-10T00:00:00.123456Z', 'ends_at': '2027-02-10T00:00:00.123456Z'}
        result = self.normalize(intent, txn, sub, renewal=True)
        self.assertEqual(result['paid_start'], END)
        for changed in ({'billing_period': None}, {'origin': 'subscription_update'}, {'id': TRANSACTION}):
            with self.assertRaises(PaymentEvidenceFault):
                self.normalize(intent, txn | changed, sub, renewal=True)

    def test_missing_initial_period_is_not_replaced_with_a_later_subscription_period(self):
        intent, txn, sub = evidence('base')
        sub['current_billing_period']['starts_at'] = END
        sub['current_billing_period']['ends_at'] = '2026-12-10T00:00:00.123456Z'
        with self.assertRaises(PaymentEvidenceFault):
            self.normalize(intent, txn, sub)
        txn['billing_period'] = {'starts_at': START, 'ends_at': END}
        self.assertEqual(self.normalize(intent, txn, sub)['paid_end'], END)


if __name__ == '__main__':
    unittest.main()
