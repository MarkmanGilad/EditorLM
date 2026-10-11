"""Paid-period-end selections and full invoices, entirely synthetic."""
from copy import deepcopy
import json
import unittest
from uuid import uuid4

import httpx

from paddle_api import PaddleAPI, PaddleConfiguration, PaddleFault
from paddle_payment import PaymentEvidenceFault, tags
from paddle_deferred_items import deferred_subscription_intent, deferred_items, full_period_details
from paddle_renewal_change import preview_renewal_change, renewal_preview_observation
from paddle_renewal_dispatch import dispatch_renewal_change, renewal_change_observation
from paddle_upgrade import period
from test_account_deployment import TARGET
from test_paddle_api import KEY
from test_paddle_renewal_change import fixture


def multi_fixture():
    context, current, preview = fixture()
    context['intent']['addon_offers'] = []
    for index, kind in enumerate(('storage', 'capability', 'compute')):
        amount = (index+1)*100
        offer = context['intent']['offer'] | {'environment': 'sandbox', 'kind': kind,
            'provider_price_id': 'pri_'+str(index)*26, 'product_id': 'pro_'+str(index)*26,
            'amount_minor': str(amount), 'credit_units': '0'}
        context['intent']['addon_offers'].append(offer)
        item = deepcopy(current['items'][0])
        item['price'].update(id=offer['provider_price_id'], product_id=offer['product_id'],
            unit_price={'amount': str(amount), 'currency_code': 'USD'})
        current['items'].append(deepcopy(item))
        preview['items'].append(item)
        totals = {'subtotal': str(amount-10), 'tax': '10', 'total': str(amount), 'discount': '0'}
        line = {'price_id': offer['provider_price_id'], 'quantity': 1,
            'product': {'id': offer['product_id']}, 'totals': totals, 'proration': None}
        preview['next_transaction']['details']['line_items'].append(deepcopy(line))
        preview['recurring_transaction_details']['line_items'].append(line)
    for details in (preview['next_transaction']['details'], preview['recurring_transaction_details']):
        details['totals'].update(subtotal='1020', tax='80', total='1100')
    preview['next_transaction']['details']['totals'].update(grand_total='1100', balance='1100')
    return context, current, preview


def removal_fixture():
    context, current, preview = multi_fixture()
    # Remove storage at renewal, keep capability and compute, and change base.
    context['retained_addon_offers'] = deepcopy(context['intent']['addon_offers'][1:])
    preview['items'].pop(1)
    for details in (preview['next_transaction']['details'], preview['recurring_transaction_details']):
        details['line_items'].pop(1)
        details['totals'].update(subtotal='930', tax='70', total='1000')
    preview['next_transaction']['details']['totals'].update(grand_total='1000', balance='1000')
    return context, current, preview


