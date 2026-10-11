"""Actual worker settlement for replacement and superseded renewal invoices."""
from copy import deepcopy
from uuid import uuid4

import httpx

from paddle_api import PaddleAPI
from paddle_payment import iso
from payment_store import PaymentStoreFault
from payment_worker import PaymentWorker
from test_paddle_payment import evidence


def verify_replacement_payments(db,parent,parent_response,child,child_response,Store,configuration,financial_state):
    def scalar(statement,args=()):
        return db.execute(statement,args).fetchone()[0]
    def transaction(context,response):
        _,value,_=evidence('base')
        value.update(id='txn_'+uuid4().hex[:26],origin='subscription_recurring',
            customer_id=context['intent']['customer_id'],subscription_id=context['intent']['subscription_id'],
            custom_data=response['custom_data'],billing_period=deepcopy(response['next_transaction']['billing_period']))
        value['items'][0]['price']=deepcopy(response['items'][0]['price'])
        totals=deepcopy(response['next_transaction']['details']['totals']); totals['balance']='0'
        line=deepcopy(response['next_transaction']['details']['line_items'][0])
        line.update(id='txnitm_'+uuid4().hex[:26],proration=None)
        value['details']={'totals':totals,'line_items':[line]}
        value['payments'][0].update(amount=context['offer']['amount_minor'],captured_at=iso(scalar('select clock_timestamp()')))
        return value
    for old_first in (True,False):
        with db.transaction(force_rollback=True):
            before=financial_state(); calls=[]
            old,new=transaction(parent,parent_response),transaction(child,child_response)
            current=None
            def provider(request):
                assert request.method=='GET','settlement must not send another provider change'
                calls.append(request.url.path)
                if request.url.path.startswith('/transactions/'):
                    assert request.url.path=='/transactions/'+current['id']
                    return httpx.Response(200,json={'data':deepcopy(current)})
                assert request.url.path=='/subscriptions/'+child['intent']['subscription_id']
                return httpx.Response(200,json={'data':deepcopy(child_response)})
            api=PaddleAPI(configuration,transport=httpx.MockTransport(provider))
            store=Store(); store.lose=False; worker=PaymentWorker(store,api)
            def enqueue(value):
                nonlocal current
                current=value
                event='replacement_payment_'+str(uuid4())
                scalar("select editorlm_private.receive_payment_event('sandbox',%s,%s,'transaction.completed','transaction',%s,clock_timestamp())",
                    (event,'c'*64,value['id']))
                return event
            def deliver(value):
                event=enqueue(value)
                result=worker.process_one()
                assert result=='settled',(result,store.last_error)
                return event
            try:
                order=(old,new) if old_first else (new,old)
                for value in order:
                    balances=financial_state()
                    paid_until=scalar('select paid_until from editorlm_private.payment_subscriptions where subscription_id=%s',
                        (child['intent']['subscription_id'],))
                    if value is old:
                        with db.transaction(force_rollback=True):
                            db.execute("create function editorlm_private.fail_old_renewal_receipt_test() returns trigger language plpgsql as $$ begin raise exception 'synthetic_old_renewal_receipt_failure'; end $$")
                            db.execute('create trigger zz_old_renewal_receipt_test after insert on editorlm_private.payment_settlement_receipts for each row execute function editorlm_private.fail_old_renewal_receipt_test()')
                            failed_event=enqueue(value)
                            assert worker.process_one()=='uncertain'
                            assert 'synthetic_old_renewal_receipt_failure' in store.last_error,store.last_error
                            assert scalar('select count(*) from editorlm_private.settled_purchases where transaction_id=%s',(old['id'],))==0
                            assert scalar('select count(*) from public.editorlm_incidents where code=%s',('paid_renewal_terms_review',))==0
                            assert financial_state()==balances
                        original_call=store.call
                        def lost_reply(method,*args):
                            result=original_call(method,*args)
                            if method=='settle':raise PaymentStoreFault()
                            return result
                        store.call=lost_reply
                        event=enqueue(value)
                        assert worker.process_one()=='uncertain'
                        store.call=original_call
                    else:
                        event=deliver(value)
                    payment=scalar('select to_jsonb(p) from editorlm_private.settled_purchases p where transaction_id=%s',(value['id'],))
                    assert payment['facts']['renewal_change_id']==(parent['id'] if value is old else child['id'])
                    if value is old:
                        assert payment['disposition']=='subscription_review' and payment['assignment_id'] is None
                        assert payment['renewal_terms_review'] is True
                        assert scalar('select editorlm_private.allocate_paid_purchase_period(%s)',(payment['id'],))['allocated'] is False
                        assert payment['offer']['provider_price_id']==parent['offer']['provider_price_id']
                        assert scalar('select paid_until from editorlm_private.payment_subscriptions where subscription_id=%s',
                            (child['intent']['subscription_id'],))==paid_until
                        assert scalar('select state from editorlm_private.payment_events where event_id=%s',(event,))=='attention'
                        assert scalar('select code from public.editorlm_incidents where operation_key=%s',
                            ('paid-review:'+payment['id'],))=='paid_renewal_terms_review'
                        assert [financial_state()[i] for i in (0,1,3,4)]==[balances[i] for i in (0,1,3,4)]
                    else:
                        assert payment['disposition']=='settled' and payment['assignment_id'] is not None
                        assert payment['offer']['provider_price_id']==child['offer']['provider_price_id']
                        assert scalar('select state from editorlm_private.renewal_change_preparations where id=%s',(child['id'],))=='applied'
                    assert scalar('select count(*) from editorlm_private.paid_period_receipts where purchase_id=%s',(payment['id'],))==0
                after=financial_state()
                assert after[0]==before[0] and after[4]==before[4],'future-period credits granted early'
                for value in (old,new):deliver(value)
                assert financial_state()==after
                assert scalar('select count(*) from editorlm_private.settled_purchases where transaction_id in (%s,%s)',(old['id'],new['id']))==2
                assert scalar('select count(*) from public.editorlm_incidents where code=%s and operation_key like %s',
                    ('paid_renewal_terms_review','paid-review:%'))==1
                assert len(calls)==10
                if old_first:
                    from verify_renewal_payment_resolution import verify_renewal_payment_resolution
                    old_purchase=scalar('select id::text from editorlm_private.settled_purchases where transaction_id=%s',(old['id'],))
                    verify_renewal_payment_resolution(db,old_purchase,Store,configuration,financial_state)
            finally:
                api.close()
    print('PASS replacement payment settles once; superseded-price payments in either order retain verified money for review without rights, paid-window changes or duplicate incidents')
