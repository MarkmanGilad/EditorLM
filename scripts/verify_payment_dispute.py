"""Verified dispute evidence suspends access atomically, preserving held work."""
from copy import deepcopy
import json
from uuid import uuid4

ADMIN = 'bd000000-0000-4000-8000-000000000001'


def verify_payment_dispute(db, owner, current, worker, store, enqueue, snapshot):
    saved = deepcopy(current)
    def scalar(statement, args=()):
        return db.execute(statement, args).fetchone()[0]
    def authorized(statement, args=(), actor=ADMIN, role='authenticated'):
        with db.transaction():
            db.execute('set local role ' + role)
            db.execute("select set_config('request.jwt.claims',%s,true)", (json.dumps(dict(sub=str(actor),role=role,aal='aal2')),))
            result = scalar(statement,args)
            db.execute('reset role')
            return result
    def rejected(statement,args,error,**kwargs):
        try:
            authorized(statement,args,**kwargs)
        except Exception as caught:
            assert error in str(caught), str(caught)
        else:
            raise AssertionError('Disputed account accepted forbidden action')
    try:
        with db.transaction(force_rollback=True):
            for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
                assert not scalar("select has_table_privilege(%s,'editorlm_private.payment_dispute_holds','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')",(role,))
                assert not scalar("select has_function_privilege(%s,'editorlm_private.observe_payment_dispute()','EXECUTE')",(role,))
            db.execute('update public.embedding_service_config set provider_paused=false')
            authorized("select public.admin_put_editorlm_credit_rate('embedding','text-embedding-3-large','10',true,0,%s,'Dispute work fixture')",(str(uuid4()),))
            request = str(uuid4())
            held = authorized('select public.reserve_embedding_request(%s,%s,100000,1,%s)', (owner,request,'c'*64), actor=owner,role='service_role')
            authorized('select public.begin_embedding_dispatch(%s,%s,%s)', (owner,request,held['attempt_id']),actor=owner,role='service_role')
            before = snapshot()
            current.update(id='adj_'+uuid4().hex[:26],action='chargeback_warning',status='approved',updated_at='2026-10-10T05:00:00Z')
            event = enqueue(); job = deepcopy(store.job)
            db.execute("create function public.fail_dispute_receipt_probe() returns trigger language plpgsql as $$ begin raise exception 'dispute_receipt_failure'; end $$")
            db.execute('create trigger dispute_receipt_probe after insert on editorlm_private.payment_adjustment_receipts for each row execute function public.fail_dispute_receipt_probe()')
            try:
                assert worker.process_one() == 'uncertain' and 'dispute_receipt_failure' in store.last_error
                assert scalar('select status from public.editorlm_accounts where id=%s',(owner,)) == 'active'
                assert scalar('select count(*) from editorlm_private.payment_dispute_holds') == 0
                assert snapshot() == before
            finally:
                db.execute('drop trigger dispute_receipt_probe on editorlm_private.payment_adjustment_receipts')
                db.execute('drop function public.fail_dispute_receipt_probe()')
            store.job = job; store.lost = True
            assert worker.process_one() == 'uncertain'
            assert scalar('select status from public.editorlm_accounts where id=%s',(owner,)) == 'suspended'
            assert snapshot() == before
            assert scalar('select count(*) from editorlm_private.payment_dispute_holds where account_id=%s and resolved_at is null',(owner,)) == 1
            args = deepcopy(store.arguments)
            receipt = store.call('record_adjustment',*args)
            assert receipt['outcome'] == 'attention' and store.call('record_adjustment',*args) == receipt
            rejected('select public.admin_set_editorlm_account_access(%s,%s,%s,%s)',
                     (owner,'reactivate',str(uuid4()),'Cannot bypass dispute review'),'payment_dispute_review_required')
            rejected('select public.reserve_embedding_request(%s,%s,100000,1,%s)',
                     (owner,str(uuid4()),'d'*64),'account_inactive',actor=owner,role='service_role')
            authorized("select public.complete_embedding_request(%s,%s,%s,70000,'measured')",(owner,request,held['attempt_id']),actor=owner,role='service_role')
            assert scalar('select reserved_tokens from public.embedding_entitlements where account_id=%s',(owner,)) == 0
            after_work = snapshot()
            # A late warning version is retained without replacing its hold.
            current.update(updated_at='2026-10-10T04:30:00Z'); enqueue()
            assert worker.process_one() == 'processed'
            assert scalar("select to_char(observed_at at time zone 'UTC','HH24:MI') from editorlm_private.payment_dispute_holds where adjustment_id=%s",(current['id'],)) == '05:00'
            # Provider reversal is evidence, never an automatic reactivation or grant.
            current.update(id='adj_'+uuid4().hex[:26],action='chargeback_warning_reverse',updated_at='2026-10-10T06:00:00Z'); enqueue()
            assert worker.process_one() == 'attention'
            assert scalar('select status from public.editorlm_accounts where id=%s',(owner,)) == 'suspended' and snapshot() == after_work
            assert scalar("select count(*) from public.editorlm_incidents where account_id=%s and operation_key like 'payment-dispute:%%' and resolved_at is null",(owner,)) == 2
            # Closed identities retain their state even when a new dispute arrives.
            db.execute("update public.editorlm_accounts set status='closing' where id=%s",(owner,))
            current.update(id='adj_'+uuid4().hex[:26],action='chargeback_warning',updated_at='2026-10-10T07:00:00Z'); enqueue()
            assert worker.process_one() == 'attention'
            assert scalar('select status from public.editorlm_accounts where id=%s',(owner,)) == 'closing' and snapshot() == after_work
        current.clear(); current.update(saved)
        from verify_chargeback_credits import verify_chargeback_credits
        verify_chargeback_credits(db,owner,current,worker,store,enqueue,authorized,rejected)
        from verify_refund_reversal import verify_refund_reversal
        verify_refund_reversal(db,owner,current,worker,store,enqueue,authorized,rejected)
        with db.transaction(force_rollback=True):
            db.execute("update public.editorlm_accounts set status='deleted',deleted_at=clock_timestamp() where id=%s", (owner,))
            before = snapshot()
            current.update(id='adj_'+uuid4().hex[:26],action='chargeback',updated_at='2026-10-10T08:00:00Z'); enqueue()
            assert worker.process_one() == 'attention'
            assert scalar('select status from public.editorlm_accounts where id=%s',(owner,)) == 'deleted' and snapshot() == before
        with db.transaction(force_rollback=True):
            current.update(id='adj_'+uuid4().hex[:26],customer_id='ctm_'+'z'*26)
            enqueue()
            assert worker.process_one() == 'attention'
            assert scalar('select status from public.editorlm_accounts where id=%s',(owner,)) == 'active'
            assert scalar('select count(*) from editorlm_private.payment_dispute_holds') == 0
        print('PASS verified dispute atomically suspends new access, survives lost receipts, preserves sent work and never reactivates on reversal or revives deleted accounts')
    finally:
        current.clear(); current.update(saved)
