"""Synthetic financial evidence, never a real subscription or charge."""
from copy import deepcopy
import json
import unittest
from urllib.parse import parse_qs
from uuid import uuid4

import httpx

from paddle_api import PaddleAPI, PaddleConfiguration, PaddleFault
from paddle_payment import PaymentEvidenceFault, tags
from paddle_upgrade import upgrade_preview_observation
from paddle_upgrade_payment import upgrade_payment_observation, read_upgrade_payment
from test_account_deployment import TARGET
from test_paddle_api import KEY
from test_paddle_payment import evidence
from test_paddle_upgrade import fixture, AT, NEXT


def paid_fixture(*, negative=False, cash_credit=0):
    context, original, preview = fixture()
    context.update(id=str(uuid4()), state='accepted')
    approved = upgrade_preview_observation(context, preview)
    approved.update(existing_credit_applied_minor=str(cash_credit), due_minor=str(1484-cash_credit))
    dispatch = str(uuid4())
    custom = tags(context['target'], context['intent']) | {'editorlm_upgrade_id': context['id'],
        'editorlm_upgrade_dispatch_id': dispatch, 'editorlm_upgrade_quote_sha256': 'a'*64}
    permit = {'preparation_id': context['id'], 'dispatch_id': dispatch, 'quote_sha256': 'a'*64,
        'context': context, 'preview_projection': approved, 'state': 'uncertain',
        'authorized_at': AT, 'send_before': '2026-10-25T00:00:30.123456Z',
        'request': {'items': [{'price_id': context['offer']['provider_price_id'], 'quantity': 1}],
                    'next_billed_at': NEXT, 'custom_data': custom,
                    'proration_billing_mode': 'prorated_immediately', 'on_payment_failure': 'prevent_change'}}
    sub = deepcopy(preview) | {'id': context['intent']['subscription_id'], 'custom_data': custom}
    for field in ('immediate_transaction', 'recurring_transaction_details', 'next_transaction', 'update_summary'):
        sub.pop(field)
    _, transaction, _ = evidence('base')
    transaction.update(id='txn_'+'u'*26, origin='subscription_update', custom_data=deepcopy(custom),
        billing_period={'starts_at': AT, 'ends_at': NEXT}, created_at=AT, updated_at=AT, billed_at=AT,
        details=deepcopy(preview['immediate_transaction']['details']))
    line = transaction['details']['line_items'][0]
    line['id'] = 'txnitm_'+'u'*26
    transaction['items'] = [{'price': deepcopy(sub['items'][0]['price']), 'quantity': 1,
                             'proration': deepcopy(line['proration'])}]
    transaction['details']['totals'].update(balance='0', credit=str(516+cash_credit), grand_total=str(1484-cash_credit))
    transaction['payments'][0].update(amount=str(1484-cash_credit), captured_at=AT)
    if cash_credit == 1484:
        transaction['payments'] = []
    adjustment = deepcopy(preview['immediate_transaction']['adjustments'][0])
    adjustment.update(id='adj_'+'u'*26, action='credit', status='approved', credit_applied_to_balance=True,
        customer_id=context['intent']['customer_id'], subscription_id=context['intent']['subscription_id'],
        currency_code='USD', reason='subscription_update', created_at=AT)
    adjustment['items'][0]['id'] = 'adjitm_'+'u'*26
    old = [adjustment]
    if negative:
        part = adjustment['items'][0]
        old_line = {'id': 'txnitm_'+'o'*26, 'price_id': context['intent']['offer']['provider_price_id'],
            'product': {'id': context['intent']['offer']['product_id']}, 'quantity': -1,
            'totals': {key: str(-int(value)) for key, value in part['totals'].items()} | {'discount': '0'},
            'proration': deepcopy(part['proration'])}
        transaction['details']['line_items'].append(old_line)
        transaction['items'].append({'price': original['items'][0]['price'], 'quantity': -1,
                                     'proration': deepcopy(part['proration'])})
        transaction['details']['totals'].update(subtotal='1336', tax='148', total='1484', credit=str(cash_credit))
        old = []
    return permit, transaction, sub, old, []


