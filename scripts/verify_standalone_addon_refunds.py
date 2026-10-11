"""Standalone addon refunds and disputes reuse the real shared admin journal."""
from copy import deepcopy
from uuid import uuid4

import psycopg
from psycopg.types.json import Jsonb
from paddle_adjustment import adjustment_observation
from paddle_payment import iso
from test_paddle_adjustment import adjustment
from verify_addon_purchase import assert_addon_purchase
from verify_refund_website import verify_refund_website


def verify_standalone_addon_refunds(db,owner,operation,configuration,manage,financial):
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    purchase=assert_addon_purchase(db,owner,operation,'settled');amount=int(purchase['facts']['amount_minor'])
    capability=purchase['offer']['capability_id'];worker=str(uuid4());before=financial()
    def allowed():return scalar('select editorlm_private.plan_capability_allowed(%s,%s)',(owner,capability))
    assert allowed() and amount>3
    admin=manage('select auth.uid()::text',())
    def value(total,action='refund'):
        item=adjustment();now=iso(scalar('select clock_timestamp()'))
        item.update(id='adj_'+uuid4().hex[:26],transaction_id=purchase['transaction_id'],customer_id=purchase['facts']['customer_id'],
            subscription_id=purchase['subscription_id'],action=action,created_at=now,updated_at=now,
            items=[dict(id='adjitm_'+uuid4().hex[:26],item_id=purchase['line_id'],type='partial',amount=str(total),proration=None,
                totals=dict(subtotal=str(total),tax='0',total=str(total)))],
            totals=dict(subtotal=str(total),tax='0',total=str(total),currency_code='USD'))
        return item
    def record(item,recheck=False):
        if not recheck:item['updated_at']=iso(scalar('select clock_timestamp()'))
        projection=adjustment_observation(item)
        if recheck:
            quote=manage('select public.admin_preview_editorlm_adjustment_recheck(%s,%s)',('sandbox',item['id']))
            event=manage('select public.admin_request_editorlm_adjustment_recheck(%s,%s,%s,%s,%s)',
                ('sandbox',item['id'],quote['preview_sha256'],str(uuid4()),'Synthetic standalone addon recheck'))['event_id']
        else:
            event='evt_'+uuid4().hex[:26]
            scalar("select editorlm_private.receive_payment_event('sandbox',%s,%s,'adjustment.updated','adjustment',%s,clock_timestamp())",
                (event,'d'*64,item['id']))
        jobs=scalar("select jsonb_agg(to_jsonb(e)) from editorlm_private.claim_payment_events('sandbox',%s,100,120) e",(worker,))
        job=next(row for row in jobs if row['event_id']==event)
        args=(Jsonb(configuration.target),worker,event,job['lease_token'],Jsonb(projection),'d'*64)
        db.execute('set local role editorlm_payment_worker')
        try:
            result=scalar('select editorlm_payments.record_adjustment(%s,%s,%s,%s,%s,%s)',args)
            assert scalar('select editorlm_payments.record_adjustment(%s,%s,%s,%s,%s,%s)',args)==result
        finally:db.execute('reset role')
        assert result['error_code'] not in ('payment_adjustment_owner_mismatch','payment_purchase_not_ready'),result
        saved=scalar('select purchase_id::text from editorlm_private.effective_adjustment_observations where environment=%s and adjustment_id=%s order by provider_updated_at desc limit 1',('sandbox',item['id']))
        assert saved==purchase['id'],'standalone adjustment was attached to the base purchase'
        return result
    def review(item,**options):
        verify_refund_website(db,manage,item['id'],owner,admin,expected_ledger_delta=0,
            expect_invoice_lines=not options.get('resolving',False),**options)
    with db.transaction(force_rollback=True):
        refund=value(amount);record(refund)
        quote=manage('select public.admin_preview_editorlm_refund(%s,%s,%s)',('sandbox',refund['id'],'cancel_unused'))
        assert quote['monthly_credit_units']=='0' and quote['allocations']==[] and len(quote['invoice_lines'])==1
        assert quote['refund_minor']==str(amount) and quote['denominator_minor']==str(amount)
        assert allowed(),'observing a manual refund is not the administrator decision'
        review(refund)
        assert not allowed() and financial()==before
        assert scalar('select editorlm_private.subscription_paid_access_allowed(%s,%s,%s)',('sandbox',purchase['subscription_id'],owner))
        refund['status']='reversed';record(refund);review(refund,original_adjustment=refund['id'])
        assert allowed() and financial()==before
        assert assert_addon_purchase(db,owner,operation,'settled')==purchase
        partial=value(amount//2);record(partial);review(partial)
        assert allowed() and financial()==before
        changed=deepcopy(partial)
        changed['items'][0].update(amount=str(amount),totals=dict(subtotal=str(amount),tax='0',total=str(amount)))
        changed['totals'].update(subtotal=str(amount),total=str(amount));record(changed)
        assert not allowed(),'unreviewed contradictory refund evidence must require review'
        record(changed,recheck=True);review(changed,correcting=True)
        assert not allowed() and financial()==before
        changed['status']='reversed';record(changed);review(changed,original_adjustment=changed['id'])
        assert allowed() and financial()==before
    with db.transaction(force_rollback=True):
        chargeback=value(amount,'chargeback');record(chargeback)
        assert not allowed() and scalar('select status from public.editorlm_accounts where id=%s',(owner,))=='suspended'
        assert scalar('select source from editorlm_private.refund_credit_decisions where environment=%s and adjustment_id=%s',('sandbox',chargeback['id']))=='provider_chargeback'
        try:
            with db.transaction():manage('select public.admin_set_editorlm_account_access(%s,%s,%s,%s)',
                (owner,'reactivate',str(uuid4()),'Synthetic forbidden unresolved dispute reactivation'))
        except psycopg.Error as error:assert error.diag.message_primary=='payment_dispute_review_required',error.diag.message_primary
        else:raise AssertionError('standalone addon dispute was bypassed')
        counter=value(amount,'chargeback_reverse');record(counter)
        review(counter,original_adjustment=chargeback['id'])
        assert not allowed() and scalar('select status from public.editorlm_accounts where id=%s',(owner,))=='suspended'
        review(chargeback,resolving=True)
        assert scalar('select count(*) from editorlm_private.payment_dispute_holds where account_id=%s and resolved_at is null',(owner,))==0
        assert scalar('select status from public.editorlm_accounts where id=%s',(owner,))=='suspended'
        manage('select public.admin_set_editorlm_account_access(%s,%s,%s,%s)',
            (owner,'reactivate',str(uuid4()),'Synthetic separate reviewed addon dispute reactivation'))
        assert allowed(),scalar('select editorlm_private.purchase_refund_coverage(%s)',(purchase['id'],))
        assert financial()==before,[(index,old,new) for index,(old,new) in enumerate(zip(before,financial())) if old!=new]
    assert allowed() and assert_addon_purchase(db,owner,operation,'settled')==purchase
    print('PASS standalone addon refund reversal correction and dispute use the shared worker and MFA HTTP journal, retain their own purchase, preserve base credits and require separate reviewed reactivation')
