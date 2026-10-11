"""Website add-on coordination; paid activation belongs to the worker."""
from uuid import uuid4
from account_gateway import AccountFault,identifier
from addon_change_gateway import AddonChangeGateway
from paddle_api import PaddleAPI,PaddleFault
from paddle_payment import PaymentEvidenceFault
from paddle_addon_preview import preview_addon
from paddle_addon_dispatch import dispatch_addon
from payment_store import PaymentStoreFault


class AddonChangeService:
    def __init__(self,store,purchases,api):
        if (not isinstance(api,PaddleAPI) or getattr(store,'ledger_unit',None)!='microcredits'
                or api.configuration.target!=purchases.configuration.target):raise ValueError('addon_change_configuration_invalid')
        self.store,self.purchases,self.api=store,purchases,api
        self.configuration=api.configuration;self.owner=AddonChangeGateway(purchases)

    def _command(self,context,operation,verb,data):
        try:return self.store.addon_change(self.configuration.target,identifier(context.user_id),operation,verb,data)
        except Exception:raise PaymentStoreFault() from None

    def preview(self,context,operation):
        operation=identifier(operation);item=self.owner.get(context.access_token,operation)
        if item['state'] not in ('waiting','quoted') or item['money_quote'] is not None:return item
        self.purchases.context(context.access_token,for_new_purchase=True)
        try:
            pending=self._command(context,operation,'context',{})
            projection,evidence=preview_addon(self.api,pending)
            self._command(context,operation,'offer',dict(projection=projection,evidence_sha256=evidence))
        except (PaymentStoreFault,PaddleFault,PaymentEvidenceFault):
            # A committed quote whose reply was lost is recovered by identity;
            # never replace it with a later provider preview or new action.
            saved=self.owner.get(context.access_token,operation)
            if saved['money_quote'] is not None:return saved
            raise AccountFault('addon_preview_unavailable') from None
        return self.owner.get(context.access_token,operation)

    def prepare(self,context,operation,price,revision):
        item=self.owner.prepare(context.access_token,operation,price,revision)
        return self.preview(context,item['id'])

    def confirm(self,context,operation,values):
        return self.owner.accept(context.access_token,identifier(operation),values)

    def send(self,context,operation):
        operation=identifier(operation)
        item=self.owner.get(context.access_token,operation)
        if item['state']!='accepted':return item
        self.purchases.context(context.access_token,for_new_purchase=True)
        if any(item['offer'][doc.kind+'_version']!=doc.version for doc in self.purchases.configuration.documents):
            raise AccountFault('purchase_terms_changed')
        try:
            pending=self._command(context,operation,'context',{})
        except PaymentStoreFault:
            raise AccountFault('account_service_unavailable') from None
        worker,dispatch=str(uuid4()),str(uuid4())
        def authorize(projection,evidence):
            return self._command(context,operation,'authorize',dict(worker_id=worker,dispatch_id=dispatch,
                projection=projection,evidence_sha256=evidence))
        def record(outcome,evidence):
            return self._command(context,operation,'record',dict(worker_id=worker,dispatch_id=dispatch,
                outcome=outcome,evidence_sha256=evidence))
        outcome=dispatch_addon(self.api,pending,authorize,record)
        if outcome in ('preview_unavailable','not_ready'):
            raise AccountFault('addon_preview_unavailable')
        # Recover the durable outcome even after a lost SQL/HTTP reply. Only
        # the payment worker can turn an observed change into paid access.
        saved=self.owner.get(context.access_token,operation)
        if saved['state']=='accepted':raise AccountFault('addon_purchase_unavailable')
        return saved
