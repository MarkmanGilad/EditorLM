"""Real SQL: reviewed reversals release only their holds, never account access."""
from uuid import uuid4


def verify_dispute_resolution(db, owner, record, reverse, authorized, rejected):
    preview_sql = 'select public.admin_preview_editorlm_dispute_resolution(%s,%s)'
    resolve_sql = 'select public.admin_resolve_editorlm_dispute(%s,%s,%s,%s,%s)'
    receipt_sql = 'select public.admin_get_editorlm_dispute_resolution_operation(%s,%s,%s,%s,%s)'
    def scalar(statement, args=()):
        return db.execute(statement, args).fetchone()[0]
    def prepare(original):
        quote = authorized(preview_sql, ('sandbox', original))
        return ('sandbox', original, quote['preview_sha256'], str(uuid4()), 'Reviewed verified reversal')
    def snapshot():
        return scalar("select jsonb_build_object('ledger',(select count(*) from public.credit_ledger),"
            "'entitlement',(select to_jsonb(e) from public.embedding_entitlements e where account_id=%s),"
            "'subscriptions',(select jsonb_agg(to_jsonb(s)) from editorlm_private.payment_subscriptions s where account_id=%s))", (owner,owner))
    def holds():
        return scalar('select count(*) from editorlm_private.payment_dispute_holds where account_id=%s and resolved_at is null', (owner,))
    for role in ('anon','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
        assert not scalar("select has_function_privilege(%s,'public.admin_resolve_editorlm_dispute(text,text,text,uuid,text,text)','EXECUTE')", (role,))
    with db.transaction(force_rollback=True):
        original = record(100)
        assert authorized(preview_sql,('sandbox',original))['entitlement_disposition']=='retained_partial_payment'
        reversal = record(50,'chargeback_reverse')
        reverse(original,reversal)
        assert authorized(preview_sql,('sandbox',original))['entitlement_disposition']=='retained_partial_payment'
        reversal = record(50,'chargeback_reverse')
        reverse(original,reversal)
        args = prepare(original)
        rejected(preview_sql, args[:2], 'admin_required', actor=owner)
        rejected(resolve_sql, (*args[:2],'f'*64,*args[3:]), 'dispute_preview_changed')
        before, pending = snapshot(), holds()
        assert pending == 3
        db.execute("create function public.fail_dispute_resolution_probe() returns trigger language plpgsql as $$ begin raise exception 'dispute_resolution_audit_failure'; end $$")
        db.execute('create trigger dispute_resolution_probe before insert on public.editorlm_admin_audit for each row execute function public.fail_dispute_resolution_probe()')
        try:
            rejected(resolve_sql, args, 'dispute_resolution_audit_failure')
            assert holds()==pending and snapshot()==before
            assert authorized(receipt_sql,args)=={'state':'not_confirmed'}
            assert scalar('select count(*) from editorlm_private.payment_dispute_resolutions')==0
        finally:
            db.execute('drop trigger dispute_resolution_probe on public.editorlm_admin_audit')
            db.execute('drop function public.fail_dispute_resolution_probe()')
        result=authorized(resolve_sql,args)
        assert result['released_holds']==3 and result['remaining_holds']==0 and result['account_status']=='suspended'
        assert holds()==0 and snapshot()==before
        assert scalar('select status from public.editorlm_accounts where id=%s',(owner,))=='suspended'
        assert authorized(resolve_sql,args)==result
        assert authorized(receipt_sql,args)=={'state':'committed','result':result}
        rejected(resolve_sql,(*args[:4],'Different reason'),'action_conflict')
        rejected(preview_sql,args[:2],'dispute_resolution_not_needed')
        authorized('select public.admin_set_editorlm_account_access(%s,%s,%s,%s)',(owner,'reactivate',str(uuid4()),'Separate reviewed reactivation'))
        assert scalar('select status from public.editorlm_accounts where id=%s',(owner,))=='active'
        # Later evidence reopens the existing original hold and suspends again.
        record(100,'chargeback',original,'reversed')
        assert holds()==1 and scalar('select status from public.editorlm_accounts where id=%s',(owner,))=='suspended'
        assert authorized(resolve_sql,args)==result  # old receipt cannot clear new evidence
        assert holds()==1
        rejected(preview_sql,args[:2],'dispute_reversal_required')
    with db.transaction(force_rollback=True):
        original=record(100)
        reversal=record(100,'chargeback_reverse')
        reverse(original,reversal)
        record(50,'chargeback_warning')
        result=authorized(resolve_sql,prepare(original))
        assert result['released_holds']==2 and result['remaining_holds']==1
        rejected('select public.admin_set_editorlm_account_access(%s,%s,%s,%s)',
                 (owner,'reactivate',str(uuid4()),'Unrelated hold remains'),'payment_dispute_review_required')
    with db.transaction(force_rollback=True):
        original=record(100)
        reversal=record(100,'chargeback_reverse')
        reverse(original,reversal)
        args=prepare(original)
        db.execute("update public.editorlm_accounts set status='closing' where id=%s",(owner,))
        rejected(resolve_sql,args,'dispute_preview_changed')
        result=authorized(resolve_sql,prepare(original))
        assert result['account_status']=='closing'
        assert scalar('select status from public.editorlm_accounts where id=%s',(owner,))=='closing'
    with db.transaction(force_rollback=True):
        original=record(100)
        reversal=record(100,'chargeback_reverse')
        reverse(original,reversal)
        record(10,'refund')
        rejected(preview_sql,('sandbox',original),'dispute_financial_review_pending')
        assert holds()==2
    with db.transaction(force_rollback=True):
        original=record(100)
        reversal=record(100,'chargeback_reverse')
        reverse(original,reversal)
        from verify_refund_website import verify_refund_website
        verify_refund_website(db,authorized,original,owner,'bd000000-0000-4000-8000-000000000001',resolving=True)
        assert holds()==0 and scalar('select status from public.editorlm_accounts where id=%s',(owner,))=='suspended'
    from verify_warning_resolution import verify_warning_resolution
    verify_warning_resolution(db,owner,record,authorized,rejected)
    print('PASS reviewed dispute release is MFA-only, exact, atomic and separate from reactivation; other holds and changed evidence remain protected')
