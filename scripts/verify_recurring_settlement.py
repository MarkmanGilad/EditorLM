"""Atomic multi-item renewal posting on real, disposable local SQL."""
from copy import deepcopy
from datetime import timedelta
from uuid import uuid4

import psycopg
from psycopg.types.json import Jsonb
from paddle_payment import timestamp


def verify_recurring_settlement(db,owner,intent,projection,hashes,financial,configuration,manage):
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    statement='select editorlm_private.settle_recurring_invoice(%s,%s,%s,%s,%s,%s,%s)'
    start=timestamp(projection['paid_start']);end=timestamp(projection['paid_end'])
    base=next(item for item in projection['items'] if item['kind']=='base')
    for mode in ('late_failure','settled','account_review'):
        with db.transaction(force_rollback=True):
            before=financial();worker=str(uuid4())
            def enqueue():
                event='evt_'+uuid4().hex[:26]
                scalar("select editorlm_private.receive_payment_event('sandbox',%s,%s,'transaction.completed','transaction',%s,clock_timestamp())",
                    (event,'a'*64,projection['transaction_id']))
                jobs=scalar("select jsonb_agg(to_jsonb(e)) from editorlm_private.claim_payment_events('sandbox',%s,100,120) e",(worker,))
                job=next(value for value in jobs if value['event_id']==event)
                return ('sandbox',event,worker,job['lease_token'],intent,Jsonb(projection),Jsonb(hashes))
            args=enqueue()
            def denied(values,code):
                try:
                    with db.transaction():scalar(statement,values)
                except psycopg.Error as error:assert error.diag.message_primary==code,error.diag.message_primary
                else:raise AssertionError('expected '+code)
            denied((*args[:3],str(uuid4()),*args[4:]),'payment_lease_lost')
            assert scalar('select count(*) from editorlm_private.subscription_renewal_invoices')==0
            if mode=='late_failure':
                db.execute("create function editorlm_private.fail_renewal_test() returns trigger language plpgsql as $$ begin raise exception 'synthetic_addon_renewal_failure'; end $$")
                db.execute('create trigger zz_renewal_test after insert on editorlm_private.subscription_addon_renewals for each row execute function editorlm_private.fail_renewal_test()')
                denied(args,'synthetic_addon_renewal_failure')
                assert financial()==before
                assert scalar('select count(*) from editorlm_private.subscription_renewal_invoices')==0
                assert scalar('select count(*) from editorlm_private.subscription_addon_renewals')==0
                assert scalar("select state from editorlm_private.payment_events where environment='sandbox' and event_id=%s",(args[1],))=='processing'
                continue
            if mode=='account_review':db.execute("update public.editorlm_accounts set status='suspended' where id=%s",(owner,))
            result=scalar(statement,args)
            assert result['addon_lines']==len(projection['items'])-1
            purchase=scalar('select to_jsonb(p) from editorlm_private.settled_purchases p where id=%s',(result['purchase_id'],))
            assert purchase['facts']['line_count']==len(projection['items'])
            assert purchase['facts']['amount_minor']==base['amount_minor']
            assert purchase['facts']['invoice_reference']==projection['transaction_id']
            assert 'payment_funding' not in purchase['facts'],'invoice funding was invented per line'
            assert purchase['facts']['line_id']==base['line_id']
            # This fixture renews a future period: neither base credits nor addon
            # access may be activated early. Rights at that paid date are queried
            # separately; there is no mutable production clock or fake grant.
            assert not result['period']['allocated']
            assert scalar('select count(*) from editorlm_private.paid_credit_allocations where transaction_id=%s',(projection['transaction_id'],))==0
            assert scalar('select count(*) from editorlm_private.paid_addon_rights(%s)',(owner,))==0
            def rights(at):return scalar('select count(*) from editorlm_private.paid_addon_rights(%s,%s)',(owner,at))
            assert rights(start+timedelta(seconds=1))==(result['addon_lines'] if mode=='settled' else 0)
            assert rights(end)==0
            if mode=='settled':
                from verify_invoice_refund_lines import verify_invoice_refund_lines
                verify_invoice_refund_lines(db,owner,projection,configuration,manage,financial)
            snapshot=financial()
            assert scalar(statement,args)==result
            assert financial()==snapshot
            altered=list(args);altered[-1]=Jsonb(['f'*64]*2)
            denied(altered,'payment_settlement_conflict')
            conflicting=deepcopy(projection);conflicting['items'][-1]['amount_minor']='1'
            altered=list(args);altered[-2]=Jsonb(conflicting)
            denied(altered,'recurring_invoice_conflict')
            assert scalar(statement,enqueue())==result,'duplicate event created a second posting'
            assert financial()==snapshot
            assert scalar('select count(*) from editorlm_private.subscription_addon_renewals')==result['addon_lines']
            if mode=='account_review':
                db.execute("update public.editorlm_accounts set status='active' where id=%s",(owner,))
                assert rights(start+timedelta(seconds=1))==0,'reactivation silently granted reviewed addon rights'
            else:
                db.execute("update public.editorlm_accounts set status='suspended' where id=%s",(owner,))
                assert rights(start+timedelta(seconds=1))==0
    print('PASS recurring invoice settlement atomically posts base and addon paid periods, retains line amounts and aggregate funding, prevents early access, rolls back late failure and replays without duplicate grants')
