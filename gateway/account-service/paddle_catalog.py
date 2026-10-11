"""Paddle catalog wire adapter. The caller must persist send intent before POST.

No route, scheduler, automatic retry, publication or SQL authority is added here.
Every revision creates new provider entities; existing paid prices are untouched.
"""
import hashlib
import json
from uuid import UUID

from account_gateway import AccountFault
from paddle_api import PaddleAPI, PaddleFault, check_price, provider_id
from sales_catalog import snapshot


TAX_CATEGORIES = frozenset({'digital-goods', 'ebooks', 'implementation-services',
    'professional-services', 'saas', 'software-programming-services', 'standard',
    'training-services', 'website-hosting'})


def proposal(row, configuration, action_id, tax_category):
    """Only a validated immutable local price revision becomes a provider body."""
    try:
        row = snapshot(row)
        if (str(UUID(action_id)) != action_id or row['environment'] != configuration.environment
                or tax_category not in TAX_CATEGORIES):
            raise ValueError()
    except (AccountFault, ValueError, TypeError, AttributeError):
        raise PaddleFault('paddle_catalog_request_invalid', outcome='rejected') from None
    # No account identity, reason, legal text or provider key belongs in tags.
    tags = {'editorlm_catalog_action': action_id, 'editorlm_price_id': row['id'],
            'editorlm_price_revision': str(row['revision']), 'editorlm_definition': row['definition_sha256'],
            'editorlm_project': configuration.deployment.project_ref,
            'editorlm_environment': configuration.environment}
    return row, tags


def checked_product(value, row, tax_category, *, tags=None):
    if (not isinstance(value, dict) or value.get('name') != row['name']
            or value.get('status') != 'active' or value.get('type') != 'standard'
            or value.get('tax_category') != tax_category
            or tags is not None and value.get('custom_data') != tags):
        raise PaddleFault('paddle_catalog_product_mismatch')
    provider_id(value.get('id'), 'pro')


def checked_price(value, row, product, *, tags=None):
    provider_id(value.get('id') if isinstance(value, dict) else None, 'pri')
    if not {'billing_cycle', 'trial_period'} <= set(value):
        raise PaddleFault('paddle_catalog_price_mismatch')
    check_price(value, row | {'provider_price_id': value['id'], 'product_id': product})
    if (value.get('type') != 'standard' or value.get('name') != row['name']
            or any(type(value['quantity'][key]) is not int for key in ('minimum', 'maximum'))
            or value['billing_cycle'] is not None and type(value['billing_cycle']['frequency']) is not int
            or tags is not None and value.get('custom_data') != tags):
        raise PaddleFault('paddle_catalog_price_mismatch')


class PaddleCatalogAPI(PaddleAPI):
    def product(self, identifier):
        identifier = provider_id(identifier, 'pro')
        result = self._request('GET', '/products/' + identifier)
        if result.data.get('id') != identifier:
            raise PaddleFault('paddle_response_invalid')
        return result

    def products(self, after=None):
        # Include archived items: absence among active entities proves nothing.
        return self._page('products', 'pro', {'status': 'active,archived'}, after)

    def prices(self, product, after=None):
        product = provider_id(product, 'pro')
        result = self._page('prices', 'pri', {'product_id': product, 'status': 'active,archived'}, after)
        if any(value.get('product_id') != product for value in result.items):
            raise PaddleFault('paddle_scan_scope_invalid')
        return result

    def create_product(self, row, action_id, tax_category):
        row, tags = proposal(row, self.configuration, action_id, tax_category)
        result = self._request('POST', '/products', {'name': row['name'], 'type': 'standard',
                               'tax_category': tax_category, 'custom_data': tags})
        try:
            checked_product(result.data, row, tax_category, tags=tags)
        except PaddleFault:
            # The POST may have succeeded even when its answer is unusable.
            raise PaddleFault('paddle_catalog_response_invalid') from None
        return result

    def create_price(self, row, action_id, tax_category, product):
        row, tags = proposal(row, self.configuration, action_id, tax_category)
        product = provider_id(product, 'pro')
        # The durable coordinator must already have verified/recorded product.
        cycle = None if row['billing_cycle'] == 'once' else {'interval': row['billing_cycle'], 'frequency': 1}
        result = self._request('POST', '/prices', {'product_id': product, 'type': 'standard',
            'name': row['name'], 'description': 'EditorLM price ' + row['id'] + ' revision ' + str(row['revision']),
            'billing_cycle': cycle, 'trial_period': None, 'tax_mode': 'internal',
            'unit_price': {'amount': row['amount_minor'], 'currency_code': 'USD'},
            'unit_price_overrides': [], 'quantity': {'minimum': 1, 'maximum': 1}, 'custom_data': tags})
        try:
            checked_price(result.data, row, product, tags=tags)
        except PaddleFault:
            raise PaddleFault('paddle_catalog_response_invalid') from None
        return result

    def inspect(self, row, action_id, tax_category, product, price, *, created=False):
        """Fresh GETs, also suitable for explicitly adopting existing sandbox items.

        Newly created items must carry the exact persisted operation tags.
        Existing items require explicit administrator selection in the caller.
        The returned observation alone has no publication or credit authority.
        """
        row, tags = proposal(row, self.configuration, action_id, tax_category)
        product, price = provider_id(product, 'pro'), provider_id(price, 'pri')
        product_response = self.product(product)
        price_response = self.get('prices', price)
        checked_product(product_response.data, row, tax_category, tags=tags if created else None)
        checked_price(price_response.data, row, product, tags=tags if created else None)
        observation = {'environment': row['environment'], 'product_id': product, 'price_id': price,
            'product_active': True, 'price_active': True, 'currency': 'USD', 'amount_minor': row['amount_minor'],
            'tax_mode': 'included', 'billing_cycle': row['billing_cycle'], 'quantity_min': 1, 'quantity_max': 1,
            'trial': False}
        evidence = {'product': product_response.sha256, 'price': price_response.sha256}
        digest = hashlib.sha256(json.dumps(evidence, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
        return {'observation': observation, 'sha256': digest, 'reads': evidence}
