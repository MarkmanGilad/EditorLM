"""Subscription lifecycle evidence must remain tied to the paid local owner."""
from copy import deepcopy
import unittest

from paddle_payment import PaymentEvidenceFault
from paddle_subscription import subscription_observation
from test_paddle_payment import evidence, TARGET_DATA, START, END, SUBSCRIPTION


class SubscriptionEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.intent, _, self.subscription = evidence('base')
        self.intent.update(subscription_id=SUBSCRIPTION, anchor=START)

    def normalize(self, value):
        return subscription_observation(TARGET_DATA, self.intent, value)

    def test_active_dunning_and_scheduled_cancellation_do_not_claim_payment(self):
        for state, expected in [('active', 'active'), ('past_due', 'retrying')]:
            actual = self.normalize(self.subscription | {'status': state})
            self.assertEqual(actual, {'subscription_id': SUBSCRIPTION, 'customer_id': self.intent['customer_id'],
                'state': expected, 'cancel_at': None, 'ended_at': None})
        actual = self.normalize(self.subscription | {'scheduled_change': {'action': 'cancel', 'effective_at': END, 'resume_at': None}})
        self.assertEqual(actual['state'], 'active')
        self.assertEqual(actual['cancel_at'], END)

    def test_final_cancellation_requires_provider_end_and_no_pending_change(self):
        ended = self.subscription | {'status': 'canceled', 'canceled_at': END, 'current_billing_period': None}
        self.assertEqual(self.normalize(ended)['ended_at'], END)
        for changed in ({'canceled_at': None}, {'canceled_at': 'tomorrow'}, {'status': 'active'},
                        {'scheduled_change': {'action': 'cancel', 'effective_at': END}}):
            with self.subTest(changed=changed), self.assertRaises(PaymentEvidenceFault):
                self.normalize(ended | changed)

    def test_missing_state_fields_cannot_silently_clear_a_cancellation(self):
        for field in ('canceled_at', 'scheduled_change', 'paused_at', 'discount', 'items'):
            value = deepcopy(self.subscription)
            del value[field]
            with self.subTest(field=field), self.assertRaises(PaymentEvidenceFault):
                self.normalize(value)

    def test_unapproved_product_owner_and_cycle_changes_require_review(self):
        for changed in ({'customer_id': 'ctm_' + 'x' * 26}, {'id': 'sub_' + 'x' * 26},
                        {'first_billed_at': END}, {'currency_code': 'EUR'}, {'collection_mode': 'manual'},
                        {'custom_data': {}}, {'billing_cycle': {'interval': 'month', 'frequency': True}},
                        {'discount': {'id': 'dsc_' + 'x' * 26}}, {'status': 'paused'}, {'status': 'trialing'},
                        {'scheduled_change': {'action': 'pause', 'effective_at': END}}):
            with self.subTest(changed=changed), self.assertRaises(PaymentEvidenceFault):
                self.normalize(self.subscription | changed)
        for alter in ('quantity', 'price', 'extra'):
            value = deepcopy(self.subscription)
            if alter == 'quantity':
                value['items'][0]['quantity'] = 2
            elif alter == 'price':
                value['items'][0]['price']['id'] = 'pri_' + 'x' * 26
            else:
                value['items'].append(deepcopy(value['items'][0]))
            with self.subTest(alter=alter), self.assertRaises(PaymentEvidenceFault):
                self.normalize(value)


if __name__ == '__main__':
    unittest.main()
