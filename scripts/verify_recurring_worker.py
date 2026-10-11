"""Actual worker and restricted SQL for multi-item recurring transactions."""
from copy import deepcopy
from uuid import uuid4

import httpx
import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb
from paddle_api import PaddleAPI
from payment_store import PaymentStoreFault
from payment_worker import PaymentWorker


def verify_recurring_worker(db,owner,configuration,transaction,subscription,financial,*,after_settlement=None):
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    with db.transaction(force_rollback=True):
        class Store:
            target=configuration.target
            def __init__(self):self.job=None;self.calls=[];self.lost=True;self.error=None
            def call(self,action,*args):
                self.calls.append((action,deepcopy(args)))
                if action=='claim':job,self.job=self.job,None;return job
                assert action in ('pending_renewal_change','lookup','settle_invoice','finish'),action
                try:
                    with db.transaction():
                        db.execute('set local role editorlm_payment_worker')
                        values=[Jsonb(self.target)]+[Jsonb(value) if isinstance(value,(dict,list)) else value for value in args]
                        statement=sql.SQL('select editorlm_payments.{}({})').format(sql.Identifier(action),sql.SQL(',').join(sql.Placeholder() for _ in values))
                        result=scalar(statement,values)
                except psycopg.Error as error:
                    self.error=error.diag.message_primary;raise PaymentStoreFault() from None
                finally:db.execute('reset role')
                if action=='settle_invoice' and self.lost:self.lost=False;raise PaymentStoreFault()
                return result
        calls=[]
        def provider(request):
            assert request.method=='GET';calls.append(request.url.path)
            if request.url.path=='/transactions/'+transaction['id']:return httpx.Response(200,json={'data':transaction})
            assert request.url.path=='/subscriptions/'+subscription['id']
            return httpx.Response(200,json={'data':subscription})
        store=Store();api=PaddleAPI(configuration,transport=httpx.MockTransport(provider));worker=PaymentWorker(store,api)
        def enqueue():
            event='evt_'+uuid4().hex[:26]
            scalar("select editorlm_private.receive_payment_event('sandbox',%s,%s,'transaction.completed','transaction',%s,clock_timestamp())",
                (event,'a'*64,transaction['id']))
            jobs=scalar("select jsonb_agg(to_jsonb(e)) from editorlm_private.claim_payment_events('sandbox',%s,100,120) e",(worker.worker_id,))
            store.job=next(value for value in jobs if value['event_id']==event)
        try:
            enqueue();outcome=worker.process_one()
            assert outcome=='uncertain',(outcome,store.error,store.calls[-1])
            assert len(calls)==2
            args=next(args for action,args in store.calls if action=='settle_invoice')
            before=financial();receipt=store.call('settle_invoice',*args)
            assert receipt['addon_lines']==len(transaction['items'])-1
            assert financial()==before
            enqueue();assert worker.process_one()=='settled',store.error
            assert financial()==before
            assert scalar('select count(*) from editorlm_private.subscription_renewal_invoices where transaction_id=%s',(transaction['id'],))==1
            assert scalar('select count(*) from editorlm_private.settled_purchases where transaction_id=%s',(transaction['id'],))==1
            assert scalar('select count(*) from editorlm_private.subscription_addon_renewals where transaction_id=%s',(transaction['id'],))==receipt['addon_lines']
            if after_settlement is not None:after_settlement()
        finally:api.close()
    for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_monitor'):
        assert not scalar("select has_function_privilege(%s,'editorlm_payments.settle_invoice(jsonb,uuid,text,uuid,uuid,jsonb,jsonb)','execute')",(role,))
    print('PASS real recurring worker preserves whole multi-item invoice evidence through restricted SQL and recovers a lost committed reply without duplicate base or addon grants')
