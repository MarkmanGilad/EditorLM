"""Paddle wire contract using in-process responses; no provider account access."""
from copy import deepcopy
import json
import unittest

import httpx

from paddle_api import PaddleAPI, PaddleConfiguration, PaddleFault, check_price, paddle_configuration
from test_account_deployment import TARGET

KEY = 'pdl_sdbx_apikey_' + 'a' * 26 + '_' + 'b' * 22 + '_abc'
TOKEN = 'test_' + 't' * 27
CUSTOMER = 'ctm_' + 'c' * 26
PRICE = 'pri_' + 'p' * 26
PRODUCT = 'pro_' + 'r' * 26
TRANSACTION = 'txn_' + 't' * 26
OFFER = {'provider_price_id': PRICE, 'product_id': PRODUCT, 'amount_minor': '1000', 'billing_cycle': 'once'}


def price():
    return {'id': PRICE, 'product_id': PRODUCT, 'status': 'active', 'unit_price': {'amount': '1000', 'currency_code': 'USD'},
            'tax_mode': 'internal', 'billing_cycle': None, 'trial_period': None, 'quantity': {'minimum': 1, 'maximum': 1},
            'unit_price_overrides': []}


def transaction(body):
    return {'id': TRANSACTION, 'customer_id': body['customer_id'], 'custom_data': body['custom_data'],
            'status': 'draft', 'currency_code': 'USD', 'collection_mode': 'automatic', 'discount_id': None,
            'items': [{'quantity': 1, 'price': price()}]}


