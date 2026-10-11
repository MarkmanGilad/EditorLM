"""Real warning evidence and audited administrator release without money changes."""
from uuid import uuid4


def verify_warning_resolution(db,owner,record,authorized,rejected):
    preview_sql='select public.admin_preview_editorlm_dispute_resolution(%s,%s,%s)'
    apply_sql='select public.admin_resolve_editorlm_dispute(%s,%s,%s,%s,%s,%s)'
    receipt_sql='select public.admin_get_editorlm_dispute_resolution_operation(%s,%s,%s,%s,%s,%s)'
    def scalar(statement,args=()):
        return db.execute(statement,args).fetchone()[0]
    def prepare(original,reversal):
        preview=authorized(preview_sql,('sandbox',original,reversal))
        assert preview['reversal_adjustment']==reversal
        return ('sandbox',original,preview['preview_sha256'],str(uuid4()),'Reviewed warning cancellation',reversal)
    def snapshot():
        return scalar("select jsonb_build_object('ledger',(select count(*) from public.credit_ledger),"
            "'decisions',(select count(*) from editorlm_private.refund_credit_decisions),"
            "'reversals',(select count(*) from editorlm_private.refund_credit_reversals),"
            "'entitlement',(select to_jsonb(e) from public.embedding_entitlements e where account_id=%s),"
            "'subscriptions',(select jsonb_agg(to_jsonb(s)) from editorlm_private.payment_subscriptions s where account_id=%s))",(owner,owner))
    def holds():
        return scalar('select count(*) from editorlm_private.payment_dispute_holds where account_id=%s and resolved_at is null',(owner,))
    for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
        assert not scalar("select has_function_privilege(%s,'editorlm_private.warning_resolution_purchase(text,text,text)','EXECUTE')",(role,))
    with db.transaction(force_rollback=True):
        original=record(100,'chargeback_warning')
        rejected(preview_sql,('sandbox',original,original),'dispute_reversal_required')
        reversal=record(99,'chargeback_warning_reverse')
        rejected(preview_sql,('sandbox',original,reversal),'dispute_reversal_required')
        unrelated=record(100,'chargeback_reverse')
        rejected(preview_sql,('sandbox',original,unrelated),'dispute_reversal_required')
        reversal=record(100,'chargeback_warning_reverse')
        args=prepare(original,reversal)
        rejected(preview_sql,('sandbox',original,reversal),'admin_required',actor=owner)
        before,pending=snapshot(),holds()
        rejected(apply_sql,(*args[:2],'f'*64,*args[3:]),'dispute_preview_changed')
        db.execute("create function public.fail_warning_review_probe() returns trigger language plpgsql as $$begin raise exception 'warning_review_audit_failure';end$$")
        db.execute('create trigger warning_review_probe before insert on public.editorlm_admin_audit for each row execute function public.fail_warning_review_probe()')
        try:
            rejected(apply_sql,args,'warning_review_audit_failure')
            assert holds()==pending and snapshot()==before
            assert authorized(receipt_sql,args)=={'state':'not_confirmed'}
        finally:
            db.execute('drop trigger warning_review_probe on public.editorlm_admin_audit')
            db.execute('drop function public.fail_warning_review_probe()')
        result=authorized(apply_sql,args)
        assert result['released_holds']==2 and result['remaining_holds']==pending-2
        assert result['account_status']=='suspended' and snapshot()==before
        assert authorized(apply_sql,args)==result
        assert authorized(receipt_sql,args)=={'state':'committed','result':result}
        rejected(apply_sql,(*args[:4],'Another reason',reversal),'action_conflict')
        # An already paired reversal cannot be reused to clear another warning.
        another=record(100,'chargeback_warning')
        rejected(preview_sql,('sandbox',another,reversal),'dispute_reversal_required')
        rejected('select public.admin_set_editorlm_account_access(%s,%s,%s,%s)',
            (owner,'reactivate',str(uuid4()),'Other holds remain'),'payment_dispute_review_required')
    with db.transaction(force_rollback=True):
        original=record(100,'chargeback_warning')
        record(100,'chargeback_warning',original,'reversed')
        args=prepare(original,original)
        before=snapshot()
        result=authorized(apply_sql,args)
        assert result['released_holds']==1 and result['remaining_holds']==0 and snapshot()==before
        assert scalar('select status from public.editorlm_accounts where id=%s',(owner,))=='suspended'
        authorized('select public.admin_set_editorlm_account_access(%s,%s,%s,%s)',
            (owner,'reactivate',str(uuid4()),'Separate warning review reactivation'))
        assert scalar('select status from public.editorlm_accounts where id=%s',(owner,))=='active'
    with db.transaction(force_rollback=True):
        # A delayed first notification can already report the warning reversed.
        original=record(100,'chargeback_warning',status='reversed')
        before=snapshot()
        result=authorized(apply_sql,prepare(original,original))
        assert result['released_holds']==1 and result['remaining_holds']==0 and snapshot()==before
    with db.transaction(force_rollback=True):
        original=record(100,'chargeback_warning')
        reversal=record(100,'chargeback_warning_reverse')
        args=prepare(original,reversal)
        record(100,'chargeback_warning',original,'reversed')
        rejected(apply_sql,args,'dispute_preview_changed')
        before=snapshot()
        result=authorized(apply_sql,prepare(original,reversal))
        assert result['released_holds']==2 and result['remaining_holds']==0 and snapshot()==before
    with db.transaction(force_rollback=True):
        original=record(100,'chargeback_warning')
        record(101,'chargeback_warning',original,'reversed')
        rejected(preview_sql,('sandbox',original,original),'dispute_reversal_required')
    with db.transaction(force_rollback=True):
        original=record(100,'chargeback_warning')
        reversal=record(100,'chargeback_warning_reverse')
        args=prepare(original,reversal)
        # Same ID with different evidence at the same provider time is a conflict.
        record(101,'chargeback_warning_reverse',reversal)
        rejected(apply_sql,args,'dispute_reversal_required')
        assert holds()==2
    with db.transaction(force_rollback=True):
        original=record(100,'chargeback_warning')
        reversal=record(100,'chargeback_warning_reverse')
        record(10,'refund')
        rejected(preview_sql,('sandbox',original,reversal),'dispute_financial_review_pending')
    with db.transaction(force_rollback=True):
        original=record(100,'chargeback_warning')
        reversal=record(100,'chargeback_warning_reverse')
        from verify_refund_website import verify_refund_website
        verify_refund_website(db,authorized,original,owner,'bd000000-0000-4000-8000-000000000001',
            resolving=True,warning_reversal=reversal)
        assert holds()==0 and scalar('select status from public.editorlm_accounts where id=%s',(owner,))=='suspended'
        action,reason,preview=db.execute('select action_id,reason,preview from editorlm_private.payment_dispute_resolutions where original_adjustment=%s',(original,)).fetchone()
        # New authoritative evidence reopens only its own hold; replay is harmless.
        record(100,'chargeback_warning',original,'reversed')
        assert holds()==1
        authorized(apply_sql,('sandbox',original,preview['preview_sha256'],str(action),reason,reversal))
        assert holds()==1
    print('PASS explicit warning reversal pairs release only reviewed holds, preserve money, reject conflicts/reuse, roll back audit failure and recover real HTTP/SQL lost replies')
