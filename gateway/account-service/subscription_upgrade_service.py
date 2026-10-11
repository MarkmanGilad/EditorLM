"""Website upgrade coordination; payment confirmation belongs to the worker."""
from uuid import uuid4

from account_gateway import AccountFault, identifier
from paddle_api import PaddleAPI, PaddleFault
from paddle_payment import PaymentEvidenceFault
from paddle_upgrade import preview_upgrade
from paddle_upgrade_dispatch import dispatch_upgrade
from payment_store import PaymentStoreFault
from subscription_upgrade_gateway import SubscriptionUpgradeGateway


class SubscriptionUpgradeService:
    def __init__(self, store, purchases, api):
        if (not isinstance(api, PaddleAPI) or getattr(store, 'ledger_unit', None) != 'microcredits'
                or api.configuration.target != purchases.configuration.target):
            raise ValueError('subscription_upgrade_configuration_invalid')
        self.store, self.purchases, self.api = store, purchases, api
        self.configuration = api.configuration
        self.owner = SubscriptionUpgradeGateway(purchases)

    def _command(self, context, operation, action, data):
        try:
            return self.store.subscription_upgrade(self.configuration.target, identifier(context.user_id), operation, action, data)
        except Exception:
            raise PaymentStoreFault() from None

    def preview(self, context, operation):
        operation = identifier(operation)
        item = self.owner.get(context.access_token, operation)
        if item['state'] not in ('waiting', 'quoted') or item['money_quote'] is not None:
            return item
        self.purchases.context(context.access_token, for_new_purchase=True)
        try:
            pending = self._command(context, operation, 'context', {})
            if pending.get('state') == 'quoted':
                projection, evidence = preview_upgrade(self.api, pending)
                self._command(context, operation, 'offer', {'projection': projection, 'evidence_sha256': evidence})
        except (PaymentStoreFault, PaddleFault, PaymentEvidenceFault):
            raise AccountFault('upgrade_preview_unavailable') from None
        return self.owner.get(context.access_token, operation)

    def prepare(self, context, operation, price, revision):
        item = self.owner.prepare(context.access_token, operation, price, revision)
        return self.preview(context, item['id'])

    def confirm(self, context, operation, consent):
        operation = identifier(operation)
        item = self.owner.accept(context.access_token, operation, consent)
        if item['state'] != 'accepted':
            return item
        self.purchases.context(context.access_token, for_new_purchase=True)
        try:
            pending = self._command(context, operation, 'context', {})
        except PaymentStoreFault:
            raise AccountFault('account_service_unavailable') from None
        worker, dispatch = str(uuid4()), str(uuid4())
        def authorize(projection, evidence):
            return self._command(context, operation, 'authorize', {'worker_id': worker, 'dispatch_id': dispatch,
                'projection': projection, 'evidence_sha256': evidence})
        def record(outcome, evidence):
            return self._command(context, operation, 'record', {'worker_id': worker, 'dispatch_id': dispatch,
                'outcome': outcome, 'evidence_sha256': evidence})
        outcome = dispatch_upgrade(self.api, pending, authorize, record)
        if outcome in ('preview_unavailable', 'not_ready'):
            raise AccountFault('upgrade_preview_unavailable')
        # An uncertain SQL or HTTP result is read back, never sent again here.
        # Even an observed provider response is not a settled payment.
        return self.owner.get(context.access_token, operation)
