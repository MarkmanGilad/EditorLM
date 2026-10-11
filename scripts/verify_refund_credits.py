"""Approved refund decisions against real local allocations and reservations."""
import json
from uuid import uuid4

from psycopg.types.json import Jsonb
from refund_admin import RefundAdmin

ADMIN = 'bd000000-0000-4000-8000-000000000001'


def verify_refund_credits(db, purchase, adjustment, record_next):
    owner = db.execute('select account_id from editorlm_private.settled_purchases where id=%s', (purchase,)).fetchone()[0]
    def scalar(statement, args=()):
        return db.execute(statement, args).fetchone()[0]

    def authorized(statement, args=(), actor=ADMIN, aal='aal2', role='authenticated'):
        with db.transaction():
            db.execute('set local role ' + role)  # role is a fixed fixture choice
            db.execute("select set_config('request.jwt.claims',%s,true)", (json.dumps(dict(sub=str(actor), role=role, aal=aal)),))
            result = scalar(statement, args)
            db.execute('reset role')
            return result

    def reject(statement, args, error, **claims):
        try:
            authorized(statement, args, **claims)
        except Exception as caught:
            assert error in str(caught), str(caught)
        else:
            raise AssertionError('refund decision should have failed: ' + error)

    preview_sql = 'select public.admin_preview_editorlm_refund(%s,%s,%s)'
    decide_sql = 'select public.admin_decide_editorlm_refund(%s,%s,%s,%s,%s,%s)'
    receipt_sql = 'select public.admin_get_editorlm_refund_operation(%s,%s,%s,%s,%s,%s)'
    queue_sql = 'select public.admin_get_editorlm_refund_queue(%s,%s,%s)'
    class LocalAdminGateway:
        ledger_unit = 'microcredits'
        def _rpc(self, name, token, args):
            assert token == 'local-admin-probe'
            if name == 'admin_get_editorlm_refund_queue':
                return authorized(queue_sql, (args['p_environment'], args['p_offset'], args['p_limit']))
            assert name == 'admin_preview_editorlm_refund'
            return authorized(preview_sql, (args['p_environment'], args['p_adjustment'], args['p_choice']))
    reader = RefundAdmin(LocalAdminGateway())
    def preview(adj=adjustment, choice='cancel_unused'):
        return authorized(preview_sql, ('sandbox', adj, choice))

    def decide(adj=adjustment, choice='cancel_unused'):
        quote = preview(adj, choice)
        return authorized(decide_sql, ('sandbox', adj, choice, quote['preview_sha256'], str(uuid4()), 'Approved credit disposition'))

    def cancelled():
        return scalar('select coalesce(sum(cancelled_units),0) from editorlm_private.refund_credit_effects where purchase_id=%s', (purchase,))

    def gift():
        return authorized("select public.admin_grant_editorlm_credits(%s,'7',clock_timestamp()+interval '1 day',%s,'Independent gift')", (owner, str(uuid4())))

    def other_sources():
        return scalar("select jsonb_build_object('free',(select jsonb_agg(to_jsonb(f) order by id) from public.editorlm_free_allocations f where account_id=%s),"
                      "'paid',(select jsonb_agg(to_jsonb(a) order by id) from editorlm_private.paid_credit_allocations a where account_id=%s and transaction_id<>(select transaction_id from editorlm_private.settled_purchases where id=%s)))", (owner, owner, purchase))

    reject(preview_sql, ('sandbox', adjustment, 'cancel_unused'), 'admin_mfa_required', aal='aal1')
    reject(preview_sql, ('sandbox', adjustment, 'cancel_unused'), 'admin_required', actor=owner)
    reject(queue_sql, ('sandbox', 0, 50), 'admin_mfa_required', aal='aal1')
    reject(queue_sql, ('sandbox', 0, 50), 'admin_required', actor=owner)
    reject(queue_sql, ('sandbox', -1, 50), 'refund_review_invalid')
    initial_queue = reader.list('local-admin-probe', 'sandbox')
    row = next(row for row in initial_queue['rows'] if row['adjustment_id'] == adjustment)
    assert row['decision'] is None and not row['decision_current'] and not row['evidence_conflict']
    assert reader.list('local-admin-probe', 'sandbox', 50)['rows'] == []
    assert reader.list('local-admin-probe', 'live')['rows'] == []
    assert reader.preview('local-admin-probe', 'sandbox', adjustment, 'cancel_unused') == preview()
    for role in ('anon','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
        assert not scalar("select has_function_privilege(%s,'public.admin_decide_editorlm_refund(text,text,text,text,uuid,text)','EXECUTE')", (role,))
        assert not scalar("select has_function_privilege(%s,'public.admin_get_editorlm_refund_queue(text,integer,integer)','EXECUTE')", (role,))

    with db.transaction(force_rollback=True):
        from verify_refund_website import verify_refund_website
        verify_refund_website(db, authorized, adjustment, owner, ADMIN)

    with db.transaction(force_rollback=True):
        before = scalar('select count(*) from public.credit_ledger')
        result = decide(choice='keep')
        assert result['result'] == {'state': 'done', 'cancelled_units': '0'}
        assert scalar('select count(*) from public.credit_ledger') == before and cancelled() == 0
        assert scalar("select editorlm_private.refund_decision_resolved('sandbox',%s)", (adjustment,))
        reviewed = next(row for row in reader.list('local-admin-probe', 'sandbox')['rows'] if row['adjustment_id'] == adjustment)
        assert reviewed['decision']['choice'] == 'keep' and reviewed['decision_current'] and reviewed['work_state'] == 'done'

    with db.transaction(force_rollback=True):
        gift(); unrelated = other_sources()
        quote = preview()
        args = ('sandbox', adjustment, 'cancel_unused', quote['preview_sha256'], str(uuid4()), 'Remove proportional unused credits')
        reject(decide_sql, (*args[:3], 'f'*64, *args[4:]), 'refund_preview_changed')
        before = scalar('select count(*) from public.credit_ledger')
        db.execute("create function public.fail_refund_audit_probe() returns trigger language plpgsql as $$ begin raise exception 'refund_audit_failure'; end $$")
        db.execute('create trigger refund_audit_probe before insert on public.editorlm_admin_audit for each row execute function public.fail_refund_audit_probe()')
        try:
            reject(decide_sql, args, 'refund_audit_failure')
            assert scalar('select count(*) from public.credit_ledger') == before and cancelled() == 0
            assert authorized(receipt_sql, args) == {'state': 'not_confirmed'}
        finally:
            db.execute('drop trigger refund_audit_probe on public.editorlm_admin_audit')
            db.execute('drop function public.fail_refund_audit_probe()')
        saved = authorized(decide_sql, args)
        assert saved['result']['state'] == 'done'
        assert authorized(decide_sql, args) == saved
        assert authorized(receipt_sql, args) == {'state': 'committed', 'result': saved}
        reject(decide_sql, (*args[:5], 'Different reason'), 'action_conflict')
        reject(decide_sql, (*args[:4], str(uuid4()), args[5]), 'refund_already_decided')
        original = sum(int(a['credit_units']) for a in quote['allocations'])
        total_money = int(quote['refund_minor'])
        denominator = int(quote['denominator_minor'])
        assert cancelled() == original * total_money // denominator
        # Exact cumulative target, not repeated rounding of the remaining lot.
        for amount in (233, 333, denominator-total_money-566):
            adj = record_next(amount)
            decide(adj)
            total_money += amount
            assert cancelled() == original * total_money // denominator
        assert cancelled() == original and other_sources() == unrelated
        count = scalar('select count(*) from public.credit_ledger')
        scalar('select editorlm_private.apply_due_refunds(25)')
        assert scalar('select count(*) from public.credit_ledger') == count

    with db.transaction(force_rollback=True):
        db.execute('update public.embedding_service_config set provider_paused=false')
        authorized("select public.admin_put_editorlm_credit_rate('embedding','text-embedding-3-large','10',true,0,%s,'Synthetic refund usage rate')", (str(uuid4()),))
        request = str(uuid4())
        reserve_sql = 'select public.reserve_embedding_request(%s,%s,100000,1,%s)'
        held = authorized(reserve_sql, (owner, request, 'a'*64), actor=owner, role='service_role')
        assert held['should_execute'], held
        quote = preview()
        assert sum(int(a['reserved_units']) for a in quote['allocations']) > 0
        result = decide()
        assert result['result']['state'] == 'waiting_for_holds' and cancelled() == 0
        reject(reserve_sql, (owner, str(uuid4()), 'b'*64), 'refund_credit_pending', actor=owner, role='service_role')
        authorized('select public.begin_embedding_dispatch(%s,%s,%s)', (owner, request, held['attempt_id']), actor=owner, role='service_role')
        authorized("select public.complete_embedding_request(%s,%s,%s,70000,'measured')", (owner, request, held['attempt_id']), actor=owner, role='service_role')
        gift(); unrelated = other_sources()
        scalar('select editorlm_private.apply_due_refunds(25)')
        assert scalar('select state from editorlm_private.refund_credit_work where purchase_id=%s', (purchase,)) == 'done'
        assert cancelled() > 0 and other_sources() == unrelated
        original = sum(int(a['credit_units']) for a in quote['allocations'])
        used = scalar('select sum(used_units) from editorlm_private.paid_credit_allocations where transaction_id=(select transaction_id from editorlm_private.settled_purchases where id=%s)', (purchase,))
        # Two successive targets exceed the remaining source. Read shortfall
        # only at the current immutable decision basis, never sum snapshots.
        decide(record_next(int(quote['denominator_minor'])-int(quote['refund_minor'])-1))
        decide(record_next(1))
        assert cancelled() == original-used and other_sources() == unrelated
        assert scalar('select sum(unavailable_units) from editorlm_private.refund_credit_effects where purchase_id=%s and basis_sha256=editorlm_private.refund_basis(%s)', (purchase,purchase)) == used

    with db.transaction(force_rollback=True):
        db.execute("update public.editorlm_accounts set status='closing' where id=%s", (owner,))
        result = decide()
        assert result['result']['state'] == 'done' and cancelled() > 0
        assert scalar('select status from public.editorlm_accounts where id=%s', (owner,)) == 'closing'

    # A synthetic fresh annual payment whose second monthly allocation has not
    # yet been materialized. Refund consent precedes the real allocator call.
    with db.transaction(force_rollback=True):
        annual, transaction = str(uuid4()), 'txn_' + uuid4().hex[:26]
        db.execute("with sampled as materialized (select clock_timestamp()-interval '40 days' as at) "
            "insert into editorlm_private.settled_purchases(id,intent_id,charge_kind,offer,account_id,environment,transaction_id,line_id,invoice_id,kind,subscription_id,facts,facts_sha256,evidence_sha256,assignment_id,paid_at,anchor,paid_start,paid_end,disposition) "
            "select %s,intent_id,'upgrade',offer||jsonb_build_object('billing_cycle','year','credit_units','7'),account_id,environment,%s,line_id,invoice_id,kind,subscription_id,"
            "facts||jsonb_build_object('new_cycle_amount_minor','1000'),facts_sha256,evidence_sha256,assignment_id,sampled.at,sampled.at,sampled.at,"
            "editorlm_private.credit_month_boundary(sampled.at,12),disposition from editorlm_private.settled_purchases cross join sampled where id=%s", (annual, transaction, purchase))
        adj = record_next(333, transaction=transaction)
        decide(adj)
        receipt = scalar('select editorlm_private.allocate_paid_purchase_period(%s)', (annual,))
        assert receipt['credit_units'] == 7
        assert scalar('select cancelled_units from editorlm_private.paid_credit_allocations where id=%s', (receipt['allocation_id'],)) == 2
        assert scalar('select editorlm_private.allocate_paid_purchase_period(%s)', (annual,)) == receipt
        for amount, expected in ((333,4),(334,7)):
            decide(record_next(amount, transaction=transaction))
            assert scalar('select cancelled_units from editorlm_private.paid_credit_allocations where id=%s', (receipt['allocation_id'],)) == expected

    print('PASS refund decisions preserve gifts, apply cumulative source-only debits, wait for real holds and cover closing accounts and later annual allocations')
