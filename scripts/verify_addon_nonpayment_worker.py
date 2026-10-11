"""Real addon recheck worker proves no payment before an audited resolution."""
from copy import deepcopy

import httpx
from psycopg.types.json import Jsonb

from paddle_api import PaddleAPI
from payment_worker import PaymentWorker
from verify_addon_nonpayment import verify_addon_nonpayment
from verify_addon_recheck_admin import verify_addon_recheck_admin


def verify_addon_nonpayment_worker(db,owner,operation,configuration,transaction,subscription,financial,store_factory):
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    with db.transaction(force_rollback=True):
        # Local synthetic clock fixture only: production never rewrites permits.
        db.execute('alter table editorlm_private.subscription_addon_sends disable trigger addon_send_immutable')
        db.execute("update editorlm_private.subscription_addon_sends set authorized_at=authorized_at-interval '2 minutes',send_before=send_before-interval '2 minutes' where preparation_id=%s",(operation,))
        db.execute('alter table editorlm_private.subscription_addon_sends enable trigger addon_send_immutable')
        permit=scalar('select editorlm_private.addon_send_context(%s,%s)',(owner,operation))
        base=scalar('select p.transaction_id from editorlm_private.subscription_addon_preparations a join editorlm_private.settled_purchases p on p.id=a.paid_purchase_id where a.id=%s',(operation,))
        canceled=deepcopy(transaction)|dict(status='canceled',payments=[],created_at=permit['authorized_at'],updated_at=permit['authorized_at'])
        canceled['details']['totals'].update(credit='0',credit_to_balance='0')
        unchanged=deepcopy(subscription)
        unchanged['items']=[item for item in unchanged['items'] if item['price']['id']!=permit['context']['offer']['provider_price_id']]
        unchanged['custom_data']=deepcopy(permit['context']['intent']['provider_custom_data'])
        unchanged['updated_at']=permit['authorized_at']
        calls=[]
        def provider(request):
            assert request.method=='GET';calls.append(request)
            if request.url.path=='/transactions':
                assert request.url.params['subscription_id']==canceled['subscription_id']
                return httpx.Response(200,json={'data':[canceled],'meta':{'pagination':{'per_page':30,'has_more':False,'next':''}}})
            if request.url.path=='/transactions/'+canceled['id']:return httpx.Response(200,json={'data':canceled})
            if request.url.path=='/subscriptions/'+unchanged['id']:return httpx.Response(200,json={'data':unchanged})
            assert request.url.path=='/adjustments' and request.url.params['transaction_id'] in (base,canceled['id'])
            return httpx.Response(200,json={'data':[],'meta':{'pagination':{'per_page':30,'has_more':False,'next':''}}})
        store=store_factory();api=PaddleAPI(configuration,transport=httpx.MockTransport(provider));worker=PaymentWorker(store,api)
        def snapshot():
            return dict(state=scalar('select state from editorlm_private.subscription_addon_preparations where id=%s',(operation,)),
                finances=financial(),payments=scalar('select count(*) from editorlm_private.subscription_addon_payments where preparation_id=%s',(operation,)),
                purchases=scalar('select count(*) from editorlm_private.settled_purchases where addon_preparation_id=%s',(operation,)))
        before=snapshot()
        try:
            event=verify_addon_recheck_admin(db,owner,operation)
            jobs=scalar("select jsonb_agg(to_jsonb(e)) from editorlm_private.claim_payment_events('sandbox',%s,100,120) e",(worker.worker_id,))
            job=next(row for row in jobs if row['event_id']==event)
            with db.transaction(force_rollback=True):
                db.execute("create function editorlm_private.fail_addon_nonpayment_test() returns trigger language plpgsql as $$ begin raise exception 'synthetic_addon_nonpayment_failure'; end $$")
                db.execute('create trigger zz_addon_nonpayment_test after insert on editorlm_private.addon_nonpayment_reads for each row execute function editorlm_private.fail_addon_nonpayment_test()')
                store.job=deepcopy(job)
                assert worker.process_one()=='uncertain' and store.error=='synthetic_addon_nonpayment_failure',store.error
                assert scalar('select count(*) from editorlm_private.addon_scan_receipts where event_id=%s',(event,))==0
                assert scalar('select count(*) from editorlm_private.addon_nonpayment_reads where preparation_id=%s',(operation,))==0
                assert scalar('select state from editorlm_private.payment_events where event_id=%s',(event,))=='processing'
                assert snapshot()==before
            store.job=deepcopy(job);store.lost_action='save_addon_nonpayment'
            assert worker.process_one()=='uncertain',store.error
            args=next(args for action,args in reversed(store.calls) if action=='save_addon_nonpayment')
            receipt=store.call('save_addon_nonpayment',*args)
            assert receipt['outcome']=='attention' and store.call('save_addon_nonpayment',*args)==receipt
            assert scalar('select count(*) from editorlm_private.addon_nonpayment_reads where preparation_id=%s',(operation,))==1
            assert snapshot()==before
            verify_addon_nonpayment(db,operation,owner,snapshot)
            assert all(call.method=='GET' for call in calls)
        finally:api.close()
    print('PASS addon canceled-unpaid worker binds the prior payment and complete unchanged item set, atomically records scan and proof, rolls back late failure and recovers a lost reply before MFA resolution')
