"""Verified reversal money drives source-only counter-adjustments, never access."""
from copy import deepcopy
from uuid import uuid4


def verify_refund_reversal(db,owner,current,worker,store,enqueue,authorized,rejected):
    saved = deepcopy(current)
    def scalar(statement,args=()):
        return db.execute(statement,args).fetchone()[0]
    purchase, denominator = db.execute("select id,(facts->>'amount_minor')::bigint from editorlm_private.settled_purchases where environment='sandbox' and transaction_id=%s",(current['transaction_id'],)).fetchone()
    credit = scalar('select sum(credit_units) from editorlm_private.paid_credit_allocations where transaction_id=%s',(current['transaction_id'],))
    def record(amount,action='chargeback',identifier=None,status='approved'):
        current.update(id=identifier or 'adj_'+uuid4().hex[:26],action=action,status=status,type=None if action.startswith('chargeback') else 'partial',
                       updated_at='2026-10-10T10:00:00Z' if status=='reversed' else '2026-10-10T09:00:00Z')
        current['items'][0].update(amount=str(amount),totals=dict(subtotal=str(amount),tax='0',total=str(amount)))
        current['totals'].update(subtotal=str(amount),tax='0',total=str(amount))
        enqueue()
        result = worker.process_one()
        assert result in ('attention','processed'),(result,store.last_error)
        return current['id']
    preview_sql = 'select public.admin_preview_editorlm_refund_reversal(%s,%s,%s)'
    apply_sql = 'select public.admin_reverse_editorlm_refund(%s,%s,%s,%s,%s,%s)'
    receipt_sql = 'select public.admin_get_editorlm_refund_reversal_operation(%s,%s,%s,%s,%s,%s)'
    def prepare(original,reverse):
        quote = authorized(preview_sql,('sandbox',original,reverse))
        return ('sandbox',original,reverse,quote['preview_sha256'],str(uuid4()),'Verified provider reversal')
    def money():
        return scalar('select allowance_tokens-used_tokens-reserved_tokens from public.embedding_entitlements where account_id=%s',(owner,))
    def effects():
        return db.execute('select coalesce(sum(cancelled_units),0),coalesce(sum(restored_units),0),coalesce(sum(forfeited_units),0) from editorlm_private.refund_credit_effects where purchase_id=%s',(purchase,)).fetchone()
    def manual(amount=100):
        original=record(amount,'refund')
        quote=authorized('select public.admin_preview_editorlm_refund(%s,%s,%s)',('sandbox',original,'cancel_unused'))
        authorized('select public.admin_decide_editorlm_refund(%s,%s,%s,%s,%s,%s)',('sandbox',original,'cancel_unused',quote['preview_sha256'],str(uuid4()),'Original refund decision'))
        return original
    try:
        for role in ('anon','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
            assert not scalar("select has_function_privilege(%s,'public.admin_reverse_editorlm_refund(text,text,text,text,uuid,text)','EXECUTE')",(role,))
        with db.transaction(force_rollback=True):
            original=record(100)
            reversed_=record(50,'chargeback_reverse')
            args=prepare(original,reversed_)
            rejected(preview_sql,args[:3],'admin_required',actor=owner)
            before=money(); original_effects=effects()
            rejected(apply_sql,(*args[:3],'f'*64,*args[4:]),'refund_preview_changed')
            db.execute("create function public.fail_reversal_audit_probe() returns trigger language plpgsql as $$ begin raise exception 'reversal_audit_failure'; end $$")
            db.execute('create trigger reversal_audit_probe before insert on public.editorlm_admin_audit for each row execute function public.fail_reversal_audit_probe()')
            try:
                rejected(apply_sql,args,'reversal_audit_failure')
                assert money()==before and effects()==original_effects
                assert authorized(receipt_sql,args)=={'state':'not_confirmed'}
            finally:
                db.execute('drop trigger reversal_audit_probe on public.editorlm_admin_audit')
                db.execute('drop function public.fail_reversal_audit_probe()')
            result=authorized(apply_sql,args)
            expected=credit*100//denominator-credit*50//denominator
            assert result['result']['restored_units']==str(expected) and money()==before+expected
            assert scalar('select status from public.editorlm_accounts where id=%s',(owner,))=='suspended'
            assert authorized(apply_sql,args)==result and authorized(receipt_sql,args)=={'state':'committed','result':result}
            rejected(apply_sql,(*args[:5],'Another reason'),'action_conflict')
            rejected(preview_sql,args[:3],'refund_reversal_already_recorded')
            # Returning to an earlier monetary target needs a new basis receipt,
            # not suppression by a previously seen numeric target.
            record(50)
            assert effects()[0]-effects()[1]==credit*100//denominator
            assert money()==before
        for state in ('expired','closing'):
            with db.transaction(force_rollback=True):
                original=record(100)
                if state=='expired':
                    db.execute("update editorlm_private.paid_credit_allocations set expires_at=clock_timestamp()-interval '1 second' where transaction_id=%s",(current['transaction_id'],))
                elif state=='closing':
                    db.execute("update public.editorlm_accounts set status='closing' where id=%s",(owner,))
                reversed_=record(100,'chargeback_reverse')
                before=money()
                result=authorized(apply_sql,prepare(original,reversed_))
                assert result['result']['restored_units']=='0'
                assert result['result']['forfeited_units']==str(credit*100//denominator)
                assert money()==before
                assert effects()[1]==0 and effects()[2]==credit*100//denominator
        with db.transaction(force_rollback=True):
            original=manual()
            record(100,'refund',original,'reversed')
            before=money()
            result=authorized(apply_sql,prepare(original,original))
            assert result['result']['restored_units']==str(credit*100//denominator)
            assert money()==before+credit*100//denominator
            assert scalar("select editorlm_private.refund_decision_current('sandbox',%s)",(original,))
            assert scalar("select state from editorlm_private.refund_credit_work where purchase_id=%s",(purchase,))=='done'
        with db.transaction(force_rollback=True):
            original=manual()
            record(100,'refund',original,'reversed')
            from verify_refund_website import verify_refund_website
            verify_refund_website(db,authorized,original,owner,'bd000000-0000-4000-8000-000000000001',original_adjustment=original)
        with db.transaction(force_rollback=True):
            original=manual()
            db.execute('update public.embedding_service_config set provider_paused=false')
            authorized("select public.admin_put_editorlm_credit_rate('embedding','text-embedding-3-large','10',true,0,%s,'Reversal hold fixture')",(str(uuid4()),))
            request=str(uuid4())
            held=authorized('select public.reserve_embedding_request(%s,%s,100000,1,%s)',(owner,request,'a'*64),actor=owner,role='service_role')
            authorized('select public.begin_embedding_dispatch(%s,%s,%s)',(owner,request,held['attempt_id']),actor=owner,role='service_role')
            record(100,'refund',original,'reversed')
            result=authorized(apply_sql,prepare(original,original))
            assert result['result']['state']=='waiting_for_holds' and result['result']['restored_units']=='0'
            authorized("select public.complete_embedding_request(%s,%s,%s,70000,'measured')",(owner,request,held['attempt_id']),actor=owner,role='service_role')
            scalar('select editorlm_private.apply_due_refunds(25)')
            assert effects()[1]==credit*100//denominator
        with db.transaction(force_rollback=True):
            original=record(100)
            reversed_=record(101,'chargeback_reverse')
            rejected(preview_sql,('sandbox',original,reversed_),'refund_reversal_amount_invalid')
            assert effects()[1]==0
        with db.transaction(force_rollback=True):
            original=manual()
            db.execute("update public.editorlm_accounts set status='deleted',deleted_at=clock_timestamp() where id=%s",(owner,))
            record(100,'refund',original,'reversed')
            before=money()
            result=authorized(apply_sql,prepare(original,original))
            assert result['result']['restored_units']=='0' and money()==before
            assert result['result']['forfeited_units']==str(credit*100//denominator)
            assert scalar('select status from public.editorlm_accounts where id=%s',(owner,))=='deleted'
        with db.transaction(force_rollback=True):
            annual,transaction=str(uuid4()),'txn_'+uuid4().hex[:26]
            db.execute("with sampled as materialized (select clock_timestamp()-interval '40 days' as at) "
                "insert into editorlm_private.settled_purchases(id,intent_id,charge_kind,offer,account_id,environment,transaction_id,line_id,invoice_id,kind,subscription_id,facts,facts_sha256,evidence_sha256,assignment_id,paid_at,anchor,paid_start,paid_end,disposition) "
                "select %s,intent_id,'upgrade',offer||jsonb_build_object('billing_cycle','year','credit_units','7'),account_id,environment,%s,line_id,invoice_id,kind,subscription_id,"
                "facts||jsonb_build_object('new_cycle_amount_minor','1000'),facts_sha256,evidence_sha256,assignment_id,sampled.at,sampled.at,sampled.at,"
                "editorlm_private.credit_month_boundary(sampled.at,12),disposition from editorlm_private.settled_purchases cross join sampled where id=%s",(annual,transaction,purchase))
            current['transaction_id']=transaction
            original=record(1000)
            ledger_before=scalar('select count(*) from public.credit_ledger')
            blocked=scalar('select editorlm_private.allocate_paid_purchase_period(%s)',(annual,))
            assert blocked=={'allocated':False,'reason':'payment_refunded_or_under_review'}
            assert scalar('select count(*) from public.credit_ledger')==ledger_before
            assert scalar('select count(*) from editorlm_private.paid_period_receipts where purchase_id=%s',(annual,))==0
            reversed_=record(1000,'chargeback_reverse')
            result=authorized(apply_sql,prepare(original,reversed_))
            assert result['result']['restored_units']=='0'
            receipt=scalar('select editorlm_private.allocate_paid_purchase_period(%s)',(annual,))
            assert receipt['credit_units']==7
            assert scalar('select cancelled_units from editorlm_private.paid_credit_allocations where id=%s',(receipt['allocation_id'],))==0
        current.clear();current.update(saved)
        from verify_dispute_resolution import verify_dispute_resolution
        with db.transaction(force_rollback=True):
            # The enclosing collector probe left an approved, undecided refund.
            # Resolve it using the real decision/reversal path, preserving its
            # tax and item evidence, before testing a separate dispute chain.
            parent=current['id']
            quote=authorized('select public.admin_preview_editorlm_refund(%s,%s,%s)',('sandbox',parent,'keep'))
            authorized('select public.admin_decide_editorlm_refund(%s,%s,%s,%s,%s,%s)',
                       ('sandbox',parent,'keep',quote['preview_sha256'],str(uuid4()),'Parent refund fixture'))
            current.update(status='reversed',updated_at='2026-10-10T10:00:00Z')
            enqueue()
            assert worker.process_one() in ('attention','processed'),store.last_error
            authorized(apply_sql,prepare(parent,parent))
            verify_dispute_resolution(db,owner,record,lambda original,reversal: authorized(apply_sql,prepare(original,reversal)),authorized,rejected)
            from verify_refund_entitlements import verify_refund_entitlements
            verify_refund_entitlements(db,owner,purchase,record,lambda original,reversal: authorized(apply_sql,prepare(original,reversal)),authorized,rejected)
            from verify_refund_lifecycle import verify_refund_lifecycle
            verify_refund_lifecycle(db,owner,purchase,record,lambda original,reversal: authorized(apply_sql,prepare(original,reversal)),authorized,worker.api.configuration)
        print('PASS verified partial and full reversals restore only valid source credits, preserve audit replay, wait for held work and never revive expired allocations or account access')
    finally:
        current.clear();current.update(saved)
