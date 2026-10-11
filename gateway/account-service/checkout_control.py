"""Administrator checkout readiness; provider checks are GET-only.

Catalog observations are bounded, persisted and short-lived. Opening admission
does not grant credits or change settlement of existing payment obligations.
"""
from uuid import uuid4

from account_deployment import AccountDeployment
from account_gateway import AccountFault, identifier, timestamp
from purchase_gateway import digest
from sales_catalog import snapshot


CONTROL_ERRORS = frozenset({'checkout_control_invalid', 'checkout_control_changed', 'checkout_not_ready',
    'checkout_control_missing', 'checkout_control_expired', 'checkout_control_receipt_conflict',
    'purchase_environment_mismatch', 'purchase_deployment_unconfigured', 'admin_required'})
LOCAL_PROBLEMS = frozenset({'purchase_deployment_unconfigured', 'purchase_policy_unavailable', 'checkout_catalog_empty',
    'checkout_catalog_invalid', 'checkout_embedding_rate_missing', 'checkout_base_price_missing', 'checkout_topup_price_missing'})


class CheckoutControl:
    def __init__(self, store, gateway, deployment, *, purchases=None, checkout=None, webhook=None, catalog=None):
        if (not isinstance(deployment, AccountDeployment) or deployment.name != 'credits-new-azure'
                or store.ledger_unit != 'microcredits' or gateway.ledger_unit != 'microcredits'
                or gateway.deployment != deployment):
            raise ValueError('checkout_control_configuration_invalid')
        if (purchases is not None and purchases.gateway is not gateway
                or checkout is not None and (checkout.store is not store or checkout.purchases is not purchases)
                or webhook is not None and webhook.store is not store
                or catalog is not None and (catalog.store is not store or catalog.gateway is not gateway)):
            raise ValueError('checkout_control_configuration_invalid')
        self.store, self.gateway, self.deployment = store, gateway, deployment
        self.purchases, self.checkout, self.webhook, self.catalog = purchases, checkout, webhook, catalog

    def authorize(self, context):
        if self.gateway.admin_context(context.access_token):
            raise AccountFault('admin_mfa_required')
        identifier(context.user_id)

    def _target(self, value):
        if (not isinstance(value, dict) or set(value) != {'environment', 'project_ref', 'account_origin'}
                or not isinstance(value['environment'], str) or value['environment'] not in {'sandbox', 'live'}
                or value['project_ref'] != self.deployment.project_ref
                or value['account_origin'] != self.deployment.web_origin):
            raise AccountFault('account_response_invalid')
        return value

    def _command(self, context, target, request, action, data):
        try:
            return self.store.checkout_readiness(self._target(target), context.user_id, request, action, data)
        except Exception as error:
            code = getattr(getattr(error, 'diag', None), 'message_primary', None)
            raise AccountFault(code if code in CONTROL_ERRORS else 'account_service_unavailable') from None

    def _status(self, context):
        value = self.gateway._rpc('admin_get_editorlm_checkout_status', context.access_token, {})
        if (not isinstance(value, dict) or set(value) != {'target', 'policy', 'catalog_sha256', 'enabled', 'revision', 'offer_count', 'problems'}
                or type(value['enabled']) is not bool or type(value['revision']) is not int or value['revision'] < 0
                or type(value['offer_count']) is not int or value['offer_count'] < 0 or not digest(value['catalog_sha256'])
                or not isinstance(value['problems'], list) or any(not isinstance(p, str) or p not in LOCAL_PROBLEMS for p in value['problems'])):
            raise AccountFault('account_response_invalid')
        if value['target'] is not None:
            self._target(value['target'])
        if value['policy'] is not None and (not isinstance(value['policy'], dict)
                or set(value['policy']) != {'environment', 'revision', 'quote_seconds', 'terms_version', 'privacy_version'}):
            raise AccountFault('account_response_invalid')
        return value

    def runtime_problems(self, value):
        problems = []
        target = value['target']
        if not self.purchases or self.purchases.configuration.target != target:
            problems.append('checkout_documents_unavailable')
        else:
            try:
                self.purchases.configuration.verify_documents()
                legal = self.purchases.configuration.legal()
                policy = value['policy']
                if not policy or any(policy[kind + '_version'] != legal[kind]['version'] for kind in ('terms', 'privacy')):
                    raise ValueError()
            except (ValueError, KeyError):
                problems.append('checkout_documents_unavailable')
        if not self.checkout or self.checkout.configuration.target != target or not self.checkout.configuration.client_token:
            problems.append('checkout_provider_unconfigured')
        if not self.webhook or self.webhook.configuration.target != target:
            problems.append('checkout_webhook_unconfigured')
        if not self.catalog or self.catalog.target != target:
            problems.append('checkout_catalog_connection_unconfigured')
        return problems

    def status(self, context):
        self.authorize(context)
        value = self._status(context)
        healthy = False
        if value['target'] is not None:
            try:
                health = self._command(context, value['target'], None, 'health', {})
            except AccountFault as error:
                if error.code != 'account_service_unavailable':
                    raise
                health = {'healthy': False}
            if not isinstance(health, dict) or set(health) != {'healthy'} or type(health['healthy']) is not bool:
                raise AccountFault('account_response_invalid')
            healthy = health['healthy']
        return value | {'runtime_problems': self.runtime_problems(value), 'worker_healthy': healthy}

    def policy_documents(self, context):
        self.authorize(context)
        if self.purchases is None:
            raise AccountFault('checkout_not_ready')
        try:
            self.purchases.configuration.verify_documents()
        except ValueError:
            raise AccountFault('checkout_not_ready') from None
        return {doc.kind: {'version': doc.version, 'sha256': doc.sha256} for doc in self.purchases.configuration.documents}

    def set_policy(self, context, revision, quote_seconds, legal, action_id, reason):
        current = self.policy_documents(context)
        if (current != legal or type(revision) is not int or not 0 <= revision <= 2147483646
                or type(quote_seconds) is not int or not 1 <= quote_seconds <= 86400
                or not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 300):
            raise AccountFault('purchase_policy_invalid')
        target = self._status(context)['target']
        if target != self.purchases.configuration.target:
            raise AccountFault('purchase_environment_mismatch')
        expected = {'environment': target['environment'], 'revision': revision + 1, 'quote_seconds': quote_seconds,
                    'terms_version': legal['terms']['version'], 'privacy_version': legal['privacy']['version']}
        value = self.gateway._rpc('admin_put_editorlm_purchase_policy', context.access_token, {
            'p_environment': target['environment'], 'p_expected_revision': revision, 'p_quote_seconds': quote_seconds,
            'p_terms_version': expected['terms_version'], 'p_privacy_version': expected['privacy_version'],
            'p_action_id': identifier(action_id), 'p_reason': reason.strip()})
        if value != expected:
            raise AccountFault('account_response_invalid')
        return value

    def _ready(self, context):
        status = self.status(context)
        if status['problems'] or status['runtime_problems'] or not status['worker_healthy']:
            raise AccountFault('checkout_not_ready')
        return status

    def _request(self, context, value, request):
        try:
            base = {'id', 'actor_id', 'target', 'expected_revision', 'expected_enabled', 'catalog_sha256',
                    'approval_reference', 'reason', 'created_at', 'expires_at', 'state', 'result'}
            progress = {'verified_count', 'offer_count', 'next', 'worker_healthy'}
            if not isinstance(value, dict) or set(value) not in (base, base | progress):
                raise ValueError()
            if (value['id'] != request or value['actor_id'] != context.user_id
                    or type(value['expected_revision']) is not int or value['expected_revision'] < 0
                    or type(value['expected_enabled']) is not bool or not digest(value['catalog_sha256'])
                    or value['state'] not in {'prepared', 'applied'}
                    or any(not isinstance(value[k], str) or not 1 <= len(value[k].strip()) <= 300 for k in ('approval_reference', 'reason'))):
                raise ValueError()
            self._target(value['target'])
            timestamp(value['created_at']); timestamp(value['expires_at'])
            if value['state'] == 'applied':
                if value['result'] != {'enabled': True, 'revision': value['expected_revision'] + 1}:
                    raise ValueError()
            elif value['result'] is not None:
                raise ValueError()
            if 'next' in value:
                if (type(value['worker_healthy']) is not bool or type(value['verified_count']) is not int
                        or type(value['offer_count']) is not int or not 0 <= value['verified_count'] <= value['offer_count']
                        or (value['next'] is None) != (value['verified_count'] == value['offer_count'])):
                    raise ValueError()
                if value['next'] is not None:
                    next_ = value['next']
                    if not isinstance(next_, dict) or set(next_) != {'offer', 'sync_id', 'tax_category', 'sync_mode'}:
                        raise ValueError()
                    row = snapshot(next_['offer'])
                    identifier(next_['sync_id'])
                    from paddle_catalog import TAX_CATEGORIES
                    if (next_['tax_category'] not in TAX_CATEGORIES or next_['sync_mode'] not in {'create', 'link'}
                            or not row['provider_confirmed'] or not row['is_published'] or row['environment'] != value['target']['environment']):
                        raise ValueError()
        except (ValueError, TypeError, KeyError, AccountFault):
            raise AccountFault('account_response_invalid') from None
        return value

    def get(self, context, request):
        self.authorize(context)
        request = identifier(request)
        value = self.gateway._rpc('admin_get_editorlm_checkout_open', context.access_token, {'p_id': request})
        return self._request(context, value, request)

    def view(self, context, request):
        item = self.get(context, request)
        if item['state'] == 'applied':
            return item
        return self._request(context, self._command(context, item['target'], item['id'], 'inspect', {}), item['id'])

    def prepare(self, context, revision, enabled, catalog_sha256, approval_reference, action_id, reason):
        self.authorize(context)
        if (type(revision) is not int or revision < 0 or type(enabled) is not bool or not digest(catalog_sha256)
                or any(not isinstance(v, str) or not 1 <= len(v.strip()) <= 300 for v in (approval_reference, reason))):
            raise AccountFault('checkout_control_invalid')
        action_id = identifier(action_id)
        # Recover a committed preparation even if runtime readiness changed.
        try:
            previous = self.get(context, action_id)
        except AccountFault as error:
            if error.code != 'checkout_control_missing':
                raise
        else:
            if (previous['expected_revision'], previous['expected_enabled'], previous['catalog_sha256'], previous['approval_reference'], previous['reason']) != (
                    revision, enabled, catalog_sha256, approval_reference.strip(), reason.strip()):
                raise AccountFault('action_conflict')
            return previous
        self._ready(context)
        value = self.gateway._rpc('admin_prepare_editorlm_checkout_open', context.access_token, {
            'p_expected_revision': revision, 'p_expected_enabled': enabled, 'p_catalog_sha256': catalog_sha256,
            'p_approval_reference': approval_reference.strip(), 'p_action_id': action_id, 'p_reason': reason.strip()})
        return self._request(context, value, action_id)

    def verify_next(self, context, request):
        """At most two prices/four provider GETs per administrator request."""
        item = self.view(context, request)
        if item['state'] == 'applied':
            return item
        self._ready(context)
        for _ in range(2):
            if item['next'] is None:
                break
            next_ = item['next']; row = next_['offer']
            evidence = self.catalog.api.inspect(row, next_['sync_id'], next_['tax_category'], row['product_id'], row['provider_price_id'],
                                                 created=next_['sync_mode'] == 'create')
            result = self._command(context, item['target'], item['id'], 'record', {'receipt_id': str(uuid4()),
                'price_id': row['id'], 'revision': row['revision'], 'evidence_sha256': evidence['sha256'], 'observation': evidence['observation']})
            item = self._request(context, result, item['id'])
        return item

    def enable(self, context, request):
        item = self.get(context, request)
        if item['state'] == 'applied':
            return item
        self._ready(context)
        return self._request(context, self._command(context, item['target'], item['id'], 'enable', {}), item['id'])

    def close(self, context, revision, enabled, action_id, reason):
        self.authorize(context)
        if (type(revision) is not int or revision < 0 or type(enabled) is not bool
                or not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 300):
            raise AccountFault('checkout_control_invalid')
        value = self.gateway._rpc('admin_close_editorlm_checkout', context.access_token, {
            'p_expected_revision': revision, 'p_expected_enabled': enabled, 'p_action_id': identifier(action_id), 'p_reason': reason.strip()})
        if not isinstance(value, dict) or value != {'enabled': False, 'revision': revision + 1}:
            raise AccountFault('account_response_invalid')
        return value
