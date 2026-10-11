"""Explicit administrator catalog actions with a committed fence before each POST.

Uncertain creation is resolved only by fresh, operation-tagged provider reads.
An empty inventory page never authorizes another creation.
"""
from account_gateway import AccountFault, identifier
from paddle_api import PaddleFault, paddle_configuration, provider_id
from paddle_catalog import TAX_CATEGORIES, checked_price, checked_product, proposal
from sales_catalog import SalesCatalog, snapshot


STATES = frozenset({'prepared', 'product_dispatching', 'product_uncertain', 'product_rejected',
    'product_ready', 'price_dispatching', 'price_uncertain', 'price_rejected', 'verify_ready', 'confirmed'})


def catalog_configuration(environment, deployment):
    raw = environment.get('EDITORLM_PADDLE_CATALOG_CONFIGURATION')
    if raw is None:
        return None
    result = paddle_configuration({'EDITORLM_PADDLE_CONFIGURATION': raw}, deployment)
    if result.client_token is not None:
        raise ValueError('paddle_catalog_configuration_invalid')
    return result


class CatalogSync:
    def __init__(self, store, gateway, api):
        if (store.ledger_unit != 'microcredits' or gateway.ledger_unit != 'microcredits'
                or gateway.deployment != api.configuration.deployment):
            raise ValueError('catalog_sync_configuration_invalid')
        self.store, self.gateway, self.api = store, gateway, api
        self.catalog = SalesCatalog(gateway)
        self.target = api.configuration.target

    def authorize(self, context):
        if self.gateway.admin_context(context.access_token):
            raise AccountFault('admin_mfa_required')
        identifier(context.user_id)

    def _checked(self, context, value, *, operation=None):
        try:
            fields = {'id', 'actor_id', 'price_id', 'revision', 'target', 'proposal', 'mode', 'tax_category',
                      'state', 'product_id', 'provider_price_id', 'dispatch_id', 'reason', 'created_at'}
            if not isinstance(value, dict) or set(value) not in (fields, fields | {'send_allowed'}):
                raise ValueError()
            identifier(value['id'])
            row = snapshot(value['proposal'])
            if (value['actor_id'] != context.user_id or value['target'] != self.target
                    or operation is not None and value['id'] != operation
                    or value['price_id'] != row['id'] or value['revision'] != row['revision']
                    or type(value['revision']) is not int or row['environment'] != self.target['environment']
                    or value['state'] not in STATES or value['mode'] not in {'create', 'link'}
                    or value['tax_category'] not in TAX_CATEGORIES
                    or 'send_allowed' in value and type(value['send_allowed']) is not bool):
                raise ValueError()
            proposal(row, self.api.configuration, value['id'], value['tax_category'])
            for key, prefix in (('product_id', 'pro'), ('provider_price_id', 'pri')):
                if value[key] is not None:
                    provider_id(value[key], prefix)
            if value['dispatch_id'] is not None:
                identifier(value['dispatch_id'])
            if ((value['mode'] == 'link' or value['state'] in {'verify_ready', 'confirmed'})
                    and (value['product_id'] is None or value['provider_price_id'] is None)
                    or value['state'].startswith('price_') and value['product_id'] is None
                    or value['state'] == 'product_ready' and value['product_id'] is None):
                raise ValueError()
        except (KeyError, TypeError, ValueError, AccountFault, PaddleFault):
            raise AccountFault('account_response_invalid') from None
        return value

    def _record(self, context, operation, action, data):
        result = self.store.catalog_sync(self.target, context.user_id, identifier(operation), action, data)
        return self._checked(context, result, operation=operation)

    def inspect(self, context, operation):
        self.authorize(context)
        return self._record(context, operation, 'inspect', {})

    def get(self, context, price_id, revision):
        self.authorize(context)
        if type(revision) is not int or not 1 <= revision <= 2147483647:
            raise AccountFault('catalog_sync_invalid')
        value = self.gateway._rpc('admin_get_editorlm_catalog_sync', context.access_token,
                                  {'p_price_id': identifier(price_id), 'p_revision': revision})
        if value is None:
            return None
        value = self._checked(context, value)
        if value['price_id'] != price_id or value['revision'] != revision:
            raise AccountFault('account_response_invalid')
        return value

    def prepare(self, context, row, mode, tax_category, product, price, action_id, reason):
        self.authorize(context)
        row, _ = proposal(row, self.api.configuration, action_id, tax_category)
        if (mode not in {'create', 'link'} or not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 300
                or mode == 'create' and (product is not None or price is not None)):
            raise AccountFault('catalog_sync_invalid')
        if mode == 'link':
            provider_id(product, 'pro')
            provider_id(price, 'pri')
        result = self.gateway._rpc('admin_prepare_editorlm_catalog_sync', context.access_token, {
            'p_price_id': row['id'], 'p_revision': row['revision'], 'p_expected_sha256': row['definition_sha256'],
            'p_mode': mode, 'p_tax_category': tax_category, 'p_product': product, 'p_price': price,
            'p_action_id': identifier(action_id), 'p_reason': reason.strip()})
        return self._checked(context, result, operation=action_id)

    def send(self, context, operation, stage, receipt_id):
        """One explicit stage only; a repeated browser request cannot advance stages."""
        if stage not in {'product', 'price'}:
            raise AccountFault('catalog_sync_invalid')
        self.authorize(context)
        receipt_id = identifier(receipt_id)
        item = self._record(context, operation, 'begin_' + stage, {'receipt_id': receipt_id})
        if item.get('send_allowed') is not True:
            return item
        if item['state'] != stage + '_dispatching' or item['dispatch_id'] != receipt_id or item['mode'] != 'create':
            raise AccountFault('account_response_invalid')
        # _record returned only after the database transaction committed. If its
        # reply is lost, no provider call is made and a replay cannot send again.
        try:
            if stage == 'product':
                result = self.api.create_product(item['proposal'], item['id'], item['tax_category'])
            else:
                result = self.api.create_price(item['proposal'], item['id'], item['tax_category'], item['product_id'])
            outcome, digest, provider = 'created', result.sha256, result.data['id']
        except PaddleFault as error:
            # Only a hashed definitive provider rejection permits an explicit
            # later retry. Local/ambiguous errors cannot reopen the send fence.
            outcome = 'rejected' if error.outcome == 'rejected' and error.evidence_sha256 else 'unknown'
            digest, provider = error.evidence_sha256, None
        return self._record(context, operation, 'finish_' + stage, {'receipt_id': receipt_id,
            'dispatch_id': receipt_id, 'outcome': outcome, 'evidence_sha256': digest, 'provider_id': provider})

    def confirm(self, context, operation, receipt_id, *, recovered_price=None):
        item = self.inspect(context, operation)
        receipt_id = identifier(receipt_id)
        if item['state'] == 'confirmed':
            return item
        if item['state'] == 'verify_ready' and recovered_price is None:
            price = item['provider_price_id']
        elif item['state'] in {'price_dispatching', 'price_uncertain'} and item['mode'] == 'create':
            price = provider_id(recovered_price, 'pri')
        else:
            raise AccountFault('catalog_sync_state_conflict')
        evidence = self.api.inspect(item['proposal'], item['id'], item['tax_category'], item['product_id'], price,
                                    created=item['mode'] == 'create')
        return self._record(context, operation, 'confirm', {'receipt_id': receipt_id,
            'evidence_sha256': evidence['sha256'], 'observation': evidence['observation']})

    def recover_product(self, context, operation, product, receipt_id):
        item = self.inspect(context, operation)
        receipt_id = identifier(receipt_id)
        if item['mode'] != 'create' or item['state'] not in {'product_dispatching', 'product_uncertain'}:
            raise AccountFault('catalog_sync_state_conflict')
        row, tags = proposal(item['proposal'], self.api.configuration, item['id'], item['tax_category'])
        evidence = self.api.product(provider_id(product, 'pro'))
        checked_product(evidence.data, row, item['tax_category'], tags=tags)
        return self._record(context, operation, 'recover_product', {'receipt_id': receipt_id,
            'product_id': product, 'evidence_sha256': evidence.sha256})

    def inventory(self, context, operation, after=None):
        """One bounded read page; matching candidates still need fresh GET approval."""
        item = self.inspect(context, operation)
        if item['mode'] != 'create' or item['state'] not in {
                'product_dispatching', 'product_uncertain', 'price_dispatching', 'price_uncertain'}:
            raise AccountFault('catalog_sync_state_conflict')
        row, tags = proposal(item['proposal'], self.api.configuration, item['id'], item['tax_category'])
        product_stage = item['state'].startswith('product_')
        page = self.api.products(after) if product_stage else self.api.prices(item['product_id'], after)
        matches = []
        for value in page.items:
            if value.get('custom_data') != tags:
                continue
            try:
                if product_stage:
                    checked_product(value, row, item['tax_category'], tags=tags)
                else:
                    checked_price(value, row, item['product_id'], tags=tags)
            except PaddleFault:
                continue
            matches.append(value['id'])
        return {'operation': item, 'candidates': matches, 'next_after': page.after}
