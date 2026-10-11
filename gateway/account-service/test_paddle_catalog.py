"""Catalog transport with synthetic Paddle responses; never uses live credentials."""
from copy import deepcopy
import json
import unittest

import httpx

from paddle_api import PaddleConfiguration, PaddleFault
from paddle_catalog import PaddleCatalogAPI, proposal
from test_account_deployment import TARGET, USER
from test_paddle_api import KEY, PRODUCT, PRICE
from test_sales_admin import price


ACTION = '00000000-0000-4000-8000-000000000077'


class PaddleCatalogTests(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.row = price()
        self.config = PaddleConfiguration(TARGET, 'sandbox', KEY)
        self.tags = proposal(self.row, self.config, ACTION, 'saas')[1]

    def api(self, handler):
        def wrapped(request):
            self.assertEqual(request.url.host, 'sandbox-api.paddle.com')
            self.assertEqual(request.headers['authorization'], 'Bearer ' + KEY)
            self.calls.append(request)
            return handler(request)
        api = PaddleCatalogAPI(self.config, transport=httpx.MockTransport(wrapped))
        self.addCleanup(api.close)
        return api

    def product(self):
        return dict(id=PRODUCT, name=self.row['name'], status='active', type='standard',
                    tax_category='saas', custom_data=deepcopy(self.tags))

    def provider_price(self):
        return dict(id=PRICE, product_id=PRODUCT, name=self.row['name'], status='active', type='standard',
                    unit_price=dict(amount='1000', currency_code='USD'), unit_price_overrides=[],
                    tax_mode='internal', billing_cycle=None, trial_period=None,
                    quantity=dict(minimum=1, maximum=1), custom_data=deepcopy(self.tags))

    def test_separate_creates_preserve_exact_money_cycle_and_operation_tags(self):
        def handler(request):
            self.assertEqual(request.method, 'POST')
            body = json.loads(request.content)
            self.assertEqual(body['custom_data'], self.tags)
            self.assertNotIn('reason', body['custom_data'])
            if request.url.path == '/products':
                self.assertEqual(set(body), {'name', 'type', 'tax_category', 'custom_data'})
                self.assertEqual(body['tax_category'], 'saas')
                return httpx.Response(201, json={'data': self.product()})
            self.assertEqual(request.url.path, '/prices')
            self.assertEqual(body['product_id'], PRODUCT)
            self.assertEqual(body['unit_price'], {'amount': '1000', 'currency_code': 'USD'})
            self.assertEqual(body['quantity'], {'minimum': 1, 'maximum': 1})
            self.assertEqual(body['tax_mode'], 'internal')
            self.assertEqual(body['unit_price_overrides'], [])
            self.assertIsNone(body['trial_period'])
            expected = None if self.row['billing_cycle'] == 'once' else {'interval': self.row['billing_cycle'], 'frequency': 1}
            self.assertEqual(body['billing_cycle'], expected)
            return httpx.Response(201, json={'data': self.provider_price() | {'billing_cycle': expected}})
        api = self.api(handler)
        self.assertEqual(api.create_product(self.row, ACTION, 'saas').data['id'], PRODUCT)
        for cycle in ('once', 'month', 'year'):
            self.row = price() if cycle == 'once' else price(kind='base', plan_id=USER, plan_revision=1, billing_cycle=cycle)
            self.assertEqual(api.create_price(self.row, ACTION, 'saas', PRODUCT).data['id'], PRICE)
        self.assertEqual(len(self.calls), 4)

    def test_import_existing_and_created_confirmation_require_fresh_reads(self):
        def handler(request):
            self.assertEqual(request.method, 'GET')
            return httpx.Response(200, json={'data': self.product() if request.url.path.startswith('/products/') else self.provider_price()})
        api = self.api(handler)
        result = api.inspect(self.row, ACTION, 'saas', PRODUCT, PRICE, created=True)
        self.assertEqual(result['observation'], dict(environment='sandbox', product_id=PRODUCT, price_id=PRICE,
            product_active=True, price_active=True, currency='USD', amount_minor='1000', tax_mode='included',
            billing_cycle='once', quantity_min=1, quantity_max=1, trial=False))
        self.assertEqual(len(result['sha256']), 64)
        self.tags = {'existing': 'operator-selected-sandbox-product'}
        self.assertEqual(api.inspect(self.row, ACTION, 'saas', PRODUCT, PRICE)['observation'], result['observation'])
        with self.assertRaises(PaddleFault): api.inspect(self.row, ACTION, 'saas', PRODUCT, PRICE, created=True)

    def test_changed_price_inactive_product_and_boolean_quantity_are_not_confirmed(self):
        for missing in ('billing_cycle', 'trial_period'):
            value = self.provider_price()
            del value[missing]
            api = self.api(lambda request: httpx.Response(200, json={'data': self.product()
                if request.url.path.startswith('/products/') else value}))
            with self.assertRaises(PaddleFault):
                api.inspect(self.row, ACTION, 'saas', PRODUCT, PRICE, created=True)
        for changes in ({'status': 'archived'}, {'unit_price': {'amount': '999', 'currency_code': 'USD'}},
                        {'tax_mode': 'external'}, {'quantity': {'minimum': True, 'maximum': 1}},
                        {'trial_period': {'interval': 'day', 'frequency': 14}}, {'product_id': 'pro_' + 'x' * 26}):
            api = self.api(lambda request: httpx.Response(200, json={'data': self.product()
                if request.url.path.startswith('/products/') else self.provider_price() | changes}))
            with self.assertRaises(PaddleFault): api.inspect(self.row, ACTION, 'saas', PRODUCT, PRICE)
        api = self.api(lambda request: httpx.Response(200, json={'data': self.product() | {'status': 'archived'}
            if request.url.path.startswith('/products/') else self.provider_price()}))
        with self.assertRaises(PaddleFault): api.inspect(self.row, ACTION, 'saas', PRODUCT, PRICE)

    def test_unknown_post_outcome_never_retries_or_implies_rejection(self):
        for mode in ('timeout', 'malformed', 'mismatch'):
            before = len(self.calls)
            def handler(request):
                if mode == 'timeout': raise httpx.ReadTimeout('synthetic', request=request)
                if mode == 'malformed': return httpx.Response(201, content='not-json')
                return httpx.Response(201, json={'data': self.provider_price() | {'unit_price': {'amount': '999', 'currency_code': 'USD'}}})
            api = self.api(handler)
            with self.assertRaises(PaddleFault) as error: api.create_price(self.row, ACTION, 'saas', PRODUCT)
            self.assertEqual(error.exception.outcome, 'unknown')
            self.assertEqual(len(self.calls) - before, 1)

    def test_bad_input_is_rejected_before_sending(self):
        api = self.api(lambda _: self.fail('must not send'))
        for row, action, tax in ((self.row | {'environment': 'live'}, ACTION, 'saas'),
                                 (self.row | {'amount_minor': '10.5'}, ACTION, 'saas'),
                                 (self.row, '../escape', 'saas'), (self.row, ACTION, 'invented')):
            with self.assertRaises(PaddleFault) as error: api.create_product(row, action, tax)
            self.assertEqual(error.exception.outcome, 'rejected')
        self.assertEqual(self.calls, [])

    def test_inventory_preserves_fixed_target_paging_and_product_scope(self):
        def handler(request):
            self.assertEqual(request.method, 'GET')
            self.assertEqual(request.url.params['status'], 'active,archived')
            self.assertEqual(request.url.params['per_page'], '30')
            values = [self.product()] if request.url.path == '/products' else [self.provider_price()]
            if request.url.path == '/prices': self.assertEqual(request.url.params['product_id'], PRODUCT)
            return httpx.Response(200, json={'data': values, 'meta': {'pagination': {
                'has_more': False, 'per_page': 30, 'next': ''}}})
        api = self.api(handler)
        self.assertIsNone(api.products().after)
        self.assertIsNone(api.prices(PRODUCT).after)
        api = self.api(lambda _: httpx.Response(200, json={'data': [self.provider_price() | {'product_id': 'pro_' + 'z' * 26}],
            'meta': {'pagination': {'has_more': False, 'per_page': 30, 'next': ''}}}))
        with self.assertRaises(PaddleFault): api.prices(PRODUCT)
        api = self.api(lambda _: httpx.Response(200, json={'data': [self.product()], 'meta': {'pagination': {
            'has_more': True, 'per_page': 30, 'next': 'https://attacker.invalid/products?after=' + PRODUCT}}}))
        before = len(self.calls)
        with self.assertRaises(PaddleFault): api.products()
        self.assertEqual(len(self.calls) - before, 1)


if __name__ == '__main__': unittest.main()
