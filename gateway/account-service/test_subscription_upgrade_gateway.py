"""Owner upgrade transport and lost-response recovery; all HTTP is synthetic."""
from copy import deepcopy
import json
import unittest
from uuid import uuid4

import httpx

from account_gateway import AccountFault
from subscription_upgrade_gateway import SubscriptionUpgradeGateway, snapshot
import test_purchase_configuration as configuration_tests
from test_sales_admin import proposal


class UpgradeGatewayTests(unittest.TestCase):
    parse = configuration_tests.PurchaseConfigurationTests.parse

    def setUp(self):
        configuration_tests.PurchaseConfigurationTests.setUp(self)
        self.upgrades = SubscriptionUpgradeGateway(self.purchases)
        self.action, self.price, self.consent = (str(uuid4()) for _ in range(3))
        self.item = {'id': self.action, 'environment': 'sandbox', 'state': 'waiting', 'price_id': self.price,
            'price_revision': 1, 'policy_revision': 1, 'created_at': '2026-10-10T00:00:00Z', 'expires_at': '2026-10-10T00:10:00Z',
            'offer': proposal(kind='base', billing_cycle='month', credits='2000', plan_id=str(uuid4()), plan_revision=1,
                terms_version=self.documents['terms']['version'], privacy_version=self.documents['privacy']['version'])
                | {'credit_units': '2000000000', 'quantity': 1, 'currency': 'USD', 'tax_mode': 'included', 'definition_sha256': 'c'*64},
            'credit_quote': None, 'money_quote': None, 'quote_sha256': None, 'consent_action_id': None}
        self.saved = None
        self.lose = None

    def rpc(self, request):
        self.assertEqual(request.headers['authorization'], 'Bearer synthetic-access')
        name, body = request.url.path.rsplit('/', 1)[1], json.loads(request.content)
        self.calls.append((name, body))
        if name == 'get_editorlm_purchase_context':
            return httpx.Response(200, json=self.context)
        if name == 'get_editorlm_subscription_upgrade':
            self.assertEqual(body, {'p_id': self.action})
        elif name == 'prepare_editorlm_subscription_upgrade':
            self.assertEqual(body, {'p_action_id': self.action, 'p_price_id': self.price, 'p_revision': 1})
            self.saved = deepcopy(self.item)
        elif name == 'accept_editorlm_subscription_upgrade':
            self.assertEqual(body, {'p_id': self.action, 'p_action_id': self.consent, 'p_quote_sha256': 'a'*64,
                'p_terms_version': self.item['offer']['terms_version'], 'p_privacy_version': self.item['offer']['privacy_version']})
            self.saved = self.saved | {'state': 'accepted', 'consent_action_id': self.consent}
        elif name == 'cancel_editorlm_subscription_upgrade':
            self.assertEqual(body, {'p_id': self.action})
            self.saved = self.saved | {'state': 'cancelled'}
        else:
            raise AssertionError('unexpected RPC: ' + name)
        if self.lose == name:
            self.lose = None
            raise httpx.ReadTimeout('synthetic lost committed reply', request=request)
        return httpx.Response(200, content=json.dumps(self.saved), headers={'content-type': 'application/json'})

    def quoted(self):
        self.saved = self.item | {'state': 'quoted', 'quote_sha256': 'a'*64,
            'credit_quote': {'old_credit_units': '1000000000', 'new_credit_units': '2000000000', 'used_credit_units': '0',
                'previous_deduction_units': '0', 'elapsed_allowance_units': '500000000', 'deduction_units': '0', 'grant_credit_units': '2000000000',
                'period_start': '2026-10-01T00:00:00Z', 'period_end': '2026-11-01T00:00:00Z', 'calculated_at': '2026-10-10T00:00:00Z'},
            'money_quote': {'currency': 'USD', 'due_minor': '500', 'effective_at': '2026-10-10T00:00:00Z',
                'existing_credit_applied_minor': '0', 'future_credit_minor': '0', 'new_cycle_amount_minor': '1000',
                'next_billed_at': '2026-11-10T00:00:00Z', 'old_credit_minor': '500', 'recurring_amount_minor': '1000'}}
        return {'action_id': self.consent, 'quote_sha256': 'a'*64,
                'terms_version': self.item['offer']['terms_version'], 'privacy_version': self.item['offer']['privacy_version']}

    def test_lost_preparation_recovers_same_action_after_checkout_closes(self):
        self.lose = 'prepare_editorlm_subscription_upgrade'
        with self.assertRaises(AccountFault):
            self.upgrades.prepare('synthetic-access', self.action, self.price, 1)
        self.context['checkout_enabled'] = False
        self.assertEqual(self.upgrades.prepare('synthetic-access', self.action, self.price, 1), self.item)
        self.assertEqual(sum(name == 'prepare_editorlm_subscription_upgrade' for name, _ in self.calls), 1)
        with self.assertRaisesRegex(AccountFault, 'upgrade_action_conflict'):
            self.upgrades.prepare('synthetic-access', self.action, str(uuid4()), 1)

    def test_lost_consent_recovers_without_resubmission_or_changed_terms(self):
        values = self.quoted()
        self.lose = 'accept_editorlm_subscription_upgrade'
        with self.assertRaises(AccountFault):
            self.upgrades.accept('synthetic-access', self.action, values)
        self.context['checkout_enabled'] = False
        result = self.upgrades.accept('synthetic-access', self.action, values)
        self.assertEqual(result['state'], 'accepted')
        self.assertEqual(sum(name == 'accept_editorlm_subscription_upgrade' for name, _ in self.calls), 1)
        for change in ({'quote_sha256': 'b'*64}, {'action_id': str(uuid4())}, {'terms_version': 'changed'}):
            with self.assertRaisesRegex(AccountFault, 'upgrade_consent_conflict'):
                self.upgrades.accept('synthetic-access', self.action, values | change)

    def test_cancel_and_read_do_not_require_new_checkout_or_provider(self):
        self.saved = self.item
        self.context['checkout_enabled'] = False
        self.assertEqual(self.upgrades.cancel('synthetic-access', self.action)['state'], 'cancelled')
        self.assertEqual(self.upgrades.get('synthetic-access', self.action)['state'], 'cancelled')
        self.assertEqual({name for name, _ in self.calls}, {'get_editorlm_purchase_context', 'cancel_editorlm_subscription_upgrade', 'get_editorlm_subscription_upgrade'})

    def test_changed_quote_provider_fields_and_money_mismatch_are_rejected(self):
        self.quoted()
        self.assertEqual(snapshot(self.saved, 'sandbox'), self.saved)
        variants = [self.saved | {'environment': 'live'}, self.saved | {'state': 'accepted'},
                    self.saved | {'subscription_id': 'sub_private'},
                    self.saved | {'money_quote': self.saved['money_quote'] | {'due_minor': '1'}},
                    self.saved | {'credit_quote': self.saved['credit_quote'] | {'grant_credit_units': '1'}},
                    self.saved | {'offer': self.saved['offer'] | {'provider_price_id': 'pri_private'}},
                    self.saved | {'money_quote': self.saved['money_quote'] | {'customer_id': 'ctm_private'}}]
        for value in variants:
            with self.assertRaisesRegex(AccountFault, 'account_response_invalid'):
                snapshot(value, 'sandbox')

    def test_new_consent_requires_current_documents_and_exact_input(self):
        values = self.quoted()
        self.context['checkout_enabled'] = False
        with self.assertRaisesRegex(AccountFault, 'purchase_checkout_closed'):
            self.upgrades.accept('synthetic-access', self.action, values)
        for changes in ({'environment': 'live'}, {'quote_sha256': None}, {'action_id': 'invalid'}):
            with self.assertRaises(AccountFault):
                self.upgrades.accept('synthetic-access', self.action, values | changes)
        self.assertNotIn('accept_editorlm_subscription_upgrade', [name for name, _ in self.calls])


if __name__ == '__main__':
    unittest.main()
