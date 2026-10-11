"""Restoration uses a pinned local contract and never grants current rights."""
from copy import deepcopy
import unittest

from paddle_deferred_items import deferred_items, deferred_subscription_intent
from paddle_payment import PaymentEvidenceFault
from paddle_renewal_dispatch import expected_request, renewal_change_observation
from test_paddle_deferred_items import multi_fixture
from test_paddle_renewal_dispatch import ready


class DeferredRestoreTests(unittest.TestCase):
    def fixture(self):
        context,_,_=multi_fixture()
        original=deepcopy(context['intent']['addon_offers'])
        context['intent']['addon_offers']=original[1:]
        context['restorable_addon_offers']=original
        context['retained_addon_offers']=deepcopy(original)
        return context,original

    def test_original_items_can_return_only_with_the_pinned_restoration_snapshot(self):
        context,original=self.fixture();before=deepcopy(context)
        changed=deferred_subscription_intent(context)
        self.assertEqual(changed['addon_offers'],original)
        self.assertEqual(len(deferred_items(context)),4)
        self.assertEqual(context,before)
        del context['restorable_addon_offers']
        with self.assertRaises(PaymentEvidenceFault):deferred_items(context)

    def test_retained_terms_cannot_be_repriced_or_replaced_during_restoration(self):
        context,original=self.fixture()
        for changes in ({'amount_minor':'1'},{'provider_price_id':'pri_'+'z'*26},
                {'product_id':'pro_'+'z'*26},{'kind':'base'},{'credit_units':'1'}):
            value=deepcopy(context);value['retained_addon_offers'][0].update(changes)
            with self.subTest(changes=changes),self.assertRaises(PaymentEvidenceFault):deferred_items(value)
        context['restorable_addon_offers'][1]=original[1]|{'amount_minor':'1'}
        with self.assertRaises(PaymentEvidenceFault):deferred_items(context)

    def test_malformed_cross_environment_and_incompatible_ancestor_terms_are_rejected(self):
        context,original=self.fixture()
        for restorable in (None,{},[None],original*2,[original[0]|{'environment':'live'}],
                [original[0]|{'billing_cycle':'year'}],[original[0]|{'credit_units':'1'}]):
            with self.subTest(restorable=restorable),self.assertRaises(PaymentEvidenceFault):
                deferred_items(context|{'restorable_addon_offers':restorable})

    def test_readback_requires_every_restored_item_and_exact_committed_request(self):
        context,_,_,permit,response=ready()
        source,current,_=multi_fixture();restored=source['intent']['addon_offers'][0]
        context.update(restorable_addon_offers=[restored],retained_addon_offers=[restored])
        permit['context']=deepcopy(context)
        permit['request']['items']=deferred_items(context)
        response['items'].append(deepcopy(current['items'][1]))
        self.assertEqual(expected_request(context,permit),permit['request'])
        proof=renewal_change_observation(permit,response)
        self.assertNotIn('paid_at',proof);self.assertNotIn('credit_units',proof)
        missing=deepcopy(response);missing['items'].pop()
        with self.assertRaises(PaymentEvidenceFault):renewal_change_observation(permit,missing)
        permit['request']['items'].pop()
        with self.assertRaises(PaymentEvidenceFault):renewal_change_observation(permit,response)