class PaddleAPITests(unittest.TestCase):
    def api(self, handler):
        api = PaddleAPI(PaddleConfiguration(TARGET, 'sandbox', KEY, TOKEN), transport=httpx.MockTransport(handler))
        self.addCleanup(api.close)
        return api

    def test_configuration_separates_live_and_sandbox_without_exposing_key(self):
        raw = {'environment': 'sandbox', 'api_key': KEY, 'client_token': TOKEN}
        value = paddle_configuration({'EDITORLM_PADDLE_CONFIGURATION': json.dumps(raw)}, TARGET)
        self.assertNotIn(KEY, repr(value))
        self.assertEqual(value.origin, 'https://sandbox-api.paddle.com')
        self.assertIsNone(paddle_configuration({}, TARGET))
        for mutation in ({'environment': 'live'}, {'client_token': 'live_' + 'x' * 30}, {'origin': 'https://outside.invalid'}, {'api_key': ''}):
            with self.subTest(mutation=mutation), self.assertRaises(ValueError):
                paddle_configuration({'EDITORLM_PADDLE_CONFIGURATION': json.dumps(raw | mutation)}, TARGET)
        with self.assertRaises(ValueError):
            paddle_configuration({'EDITORLM_PADDLE_CONFIGURATION': '{"environment":"sandbox","environment":"live","api_key":"x"}'}, TARGET)

    def test_customer_and_transaction_use_fixed_host_and_reviewed_values(self):
        calls = []
        tags = {'editorlm_account_id': 'synthetic'}
        def respond(request):
            calls.append(request)
            self.assertEqual(request.url.host, 'sandbox-api.paddle.com')
            self.assertEqual(request.headers['authorization'], 'Bearer ' + KEY)
            self.assertEqual(request.headers['paddle-version'], '1')
            body = json.loads(request.content)
            if request.url.path == '/customers':
                self.assertEqual(body, {'email': 'owner@example.invalid', 'custom_data': tags})
                return httpx.Response(201, json={'data': body | {'id': CUSTOMER, 'status': 'active'}})
            self.assertEqual(body, {'items': [{'price_id': PRICE, 'quantity': 1}], 'customer_id': CUSTOMER,
                'currency_code': 'USD', 'collection_mode': 'automatic', 'custom_data': tags,
                'checkout': {'url': TARGET.web_origin + '/account/purchases/pay'}})
            return httpx.Response(201, json={'data': transaction(body)})
        api = self.api(respond)
        self.assertEqual(api.create_customer('owner@example.invalid', tags).data['id'], CUSTOMER)
        response = api.create_transaction(CUSTOMER, PRICE, tags, TARGET.web_origin + '/account/purchases/pay', offer=OFFER)
        self.assertEqual(response.data['id'], TRANSACTION)
        self.assertEqual(len(response.sha256), 64)
        self.assertEqual(len(calls), 2)

    def test_price_changes_including_country_overrides_are_rejected(self):
        check_price(price(), OFFER)
        for change in ({'tax_mode': 'external'}, {'unit_price_overrides': [{'country_codes': ['IL'], 'unit_price': {'amount': '2000', 'currency_code': 'USD'}}]},
                       {'quantity': {'minimum': 1, 'maximum': 2}}, {'billing_cycle': {'interval': 'month', 'frequency': 1}},
                       {'trial_period': {'interval': 'day', 'frequency': 7}}, {'status': 'archived'}, {'product_id': PRODUCT + 'x'},
                       {'unit_price': {'amount': '999', 'currency_code': 'USD'}}):
            with self.subTest(change=change), self.assertRaises(PaddleFault) as caught:
                check_price(price() | change, OFFER)
            self.assertEqual(caught.exception.outcome, 'rejected')

    def test_uncertain_transport_never_retries_or_follows_redirects(self):
        responses = [httpx.Response(302, headers={'location': 'https://outside.invalid'}, json={'data': {}}),
                     httpx.Response(500, json={'error': {'code': 'internal', 'detail': KEY}}),
                     httpx.Response(201, content=b'{"data":{},"data":{}}', headers={'content-type': 'application/json'}),
                     httpx.Response(201, content=b'x' * (2 * 1048576 + 1), headers={'content-type': 'application/json'}),
                     httpx.Response(201, json={'data': {'id': CUSTOMER, 'email': 'other@example.invalid', 'status': 'active', 'custom_data': {}}})]
        for response in responses + [None]:
            calls = []
            def respond(request):
                calls.append(request)
                if response is None:
                    raise httpx.ReadTimeout('private provider detail ' + KEY)
                return response
            with self.subTest(status=response.status_code if response else 'timeout'), self.assertRaises(PaddleFault) as caught:
                self.api(respond).create_customer('owner@example.invalid', {})
            self.assertEqual(caught.exception.outcome, 'unknown')
            self.assertNotIn(KEY, str(caught.exception))
            self.assertEqual(len(calls), 1)

    def test_definite_rejection_is_distinct_from_post_response_mismatch(self):
        api = self.api(lambda request: httpx.Response(422, json={'error': {'code': 'customer_already_exists', 'detail': KEY}}))
        with self.assertRaises(PaddleFault) as caught:
            api.create_customer('owner@example.invalid', {})
        self.assertEqual(caught.exception.outcome, 'rejected')
        def mismatch(request):
            value = transaction(json.loads(request.content))
            value['items'][0]['price']['tax_mode'] = 'external'
            return httpx.Response(201, json={'data': value})
        with self.assertRaises(PaddleFault) as caught:
            self.api(mismatch).create_transaction(CUSTOMER, PRICE, {}, TARGET.web_origin + '/account/purchases/pay', offer=OFFER)
        self.assertEqual(caught.exception.outcome, 'unknown')

    def test_invalid_ids_and_untrusted_checkout_url_do_not_make_requests(self):
        calls = []
        api = self.api(lambda request: calls.append(request))
        for action in (lambda: api.get('customers', CUSTOMER + '/../../transactions'),
                       lambda: api.get('https://outside.invalid', CUSTOMER),
                       lambda: api.create_transaction(CUSTOMER, PRICE, {}, 'https://outside.invalid', offer=OFFER)):
            with self.assertRaises(PaddleFault):
                action()
        self.assertEqual(calls, [])


if __name__ == '__main__':
    unittest.main()
