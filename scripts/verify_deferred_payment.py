"""Real worker settlement after an owner removes or restores renewal items."""
from copy import deepcopy
from datetime import timedelta
from uuid import uuid4

import httpx
import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb

from paddle_api import PaddleAPI
from paddle_payment import iso, timestamp
from payment_store import PaymentStoreFault
from payment_worker import PaymentWorker
from test_paddle_payment import evidence


def verify_deferred_payment(db, owner, operation, subscription, configuration, financial):
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    with db.transaction(force_rollback=True):
        preparation=scalar('select to_jsonb(p) from editorlm_private.renewal_change_preparations p where id=%s',(operation,))
        expected=preparation['retained_addon_offers']
        _,transaction,_=evidence('base')
        now=iso(scalar('select clock_timestamp()'))
        transaction.update(id='txn_'+uuid4().hex[:26],origin='subscription_recurring',
            customer_id=subscription['customer_id'],subscription_id=subscription['id'],
            custom_data=deepcopy(subscription['custom_data']),created_at=now,updated_at=now,billed_at=now,
            billing_period=deepcopy(subscription['next_transaction']['billing_period']),
            items=deepcopy(subscription['items']),details=deepcopy(subscription['next_transaction']['details']))
        transaction['details']['totals']['balance']='0'
        for line in transaction['details']['line_items']:
            line.update(id='txnitm_'+uuid4().hex[:26],proration=None)
        amount=transaction['details']['totals']['grand_total']
        transaction['payments'][0].update(amount=amount,captured_at=now)
        before=financial()
        rights=scalar("select coalesce(jsonb_agg(to_jsonb(r)),'[]') from editorlm_private.paid_addon_rights(%s) r",(owner,))
        class Store:
            target=configuration.target
            def __init__(self):self.event=None;self.lost=False;self.error=None;self.actions=[]
            def call(self,action,*args):
                self.actions.append(action)
                assert action in ('claim','pending_renewal_change','lookup','settle','settle_invoice','finish'),action
                try:
                    with db.transaction():
                        db.execute('set local role editorlm_payment_worker')
                        values=[Jsonb(self.target)]+[Jsonb(value) if isinstance(value,(dict,list)) else value for value in args]
                        statement=sql.SQL('select editorlm_payments.{}({})').format(sql.Identifier(action),
                            sql.SQL(',').join(sql.Placeholder() for _ in values))
                        if action=='claim':
                            result=None
                            for _ in range(100):
                                candidate=scalar(statement,values)
                                if candidate is None or candidate['event_id']==self.event:
                                    result=candidate;break
                        else:result=scalar(statement,values)
                except psycopg.Error as error:
                    self.error=error.diag.message_primary;raise PaymentStoreFault() from None
                finally:db.execute('reset role')
                if action in ('settle','settle_invoice') and self.lost:
                    self.lost=False;raise PaymentStoreFault()
                return result
        calls=[]
        def provider(request):
            assert request.method=='GET','renewal payment must never resend a subscription change'
            calls.append(request.url.path)
            if request.url.path=='/transactions/'+transaction['id']:
                return httpx.Response(200,json={'data':deepcopy(transaction)})
            assert request.url.path=='/subscriptions/'+subscription['id']
            return httpx.Response(200,json={'data':deepcopy(subscription)})
        store=Store();api=PaddleAPI(configuration,transport=httpx.MockTransport(provider));worker=PaymentWorker(store,api)
        def enqueue():
            store.event='evt_'+uuid4().hex[:26]
            scalar("select editorlm_private.receive_payment_event('sandbox',%s,%s,'transaction.completed','transaction',%s,clock_timestamp())",
                (store.event,'a'*64,transaction['id']))
        try:
            # A late database failure must roll back both the invoice and all rights.
            with db.transaction(force_rollback=True):
                db.execute("create function editorlm_private.fail_deferred_payment_test() returns trigger language plpgsql as $$ begin raise exception 'synthetic_deferred_payment_failure'; end $$")
                db.execute('create trigger zz_deferred_payment_test after insert on editorlm_private.payment_settlement_receipts for each row execute function editorlm_private.fail_deferred_payment_test()')
                enqueue();outcome=worker.process_one()
                assert outcome=='uncertain',(outcome,store.error)
                assert store.error=='synthetic_deferred_payment_failure',store.error
                assert scalar('select count(*) from editorlm_private.settled_purchases where transaction_id=%s',(transaction['id'],))==0
                assert financial()==before
            store.lost=True;enqueue();outcome=worker.process_one()
            assert outcome=='uncertain',(outcome,store.error)
            purchase=scalar('select to_jsonb(p) from editorlm_private.settled_purchases p where transaction_id=%s',(transaction['id'],))
            assert purchase and purchase['disposition']=='settled',purchase
            assert purchase['facts']['renewal_change_id']==operation
            assert scalar('select state from editorlm_private.renewal_change_preparations where id=%s',(operation,))=='applied'
            assert scalar('select count(*) from editorlm_private.subscription_addon_renewals where transaction_id=%s',(transaction['id'],))==len(expected)
            start=timestamp(transaction['billing_period']['starts_at']);end=timestamp(transaction['billing_period']['ends_at'])
            assert scalar('select count(*) from editorlm_private.paid_addon_rights(%s,%s)',(owner,start+timedelta(seconds=1)))==len(expected)
            assert scalar('select count(*) from editorlm_private.paid_addon_rights(%s,%s)',(owner,end))==0
            assert scalar("select coalesce(jsonb_agg(to_jsonb(r)),'[]') from editorlm_private.paid_addon_rights(%s) r",(owner,))==rights
            assert scalar('select count(*) from editorlm_private.paid_credit_allocations where transaction_id=%s',(transaction['id'],))==0
            after=financial();enqueue();assert worker.process_one()=='settled',store.error
            assert financial()==after
            assert scalar('select count(*) from editorlm_private.settled_purchases where transaction_id=%s',(transaction['id'],))==1
            assert ('settle_invoice' if expected else 'settle') in store.actions
        finally:api.close()
    print('PASS deferred renewal payment '+('restored' if expected else 'removed')+' items settles through the real restricted worker, rolls back late failure, recovers lost replies and grants only future paid item rights')
