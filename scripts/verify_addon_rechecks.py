"""Durable paged discovery with actual worker/SQL and no provider writes."""
from copy import deepcopy

import httpx
from psycopg.types.json import Jsonb

from paddle_api import PaddleAPI
from payment_worker import PaymentWorker
from verify_addon_purchase import assert_addon_purchase


def verify_addon_rechecks(db,owner,operation,configuration,transaction,subscription,financial,store_factory):
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    before=financial()
    def refresh_monitor():
        db.execute('set local role editorlm_payment_monitor')
        try:scalar('select editorlm_monitor.refresh(%s)',(Jsonb(configuration.target),))
        finally:db.execute('reset role')
    for scenario in ('recovery','conflict','canceled'):
        with db.transaction(force_rollback=True):
            phase='empty' if scenario=='recovery' else scenario
            # The API orders IDs ascending. UUID-derived payment IDs may sort
            # before "a", so use an unrelated cursor below every UUID fixture.
            cursor='txn_'+'0'*26;requests=[]
            assert cursor<transaction['id']
            def provider(request):
                assert request.method=='GET';requests.append(request)
                if request.url.path=='/transactions':
                    assert request.url.params['origin']=='subscription_update' and 'status' not in request.url.params
                    assert request.url.params['subscription_id']==transaction['subscription_id']
                    more=False
                    if phase=='empty':rows=[]
                    elif phase=='first':
                        assert 'after' not in request.url.params
                        rows=[transaction|dict(id=cursor,custom_data=None)];more=True
                    elif phase=='last':
                        assert request.url.params['after']==cursor
                        rows=[transaction]
                    elif phase=='conflict':rows=[transaction,transaction|dict(id='txn_'+'z'*26)]
                    else:rows=[transaction|dict(status='canceled')]
                    next_url='https://sandbox-api.paddle.com/transactions?after='+cursor if more else ''
                    return httpx.Response(200,json={'data':rows,'meta':{'pagination':{'per_page':30,'has_more':more,'next':next_url}}})
                if request.url.path=='/transactions/'+transaction['id']:
                    return httpx.Response(200,json={'data':transaction|dict(status='canceled') if phase=='canceled' else transaction})
                if request.url.path=='/subscriptions/'+subscription['id']:return httpx.Response(200,json={'data':subscription})
                assert request.url.path=='/adjustments'
                return httpx.Response(200,json={'data':[],'meta':{'pagination':{'per_page':30,'has_more':False,'next':''}}})
            api=PaddleAPI(configuration,transport=httpx.MockTransport(provider));store=store_factory();worker=PaymentWorker(store,api)
            def claim(event):
                db.execute("update editorlm_private.payment_events set available_at=clock_timestamp() where environment='sandbox' and event_id=%s",(event,))
                jobs=scalar("select jsonb_agg(to_jsonb(e)) from editorlm_private.claim_payment_events('sandbox',%s,100,120) e",(worker.worker_id,))
                store.job=next(job for job in jobs if job['event_id']==event)
                return deepcopy(store.job)
            def progress():return scalar("select progress from editorlm_private.payment_rechecks where environment='sandbox' and kind='addon' and resource_id=%s",(operation,))
            try:
                store.call('schedule_rechecks')
                event=scalar("select event_id from editorlm_private.payment_rechecks where environment='sandbox' and kind='addon' and resource_id=%s",(operation,))
                store.call('schedule_rechecks')
                assert scalar("select event_id from editorlm_private.payment_rechecks where environment='sandbox' and kind='addon' and resource_id=%s",(operation,))==event
                job=claim(event)
                if scenario!='recovery':
                    assert worker.process_one()=='attention',store.error
                    assert progress()['conflict'] is (scenario=='conflict')
                    assert scalar('select count(*) from editorlm_private.subscription_addon_payments where preparation_id=%s',(operation,))==0
                    assert scalar('select count(*) from editorlm_private.settled_purchases where addon_preparation_id=%s',(operation,))==0
                    assert scalar('select state from editorlm_private.subscription_addon_preparations where id=%s',(operation,))=='observed'
                    assert financial()==before
                    continue
                with db.transaction(force_rollback=True):
                    db.execute("create function editorlm_private.fail_addon_scan_test() returns trigger language plpgsql as $$ begin raise exception 'synthetic_addon_scan_failure'; end $$")
                    db.execute('create trigger zz_addon_scan_test after insert on editorlm_private.addon_scan_receipts for each row execute function editorlm_private.fail_addon_scan_test()')
                    assert worker.process_one()=='uncertain' and store.error=='synthetic_addon_scan_failure',store.error
                    assert progress() is None
                    assert scalar("select state from editorlm_private.payment_events where environment='sandbox' and event_id=%s",(event,))=='processing'
                store.job=job;store.lost_action='save_addon_scan'
                assert worker.process_one()=='uncertain'
                args=next(args for action,args in reversed(store.calls) if action=='save_addon_scan')
                receipt=store.call('save_addon_scan',*args)
                assert receipt['outcome']=='retry' and progress()['complete'] and progress()['candidate_id'] is None
                incident='payment-addon:sandbox:'+operation
                assert scalar('select resolved_at is null from public.editorlm_incidents where operation_key=%s',(incident,))
                refresh_monitor()
                assert scalar("select active from editorlm_private.payment_alert_conditions where environment='sandbox' and code='addon_outcome_unknown' and account_id=%s",(owner,))
                assert scalar('select count(*) from editorlm_private.subscription_addon_payments where preparation_id=%s',(operation,))==0
                phase='first';claim(event)
                assert worker.process_one()=='retry',store.error
                assert progress()['after']==cursor and not progress()['complete']
                # Restart both local coordinator objects. The cursor comes
                # from SQL, not the first process's memory.
                store=store_factory();worker=PaymentWorker(store,api)
                phase='last';claim(event)
                outcome=worker.process_one()
                assert outcome=='processed',(outcome,store.error,store.calls[-1],progress())
                args=next(args for action,args in reversed(store.calls) if action=='save_addon_scan')
                saved=store.call('save_addon_scan',*args)
                assert progress()['complete'] and progress()['candidate_id']==transaction['id']
                assert scalar('select count(*) from editorlm_private.subscription_addon_payments where preparation_id=%s',(operation,))==0
                assert financial()==before
                found='addon_found_'+event
                assert scalar("select count(*) from editorlm_private.payment_events where environment='sandbox' and event_id=%s",(found,))==1
                claim(found)
                assert worker.process_one()=='settled',store.error
                assert store.call('save_addon_scan',*args)==saved
                assert scalar('select count(*) from editorlm_private.subscription_addon_payments where preparation_id=%s',(operation,))==1
                assert scalar('select count(*) from editorlm_private.subscription_addon_settlements where preparation_id=%s',(operation,))==1
                assert_addon_purchase(db,owner,operation,'settled')
                assert scalar('select resolved_at is not null from public.editorlm_incidents where operation_key=%s',(incident,))
                refresh_monitor()
                assert scalar("select count(*) from editorlm_private.payment_alert_conditions where environment='sandbox' and account_id=%s and active and code in ('addon_outcome_unknown','addon_reconciliation_pending')",(owner,))==0
                assert financial()==before
            finally:api.close()
    print('PASS durable add-on discovery survives late failure and lost receipts, restarts empty and paged scans, queues one verified payment and retains conflict or canceled outcomes without resend')