class DeferredItemsTests(unittest.TestCase):
    def test_omission_preserves_all_and_explicit_selection_only_removes(self):
        context, _, _ = multi_fixture()
        before = deepcopy(context)
        self.assertEqual(len(deferred_items(context)), 4)
        self.assertEqual(deferred_subscription_intent(context)['addon_offers'], context['intent']['addon_offers'])
        context['retained_addon_offers'] = [context['intent']['addon_offers'][2]]
        self.assertEqual(deferred_items(context), [
            {'price_id': context['offer']['provider_price_id'], 'quantity': 1},
            {'price_id': context['intent']['addon_offers'][2]['provider_price_id'], 'quantity': 1}])
        context['retained_addon_offers'] = []
        self.assertEqual(len(deferred_items(context)), 1)
        del context['retained_addon_offers']
        self.assertEqual(context, before)

    def test_selection_cannot_reprice_add_duplicate_or_change_cadence(self):
        context, _, _ = multi_fixture()
        offer = context['intent']['addon_offers'][0]
        for selection in (None, {}, [None], [offer, offer],
                [offer | {'amount_minor': '1'}], [offer | {'provider_price_id': 'pri_'+'z'*26}],
                [offer | {'credit_units': '1'}], [offer | {'billing_cycle': 'year'}]):
            with self.subTest(selection=selection), self.assertRaises(PaymentEvidenceFault):
                deferred_items(context | {'retained_addon_offers': selection})
        annual = context | {'offer': context['offer'] | {'billing_cycle': 'year'}}
        with self.assertRaises(PaymentEvidenceFault): deferred_items(annual)
        self.assertEqual(len(deferred_items(annual | {'retained_addon_offers': []})), 1)

    def test_full_invoice_is_exact_and_order_independent_without_allocating_credit(self):
        context, _, preview = multi_fixture()
        intent = deferred_subscription_intent(context)
        details = preview['next_transaction']['details']
        details['totals'].update(credit='350', grand_total='750', balance='750')
        before = deepcopy(details)
        bounds = period(preview['next_transaction']['billing_period'])
        self.assertEqual(full_period_details(details, intent, bounds, with_balance=True), (1100, 350))
        details['line_items'].reverse()
        self.assertEqual(full_period_details(details, intent, bounds, with_balance=True), (1100, 350))
        details['line_items'].reverse()
        self.assertEqual(details, before)

    def test_missing_unknown_duplicate_and_fractional_lines_never_match(self):
        context, _, preview = multi_fixture()
        intent = deferred_subscription_intent(context)
        original = preview['next_transaction']['details']
        bounds = period(preview['next_transaction']['billing_period'])
        lines = original['line_items']
        for changed in (lines[:-1], lines+[lines[0]], [lines[0]]*4, [], None):
            with self.subTest(lines=changed), self.assertRaises(PaymentEvidenceFault):
                full_period_details(original | {'line_items': changed}, intent, bounds, with_balance=True)
        for key, value in (('price_id', 'pri_'+'z'*26), ('quantity', True), ('quantity', 2),
                ('product', {'id': 'pro_'+'z'*26}), ('proration', {'rate': '0.5'}),
                ('totals', {'subtotal': '90', 'tax': '10', 'total': '100', 'discount': '0'})):
            changed = deepcopy(original)
            changed['line_items'][3][key] = value
            with self.subTest(key=key), self.assertRaises(PaymentEvidenceFault):
                full_period_details(changed, intent, bounds, with_balance=True)


