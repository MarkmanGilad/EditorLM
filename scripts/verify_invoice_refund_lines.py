"""Line positions use actual MFA refund/reversal/correction receipts on local SQL."""
from copy import deepcopy
from datetime import timedelta
from uuid import uuid4

import psycopg
from psycopg.types.json import Jsonb
from paddle_adjustment import adjustment_observation
from paddle_payment import iso,timestamp
from test_paddle_adjustment import adjustment


def verify_invoice_refund_lines(db,owner,projection,configuration,manage,financial,*,funded_base=False):
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    with db.transaction(force_rollback=True):
        initial=financial();worker=str(uuid4());tick=0
        origin=scalar('select clock_timestamp()')-timedelta(hours=1)
        base=next(item for item in projection['items'] if item['kind']=='base')
        addon=next(item for item in projection['items'] if item['kind']!='base')
        base_part=max(1,int(base['amount_minor'])//10)
        addon_full=int(addon['amount_minor']);addon_part=addon_full//2;addon_larger=addon_full*3//4
        def coverage():
            rows=scalar('select editorlm_private.invoice_refund_coverage(%s,%s)',('sandbox',projection['transaction_id']))
            return {row['line_id']:row for row in rows}
        assert all(row['disposition']=='existing_rights_unchanged' for row in coverage().values())
        def record(value,recheck=False,expected_error=None):
            nonlocal tick
            if not recheck:
                tick+=1;value['updated_at']=iso(origin+timedelta(seconds=tick))
            observed=adjustment_observation(value)
            if recheck:
                quote=manage('select public.admin_preview_editorlm_adjustment_recheck(%s,%s)',('sandbox',value['id']))
                result=manage('select public.admin_request_editorlm_adjustment_recheck(%s,%s,%s,%s,%s)',
                    ('sandbox',value['id'],quote['preview_sha256'],str(uuid4()),'Synthetic fresh invoice line evidence'))
                event=result['event_id']
            else:
                event='evt_'+uuid4().hex[:26]
                scalar("select editorlm_private.receive_payment_event('sandbox',%s,%s,'adjustment.updated','adjustment',%s,clock_timestamp())",
                    (event,'c'*64,value['id']))
            jobs=scalar("select jsonb_agg(to_jsonb(e)) from editorlm_private.claim_payment_events('sandbox',%s,100,120) e",(worker,))
            job=next(item for item in jobs if item['event_id']==event)
            db.execute('set local role editorlm_payment_worker')
            try:
                result=scalar('select editorlm_payments.record_adjustment(%s,%s,%s,%s,%s,%s)',
                    (Jsonb(configuration.target),worker,event,job['lease_token'],Jsonb(observed),'c'*64))
            finally:db.execute('reset role')
            if expected_error:assert result['error_code']==expected_error,result
            else:assert result['error_code'] not in ('payment_adjustment_owner_mismatch','payment_purchase_not_ready'),result
            return observed
        def value(amount):
            item=adjustment()
            item.update(id='adj_'+uuid4().hex[:26],transaction_id=projection['transaction_id'],
                customer_id=projection['customer_id'],subscription_id=projection['subscription_id'],created_at=iso(origin),items=[])
            for line,part in ((base,base_part),(addon,amount)):
                item['items'].append(dict(id='adjitm_'+uuid4().hex[:26],item_id=line['line_id'],type='partial',amount=str(part),
                    proration=None,totals=dict(subtotal=str(part),tax='0',total=str(part))))
            item['totals']=dict(subtotal=str(base_part+amount),tax='0',total=str(base_part+amount),currency_code='USD')
            return item
        def decide(item):
            record(item)
            quote=manage('select public.admin_preview_editorlm_refund(%s,%s,%s)',('sandbox',item['id'],'keep'))
            assert quote['refund_minor']==str(base_part),'addon money was applied to base credits'
            args=('sandbox',item['id'],'keep',quote['preview_sha256'],str(uuid4()),'Synthetic invoice line review')
            result=manage('select public.admin_decide_editorlm_refund(%s,%s,%s,%s,%s,%s)',args)
            assert manage('select public.admin_decide_editorlm_refund(%s,%s,%s,%s,%s,%s)',args)==result
            return result
        def reverse(item):
            item['status']='reversed';record(item)
            quote=manage('select public.admin_preview_editorlm_refund_reversal(%s,%s,%s)',('sandbox',item['id'],item['id']))
            args=('sandbox',item['id'],item['id'],quote['preview_sha256'],str(uuid4()),'Synthetic invoice line reversal')
            result=manage('select public.admin_reverse_editorlm_refund(%s,%s,%s,%s,%s,%s)',args)
            assert manage('select public.admin_reverse_editorlm_refund(%s,%s,%s,%s,%s,%s)',args)==result
        def rights():
            return scalar('select count(*) from editorlm_private.paid_addon_rights(%s,%s)',
                (owner,timestamp(projection['paid_start'])+timedelta(seconds=1)))
        with db.transaction(force_rollback=True):
            addon_only=value(addon_full);addon_only['items']=addon_only['items'][1:]
            addon_only['totals'].update(subtotal=str(addon_full),total=str(addon_full))
            record(addon_only)
            quote=manage('select public.admin_preview_editorlm_refund(%s,%s,%s)',('sandbox',addon_only['id'],'cancel_unused'))
            assert quote['refund_minor']=='0' and rights()==1
            line=next(item for item in quote['invoice_lines'] if item['line_id']==addon['line_id'])
            assert line['disposition']=='withdrawn_full_payment' and line['refund_minor']==str(addon_full)
            with db.transaction(force_rollback=True):
                db.execute("create function editorlm_private.fail_line_refund_test() returns trigger language plpgsql as $$ begin raise exception 'synthetic_line_refund_failure'; end $$")
                db.execute('create trigger zz_line_refund_test after insert on editorlm_private.refund_credit_decisions for each row execute function editorlm_private.fail_line_refund_test()')
                try:
                    with db.transaction():
                        manage('select public.admin_decide_editorlm_refund(%s,%s,%s,%s,%s,%s)',
                            ('sandbox',addon_only['id'],'cancel_unused',quote['preview_sha256'],str(uuid4()),'Synthetic addon-only refund'))
                except psycopg.Error as error:assert error.diag.message_primary=='synthetic_line_refund_failure',error.diag.message_primary
                else:raise AssertionError('late failure did not roll back the addon refund')
                assert rights()==1 and financial()==initial
            from verify_refund_website import verify_refund_website
            admin=manage('select auth.uid()::text',())
            verify_refund_website(db,manage,addon_only['id'],owner,admin,expected_ledger_delta=0,expect_invoice_lines=True)
            assert rights()==0 and financial()==initial
            addon_only['status']='reversed';record(addon_only)
            verify_refund_website(db,manage,addon_only['id'],owner,admin,original_adjustment=addon_only['id'],expected_ledger_delta=0,expect_invoice_lines=True)
            assert rights()==1 and financial()==initial
            foreign=value(addon_part);foreign['items'][1]['item_id']='txnitm_'+uuid4().hex[:26]
            record(foreign,expected_error='payment_adjustment_owner_mismatch')
            assert rights()==1
        first=value(addon_full);decide(first)
        rows=coverage()
        assert rows[base['line_id']]['disposition']=='retained_partial_payment'
        assert rows[addon['line_id']]['disposition']=='withdrawn_full_payment'
        assert rights()==0
        reverse(first)
        assert all(row['refund_minor']=='0' for row in coverage().values())
        assert rights()==1
        second=value(addon_part);decide(second)
        assert coverage()[addon['line_id']]['refund_minor']==str(addon_part)
        changed=deepcopy(second)
        changed['items'][1]['amount']=str(addon_larger)
        changed['items'][1]['totals'].update(subtotal=str(addon_larger),total=str(addon_larger))
        changed['totals'].update(subtotal=str(base_part+addon_larger),total=str(base_part+addon_larger))
        record(changed)
        # A newer provider projection is evidence for review, not permission to
        # rewrite the decision. The old amount stays until an audited correction.
        rows=coverage()
        assert rows[addon['line_id']]['refund_minor']==str(addon_part)
        assert rows[addon['line_id']]['disposition']=='review_required'
        record(changed,recheck=True)
        quote=manage('select public.admin_preview_editorlm_refund_correction(%s,%s)',('sandbox',second['id']))
        args=('sandbox',second['id'],quote['preview_sha256'],str(uuid4()),'Synthetic invoice line correction')
        result=manage('select public.admin_correct_editorlm_refund(%s,%s,%s,%s,%s)',args)
        assert manage('select public.admin_correct_editorlm_refund(%s,%s,%s,%s,%s)',args)==result
        assert coverage()[addon['line_id']]['refund_minor']==str(addon_larger)
        third=value(addon_full-addon_larger);decide(third)
        assert coverage()[addon['line_id']]['disposition']=='withdrawn_full_payment'
        reverse(changed)
        assert coverage()[addon['line_id']]['refund_minor']==str(addon_full-addon_larger)
        assert coverage()[base['line_id']]['refund_minor']==str(base_part)
        assert financial()==initial,'keep decisions changed base funding before the chargeback'
        unrelated_free=scalar('select coalesce(jsonb_agg(to_jsonb(f) order by id),\'[]\') from public.editorlm_free_allocations f where account_id=%s',(owner,))
        # A separately identified chargeback reversal has its own line amounts.
        # Correcting that evidence must use the reviewed reversal snapshot too.
        chargeback=value(addon_part);chargeback['action']='chargeback';record(chargeback)
        counter=value(addon_part//2);counter['action']='chargeback_reverse'
        counter_base=max(1,base_part//2)
        counter['items'][0].update(amount=str(counter_base),totals=dict(subtotal=str(counter_base),tax='0',total=str(counter_base)))
        counter['totals'].update(subtotal=str(counter_base+addon_part//2),total=str(counter_base+addon_part//2))
        record(counter)
        quote=manage('select public.admin_preview_editorlm_refund_reversal(%s,%s,%s)',('sandbox',chargeback['id'],counter['id']))
        manage('select public.admin_reverse_editorlm_refund(%s,%s,%s,%s,%s,%s)',
            ('sandbox',chargeback['id'],counter['id'],quote['preview_sha256'],str(uuid4()),'Synthetic line chargeback reversal'))
        expected=addon_full-addon_larger+addon_part-addon_part//2
        assert coverage()[addon['line_id']]['refund_minor']==str(expected)
        counter_larger=addon_part*3//4
        counter['items'][1].update(amount=str(counter_larger),totals=dict(subtotal=str(counter_larger),tax='0',total=str(counter_larger)))
        counter['totals'].update(subtotal=str(counter_base+counter_larger),total=str(counter_base+counter_larger))
        record(counter)
        assert coverage()[addon['line_id']]['disposition']=='review_required'
        record(chargeback,recheck=True);record(counter,recheck=True)
        quote=manage('select public.admin_preview_editorlm_refund_correction(%s,%s)',('sandbox',chargeback['id']))
        manage('select public.admin_correct_editorlm_refund(%s,%s,%s,%s,%s)',
            ('sandbox',chargeback['id'],quote['preview_sha256'],str(uuid4()),'Synthetic corrected counter-adjustment lines'))
        assert coverage()[addon['line_id']]['refund_minor']==str(addon_full-addon_larger+addon_part-counter_larger)
        if funded_base:
            current=financial()
            for index in (1,3,5):assert current[index]==initial[index],'refund rewrote plan, purchase or subscription facts'
            initial_lots={item['id']:item for item in initial[4]};removed=0
            for item in current[4]:
                previous=initial_lots.pop(item['id'])
                if item['environment']=='sandbox' and item['transaction_id']==projection['transaction_id'] and item['line_id']==base['line_id']:
                    amount=int(item['credit_units'])*(base_part-counter_base)//int(base['amount_minor'])
                    removed+=amount
                    assert item==previous|{'cancelled_units':previous['cancelled_units']+amount},(item,previous,amount)
                else:assert item==previous,'refund affected another credit source'
            assert not initial_lots and removed>0
            assert sum(item['delta_tokens'] for item in current[0])-sum(item['delta_tokens'] for item in initial[0])==-removed
            assert scalar('select coalesce(jsonb_agg(to_jsonb(f) order by id),\'[]\') from public.editorlm_free_allocations f where account_id=%s',(owner,))==unrelated_free
            scalar('select editorlm_private.assert_credit_funding(%s)',(owner,))
        else:
            assert financial()==initial,'line accounting rewrote payment or ledger facts'
        for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
            assert not scalar("select has_function_privilege(%s,'editorlm_private.invoice_refund_coverage(text,text)','execute')",(role,))
    if funded_base:
        print('PASS upgrade invoice refunds preserve addon-only zero credit effects and limit chargeback corrections to the exact paid base line')
    else:
        print('PASS private invoice refund positions preserve each paid line across MFA full partial repeated refunds, reversals and audited corrections without changing base money')
    print('PASS invoice addon-only refund HTTP consent binds every line, survives late SQL failure and lost replies, withdraws and restores only its paid entitlement with zero base credit movement')