class UpgradePaymentTests(unittest.TestCase):
    def test_actual_adjustment_and_negative_line_have_same_financial_result(self):
        results = []
        for negative in (False, True):
            result = upgrade_payment_observation(*paid_fixture(negative=negative, cash_credit=300))
            self.assertEqual(result['due_minor'], '1184')
            self.assertEqual(result['old_credit_minor'], '516')
            self.assertEqual(result['existing_credit_applied_minor'], '300')
            self.assertNotEqual(result['provider_first_billed_at'], result['credit_anchor'])
            self.assertEqual(result['credit_anchor'], AT)
            self.assertEqual(result['paid_end'], NEXT)
            for private_key in ('method_details','cardholder_name','last4'):
                self.assertNotIn(json.dumps(private_key)+':',json.dumps(result))
            self.assertNotIn('"4242"', json.dumps(result))
            self.assertNotIn('Synthetic Private', json.dumps(result))
            results.append({key: value for key, value in result.items()
                            if key not in ('preparation_id', 'dispatch_id', 'adjustment_id')})
        self.assertEqual(*results)

    def test_completed_fully_credit_funded_transaction_has_no_fabricated_capture(self):
        for negative in (False, True):
            parts = paid_fixture(negative=negative, cash_credit=1484)
            result = upgrade_payment_observation(*parts)
            self.assertEqual(result['due_minor'], '0')
            self.assertEqual(result['paid_at'], parts[1]['billed_at'])
            self.assertEqual(parts[1]['payments'], [])
            parts[1]['status'] = 'paid'
            with self.assertRaises(PaymentEvidenceFault):
                upgrade_payment_observation(*parts)

    def test_unpaid_wrong_owner_quote_or_origin_never_qualifies(self):
        changes = [(['status'], 'paid'), (['origin'], 'subscription_recurring'),
            (['customer_id'], 'ctm_'+'z'*26), (['subscription_id'], 'sub_'+'z'*26),
            (['custom_data', 'editorlm_upgrade_quote_sha256'], 'b'*64), (['custom_data'], {}),
            (['currency_code'], 'EUR'), (['collection_mode'], 'manual'), (['discount_id'], 'dsc_'+'z'*26),
            (['created_at'], '2026-10-24T00:00:00Z'), (['created_at'], '2026-10-26T00:00:00Z'),
            (['billing_period', 'ends_at'], '2026-11-26T00:00:00Z'),
            (['details', 'totals', 'grand_total'], '1483'), (['details', 'totals', 'balance'], '1'),
            (['details', 'totals', 'credit'], '515'), (['details', 'totals', 'credit_to_balance'], '1'),
            (['details', 'line_items', 0, 'quantity'], True), (['items', 0, 'price', 'tax_mode'], 'external')]
        for path, value in changes:
            with self.subTest(path=path):
                parts = paid_fixture()
                target = parts[1]
                for key in path[:-1]:
                    target = target[key]
                target[path[-1]] = value
                with self.assertRaises(PaymentEvidenceFault):
                    upgrade_payment_observation(*parts)

    def test_excess_old_credit_is_preserved_and_zero_due_needs_completed_evidence(self):
        for negative in (False, True):
            parts = paid_fixture(negative=negative)
            permit, tx, sub, _, _ = parts
            permit['context']['offer']['amount_minor'] = '500'
            permit['preview_projection'].update(new_cycle_amount_minor='500', recurring_amount_minor='500',
                                                 due_minor='0', future_credit_minor='16')
            for price in (sub['items'][0]['price'], tx['items'][0]['price']):
                price['unit_price']['amount'] = '500'
            tx['details']['line_items'][0]['totals'].update(subtotal='450', tax='50', total='500')
            tx['details']['totals'].update(subtotal='-14' if negative else '450', tax='-2' if negative else '50',
                total='-16' if negative else '500', grand_total='0', credit='0' if negative else '500',
                credit_to_balance='16' if negative else '0')
            tx['payments'] = []
            result = upgrade_payment_observation(*parts)
            self.assertEqual((result['future_credit_minor'], result['due_minor']), ('16', '0'))
            tx['details']['totals']['credit_to_balance'] = '15'
            with self.assertRaises(PaymentEvidenceFault):
                upgrade_payment_observation(*parts)

    def test_delayed_provider_start_does_not_rewrite_original_or_credit_anchor(self):
        parts = paid_fixture()
        at = '2026-10-25T00:00:01.123456Z'
        parts[1].update(created_at=at, billed_at=at, updated_at=at)
        parts[1]['billing_period']['starts_at'] = at
        parts[1]['payments'][0]['captured_at'] = at
        for item in (parts[1]['items'][0], parts[1]['details']['line_items'][0], parts[3][0]['items'][0]):
            item['proration']['billing_period']['starts_at'] = at
        result = upgrade_payment_observation(*parts)
        self.assertEqual(result['paid_start'], at)
        self.assertEqual(result['credit_anchor'], AT)
        self.assertNotIn(result['provider_first_billed_at'], (AT, at))

    def test_missing_partial_duplicate_or_only_authorized_capture_rejected(self):
        _, tx, _, _, _ = paid_fixture()
        capture = tx['payments'][0]
        for attempts in ([], [capture | {'amount': '1483'}], [capture, deepcopy(capture)],
                         [capture | {'status': 'authorized', 'captured_at': None}],
                         [capture | {'payment_attempt_id': '-'*36}],
                         [capture | {'captured_at': '2026-10-24T00:00:00Z'}]):
            with self.subTest(attempts=attempts):
                parts = paid_fixture()
                parts[1]['payments'] = attempts
                with self.assertRaises(PaymentEvidenceFault):
                    upgrade_payment_observation(*parts)

    def test_adjustment_must_be_actual_approved_owned_proration_not_refund(self):
        for change in ({'status': 'pending_approval'}, {'status': 'reversed'}, {'action': 'refund'},
                       {'action': 'credit_reverse'}, {'credit_applied_to_balance': False},
                       {'transaction_id': 'txn_'+'z'*26}, {'customer_id': 'ctm_'+'z'*26},
                       {'reason': 'subscription_update_failed'}, {'created_at': '2026-10-24T00:00:00Z'}):
            with self.subTest(change=change):
                parts = paid_fixture()
                parts[3][0].update(change)
                with self.assertRaises(PaymentEvidenceFault):
                    upgrade_payment_observation(*parts)
        for variant in ('missing', 'duplicate', 'new_refund', 'double_credit', 'wrong_line'):
            parts = paid_fixture(negative=variant == 'double_credit')
            if variant == 'missing':
                parts[3].clear()
            elif variant == 'duplicate':
                parts[3].append(deepcopy(parts[3][0]))
            elif variant == 'new_refund':
                parts[4].append({'action': 'refund'})
            elif variant == 'double_credit':
                parts[3].append(paid_fixture()[3][0])
            else:
                parts[3][0]['items'][0]['item_id'] = 'txnitm_'+'z'*26
            with self.subTest(variant=variant), self.assertRaises(PaymentEvidenceFault):
                upgrade_payment_observation(*parts)

    def test_current_subscription_and_persisted_request_must_still_match(self):
        for variant in ('owner', 'cancel', 'price', 'request', 'state', 'target'):
            parts = paid_fixture()
            if variant == 'owner':
                parts[2]['customer_id'] = 'ctm_'+'z'*26
            elif variant == 'cancel':
                parts[2].update(status='canceled', canceled_at=AT)
            elif variant == 'price':
                parts[2]['items'][0]['price']['unit_price']['amount'] = '1999'
            elif variant == 'request':
                parts[0]['request']['on_payment_failure'] = 'apply_change'
            elif variant == 'state':
                parts[0]['state'] = 'rejected'
            else:
                parts[0]['context']['offer']['environment'] = 'live'
            with self.subTest(variant=variant), self.assertRaises(PaymentEvidenceFault):
                upgrade_payment_observation(*parts)

    def test_reads_are_scoped_gets_and_all_adjustment_pages_must_complete(self):
        parts = paid_fixture()
        permit, tx, sub, old, _ = parts
        calls = []
        def provider(request):
            calls.append(request)
            self.assertEqual(request.method, 'GET')
            self.assertEqual(request.url.host, 'sandbox-api.paddle.com')
            if request.url.path == '/transactions/'+tx['id']:
                return httpx.Response(200, json={'data': tx})
            if request.url.path == '/subscriptions/'+sub['id']:
                return httpx.Response(200, json={'data': sub})
            self.assertEqual(request.url.path, '/adjustments')
            query = parse_qs(request.url.query.decode())
            self.assertEqual(set(query), {'transaction_id', 'order_by', 'per_page'})
            self.assertEqual(query['order_by'], ['id[ASC]'])
            values = old if query['transaction_id'] == [permit['context']['old_transaction_id']] else []
            return httpx.Response(200, json={'data': values,
                'meta': {'pagination': {'has_more': False, 'per_page': 30, 'next': ''}}})
        api = PaddleAPI(PaddleConfiguration(TARGET, 'sandbox', KEY), transport=httpx.MockTransport(provider))
        self.addCleanup(api.close)
        expected = upgrade_payment_observation(*parts)
        result, hashes = read_upgrade_payment(api, permit, tx['id'])
        self.assertEqual(result, expected)
        self.assertEqual(len(hashes), 4)
        self.assertEqual(len(calls), 4)
        for value in hashes:
            self.assertRegex(value, r'^[a-f0-9]{64}$')

    def test_adjustment_scope_and_forged_next_url_rejected_without_following(self):
        for foreign in (False, True):
            parts = paid_fixture()
            old = parts[3][0]
            calls = []
            def provider(request):
                calls.append(request)
                row = old | ({'transaction_id': 'txn_'+'z'*26} if foreign else {})
                return httpx.Response(200, json={'data': [row], 'meta': {'pagination': {
                    'has_more': not foreign, 'per_page': 30,
                    'next': 'https://foreign.invalid/adjustments?after='+old['id']}}})
            api = PaddleAPI(PaddleConfiguration(TARGET, 'sandbox', KEY), transport=httpx.MockTransport(provider))
            self.addCleanup(api.close)
            with self.assertRaises(PaddleFault):
                api.transaction_adjustments(parts[0]['context']['old_transaction_id'])
            self.assertEqual(len(calls), 1)

    def test_later_adjustment_page_failure_or_reversal_cannot_be_ignored(self):
        for failure in (False, True):
            permit, tx, sub, old, _ = paid_fixture()
            calls = []
            def provider(request):
                calls.append(request)
                self.assertEqual(request.method, 'GET')
                if request.url.path.startswith('/transactions/'):
                    return httpx.Response(200, json={'data': tx})
                if request.url.path.startswith('/subscriptions/'):
                    return httpx.Response(200, json={'data': sub})
                query = parse_qs(request.url.query.decode())
                if query['transaction_id'] == [tx['id']]:
                    rows, more, next_ = [], False, ''
                elif 'after' not in query:
                    rows, more = old, True
                    next_ = 'https://sandbox-api.paddle.com/adjustments?after='+old[0]['id']
                else:
                    self.assertEqual(query['after'], [old[0]['id']])
                    if failure:
                        raise httpx.ReadTimeout('synthetic second page failure')
                    rows, more, next_ = [old[0] | {'id': 'adj_'+'z'*26, 'action': 'credit_reverse'}], False, ''
                return httpx.Response(200, json={'data': rows, 'meta': {'pagination': {
                    'has_more': more, 'per_page': 30, 'next': next_}}})
            api = PaddleAPI(PaddleConfiguration(TARGET, 'sandbox', KEY), transport=httpx.MockTransport(provider))
            self.addCleanup(api.close)
            with self.assertRaises((PaymentEvidenceFault, PaddleFault)):
                read_upgrade_payment(api, permit, tx['id'])
            self.assertTrue(any('after=' in str(call.url) for call in calls))


if __name__ == '__main__':
    unittest.main()
