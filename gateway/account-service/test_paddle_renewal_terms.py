"""Synthetic historical/new subscription terms and cash-credit renewals."""
from copy import deepcopy
import unittest

from paddle_payment import PaymentEvidenceFault, payment_observation, tags
from paddle_subscription import subscription_observation
from test_paddle_payment import evidence, TARGET_DATA, START, SUBSCRIPTION


def renewal_fixture(*, credit=0, historical=False):
    intent, tx, sub = evidence('base')
    sub = deepcopy(sub)
    intent.update(subscription_id=SUBSCRIPTION, anchor=START, provider_anchor=START)
    root_tags = tags(TARGET_DATA, intent)
    upgrade_tags = root_tags | {'editorlm_upgrade_id': 'cf000000-0000-4000-8000-000000000001',
        'editorlm_upgrade_dispatch_id': 'cf000000-0000-4000-8000-000000000002', 'editorlm_upgrade_quote_sha256': 'a'*64}
    new_offer = intent['offer'] | {'provider_price_id': 'pri_'+'n'*26, 'product_id': 'pro_'+'n'*26, 'amount_minor': '2000'}
    sub['custom_data'] = upgrade_tags
    sub['items'][0]['price'].update(id=new_offer['provider_price_id'], product_id=new_offer['product_id'],
                                   unit_price={'amount': '2000', 'currency_code': 'USD'})
    current = deepcopy(intent) | {'offer': new_offer, 'provider_custom_data': upgrade_tags}
    intent['subscription_context'] = current
    if historical:
        starts, ends = '2026-11-10T00:00:00.123456Z', '2026-12-10T00:00:00.123456Z'
        # Current annual plan need not have the old transaction's monthly cycle.
        current['offer']['billing_cycle'] = 'year'
        sub['billing_cycle']['interval'] = 'year'
        sub['items'][0]['price']['billing_cycle']['interval'] = 'year'
        amount = 1000
    else:
        intent.update(offer=new_offer, anchor='2026-10-25T00:00:00.123456Z', provider_custom_data=upgrade_tags)
        tx['custom_data'] = upgrade_tags
        tx['items'][0]['price'] = deepcopy(sub['items'][0]['price'])
        tx['details']['line_items'][0].update(price_id=new_offer['provider_price_id'], product={'id': new_offer['product_id']},
                                            totals={'subtotal': '1800', 'tax': '200', 'discount': '0', 'total': '2000'})
        tx['details']['totals'].update(subtotal='1800', tax='200', total='2000')
        starts, ends = '2026-11-25T00:00:00.123456Z', '2026-12-25T00:00:00.123456Z'
        amount = 2000
    tx.update(id='txn_'+'r'*26, origin='subscription_recurring', billing_period={'starts_at': starts, 'ends_at': ends}, billed_at=starts)
    tx['details']['totals'].update(credit=str(credit), grand_total=str(amount-credit))
    tx['payments'][0].update(amount=str(amount-credit), captured_at=starts)
    if credit == amount:
        tx['payments'] = []
    return intent, tx, sub


class RenewalTermsTests(unittest.TestCase):
    def test_new_renewal_preserves_original_provider_anchor_and_uses_new_credit_anchor(self):
        intent, tx, sub = renewal_fixture(credit=516)
        result = payment_observation(TARGET_DATA, intent, tx, sub, renewal=True)
        self.assertEqual(result['amount_minor'], '2000')
        self.assertEqual(result['anchor'], intent['anchor'])
        self.assertNotEqual(result['anchor'], sub['first_billed_at'])
        self.assertEqual(result['payment_funding'], {'cash_minor': '1484', 'credit_minor': '516'})
        self.assertEqual(subscription_observation(TARGET_DATA, intent['subscription_context'], sub)['state'], 'active')

    def test_fully_credit_funded_completed_renewal_has_zero_cash(self):
        intent, tx, sub = renewal_fixture(credit=2000)
        result = payment_observation(TARGET_DATA, intent, tx, sub, renewal=True)
        self.assertEqual(result['payment_funding'], {'cash_minor': '0', 'credit_minor': '2000'})
        self.assertEqual(result['paid_at'], tx['billed_at'])
        tx['status'] = 'paid'
        with self.assertRaises(PaymentEvidenceFault):
            payment_observation(TARGET_DATA, intent, tx, sub, renewal=True)

    def test_old_delayed_monthly_transaction_keeps_its_terms_under_current_annual_plan(self):
        intent, tx, sub = renewal_fixture(historical=True)
        result = payment_observation(TARGET_DATA, intent, tx, sub, renewal=True)
        self.assertEqual(result['amount_minor'], '1000')
        self.assertEqual(result['provider_price_id'], intent['offer']['provider_price_id'])
        self.assertEqual(result['anchor'], START)
        self.assertNotIn('payment_funding', result)

    def test_initial_replay_uses_its_recorded_period_after_current_period_changes(self):
        intent, tx, sub = renewal_fixture(historical=True)
        tx.update(id=intent['transaction_id'], origin='api', billing_period=None)
        intent['initial_billing_period'] = {'starts_at': START, 'ends_at': '2026-11-10T00:00:00.123456Z'}
        sub['current_billing_period'] = {'starts_at': '2026-12-25T00:00:00.123456Z', 'ends_at': '2027-12-25T00:00:00.123456Z'}
        result = payment_observation(TARGET_DATA, intent, tx, sub)
        self.assertEqual(result['paid_start'], START)
        self.assertEqual(result['paid_end'], intent['initial_billing_period']['ends_at'])
        del intent['initial_billing_period']
        with self.assertRaises(PaymentEvidenceFault):
            payment_observation(TARGET_DATA, intent, tx, sub)

    def test_credit_is_not_capture_and_changed_identity_or_current_price_is_rejected(self):
        for variant in ('unpaid', 'missing_credit', 'extra_credit', 'foreign_tags', 'foreign_current', 'wrong_current_price', 'wrong_anchor'):
            intent, tx, sub = renewal_fixture(credit=516)
            if variant == 'unpaid':
                tx['payments'] = []
            elif variant == 'missing_credit':
                tx['details']['totals']['credit'] = '515'
            elif variant == 'extra_credit':
                tx['details']['totals']['credit'] = '2001'
            elif variant == 'foreign_tags':
                tx['custom_data'] = tx['custom_data'] | {'editorlm_upgrade_quote_sha256': 'b'*64}
            elif variant == 'foreign_current':
                intent['subscription_context']['account_id'] = 'cf000000-0000-4000-8000-000000000099'
            elif variant == 'wrong_current_price':
                sub['items'][0]['price']['unit_price']['amount'] = '1999'
            else:
                sub['first_billed_at'] = intent['anchor']
            with self.subTest(variant=variant), self.assertRaises(PaymentEvidenceFault):
                payment_observation(TARGET_DATA, intent, tx, sub, renewal=True)


if __name__ == '__main__':
    unittest.main()
