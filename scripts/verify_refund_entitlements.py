"""Source-bound paid access after refunds, through real local authorization."""
from uuid import uuid4


def verify_refund_entitlements(db,owner,purchase,record,reverse,authorized,rejected):
    def scalar(statement,args=()):
        return db.execute(statement,args).fetchone()[0]
    assignment,subscription,denominator=db.execute("select assignment_id,subscription_id,(facts->>'amount_minor')::bigint from editorlm_private.settled_purchases where id=%s",(purchase,)).fetchone()
    def coverage():
        return scalar('select editorlm_private.purchase_refund_coverage(%s)',(purchase,))
    def access():
        return scalar('select editorlm_private.assignment_access_allowed(%s)',(assignment,))
    def complete_review(original):
        preview=authorized('select public.admin_preview_editorlm_dispute_resolution(%s,%s)',('sandbox',original))
        args=('sandbox',original,preview['preview_sha256'],str(uuid4()),'Review paid rights after refund')
        result=authorized('select public.admin_resolve_editorlm_dispute(%s,%s,%s,%s,%s)',args)
        return preview,result
    for amount in (denominator//3,denominator):
        with db.transaction(force_rollback=True):
            assert access()
            authorized("select public.admin_grant_editorlm_credits(%s,'7',clock_timestamp()+interval '1 day',%s,'Independent gift')",(owner,str(uuid4())))
            independent=scalar("select jsonb_agg(to_jsonb(f) order by id) from public.editorlm_free_allocations f where account_id=%s",(owner,))
            original=record(amount)
            expected='withdrawn_full_payment' if amount==denominator else 'retained_partial_payment'
            assert coverage()==dict(disposition=expected,refunded_minor=str(amount),denominator_minor=str(denominator))
            assert access()==(amount<denominator)
            preview,result=complete_review(original)
            assert preview['entitlement_disposition']==expected and result['remaining_holds']==0
            assert scalar('select status from public.editorlm_accounts where id=%s',(owner,))=='suspended'
            authorized('select public.admin_set_editorlm_account_access(%s,%s,%s,%s)',(owner,'reactivate',str(uuid4()),'Separate reviewed access'))
            assert scalar("select editorlm_private.subscription_paid_access_allowed('sandbox',%s,%s)",(subscription,owner))==(amount<denominator)
            assert scalar('select revoked_at from public.editorlm_plan_assignments where id=%s',(assignment,)) is None
            assert scalar("select jsonb_agg(to_jsonb(f) order by id) from public.editorlm_free_allocations f where account_id=%s",(owner,))==independent
            snapshot=authorized('select public.get_current_editorlm_credit_billing()',actor=owner)
            assert snapshot['plan']['assignment']['status']==('revoked' if amount==denominator else 'active'),snapshot['plan']
            assert snapshot['plan_active']==(amount<denominator)
            if amount==denominator:
                # A free plan is independent and must not revive the paid
                # subscription's top-up eligibility or future paid credits.
                free=str(uuid4())
                db.execute("insert into public.editorlm_plan_assignments(id,account_id,plan_id,plan_revision,starts_at,ends_at,source) "
                    "select %s,account_id,plan_id,plan_revision,starts_at,ends_at,'admin' from public.editorlm_plan_assignments where id=%s",(free,assignment))
                assert scalar('select editorlm_private.assignment_access_allowed(%s)',(free,))
                assert scalar('select editorlm_private.plan_access_allowed(%s)',(owner,))
                assert not scalar("select editorlm_private.subscription_paid_access_allowed('sandbox',%s,%s)",(subscription,owner))
            # Reversal restores only the still-valid original rights; the
            # administrator release and reactivation are again separate.
            reversal=record(amount,'chargeback_reverse')
            reverse(original,reversal)
            assert coverage()['disposition']=='existing_rights_unchanged' and access()
            assert scalar('select status from public.editorlm_accounts where id=%s',(owner,))=='suspended'
            complete_review(original)
            assert scalar('select status from public.editorlm_accounts where id=%s',(owner,))=='suspended'
    with db.transaction(force_rollback=True):
        original=record(denominator)
        # The surrounding rollback transaction spans all refund probes. Match
        # the access contract's transaction timestamp, not a later wall clock.
        expired=scalar("update public.editorlm_plan_assignments set ends_at=now()-interval '1 second' where id=%s returning ends_at",(assignment,))
        assert scalar('select ends_at<now() from public.editorlm_plan_assignments where id=%s',(assignment,))
        reversal=record(denominator,'chargeback_reverse')
        reverse(original,reversal)
        assert coverage()['disposition']=='existing_rights_unchanged'
        assert not access()  # Original expiry is not extended by payment recovery.
        assert scalar('select ends_at from public.editorlm_plan_assignments where id=%s',(assignment,))==expired
    print('PASS full refunds withdraw only their paid rights and top-up eligibility; partial rights, independent gifts/plans and original expiry remain truthful after review and reversal')