class DeferredItemsIntegrationTests(unittest.TestCase):
    def api(self, provider):
        result = PaddleAPI(PaddleConfiguration(TARGET, 'sandbox', KEY), transport=httpx.MockTransport(provider))
        self.addCleanup(result.close)
        return result

    def test_removal_preview_preserves_paid_end_and_every_retained_item(self):
        context, current, preview = removal_fixture()
        before = deepcopy((context, current, preview))
        calls = []
        def provider(request):
            calls.append(request)
            if request.method == 'GET': return httpx.Response(200, json={'data': current})
            self.assertTrue(request.url.path.endswith('/preview'))
            self.assertEqual(json.loads(request.content), {'items': deferred_items(context),
                'next_billed_at': context['next_billed_at'], 'proration_billing_mode': 'do_not_bill',
                'on_payment_failure': 'prevent_change'})
            return httpx.Response(200, json={'data': preview})
        result, digest = preview_renewal_change(self.api(provider), context)
        self.assertEqual(len(calls), 2)
        self.assertEqual(result['recurring_amount_minor'], '1000')
        self.assertEqual(result['effective_at'], context['next_billed_at'])
        self.assertEqual((result['due_now_minor'], result['credit_now_minor']), ('0', '0'))
        self.assertRegex(digest, '^[a-f0-9]{64}$')
        self.assertEqual((context, current, preview), before)
        # Silently dropping a paid retained add-on is never a valid preview.
        preview['items'].pop()
        with self.assertRaises(PaymentEvidenceFault): renewal_preview_observation(context, preview)

    def test_removal_only_and_remove_all_keep_the_existing_base(self):
        for remove_all in (False, True):
            context, current, preview = removal_fixture()
            context['offer'] = deepcopy(context['intent']['offer']) | {'environment': 'sandbox'}
            amount = int(context['offer']['amount_minor'])
            preview['items'][0] = deepcopy(current['items'][0])
            if remove_all:
                context['retained_addon_offers'] = []
                preview['items'] = preview['items'][:1]
            for details in (preview['next_transaction']['details'], preview['recurring_transaction_details']):
                base = details['line_items'][0]
                base.update(price_id=context['offer']['provider_price_id'], product={'id': context['offer']['product_id']})
                base['totals'].update(subtotal=str(amount-50), total=str(amount))
                if remove_all: details['line_items'] = details['line_items'][:1]
                total = amount if remove_all else amount+500
                tax = 50 if remove_all else 70
                details['totals'].update(subtotal=str(total-tax), tax=str(tax), total=str(total))
            preview['next_transaction']['details']['totals'].update(grand_total=str(total), balance=str(total))
            result = renewal_preview_observation(context, preview)
            self.assertEqual(result['new_price_id'], result['old_price_id'])
            self.assertEqual(result['recurring_amount_minor'], str(total))

    def test_complete_committed_request_is_sent_once_and_exact_configuration_is_read_back(self):
        context, current, preview = removal_fixture()
        context.update(id=str(uuid4()), state='accepted')
        permit = {'preparation_id': context['id'], 'dispatch_id': str(uuid4()), 'quote_sha256': 'a'*64,
            'context': deepcopy(context), 'should_send': True, 'valid_for_seconds': 20,
            'authorized_at': '2026-10-25T00:01:00.123456Z'}
        custom = tags(context['target'], context['intent']) | {'editorlm_renewal_change_id': context['id'],
            'editorlm_renewal_dispatch_id': permit['dispatch_id'], 'editorlm_renewal_quote_sha256': permit['quote_sha256']}
        permit['request'] = {'items': deferred_items(context), 'next_billed_at': context['next_billed_at'],
            'proration_billing_mode': 'do_not_bill', 'on_payment_failure': 'prevent_change', 'custom_data': custom}
        response = deepcopy(preview) | {'id': context['intent']['subscription_id'], 'custom_data': custom,
            'updated_at': '2026-10-25T00:01:01.123456Z'}
        sent = []; authorizations = []
        def provider(request):
            if request.method == 'GET': return httpx.Response(200, json={'data': current})
            if request.url.path.endswith('/preview'): return httpx.Response(200, json={'data': preview})
            self.assertEqual(len(authorizations), 1)
            self.assertEqual(json.loads(request.content), permit['request'])
            sent.append(request)
            return httpx.Response(200, json={'data': response})
        def authorize(*args):
            if authorizations: return {'should_send': False}
            authorizations.append(args)
            return permit
        api = self.api(provider)
        record = lambda outcome, evidence: {'outcome': outcome}
        self.assertEqual(dispatch_renewal_change(api, context, authorize, record), 'observed')
        self.assertEqual(dispatch_renewal_change(api, context, authorize, record), 'reconciliation_pending')
        self.assertEqual(len(sent), 1)
        proof = renewal_change_observation(permit, response)
        self.assertNotIn('paid_at', proof)
        self.assertNotIn('credit_units', proof)
        response['items'].pop()
        with self.assertRaises(PaymentEvidenceFault): renewal_change_observation(permit, response)

    def test_api_rejects_empty_duplicate_foreign_base_or_boolean_quantity_before_http(self):
        context, _, _ = removal_fixture()
        def provider(request): self.fail('Invalid item sets must not reach HTTP')
        api = self.api(provider)
        items = deferred_items(context)
        for changed in ([], items*2, items[1:], [items[0] | {'quantity': True}],
                [items[0] | {'quantity': 2}], [items[0] | {'unapproved': 'field'}], [None]):
            with self.subTest(items=changed), self.assertRaises(PaddleFault):
                api.preview_subscription_renewal_change(context['intent']['subscription_id'],
                    context['offer']['provider_price_id'], context['next_billed_at'], items=changed)

    def test_aggregate_tax_credit_and_balances_must_match_all_lines(self):
        context, _, preview = multi_fixture()
        intent = deferred_subscription_intent(context)
        original = preview['next_transaction']['details']
        bounds = period(preview['next_transaction']['billing_period'])
        for changes in ({'subtotal': '1021', 'tax': '79'}, {'total': '1099'}, {'currency_code': 'EUR'},
                {'credit': '1101'}, {'credit_to_balance': '1'}, {'balance': '1099'}, {'grand_total': '1099'}):
            changed = deepcopy(original)
            changed['totals'].update(changes)
            with self.subTest(changes=changes), self.assertRaises(PaymentEvidenceFault):
                full_period_details(changed, intent, bounds, with_balance=True)


if __name__ == '__main__': unittest.main()
