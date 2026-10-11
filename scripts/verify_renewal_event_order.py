"""Out-of-order renewal events on the existing disposable SQL fixture."""
from copy import deepcopy
from uuid import uuid4

import httpx

from paddle_api import PaddleAPI
from paddle_payment import iso
from payment_worker import PaymentWorker
from test_paddle_payment import evidence


def verify_payment_before_configuration_event(db,pending,preview,response,store_factory,configuration,financial_state):
    def scalar(statement,args=()):
        return db.execute(statement,args).fetchone()[0]
    with db.transaction(force_rollback=True):
        before=financial_state()
        _,payment,_=evidence('base')
        payment.update(id='txn_'+uuid4().hex[:26],origin='subscription_recurring',
            customer_id=pending['intent']['customer_id'],subscription_id=pending['intent']['subscription_id'],
            custom_data=response['custom_data'],billing_period=deepcopy(preview['next_transaction']['billing_period']))
        payment['items'][0]['price']=deepcopy(response['items'][0]['price'])
        totals=deepcopy(preview['next_transaction']['details']['totals']); totals['balance']='0'
        line=deepcopy(preview['next_transaction']['details']['line_items'][0])
        line.update(id='txnitm_'+uuid4().hex[:26],proration=None)
        payment['details']={'totals':totals,'line_items':[line]}
        payment['payments'][0].update(amount=pending['offer']['amount_minor'],captured_at=iso(scalar('select clock_timestamp()')))
        calls=[]
        def provider(request):
            assert request.method=='GET','event reconciliation must not resend a change'
            calls.append(request.url.path)
            if request.url.path=='/transactions/'+payment['id']:
                return httpx.Response(200,json={'data':deepcopy(payment)})
            assert request.url.path=='/subscriptions/'+pending['intent']['subscription_id']
            return httpx.Response(200,json={'data':deepcopy(response)})
        api=PaddleAPI(configuration,transport=httpx.MockTransport(provider))
        store=store_factory(); store.lose=False
        worker=PaymentWorker(store,api)
        try:
            # Another task may hold the earlier configuration event without
            # having processed it. Claim its real lease, then deliver payment.
            held=store.call('claim',worker.worker_id)
            assert held['event_type']=='subscription.recheck',held
            assert scalar('select count(*) from editorlm_private.renewal_change_confirmations where preparation_id=%s',
                (pending['id'],))==0
            event='renewal_first_'+str(uuid4())
            scalar("select editorlm_private.receive_payment_event('sandbox',%s,%s,'transaction.completed','transaction',%s,clock_timestamp())",
                (event,'e'*64,payment['id']))
            result=worker.process_one()
            assert result=='settled',(result,store.last_error)
            confirmation=scalar('select event_id from editorlm_private.renewal_change_confirmations where preparation_id=%s',
                (pending['id'],))
            assert confirmation==event,'payment must independently verify the pending configuration'
            assert scalar('select state from editorlm_private.renewal_change_preparations where id=%s',(pending['id'],))=='applied'
            assert scalar('select count(*) from editorlm_private.settled_purchases where transaction_id=%s',(payment['id'],))==1
            assert financial_state()[0]==before[0] and financial_state()[4]==before[4],'future rights were allocated early'
            assert worker.process_subscription(held)=='subscription_updated',store.last_error
            assert scalar('select count(*) from editorlm_private.renewal_change_confirmations where preparation_id=%s',
                (pending['id'],))==1
            assert scalar('select count(*) from editorlm_private.settled_purchases where transaction_id=%s',(payment['id'],))==1
            assert scalar("select count(*) from editorlm_private.payment_events where event_id in (%s,%s) and state='processed'",
                (event,held['event_id']))==2
            assert calls[0]=='/transactions/'+payment['id']
            assert '/subscriptions/'+pending['intent']['subscription_id'] in calls
        finally:
            api.close()
    print('PASS payment arriving before configuration event verifies the pending change, settles once, preserves future credits and tolerates the later original event')


def verify_historical_payment_after_change(db,pending,response,store_factory,configuration,financial_state):
    def scalar(statement,args=()):
        return db.execute(statement,args).fetchone()[0]
    with db.transaction(force_rollback=True):
        before=financial_state()
        original=scalar("select to_jsonb(p) from editorlm_private.settled_purchases p where intent_id=%s and charge_kind='initial'",
            (pending['intent']['id'],))
        facts,offer=original['facts'],original['offer']
        _,payment,_=evidence('base')
        payment.update(id=original['transaction_id'],customer_id=facts['customer_id'],subscription_id=facts['subscription_id'],
            custom_data=pending['intent']['provider_custom_data'],invoice_id=None,invoice_number=facts['invoice_id'],
            billing_period={'starts_at':facts['paid_start'],'ends_at':facts['paid_end']})
        payment['items'][0]['price'].update(id=offer['provider_price_id'],product_id=offer['product_id'],
            unit_price={'amount':offer['amount_minor'],'currency_code':'USD'},
            billing_cycle={'interval':offer['billing_cycle'],'frequency':1})
        totals={'subtotal':offer['amount_minor'],'tax':'0','total':offer['amount_minor'],'discount':'0'}
        payment['details']={'totals':totals|{'currency_code':'USD','balance':'0','credit':'0',
            'credit_to_balance':'0','grand_total':offer['amount_minor']},'line_items':[{
                'id':facts['line_id'],'price_id':offer['provider_price_id'],'product':{'id':offer['product_id']},
                'quantity':1,'proration':None,'totals':deepcopy(totals)}]}
        payment['payments'][0].update(amount=offer['amount_minor'],captured_at=facts['paid_at'])
        calls=[]
        def provider(request):
            assert request.method=='GET'
            calls.append(request.url.path)
            if request.url.path=='/transactions/'+payment['id']:
                return httpx.Response(200,json={'data':deepcopy(payment)})
            assert request.url.path=='/subscriptions/'+pending['intent']['subscription_id']
            return httpx.Response(200,json={'data':deepcopy(response)})
        api=PaddleAPI(configuration,transport=httpx.MockTransport(provider))
        store=store_factory(); store.lose=False
        worker=PaymentWorker(store,api)
        try:
            event='renewal_old_'+str(uuid4())
            scalar("select editorlm_private.receive_payment_event('sandbox',%s,%s,'transaction.completed','transaction',%s,clock_timestamp())",
                (event,'e'*64,payment['id']))
            result=worker.process_one()
            assert result=='settled',(result,store.last_error)
            assert financial_state()==before,'old payment changed current price, paid rights or credits'
            assert scalar('select state from editorlm_private.renewal_change_preparations where id=%s',(pending['id'],))=='applied'
            assert scalar('select state from editorlm_private.payment_events where event_id=%s',(event,))=='processed'
            assert len(calls)==2,'a historical receipt must not send another change'
        finally:
            api.close()
    print('PASS old initial-payment event after paid renewal uses historical financial terms and current provider terms without rewinding price or duplicating funds')
