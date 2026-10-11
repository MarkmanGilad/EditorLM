"""Confirmed chargebacks use the existing source-bound refund ledger."""
from copy import deepcopy
from uuid import uuid4


def verify_chargeback_credits(db, owner, current, worker, store, enqueue, authorized, rejected):
    original = deepcopy(current)
    def scalar(statement,args=()):
        return db.execute(statement,args).fetchone()[0]
    purchase, denominator = db.execute("select id,(facts->>'amount_minor')::bigint from editorlm_private.settled_purchases where environment='sandbox' and transaction_id=%s",(current['transaction_id'],)).fetchone()
    def record(amount):
        current.update(id='adj_'+uuid4().hex[:26], action='chargeback',status='approved',type=None,updated_at='2026-10-10T09:00:00Z')
        current['items'][0].update(amount=str(amount),totals=dict(subtotal=str(amount),tax='0',total=str(amount)))
        current['totals'].update(subtotal=str(amount),tax='0',total=str(amount))
        enqueue()
        result = worker.process_one()
        assert result in ('attention','processed'), (result,store.last_error)
        return current['id']
    def cancelled():
        return scalar('select coalesce(sum(cancelled_units),0) from editorlm_private.refund_credit_effects where purchase_id=%s',(purchase,))
    def free():
        return scalar('select jsonb_agg(to_jsonb(f) order by id) from public.editorlm_free_allocations f where account_id=%s',(owner,))
    credit = scalar('select sum(credit_units) from editorlm_private.paid_credit_allocations where environment=%s and transaction_id=%s',('sandbox',current['transaction_id']))
    try:
        with db.transaction(force_rollback=True):
            authorized("select public.admin_grant_editorlm_credits(%s,'7',clock_timestamp()+interval '1 day',%s,'Independent chargeback gift')",(owner,str(uuid4())))
            unrelated = free()
            adjustment = record(100)
            assert cancelled() == credit*100//denominator and free() == unrelated
            decision = db.execute("select actor_id,source,choice from editorlm_private.refund_credit_decisions where adjustment_id=%s",(adjustment,)).fetchone()
            assert decision == (None,'provider_chargeback','cancel_unused')
            rejected('select public.admin_preview_editorlm_refund(%s,%s,%s)',('sandbox',adjustment,'keep'),'refund_approved_evidence_required')
            count = scalar('select count(*) from public.credit_ledger')
            enqueue(); assert worker.process_one() == 'processed'
            assert scalar('select count(*) from public.credit_ledger') == count
            record(denominator-100)
            assert cancelled() == credit and free() == unrelated
            assert scalar('select status from public.editorlm_accounts where id=%s',(owner,)) == 'suspended'
        with db.transaction(force_rollback=True):
            # The inner financial failure rolls back only the debit/decision;
            # verified evidence and the protective suspension stay committed.
            db.execute("create function public.fail_chargeback_debit_probe() returns trigger language plpgsql as $$ begin if new.operation_key like 'paid-refund:%' then raise exception 'chargeback_debit_failure'; end if; return new; end $$")
            db.execute('create trigger chargeback_debit_probe before insert on public.credit_ledger for each row execute function public.fail_chargeback_debit_probe()')
            try:
                adjustment = record(100)
                assert cancelled() == 0
                assert scalar('select count(*) from editorlm_private.refund_credit_decisions where adjustment_id=%s',(adjustment,)) == 0
                assert scalar('select status from public.editorlm_accounts where id=%s',(owner,)) == 'suspended'
            finally:
                db.execute('drop trigger chargeback_debit_probe on public.credit_ledger')
                db.execute('drop function public.fail_chargeback_debit_probe()')
            scalar('select editorlm_private.apply_due_chargebacks(25)')
            assert cancelled() == credit*100//denominator
            assert scalar("select resolved_at is not null from public.editorlm_incidents where operation_key=%s",('paid-review:chargeback:sandbox:'+adjustment,))
            count = scalar('select count(*) from public.credit_ledger')
            scalar('select editorlm_private.apply_due_chargebacks(25)')
            assert scalar('select count(*) from public.credit_ledger') == count
        with db.transaction(force_rollback=True):
            db.execute('update public.embedding_service_config set provider_paused=false')
            authorized("select public.admin_put_editorlm_credit_rate('embedding','text-embedding-3-large','10',true,0,%s,'Chargeback hold fixture')",(str(uuid4()),))
            request = str(uuid4())
            held = authorized('select public.reserve_embedding_request(%s,%s,100000,1,%s)',(owner,request,'e'*64),actor=owner,role='service_role')
            authorized('select public.begin_embedding_dispatch(%s,%s,%s)',(owner,request,held['attempt_id']),actor=owner,role='service_role')
            record(denominator)
            assert cancelled() == 0
            assert scalar('select state from editorlm_private.refund_credit_work where purchase_id=%s',(purchase,)) == 'waiting_for_holds'
            authorized("select public.complete_embedding_request(%s,%s,%s,70000,'measured')",(owner,request,held['attempt_id']),actor=owner,role='service_role')
            scalar('select editorlm_private.apply_due_refunds(25)')
            used = scalar('select sum(used_units) from editorlm_private.paid_credit_allocations where transaction_id=%s',(current['transaction_id'],))
            assert cancelled() == credit-used
            assert scalar('select status from public.editorlm_accounts where id=%s',(owner,)) == 'suspended'
        with db.transaction(force_rollback=True):
            record(denominator+1)
            assert cancelled() == 0
            assert scalar('select status from public.editorlm_accounts where id=%s',(owner,)) == 'suspended'
            assert scalar("select count(*) from public.editorlm_incidents where account_id=%s and code='chargeback_credit_review_required' and resolved_at is null",(owner,)) == 1
        print('PASS confirmed chargebacks debit their original source once, preserve gifts and sent work, retry failed posting and retain contradictory-money holds')
    finally:
        current.clear(); current.update(original)
