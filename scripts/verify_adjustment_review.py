"""Reviewed same-time facts preserve original evidence and prior money choices."""
from copy import deepcopy
from uuid import uuid4


def verify_adjustment_review(db,current,worker,store,enqueue,snapshot,authorized):
    def scalar(statement,args=()):
        return db.execute(statement,args).fetchone()[0]
    def rejected(fn,code):
        try:
            with db.transaction():
                fn()
        except Exception as error:
            assert code in str(error),str(error)
        else:
            raise AssertionError('review accepted invalid evidence: '+code)
    def amount(value):
        current['items'][0].update(amount=str(value),totals=dict(subtotal=str(value),tax='0',total=str(value)))
        current['totals'].update(subtotal=str(value),tax='0',total=str(value))
    def fresh():
        p=authorized('select public.admin_preview_editorlm_adjustment_recheck(%s,%s)',('sandbox',current['id']))
        r=authorized('select public.admin_request_editorlm_adjustment_recheck(%s,%s,%s,%s,%s)',
            ('sandbox',current['id'],p['preview_sha256'],str(uuid4()),'Fresh review evidence'))
        jobs=db.execute("select to_jsonb(e) from editorlm_private.claim_payment_events('sandbox',%s,100,120) e",(worker.worker_id,)).fetchall()
        store.job=next(job[0] for job in jobs if job[0]['event_id']==r['event_id'])
        outcome=worker.process_one()
        assert outcome in ('attention','processed'),(outcome,store.last_error)
        return str(scalar('select id from editorlm_private.adjustment_read_evidence where event_id=%s',(r['event_id'],)))
    def preview(read):
        return authorized('select public.admin_preview_editorlm_adjustment_review(%s,%s,%s)',('sandbox',current['id'],read))
    def args(read,p):
        return ('sandbox',current['id'],read,p['preview_sha256'],str(uuid4()),'Reviewed conflicting facts')
    statement='select public.admin_accept_editorlm_adjustment_evidence(%s,%s,%s,%s,%s,%s)'
    operation='select public.admin_get_editorlm_adjustment_review_operation(%s,%s,%s,%s,%s,%s)'
    saved=deepcopy(current)
    try:
        with db.transaction(force_rollback=True):
            latest=str(scalar('select id from editorlm_private.adjustment_read_evidence order by recorded_at desc,id desc limit 1'))
            rejected(lambda:preview(latest),'adjustment_fresh_read_required')
            original=scalar('select projection from editorlm_private.payment_adjustment_observations where adjustment_id=%s',(current['id'],))
            before=snapshot()
            amount(int(current['totals']['total'])+1)
            enqueue();assert worker.process_one()=='attention'
            read=fresh();p=preview(read);values=args(read,p)
            assert p['previous_projection']==original and p['projection']!=original
            with db.transaction(force_rollback=True):
                db.execute('alter table editorlm_private.adjustment_read_evidence disable trigger adjustment_read_immutable')
                db.execute("update editorlm_private.adjustment_read_evidence set recorded_at=recorded_at-interval '6 minutes'")
                assert str(scalar('select id from editorlm_private.adjustment_read_evidence order by recorded_at desc,id desc limit 1'))==read
                rejected(lambda:preview(read),'adjustment_review_stale')
                rejected(lambda:authorized(statement,values),'adjustment_review_stale')
            stamp=current['updated_at']
            try:
                with db.transaction(force_rollback=True):
                    current['updated_at']='2026-10-10T02:30:00Z'
                    regressed=fresh()
                    rejected(lambda:preview(regressed),'adjustment_review_stale')
            finally:
                current['updated_at']=stamp
            from verify_refund_website import verify_refund_website
            with db.transaction(force_rollback=True):
                verify_refund_website(db,authorized,current['id'],p['account_id'],
                    'bd000000-0000-4000-8000-000000000001',review_read=read)
            rejected(lambda:authorized(statement,values,aal='aal1'),'admin_mfa_required')
            rejected(lambda:authorized(statement,values,actor=p['account_id']),'admin_required')
            db.execute("create function public.fail_review_audit_probe() returns trigger language plpgsql as $$begin raise exception 'review_audit_failure';end$$")
            db.execute("create trigger review_audit_probe before insert on public.editorlm_admin_audit for each row when (new.action like 'adjustment_evidence_review:%') execute function public.fail_review_audit_probe()")
            try:
                rejected(lambda:authorized(statement,values),'review_audit_failure')
                assert scalar('select count(*) from editorlm_private.adjustment_reviewed_observations')==0
                assert authorized(operation,values)=={'state':'not_confirmed'}
                assert snapshot()==before
                assert scalar("select resolved_at is null from public.editorlm_incidents where operation_key=%s",('payment-adjustment:sandbox:'+current['id'],))
            finally:
                db.execute('drop trigger review_audit_probe on public.editorlm_admin_audit')
                db.execute('drop function public.fail_review_audit_probe()')
            result=authorized(statement,values)
            assert result['financial_review_required'] and snapshot()==before
            assert authorized(operation,values)=={'state':'committed','result':result}
            assert authorized(statement,values)==result
            history=authorized('select public.admin_get_editorlm_adjustment_evidence(%s,%s,0,30)',('sandbox',current['id']))
            assert history['rows'][0]['accepted'] and history['rows'][0]['id']==read
            rejected(lambda:authorized(statement,values[:-1]+('Changed reason',)),'action_conflict')
            assert scalar('select projection from editorlm_private.payment_adjustment_observations where adjustment_id=%s',(current['id'],))==original
            assert scalar('select projection from editorlm_private.effective_adjustment_observations where adjustment_id=%s',(current['id'],))==p['projection']
            assert scalar('select count(*) from editorlm_private.adjustment_observation_versions where adjustment_id=%s',(current['id'],))==2
            for change in ('update editorlm_private.adjustment_reviewed_observations set projection=projection',
                           'delete from editorlm_private.adjustment_reviewed_observations','truncate editorlm_private.adjustment_reviewed_observations'):
                rejected(lambda:db.execute(change),'payment_evidence_immutable')
            # The original timestamp now has two legitimate historical hashes.
            # A new decision must bind to the accepted hash, not the first row.
            quote=authorized("select public.admin_preview_editorlm_refund('sandbox',%s,'cancel_unused')",(current['id'],))
            decision=authorized("select public.admin_decide_editorlm_refund('sandbox',%s,'cancel_unused',%s,%s,'Reviewed refund')",
                (current['id'],quote['preview_sha256'],str(uuid4())))
            assert decision['result']['state']=='done'
            assert scalar("select editorlm_private.refund_decision_current('sandbox',%s)",(current['id'],))
            assert scalar('select observation_sha256 from editorlm_private.refund_credit_decisions where adjustment_id=%s',(current['id'],))==p['projection_sha256']
            assert scalar('select bool_and(editorlm_private.adjustment_conflict_reviewed(environment,event_id)) '
                "from editorlm_private.adjustment_read_evidence where result->>'error_code'='payment_adjustment_observation_conflict'")
            approved_snapshot=snapshot()
            enqueue();assert worker.process_one()=='processed'
            assert snapshot()==approved_snapshot
            # Subsequent contradictory money cannot be cleared by replaying the
            # old acceptance receipt, or rewrite the earlier refund decision.
            amount(int(current['totals']['total'])+1)
            enqueue();assert worker.process_one()=='attention'
            assert authorized(statement,values)==result
            assert scalar("select resolved_at is null from public.editorlm_incidents where operation_key=%s",('payment-adjustment:sandbox:'+current['id'],))
            newer=fresh();np=preview(newer)
            stale=args(newer,np)
            newest=fresh()
            rejected(lambda:authorized(statement,stale),'adjustment_review_stale')
            np=preview(newest)
            result=authorized(statement,args(newest,np))
            assert result['financial_review_required'] and snapshot()==approved_snapshot
            assert not scalar("select editorlm_private.refund_decision_current('sandbox',%s)",(current['id'],))
            assert scalar('select state from editorlm_private.refund_credit_work where purchase_id=%s',(np['purchase_id'],))=='attention'
            assert scalar('select editorlm_private.apply_purchase_refunds(%s)',(np['purchase_id'],))['state']=='attention'
            assert snapshot()==approved_snapshot
            # Dispute evidence reopens only its hold and cannot debit credits
            # during acceptance or reactivate a suspended identity.
            from verify_refund_corrections import verify_refund_corrections
            verify_refund_corrections(db,current,worker,store,enqueue,snapshot,authorized,fresh,amount)
            current['action']='chargeback_warning'
            enqueue();assert worker.process_one()=='attention'
            warning=fresh();wp=preview(warning)
            wr=authorized(statement,args(warning,wp))
            assert wr['account_status']=='suspended' and wr['financial_review_required']
            assert scalar('select count(*) from editorlm_private.payment_dispute_holds where resolved_at is null and adjustment_id=%s',(current['id'],))==1
            assert snapshot()==approved_snapshot
            for role in ('anon','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
                for function in ('admin_preview_editorlm_adjustment_review(text,text,uuid)',
                    'admin_accept_editorlm_adjustment_evidence(text,text,uuid,text,uuid,text)',
                    'admin_get_editorlm_adjustment_review_operation(text,text,uuid,text,uuid,text)'):
                    assert not scalar('select has_function_privilege(%s,%s,\'EXECUTE\')',(role,'public.'+function))
            print('PASS fresh MFA evidence review retains both historical hashes, rolls back final audit failure, replays exactly, supports new refund decisions, preserves changed decisions for financial review and reinstates dispute holds without credit mutation')
    finally:
        current.clear();current.update(saved)
