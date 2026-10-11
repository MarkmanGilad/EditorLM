"""Append-only financial corrections preserve source funding and prior choices."""
from copy import deepcopy
import json
from uuid import uuid4


def verify_refund_corrections(db,current,worker,store,enqueue,snapshot,authorized,fresh,set_amount):
    def scalar(statement,args=()):
        return db.execute(statement,args).fetchone()[0]
    def rejected(fn,code):
        try:
            with db.transaction():
                fn()
        except Exception as error:
            assert code in str(error),str(error)
        else:
            raise AssertionError('invalid correction accepted: '+code)
    preview_sql='select public.admin_preview_editorlm_refund_correction(%s,%s)'
    apply_sql='select public.admin_correct_editorlm_refund(%s,%s,%s,%s,%s)'
    receipt_sql='select public.admin_get_editorlm_refund_correction_operation(%s,%s,%s,%s,%s)'
    history_sql='select public.admin_get_editorlm_refund_correction_history(%s,%s,%s,%s)'
    def history(offset=0,limit=30):
        return authorized(history_sql,('sandbox',current['id'],offset,limit))
    def preview():
        return authorized(preview_sql,('sandbox',current['id']))
    def args(p):
        return ('sandbox',current['id'],p['preview_sha256'],str(uuid4()),'Verified financial correction')
    def accept_changed():
        read=fresh()
        p=authorized('select public.admin_preview_editorlm_adjustment_review(%s,%s,%s)',('sandbox',current['id'],read))
        return authorized('select public.admin_accept_editorlm_adjustment_evidence(%s,%s,%s,%s,%s,%s)',
            ('sandbox',current['id'],read,p['preview_sha256'],str(uuid4()),'Accept changed financial evidence'))
    saved=deepcopy(current)
    try:
        with db.transaction(force_rollback=True):
            p=preview();values=args(p)
            original=scalar('select to_jsonb(d) from editorlm_private.refund_credit_decisions d where adjustment_id=%s',(current['id'],))
            before=snapshot()
            from verify_refund_website import verify_refund_website
            with db.transaction(force_rollback=True):
                verify_refund_website(db,authorized,current['id'],p['account_id'],
                    'bd000000-0000-4000-8000-000000000001',correcting=True)
            assert int(p['net_refund_minor'])==int(current['totals']['total']) and p['choice']=='cancel_unused'
            rejected(lambda:authorized(apply_sql,values,aal='aal1'),'admin_mfa_required')
            rejected(lambda:authorized(apply_sql,values,actor=p['account_id']),'admin_required')
            with db.transaction(force_rollback=True):
                fresh()
                rejected(lambda:authorized(apply_sql,values),'refund_preview_changed')
            # Simulate a stopped operator clock interval using only disposable
            # fixture data; PostgreSQL restores the trigger and rows on rollback.
            with db.transaction(force_rollback=True):
                db.execute('alter table editorlm_private.adjustment_read_evidence disable trigger adjustment_read_immutable')
                db.execute("update editorlm_private.adjustment_read_evidence set recorded_at=recorded_at-interval '6 minutes'")
                rejected(lambda:preview(),'adjustment_fresh_read_required')
                rejected(lambda:authorized(apply_sql,values),'adjustment_fresh_read_required')
            db.execute("create function public.fail_correction_probe() returns trigger language plpgsql as $$begin raise exception 'correction_audit_failure';end$$")
            db.execute("create trigger correction_probe before insert on public.editorlm_admin_audit for each row when (new.action like 'refund_correction:%') execute function public.fail_correction_probe()")
            try:
                rejected(lambda:authorized(apply_sql,values),'correction_audit_failure')
                assert snapshot()==before
                assert scalar('select count(*) from editorlm_private.refund_credit_corrections')==0
                assert scalar('select count(*) from editorlm_private.refund_correction_evidence')==0
                assert authorized(receipt_sql,values)=={'state':'not_confirmed'}
            finally:
                db.execute('drop trigger correction_probe on public.editorlm_admin_audit')
                db.execute('drop function public.fail_correction_probe()')
            result=authorized(apply_sql,values)
            assert result['result']['state']=='done' and int(result['result']['cancelled_units'])>0
            assert authorized(receipt_sql,values)=={'state':'committed','result':result}
            h=history()
            assert h['total']==1 and h['rows'][0]['action_id']==values[3]
            assert h['rows'][0]['confirmed_result']==result['result'] and h['work_state']=='done'
            assert h['original_refund_minor']==str(original['refund_minor']) and h['effective_refund_minor']==p['net_refund_minor']
            assert history(1)['rows']==[]
            for offset,limit in ((-1,30),(0,31),(None,30),(0,0)):
                rejected(lambda:history(offset,limit),'refund_review_invalid')
            # Retention of annual audit logs cannot erase the permanent receipt.
            with db.transaction(force_rollback=True):
                db.execute('delete from public.editorlm_admin_audit where operation_key=%s',('billing:'+values[3],))
                assert history()==h
            after=snapshot()
            assert authorized(apply_sql,values)==result and snapshot()==after
            assert scalar('select to_jsonb(d) from editorlm_private.refund_credit_decisions d where adjustment_id=%s',(current['id'],))==original
            assert scalar('select editorlm_private.refund_effective_minor(%s)',(original['action_id'],))==int(p['net_refund_minor'])
            assert scalar("select editorlm_private.refund_decision_current('sandbox',%s)",(current['id'],))
            rejected(lambda:preview(),'refund_correction_not_needed')
            for table in ('refund_credit_corrections','refund_correction_evidence'):
                rejected(lambda:db.execute('delete from editorlm_private.'+table),'payment_evidence_immutable')
            rejected(lambda:db.execute('truncate editorlm_private.refund_credit_corrections,editorlm_private.refund_correction_evidence'),'payment_evidence_immutable')
            rejected(lambda:db.execute('update editorlm_private.refund_credit_corrections set net_refund_minor=0'),'payment_evidence_immutable')
            rejected(lambda:authorized(apply_sql,values[:-1]+('Other reason',)),'action_conflict')
            # A keep decision cannot silently become cancel_unused during a
            # correction; the changed financial net affects no source balance.
            working=deepcopy(current)
            try:
                with db.transaction(force_rollback=True):
                    owner=p['account_id']
                    def service(statement,parameters):
                        with db.transaction():
                            db.execute('set local role service_role')
                            db.execute("select set_config('request.jwt.claims',%s,true)",
                                (json.dumps(dict(sub=owner,role='service_role')),))
                            answer=scalar(statement,parameters)
                            db.execute('reset role')
                            return answer
                    db.execute('update public.embedding_service_config set provider_paused=false')
                    authorized("select public.admin_put_editorlm_credit_rate('embedding','text-embedding-3-large','10',true,0,%s,'Correction hold fixture')",(str(uuid4()),))
                    request=str(uuid4())
                    held=service('select public.reserve_embedding_request(%s,%s,100000,1,%s)',(owner,request,'a'*64))
                    service('select public.begin_embedding_dispatch(%s,%s,%s)',(owner,request,held['attempt_id']))
                    set_amount(int(current['totals']['total'])-1);enqueue();assert worker.process_one()=='attention'
                    accept_changed();waiting=preview()
                    wr=authorized(apply_sql,args(waiting))
                    assert wr['result']['state']=='waiting_for_holds' and wr['result']['restored_units']=='0'
                    service("select public.complete_embedding_request(%s,%s,%s,70000,'measured')",(owner,request,held['attempt_id']))
                    scalar('select editorlm_private.apply_due_refunds(25)')
                    assert scalar('select state from editorlm_private.refund_credit_work where purchase_id=%s',(waiting['purchase_id'],))=='done'
                    assert scalar('select sum(restored_units) from editorlm_private.refund_credit_effects where purchase_id=%s '
                        'and basis_sha256=editorlm_private.refund_basis(%s)',(waiting['purchase_id'],waiting['purchase_id']))>0
                    h=history()
                    assert h['work_state']=='done' and h['rows'][0]['confirmed_result']['state']=='waiting_for_holds'
                    assert h['total']==2 and history(0,1)['rows']==h['rows'][:1] and history(1,1)['rows']==h['rows'][1:]
            finally:
                current.clear();current.update(working)
            try:
                with db.transaction(force_rollback=True):
                    current.update(id='adj_'+uuid4().hex[:26],action='refund',status='approved')
                    set_amount(100);enqueue();assert worker.process_one()=='attention'
                    keep_quote=authorized("select public.admin_preview_editorlm_refund('sandbox',%s,'keep')",(current['id'],))
                    authorized("select public.admin_decide_editorlm_refund('sandbox',%s,'keep',%s,%s,'Keep original credits')",
                        (current['id'],keep_quote['preview_sha256'],str(uuid4())))
                    kept=snapshot()
                    set_amount(50);enqueue();assert worker.process_one()=='attention'
                    accept_changed();keep=preview()
                    assert keep['choice']=='keep' and keep['net_refund_minor']=='50'
                    kr=authorized(apply_sql,args(keep))
                    assert kr['result']['cancelled_units']==kr['result']['restored_units']=='0'
                    assert snapshot()==kept
                    assert scalar('select choice from editorlm_private.refund_credit_decisions where adjustment_id=%s',(current['id'],))=='keep'
            finally:
                current.clear();current.update(working)
            # Recompute a known chargeback/reversal chain from fresh reads of
            # both IDs; retain the first reversal amount in its immutable row.
            try:
                with db.transaction(force_rollback=True):
                    current.update(id='adj_'+uuid4().hex[:26],action='chargeback',status='approved')
                    set_amount(200);enqueue();assert worker.process_one() in ('attention','processed')
                    root=deepcopy(current)
                    current.update(id='adj_'+uuid4().hex[:26],action='chargeback_reverse')
                    set_amount(50);enqueue();assert worker.process_one()=='attention'
                    reverse_id=current['id']
                    rq=authorized('select public.admin_preview_editorlm_refund_reversal(%s,%s,%s)',('sandbox',root['id'],reverse_id))
                    authorized('select public.admin_reverse_editorlm_refund(%s,%s,%s,%s,%s,%s)',
                        ('sandbox',root['id'],reverse_id,rq['preview_sha256'],str(uuid4()),'Initial partial reversal'))
                    set_amount(75);enqueue();assert worker.process_one()=='attention'
                    accept_changed()
                    current.clear();current.update(root);fresh()
                    chain=preview()
                    assert chain['previous_refund_minor']=='150' and chain['net_refund_minor']=='125' and len(chain['evidence'])==2
                    cr=authorized(apply_sql,args(chain))
                    assert cr['result']['state']=='done' and int(cr['result']['restored_units'])>0
                    assert scalar('select reversal_minor from editorlm_private.refund_credit_reversals where adjustment_id=%s',(reverse_id,))==50
                    assert scalar('select status from public.editorlm_accounts where id=%s',(chain['account_id'],))=='suspended'
                    current.update(id='adj_'+uuid4().hex[:26],action='chargeback_reverse')
                    set_amount(25);enqueue();assert worker.process_one()=='attention'
                    rq=authorized('select public.admin_preview_editorlm_refund_reversal(%s,%s,%s)',('sandbox',root['id'],current['id']))
                    assert rq['remaining_minor']=='125'
                    authorized('select public.admin_reverse_editorlm_refund(%s,%s,%s,%s,%s,%s)',
                        ('sandbox',root['id'],current['id'],rq['preview_sha256'],str(uuid4()),'Later independent reversal'))
                    assert scalar('select editorlm_private.refund_effective_minor(%s)',(chain['original_action'],))==100
                    assert scalar("select editorlm_private.refund_decision_current('sandbox',%s)",(root['id'],))
            finally:
                current.clear();current.update(working)
            # A downward correction restores only this purchase's existing,
            # unexpired refunded credits, preserving the original decision.
            amount=max(0,int(current['totals']['total'])-10)
            set_amount(amount);enqueue();assert worker.process_one()=='attention'
            accept_changed();down=preview();down_args=args(down)
            for closed in ('expired','closing'):
                with db.transaction(force_rollback=True):
                    if closed=='expired':
                        db.execute("update editorlm_private.paid_credit_allocations set expires_at=now()-interval '1 second' where environment='sandbox' and transaction_id=%s",(current['transaction_id'],))
                    else:
                        db.execute("update public.editorlm_accounts set status='closing' where id=%s",(down['account_id'],))
                    closed_quote=preview()
                    closed_result=authorized(apply_sql,args(closed_quote))
                    assert closed_result['result']['restored_units']=='0' and int(closed_result['result']['forfeited_units'])>0
            restored=authorized(apply_sql,down_args)
            assert restored['result']['state']=='done' and int(restored['result']['restored_units'])>0
            assert scalar('select to_jsonb(d) from editorlm_private.refund_credit_decisions d where adjustment_id=%s',(current['id'],))==original
            assert scalar('select editorlm_private.refund_effective_minor(%s)',(original['action_id'],))==amount
            # A normal full reversal after a correction uses the corrected
            # principal and cannot subtract an already-included reversal twice.
            current.update(status='reversed',updated_at='2026-10-10T05:00:00Z')
            enqueue();assert worker.process_one()=='attention'
            reverse=authorized('select public.admin_preview_editorlm_refund_reversal(%s,%s,%s)',('sandbox',current['id'],current['id']))
            assert int(reverse['reversal_minor'])==amount
            reverse_result=authorized('select public.admin_reverse_editorlm_refund(%s,%s,%s,%s,%s,%s)',
                ('sandbox',current['id'],current['id'],reverse['preview_sha256'],str(uuid4()),'Reversal after correction'))
            assert reverse_result['result']['state']=='done'
            assert scalar('select editorlm_private.refund_effective_minor(%s)',(original['action_id'],))==0
            assert scalar("select editorlm_private.refund_decision_current('sandbox',%s)",(current['id'],))
            for role in ('anon','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
                for function in ('admin_preview_editorlm_refund_correction(text,text)',
                    'admin_get_editorlm_refund_correction_history(text,text,integer,integer)',
                    'admin_correct_editorlm_refund(text,text,text,uuid,text)','admin_get_editorlm_refund_correction_operation(text,text,text,uuid,text)'):
                    assert not scalar('select has_function_privilege(%s,%s,\'EXECUTE\')',(role,'public.'+function))
            print('PASS append-only correction increases/decreases source-only credit removal, preserves decisions, rejects stale/expired proof, rolls back final audit failure, recovers exact receipts and supports later full reversal without reviving expired or closing credit')
    finally:
        current.clear();current.update(saved)
