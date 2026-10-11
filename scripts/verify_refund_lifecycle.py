"""Authoritative synthetic subscription GET plus narrow real SQL after refunds."""
from copy import deepcopy
from uuid import uuid4

import httpx
from psycopg import sql
from psycopg.types.json import Jsonb

from paddle_api import PaddleAPI
from paddle_payment import iso, provider_tags
from payment_store import PaymentStoreFault
from payment_worker import PaymentWorker
from test_paddle_payment import evidence


def verify_refund_lifecycle(db,owner,purchase,record,reverse,authorized,configuration):
    def scalar(statement,args=()):
        return db.execute(statement,args).fetchone()[0]
    subscription,denominator=db.execute("select subscription_id,(facts->>'amount_minor')::bigint from editorlm_private.settled_purchases where id=%s",(purchase,)).fetchone()
    class Store:
        target=configuration.target
        job=None
        resolved=None
        lost=False
        error=None
        applied=None
        def call(self,method,*args):
            if method=='claim':
                job,self.job=self.job,None
                return job
            assert method in ('begin_lifecycle','apply_lifecycle','finish','pending_renewal_change','confirm_renewal_change')
            try:
                with db.transaction():
                    db.execute('set local role editorlm_payment_worker')
                    values=[Jsonb(self.target)]+[Jsonb(v) if isinstance(v,dict) else v for v in args]
                    statement=sql.SQL('select editorlm_payments.{}({})').format(sql.Identifier(method),sql.SQL(',').join(sql.Placeholder() for _ in values))
                    result=scalar(statement,values)
                    db.execute('reset role')
            except Exception as error:
                self.error=str(error)
                raise PaymentStoreFault() from None
            if method=='begin_lifecycle':
                self.resolved=result
            if method=='apply_lifecycle':
                self.applied=deepcopy(args)
                if self.lost:
                    self.lost=False
                    raise PaymentStoreFault()
            return result
    store=Store()
    provider_state={'status':'canceled','ended_at':None,'cancel_at':None}
    def provider(request):
        assert request.method=='GET' and request.url.host=='sandbox-api.paddle.com'
        assert request.url.path=='/subscriptions/'+subscription
        intent=store.resolved['intent'];offer=intent['offer']
        value=evidence('base')[2]
        value.update(id=subscription,customer_id=intent['customer_id'],custom_data=provider_tags(store.target,intent),
            first_billed_at=intent['anchor'],billing_cycle={'interval':offer['billing_cycle'],'frequency':1},
            status=provider_state['status'],canceled_at=provider_state['ended_at'] if provider_state['status']=='canceled' else None,
            scheduled_change=({'action':'cancel','effective_at':provider_state['cancel_at'],'resume_at':None}
                if provider_state['cancel_at'] else None))
        value['items'][0]['price'].update(id=offer['provider_price_id'],product_id=offer['product_id'],
            unit_price={'amount':offer['amount_minor'],'currency_code':'USD'},billing_cycle=value['billing_cycle'])
        return httpx.Response(200,json={'data':value})
    api=PaddleAPI(configuration,transport=httpx.MockTransport(provider))
    worker=PaymentWorker(store,api)
    def enqueue():
        event='refund_end_'+uuid4().hex
        scalar("select editorlm_private.receive_payment_event('sandbox',%s,%s,%s,'subscription',%s,clock_timestamp())",
            (event,'e'*64,'subscription.canceled' if provider_state['status']=='canceled' else 'subscription.updated',subscription))
        rows=db.execute("select to_jsonb(e) from editorlm_private.claim_payment_events('sandbox',%s,100,120) e",(worker.worker_id,)).fetchall()
        store.job=next(row[0] for row in rows if row[0]['event_id']==event)
        provider_state['ended_at']=iso(scalar('select clock_timestamp()'))
        return deepcopy(store.job)
    def state():
        return scalar("select state from editorlm_private.payment_subscriptions where environment='sandbox' and subscription_id=%s",(subscription,))
    try:
        for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
            assert not scalar("select has_function_privilege(%s,'editorlm_private.refund_subscription_end_basis(uuid,text,text,timestamptz,timestamptz)','EXECUTE')",(role,))
        with db.transaction(force_rollback=True):
            record(denominator//2)
            enqueue()
            assert worker.process_one()=='attention'
            assert state()=='active'
            assert scalar('select count(*) from editorlm_private.subscription_refund_end_receipts')==0
        with db.transaction(force_rollback=True):
            provider_state['status']='active'
            provider_state['cancel_at']=iso(scalar("select clock_timestamp()+interval '1 hour'"))
            record(denominator//2)
            enqueue()
            assert worker.process_one()=='attention' and state()=='active'
            assert scalar('select count(*) from editorlm_private.subscription_refund_end_receipts')==0
        with db.transaction(force_rollback=True):
            original=record(denominator)
            paid_until=scalar("select paid_until from editorlm_private.payment_subscriptions where subscription_id=%s",(subscription,))
            provider_state['cancel_at']=iso(paid_until)
            enqueue()
            assert worker.process_one()=='subscription_updated',store.error
            assert scalar('select count(*) from editorlm_private.subscription_refund_end_receipts')==0
            provider_state['cancel_at']=iso(scalar("select clock_timestamp()+interval '1 hour'"))
            enqueue()
            assert worker.process_one()=='subscription_updated',store.error
            assert state()=='active'
            basis=scalar('select basis from editorlm_private.subscription_refund_end_receipts')
            assert basis['kind']=='scheduled'
            assert scalar("select paid_until from editorlm_private.payment_subscriptions where subscription_id=%s",(subscription,))==paid_until
            assert scalar("select cancel_at= %s::timestamptz from editorlm_private.payment_subscriptions where subscription_id=%s",(provider_state['cancel_at'],subscription))
            assert not scalar("select editorlm_private.subscription_paid_access_allowed('sandbox',%s,%s)",(subscription,owner))
            # Reversal requires fresh coverage assessment, even for the same scheduled date.
            reversal=record(denominator,'chargeback_reverse')
            reverse(original,reversal)
            enqueue()
            assert worker.process_one()=='attention' and state()=='active'
            assert scalar('select count(*) from editorlm_private.subscription_refund_end_receipts')==1
            provider_state['cancel_at']=None
            enqueue()
            assert worker.process_one()=='subscription_updated',store.error
            assert scalar("select cancel_at from editorlm_private.payment_subscriptions where subscription_id=%s",(subscription,)) is None
        provider_state.update(status='canceled',cancel_at=None)
        with db.transaction(force_rollback=True):
            job=enqueue()
            store.call('begin_lifecycle',worker.worker_id,job['event_id'],job['lease_token'])
            record(denominator)
            assert worker.process_one()=='attention'  # refund happened after the read began
            assert state()=='active'
            enqueue()
            assert worker.process_one()=='subscription_updated',store.error
            assert state()=='ended'
        with db.transaction(force_rollback=True):
            record(denominator)
            # Synthetic normalized future payment: the private test owner
            # supplies this inventory fact; this is not provider acceptance.
            future,transaction=str(uuid4()),'txn_'+uuid4().hex[:26]
            db.execute("with original as (select *,paid_end next_start,editorlm_private.credit_month_boundary(paid_end,1) next_end "
                "from editorlm_private.settled_purchases where id=%s), revised as (select *,facts||jsonb_build_object("
                "'transaction_id',%s::text,'line_id','future-refund-line','invoice_id','future-refund-invoice',"
                "'paid_start',to_char(next_start at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'),"
                "'paid_end',to_char(next_end at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"')) next_facts from original) "
                "insert into editorlm_private.settled_purchases(id,intent_id,charge_kind,offer,account_id,environment,transaction_id,line_id,invoice_id,kind,subscription_id,"
                "facts,facts_sha256,evidence_sha256,assignment_id,paid_at,anchor,paid_start,paid_end,disposition) "
                "select %s,intent_id,'renewal',offer,account_id,environment,%s,'future-refund-line','future-refund-invoice',kind,subscription_id,"
                "next_facts,encode(sha256(convert_to((next_facts-'subscription_state')::text,'UTF8')),'hex'),evidence_sha256,null,paid_at,anchor,next_start,next_end,disposition from revised",
                (purchase,transaction,future,transaction))
            db.execute("update editorlm_private.payment_subscriptions set paid_until=(select paid_end from editorlm_private.settled_purchases where id=%s) where subscription_id=%s",(future,subscription))
            enqueue()
            assert worker.process_one()=='attention' and state()=='active'
            assert scalar('select count(*) from editorlm_private.subscription_refund_end_receipts')==0
        with db.transaction(force_rollback=True):
            db.execute('update public.embedding_service_config set provider_paused=false')
            authorized("select public.admin_put_editorlm_credit_rate('embedding','text-embedding-3-large','10',true,0,%s,'Refund-end held work fixture')",(str(uuid4()),))
            request=str(uuid4())
            held=authorized('select public.reserve_embedding_request(%s,%s,100000,1,%s)',(owner,request,'b'*64),actor=owner,role='service_role')
            authorized('select public.begin_embedding_dispatch(%s,%s,%s)',(owner,request,held['attempt_id']),actor=owner,role='service_role')
            record(denominator)
            assert scalar('select state from editorlm_private.refund_credit_work where purchase_id=%s',(purchase,))=='waiting_for_holds'
            enqueue()
            assert worker.process_one()=='subscription_updated' and state()=='ended'
            authorized("select public.complete_embedding_request(%s,%s,%s,70000,'measured')",(owner,request,held['attempt_id']),actor=owner,role='service_role')
            assert scalar('select reserved_tokens from public.embedding_entitlements where account_id=%s',(owner,))==0
            scalar('select editorlm_private.apply_due_refunds(25)')
            assert scalar('select state from editorlm_private.refund_credit_work where purchase_id=%s',(purchase,))=='done'
        with db.transaction(force_rollback=True):
            authorized("select public.admin_grant_editorlm_credits(%s,'7',clock_timestamp()+interval '1 day',%s,'Independent lifecycle gift')",(owner,str(uuid4())))
            free=scalar('select jsonb_agg(to_jsonb(f) order by id) from public.editorlm_free_allocations f where account_id=%s',(owner,))
            original=record(denominator)
            job=enqueue()
            db.execute("create function public.fail_refund_end_probe() returns trigger language plpgsql as $$begin raise exception 'refund_end_receipt_failure';end$$")
            db.execute('create trigger refund_end_probe after insert on editorlm_private.subscription_refund_end_receipts for each row execute function public.fail_refund_end_probe()')
            try:
                assert worker.process_one()=='uncertain' and 'refund_end_receipt_failure' in store.error
                assert state()=='active'
                assert scalar('select count(*) from editorlm_private.subscription_results where event_id=%s',(job['event_id'],))==0
                assert scalar('select state from editorlm_private.payment_events where event_id=%s',(job['event_id'],))=='processing'
            finally:
                db.execute('drop trigger refund_end_probe on editorlm_private.subscription_refund_end_receipts')
                db.execute('drop function public.fail_refund_end_probe()')
            store.job=job;store.lost=True
            assert worker.process_one()=='uncertain' and state()=='ended'
            saved=store.call('apply_lifecycle',*store.applied)
            assert store.call('apply_lifecycle',*store.applied)==saved
            assert scalar('select count(*) from editorlm_private.subscription_refund_end_receipts')==1
            basis=scalar('select basis from editorlm_private.subscription_refund_end_receipts')
            assert basis['account_id']==str(owner) and basis['subscription_id']==subscription
            assert basis['purchases'][0]['coverage']['disposition']=='withdrawn_full_payment'
            assert scalar('select jsonb_agg(to_jsonb(f) order by id) from public.editorlm_free_allocations f where account_id=%s',(owner,))==free
            assert scalar('select status from public.editorlm_accounts where id=%s',(owner,))=='suspended'
            # A later reversal does not revive a provider-ended subscription.
            reversal=record(denominator,'chargeback_reverse')
            reverse(original,reversal)
            assert state()=='ended'
            ended=provider_state['ended_at']
            enqueue();provider_state['ended_at']=ended
            assert worker.process_one()=='subscription_updated',store.error
            assert scalar('select count(*) from editorlm_private.subscription_refund_end_receipts')==1
            provider_state['status']='active'
            enqueue()
            assert worker.process_one()=='attention' and state()=='ended'
            provider_state['status']='canceled'
        print('PASS refund-authorized early provider end requires fresh full coverage, rolls back late receipt failure, recovers exact lost replies and remains terminal after reversal')
    finally:
        api.close()
