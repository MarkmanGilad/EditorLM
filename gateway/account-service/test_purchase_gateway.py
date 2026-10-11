"""Purchase reply validation and pagination, without provider or database access."""
from copy import deepcopy
import unittest
from unittest.mock import patch

from account_gateway import AccountFault
from purchase_gateway import purchase_snapshot
import test_purchase_configuration as configuration_tests
from test_sales_admin import proposal


class PurchaseGatewayTests(unittest.TestCase):
    setUp = configuration_tests.PurchaseConfigurationTests.setUp
    parse = configuration_tests.PurchaseConfigurationTests.parse
    rpc = configuration_tests.PurchaseConfigurationTests.rpc

    def offer(self):
        value = proposal(kind='service', credits='0', name='Setup', terms_version=self.documents['terms']['version'], privacy_version=self.documents['privacy']['version'])
        return {'environment': 'sandbox', 'price_id': 'abcdef00-0000-4000-8000-000000000001', 'price_revision': 1, 'policy_revision': 1,
                'offer_sha256': 'c' * 64, 'offer': value | {'credit_units': '0', 'currency': 'USD', 'tax_mode': 'included', 'quantity': 1, 'definition_sha256': 'd' * 64}}

    def test_offer_response_rejects_provider_ids_inconsistent_units_and_wrong_environment(self):
        offered = self.offer()
        self.assertEqual(purchase_snapshot(offered, 'sandbox'), offered)
        for change in ({'credit_units': '1'}, {'currency': 'EUR'}, {'quantity': True}, {'provider_price_id': 'not-for-browser'}, {'kind': 'storage'}):
            with self.assertRaises(AccountFault):
                purchase_snapshot(offered | {'offer': offered['offer'] | change}, 'sandbox')
        with self.assertRaises(AccountFault):
            purchase_snapshot(offered, 'live')

    def test_keyset_pagination_keeps_fifty_rows_and_uses_last_visible_id(self):
        rows = [{'price_id': f'abcdef00-0000-4000-8000-{n:012d}', 'price_revision': 1, 'name': 'Setup', 'kind': 'service',
                 'amount_minor': '1050', 'credit_units': '0', 'billing_cycle': 'once'} for n in range(1, 52)]
        def rpc(name, token, args):
            return self.context if name == 'get_editorlm_purchase_context' else rows
        with patch.object(self.gateway, '_rpc', side_effect=rpc):
            values, after = self.purchases.offers('synthetic-access')
            self.assertEqual(values, rows[:50]); self.assertEqual(after, rows[49]['price_id'])
            rows.reverse()
            with self.assertRaises(AccountFault): self.purchases.offers('synthetic-access')

    def test_quote_must_match_selected_price_and_current_legal_policy(self):
        offered = self.offer()
        def rpc(name, token, args):
            return self.context if name == 'get_editorlm_purchase_context' else offered
        with patch.object(self.gateway, '_rpc', side_effect=rpc):
            self.assertEqual(self.purchases.offer('synthetic-access', offered['price_id'], 1), offered)
            offered['policy_revision'] = 2
            with self.assertRaisesRegex(AccountFault, 'purchase_terms_changed'):
                self.purchases.offer('synthetic-access', offered['price_id'], 1)

    def test_accept_never_recomputes_reviewed_hash_or_uses_browser_environment(self):
        offered = self.offer()
        values = {k: offered[k] for k in ('price_id', 'price_revision', 'policy_revision', 'offer_sha256')}
        values.update(action_id='abcdef00-0000-4000-8000-000000000002', terms_version=offered['offer']['terms_version'], privacy_version=offered['offer']['privacy_version'])
        result = deepcopy(offered) | {'id': 'abcdef00-0000-4000-8000-000000000003', 'action_id': values['action_id'], 'kind': 'service', 'state': 'prepared',
            'created_at': '2026-10-10T00:00:00Z', 'accepted_at': '2026-10-10T00:00:00Z', 'expires_at': '2026-10-10T00:10:00Z'}
        calls = []
        def rpc(name, token, args):
            calls.append((name, args))
            if name == 'get_editorlm_purchase_context': return self.context
            if name == 'get_editorlm_purchase_by_action': return None
            self.assertEqual(name, 'prepare_editorlm_purchase_intent')
            return result
        with patch.object(self.gateway, '_rpc', side_effect=rpc):
            self.assertEqual(self.purchases.accept('synthetic-access', values), result)
            self.assertEqual(calls[-1][1], {'p_environment': 'sandbox', 'p_price_id': values['price_id'], 'p_revision': 1,
                'p_action_id': values['action_id'], 'p_terms_version': values['terms_version'], 'p_privacy_version': values['privacy_version'],
                'p_offer_sha256': values['offer_sha256'], 'p_policy_revision': 1})
            with self.assertRaises(AccountFault): self.purchases.accept('synthetic-access', values | {'environment': 'live'})
        self.context['checkout_enabled'] = False
        with patch.object(self.gateway, '_rpc', side_effect=lambda name, token, args: self.context if name == 'get_editorlm_purchase_context' else result) as mocked:
            self.assertEqual(self.purchases.accept('synthetic-access', values), result)
            self.assertEqual(mocked.call_count, 2)
            with self.assertRaisesRegex(AccountFault, 'purchase_action_conflict'):
                self.purchases.accept('synthetic-access', values | {'offer_sha256': 'a' * 64})


if __name__ == '__main__':
    unittest.main()
