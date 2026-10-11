"""Actual worker, restricted SQL and synthetic GETs: one atomic add-on receipt."""
from copy import deepcopy
from uuid import uuid4

import httpx
import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb

from paddle_api import PaddleAPI
from payment_store import PaymentStoreFault
from payment_worker import PaymentWorker
from verify_addon_purchase import assert_addon_purchase


def verify_addon_worker(db,owner,operation,configuration,transaction,subscription,financial):
    target=configuration.target
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    capability=scalar("select offer->>'capability_id' from editorlm_private.subscription_addon_preparations where id=%s",(operation,))
    def allowed():return scalar('select editorlm_private.plan_capability_allowed(%s,%s)',(owner,capability))
    def count(table):return scalar('select count(*) from editorlm_private.'+table+' where preparation_id=%s',(operation,))
    before=financial()
    class Store:
        def __init__(self):self.target=target;self.job=None;self.calls=[];self.lost=False;self.lost_action=None;self.error=None
        def call(self,action,*args):
            self.calls.append((action,deepcopy(args)))
            if action=='claim':
                job,self.job=self.job,None;return job
            assert action in ('addon_context','settle_addon','finish','schedule_rechecks','pending_addon','save_addon_scan','save_addon_nonpayment'),action
            try:
                with db.transaction():
                    db.execute('set local role editorlm_payment_worker')
                    values=[Jsonb(target)]+[Jsonb(value) if isinstance(value,(dict,list)) else value for value in args]
                    statement=sql.SQL('select editorlm_payments.{}({})').format(sql.Identifier(action),sql.SQL(',').join(sql.Placeholder() for _ in values))
                    result=db.execute(statement,values).fetchone()[0]
            except psycopg.Error as error:
                self.error=error.diag.message_primary;raise PaymentStoreFault() from None
            finally:db.execute('reset role')
            if action=='settle_addon' and self.lost:self.lost=False;raise PaymentStoreFault()
            if action==self.lost_action:self.lost_action=None;raise PaymentStoreFault()
            return result
    requests=[]
    def provider(request):
        assert request.method=='GET';requests.append(request.url.path)
        if request.url.path=='/transactions/'+transaction['id']:return httpx.Response(200,json={'data':transaction})
        if request.url.path=='/subscriptions/'+subscription['id']:return httpx.Response(200,json={'data':subscription})
        assert request.url.path=='/adjustments' and request.url.params['transaction_id']==transaction['id']
        return httpx.Response(200,json={'data':[],'meta':{'pagination':{'per_page':30,'has_more':False,'next':''}}})
    for mode in ('late_failure','lost_reply','account_review'):
        with db.transaction(force_rollback=True):
            store=Store();api=PaddleAPI(configuration,transport=httpx.MockTransport(provider));worker=PaymentWorker(store,api)
            def enqueue(resource=None):
                event='evt_'+uuid4().hex[:26]
                scalar("select editorlm_private.receive_payment_event('sandbox',%s,%s,'transaction.completed','transaction',%s,clock_timestamp())",
                    (event,'a'*64,resource or transaction['id']))
                jobs=scalar("select jsonb_agg(to_jsonb(e)) from editorlm_private.claim_payment_events('sandbox',%s,100,120) e",(worker.worker_id,))
                store.job=next(job for job in jobs if job['event_id']==event)
                return deepcopy(store.job)
            job=enqueue()
            if mode=='late_failure':
                db.execute("create function editorlm_private.fail_addon_event_test() returns trigger language plpgsql as $$ begin raise exception 'synthetic_addon_event_failure'; end $$")
                db.execute('create trigger zz_addon_event_test after insert on editorlm_private.addon_event_receipts for each row execute function editorlm_private.fail_addon_event_test()')
            elif mode=='lost_reply':store.lost=True
            else:db.execute("update public.editorlm_accounts set status='suspended' where id=%s",(owner,))
            try:
                outcome=worker.process_one()
                if mode=='late_failure':
                    assert outcome=='uncertain' and store.error=='synthetic_addon_event_failure',store.error
                    assert all(count(table)==0 for table in ('subscription_addon_payments','subscription_addon_settlements','addon_event_receipts'))
                    assert scalar('select count(*) from editorlm_private.settled_purchases where addon_preparation_id=%s',(operation,))==0
                    assert scalar('select state from editorlm_private.subscription_addon_preparations where id=%s',(operation,))=='observed'
                    assert scalar("select state from editorlm_private.payment_events where environment='sandbox' and event_id=%s",(job['event_id'],))=='processing'
                    assert not allowed() and financial()==before
                    continue
                assert outcome==('uncertain' if mode=='lost_reply' else 'settled'),(outcome,store.error)
                assert all(count(table)==1 for table in ('subscription_addon_payments','subscription_addon_settlements','addon_event_receipts'))
                assert allowed() is (mode=='lost_reply')
                assert financial()==before
                args=next(args for action,args in reversed(store.calls) if action=='settle_addon')
                receipt=store.call('settle_addon',*args)
                assert receipt['disposition']==('settled' if mode=='lost_reply' else 'account_review')
                purchase=assert_addon_purchase(db,owner,operation,receipt['disposition'])
                if mode=='account_review':
                    db.execute('set local role editorlm_payment_monitor')
                    try:scalar('select editorlm_monitor.refresh(%s)',(Jsonb(target),))
                    finally:db.execute('reset role')
                    assert scalar("select active from editorlm_private.payment_alert_conditions where environment='sandbox' and code='paid_addon_account_review' and account_id=%s",(owner,))
                assert store.call('settle_addon',*args)==receipt
                changed=list(args);changed[5]={'responses_sha256':['e'*64]*3}
                try:store.call('settle_addon',*changed)
                except PaymentStoreFault:assert store.error=='payment_settlement_conflict'
                else:raise AssertionError('receipt replay replaced financial evidence')
                # A separate delivery acknowledges the exact stored identity;
                # it cannot adopt a second transaction carrying the same tags.
                foreign=enqueue('txn_'+'z'*26)
                identity={key:transaction[key] for key in ('status','origin','customer_id','subscription_id','custom_data')}
                assert store.call('addon_context',worker.worker_id,foreign['event_id'],foreign['lease_token'],identity) is None
                if mode=='account_review':db.execute("update public.editorlm_accounts set status='active' where id=%s",(owner,))
                enqueue();requests.clear()
                assert worker.process_one()=='settled',store.error
                assert requests==['/transactions/'+transaction['id']]
                assert count('addon_event_receipts')==2 and count('subscription_addon_settlements')==1
                assert assert_addon_purchase(db,owner,operation,receipt['disposition'])==purchase
                assert allowed() is (mode=='lost_reply') and financial()==before
            finally:api.close()
    from verify_addon_rechecks import verify_addon_rechecks
    verify_addon_rechecks(db,owner,operation,configuration,transaction,subscription,financial,Store)
    from verify_addon_nonpayment_worker import verify_addon_nonpayment_worker
    verify_addon_nonpayment_worker(db,owner,operation,configuration,transaction,subscription,financial,Store)
    assert not allowed() and financial()==before
    print('PASS actual add-on worker atomically records payment access and event receipt, rolls back late failure, recovers lost replies and acknowledges only the same paid identity without granting credits')
