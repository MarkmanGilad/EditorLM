"""Advance a disposable SQL clock through a confirmed replacement's paid term.

Only test-database function bodies are rebound inside a rollback transaction.
Production functions retain their server clock and accept no caller time.
"""
from copy import deepcopy
from datetime import timedelta
import re
from uuid import uuid4

import httpx

from paddle_api import PaddleAPI
from paddle_payment import iso, timestamp
from paddle_upgrade import month_boundary
from payment_worker import PaymentWorker
from test_paddle_payment import evidence


def verify_renewal_periods(db, change, response, Store, configuration):
    def scalar(statement, args=()):
        return db.execute(statement, args).fetchone()[0]
    with db.transaction(force_rollback=True):
        _, payment, _ = evidence('base')
        payment.update(id='txn_'+uuid4().hex[:26], origin='subscription_recurring',
            customer_id=change['intent']['customer_id'], subscription_id=change['intent']['subscription_id'],
            custom_data=deepcopy(response['custom_data']),
            billing_period=deepcopy(response['next_transaction']['billing_period']))
        payment['items'][0]['price']=deepcopy(response['items'][0]['price'])
        totals=deepcopy(response['next_transaction']['details']['totals']); totals['balance']='0'
        line=deepcopy(response['next_transaction']['details']['line_items'][0])
        line.update(id='txnitm_'+uuid4().hex[:26], proration=None)
        payment['details']=dict(totals=totals,line_items=[line])
        payment['payments'][0].update(amount=change['offer']['amount_minor'],
            captured_at=iso(scalar('select clock_timestamp()')))
        calls=[]
        def provider(request):
            assert request.method=='GET'
            calls.append(request.url.path)
            if request.url.path=='/transactions/'+payment['id']:
                return httpx.Response(200,json={'data':deepcopy(payment)})
            assert request.url.path=='/subscriptions/'+change['intent']['subscription_id']
            return httpx.Response(200,json={'data':deepcopy(response)})
        api=PaddleAPI(configuration,transport=httpx.MockTransport(provider))
        store=Store(); store.lose=False
        try:
            scalar("select editorlm_private.receive_payment_event('sandbox',%s,%s,'transaction.completed','transaction',%s,clock_timestamp())",
                ('period_payment_'+str(uuid4()),'d'*64,payment['id']))
            assert PaymentWorker(store,api).process_one()=='settled',store.last_error
            purchase=scalar('select to_jsonb(p) from editorlm_private.settled_purchases p where transaction_id=%s',(payment['id'],))
            assert purchase['disposition']=='settled'
            assert scalar('select count(*) from editorlm_private.paid_period_receipts where purchase_id=%s',(purchase['id'],))==0
            start=timestamp(purchase['paid_start']); end=timestamp(purchase['paid_end'])
            # Rebind only this disposable database's application functions. All
            # financial/entitlement operations see the same simulated instant;
            # neither host time nor production SQL files are changed.
            definitions=db.execute("select pg_get_functiondef(p.oid) from pg_proc p join pg_namespace n on n.oid=p.pronamespace "
                "where p.prokind='f' and n.nspname in ('public','editorlm_private','editorlm_payments','editorlm_web') "
                "and (p.prosrc like '%%clock_timestamp()%%' or p.prosrc like '%%statement_timestamp()%%' or p.prosrc like '%%now()%%')").fetchall()
            db.execute("create or replace function editorlm_private.test_period_clock() returns timestamptz language sql stable as $$ select current_setting('editorlm.test_period_clock')::timestamptz $$")
            for (definition,) in definitions:
                for clock in ('clock_timestamp()', 'statement_timestamp()', 'now()'):
                    definition=re.sub(r'(?<![A-Za-z0-9_.])(?:pg_catalog\.)?'+re.escape(clock),
                        'editorlm_private.test_period_clock()',definition)
                db.execute(definition)
            def at(moment):
                scalar("select set_config('editorlm.test_period_clock',%s,true)",(iso(moment),))
            def receipts():
                return scalar('select coalesce(jsonb_agg(to_jsonb(r) order by period_start),\'[]\') from editorlm_private.paid_period_receipts r where purchase_id=%s',(purchase['id'],))
            at(start-timedelta(microseconds=1))
            assert scalar('select editorlm_private.allocate_paid_purchase_period(%s)',(purchase['id'],))['allocated'] is False
            assert receipts()==[]
            months=12 if change['offer']['billing_cycle']=='year' else 1
            units=int(change['offer']['credit_units'])
            for index in range(months):
                boundary=month_boundary(start,index)
                next_boundary=month_boundary(start,index+1)
                at(boundary)
                if index==0:
                    with db.transaction(force_rollback=True):
                        before=scalar("select coalesce(jsonb_agg(to_jsonb(l) order by id),'[]') from public.credit_ledger l")
                        db.execute("create function editorlm_private.fail_period_receipt_test() returns trigger language plpgsql as $$ begin raise exception 'synthetic_period_receipt_failure'; end $$")
                        db.execute('create trigger zz_period_receipt_test after insert on editorlm_private.paid_period_receipts for each row execute function editorlm_private.fail_period_receipt_test()')
                        failed=store.call('periods')
                        assert failed['failed_accounts']==1 and failed['allocated']==0,failed
                        assert receipts()==[]
                        assert scalar("select coalesce(jsonb_agg(to_jsonb(l) order by id),'[]') from public.credit_ledger l")==before
                scheduled=store.call('periods')
                assert scheduled['failed_accounts']==0,scheduled
                rows=receipts(); assert len(rows)==index+1,(index,rows,scheduled)
                receipt=rows[-1]
                assert timestamp(receipt['period_start'])==boundary
                assert timestamp(receipt['period_end'])==next_boundary
                assert int(receipt['credit_units'])==units
                lot=scalar('select to_jsonb(a) from editorlm_private.paid_credit_allocations a where id=%s',(receipt['allocation_id'],))
                assert int(lot['credit_units'])==units and timestamp(lot['expires_at'])==next_boundary
                # A retry and a run just before the next boundary cannot mint
                # another allocation, including after a simulated restart.
                store.call('periods'); assert receipts()==rows
                at(next_boundary-timedelta(microseconds=1))
                store.call('periods'); assert receipts()==rows
            at(end)
            store.call('periods'); assert len(receipts())==months
            assert scalar('select editorlm_private.allocate_paid_purchase_period(%s)',(purchase['id'],))['allocated'] is False
            assert scalar('select to_jsonb(p) from editorlm_private.settled_purchases p where id=%s',(purchase['id'],))==purchase
            assert len(calls)==2,'period allocation must not call the provider'
            if months==12:
                at(month_boundary(start,11))
                from verify_annual_to_monthly import verify_annual_to_monthly
                verify_annual_to_monthly(db,change,response,purchase,Store,configuration)
        finally:
            api.close()
    print('PASS replacement effective-date allocation and every paid monthly boundary grant once through restricted SQL scheduling without future credits or provider writes')
