"""Website coordination for a deferred change; the worker confirms outcomes."""
from uuid import uuid4

from account_gateway import AccountFault, identifier
from paddle_api import PaddleAPI, PaddleFault
from paddle_payment import PaymentEvidenceFault
from paddle_renewal_change import preview_renewal_change
from paddle_renewal_dispatch import dispatch_renewal_change
from payment_store import PaymentStoreFault
from renewal_change_gateway import RenewalChangeGateway
from deferred_items_gateway import DeferredItemsGateway


class RenewalChangeService:
    def __init__(self,store,purchases,api):
        if (not isinstance(api,PaddleAPI) or getattr(store,'ledger_unit',None) != 'microcredits'
                or api.configuration.target != purchases.configuration.target):
            raise ValueError('renewal_change_configuration_invalid')
        self.store,self.purchases,self.api=store,purchases,api
        self.configuration=api.configuration
        self.owner=RenewalChangeGateway(purchases)
        self.items=DeferredItemsGateway(self.owner)

    def _command(self,context,operation,action,data):
        try:
            return self.store.renewal_change(self.configuration.target,identifier(context.user_id),operation,action,data)
        except Exception:
            raise PaymentStoreFault() from None

    def preview(self,context,operation):
        operation=identifier(operation)
        item=self.owner.get(context.access_token,operation)
        if item['state'] not in ('waiting','quoted') or item['money_quote'] is not None:
            return item
        self.purchases.context(context.access_token,for_new_purchase=True)
        try:
            pending=self._command(context,operation,'context',{})
            projection,evidence=preview_renewal_change(self.api,pending)
            self._command(context,operation,'offer',{'projection':projection,'evidence_sha256':evidence})
        except (PaymentStoreFault,PaddleFault,PaymentEvidenceFault):
            raise AccountFault('renewal_change_preview_unavailable') from None
        return self.owner.get(context.access_token,operation)

    def prepare(self,context,operation,price,revision):
        item=self.owner.prepare(context.access_token,operation,price,revision)
        return self.preview(context,item['id'])

    def prepare_items(self,context,operation,price,revision,removals):
        item=self.items.prepare(context.access_token,operation,price,revision,removals)
        return self.preview(context,item['id'])

    def confirm(self,context,operation,consent):
        operation=identifier(operation)
        item=self.owner.accept(context.access_token,operation,consent)
        if item['state'] != 'accepted':
            return item
        self.purchases.context(context.access_token,for_new_purchase=True)
        try:
            pending=self._command(context,operation,'context',{})
        except PaymentStoreFault:
            raise AccountFault('account_service_unavailable') from None
        worker,dispatch=str(uuid4()),str(uuid4())
        def authorize(projection,evidence):
            return self._command(context,operation,'authorize',{'worker_id':worker,'dispatch_id':dispatch,
                'projection':projection,'evidence_sha256':evidence})
        def record(outcome,evidence):
            return self._command(context,operation,'record',{'worker_id':worker,'dispatch_id':dispatch,
                'outcome':outcome,'evidence_sha256':evidence})
        result=dispatch_renewal_change(self.api,pending,authorize,record)
        if result in ('preview_unavailable','not_ready'):
            raise AccountFault('renewal_change_preview_unavailable')
        return self.owner.get(context.access_token,operation)

    def replace(self,context,operation,parent,price,revision):
        item=self.owner.replace(context.access_token,operation,parent,price,revision)
        return self.preview(context,item['id'])

    def restore(self,context,operation,parent):
        item=self.owner.restore(context.access_token,operation,parent)
        return self.preview(context,item['id'])
