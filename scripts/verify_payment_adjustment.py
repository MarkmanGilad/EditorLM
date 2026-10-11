"""Restricted worker/SQL adjustment evidence, rollback and exact replay."""
from copy import deepcopy
from uuid import uuid4

import httpx
from psycopg import sql
from psycopg.types.json import Jsonb

from paddle_api import PaddleAPI
from payment_store import PaymentStoreFault
from payment_worker import PaymentWorker
from test_paddle_adjustment import adjustment


def verify_payment_adjustment(db, configuration, transaction):
    from verify_adjustment_scan import verify_adjustment_scan
    verify_adjustment_scan(db,configuration,transaction)
    with db.transaction(force_rollback=True):
        owner, purchase = db.execute('select account_id,id from editorlm_private.settled_purchases where environment=%s and transaction_id=%s',
                                    ('sandbox', transaction['id'])).fetchone()
        current = adjustment() | dict(transaction_id=transaction['id'], customer_id=transaction['customer_id'],
                                     subscription_id=transaction['subscription_id'], status='pending_approval')
        current['items'][0]['item_id'] = transaction['details']['line_items'][0]['id']
        calls = []
        def provider(request):
            assert request.method == 'GET' and request.url.host == 'sandbox-api.paddle.com'
            assert request.url.path == '/adjustments' and request.url.params['id'] == current['id']
            calls.append(request)
            return httpx.Response(200, json={'data': [deepcopy(current)], 'meta': {'pagination':
                {'has_more': False, 'per_page': 30, 'next': ''}}})

        class Store:
            target = configuration.target
            job = None
            lost = False
            last_error = None
            arguments = None

            def call(self, method, *args):
                if method == 'claim':
                    job, self.job = self.job, None
                    return job
                assert method in ('record_adjustment', 'finish')
                if method == 'record_adjustment':
                    self.arguments = deepcopy(args)
                try:
                    with db.transaction():
                        db.execute('set local role editorlm_payment_worker')
                        values = [Jsonb(self.target)] + [Jsonb(value) if isinstance(value, dict) else value for value in args]
                        statement = sql.SQL('select editorlm_payments.{}({})').format(sql.Identifier(method),
                            sql.SQL(',').join(sql.Placeholder() for _ in values))
                        result = db.execute(statement, values).fetchone()[0]
                        db.execute('reset role')
                except Exception as error:
                    self.last_error = str(error)
                    raise PaymentStoreFault() from None
                if self.lost:
                    self.lost = False
                    raise PaymentStoreFault()
                return result

        store = Store()
        api = PaddleAPI(configuration, transport=httpx.MockTransport(provider))
        worker = PaymentWorker(store, api)
        def snapshot():
            return db.execute("select jsonb_build_object('ledger',(select count(*) from public.credit_ledger),"
                "'entitlement',(select to_jsonb(e) from public.embedding_entitlements e where account_id=%s),"
                "'allocations',(select jsonb_agg(to_jsonb(a) order by id) from editorlm_private.paid_credit_allocations a where account_id=%s))",
                (owner, owner)).fetchone()[0]

        def enqueue():
            event = 'adjustment_probe_' + uuid4().hex
            db.execute("select editorlm_private.receive_payment_event('sandbox',%s,%s,'adjustment.updated','adjustment',%s,clock_timestamp())",
                       (event, 'a'*64, current['id']))
            jobs = db.execute("select to_jsonb(e) from editorlm_private.claim_payment_events('sandbox',%s,100,120) e", (worker.worker_id,)).fetchall()
            store.job = next(job[0] for job in jobs if job[0]['event_id'] == event)
            return event

        def observations():
            return db.execute('select count(*) from editorlm_private.payment_adjustment_observations').fetchone()[0]

        try:
            from verify_adjustment_evidence import verify_adjustment_evidence
            verify_adjustment_evidence(db,current,worker,store,enqueue,snapshot)
            for role in ('anon', 'authenticated', 'service_role', 'editorlm_account_web', 'editorlm_payment_monitor'):
                assert not db.execute("select has_function_privilege(%s,'editorlm_payments.record_adjustment(jsonb,uuid,text,uuid,jsonb,text)','EXECUTE')", (role,)).fetchone()[0]
            before = snapshot()
            event = enqueue()
            job = deepcopy(store.job)
            db.execute("create function public.fail_adjustment_receipt_probe() returns trigger language plpgsql as $$ begin raise exception 'synthetic_adjustment_receipt_failure'; end $$")
            db.execute('create trigger adjustment_receipt_probe after insert on editorlm_private.payment_adjustment_receipts for each row execute function public.fail_adjustment_receipt_probe()')
            try:
                assert worker.process_one() == 'uncertain'
                assert 'synthetic_adjustment_receipt_failure' in store.last_error, store.last_error
                assert observations() == 0 and snapshot() == before
                assert db.execute('select state from editorlm_private.payment_events where event_id=%s', (event,)).fetchone() == ('processing',)
            finally:
                db.execute('drop trigger adjustment_receipt_probe on editorlm_private.payment_adjustment_receipts')
                db.execute('drop function public.fail_adjustment_receipt_probe()')
            store.job = job
            assert worker.process_one() == 'retry', store.last_error
            assert observations() == 1 and snapshot() == before
            current.update(status='approved', updated_at='2026-10-10T03:00:00Z')
            event = enqueue()
            store.lost = True
            assert worker.process_one() == 'uncertain'
            arguments = deepcopy(store.arguments)
            assert observations() == 2 and snapshot() == before
            receipt = store.call('record_adjustment', *arguments)
            assert receipt['outcome'] == 'attention' and receipt['error_code'] == 'payment_adjustment_review_required'
            assert store.call('record_adjustment', *arguments) == receipt
            changed = list(arguments); changed[0] = str(uuid4())
            try:
                store.call('record_adjustment', *changed)
            except PaymentStoreFault:
                assert 'payment_adjustment_receipt_conflict' in store.last_error
            else:
                raise AssertionError('foreign worker replay accepted')
            projection, = db.execute('select projection from editorlm_private.payment_adjustment_observations where purchase_id=%s order by provider_updated_at desc limit 1', (purchase,)).fetchone()
            assert 'reason' not in projection and 'payout_totals' not in projection
            assert db.execute("select account_id from public.editorlm_incidents where operation_key=%s", ('payment-adjustment:sandbox:'+current['id'],)).fetchone() == (owner,)
            from verify_refund_credits import verify_refund_credits
            def record_next(amount, *, transaction=None):
                saved = deepcopy(current)
                try:
                    current.update(id='adj_' + uuid4().hex[:26], status='approved')
                    if transaction is not None:
                        current['transaction_id'] = transaction
                    current['items'][0].update(amount=str(amount), totals=dict(subtotal=str(amount), tax='0', total=str(amount)))
                    current['totals'].update(subtotal=str(amount), tax='0', total=str(amount))
                    enqueue()
                    assert worker.process_one() == 'attention', store.last_error
                    return current['id']
                finally:
                    current.clear(); current.update(saved)
            verify_refund_credits(db, purchase, current['id'], record_next)
            from verify_payment_dispute import verify_payment_dispute
            verify_payment_dispute(db, owner, current, worker, store, enqueue, snapshot)
            # A conflicting version cannot silently overwrite the first one.
            current['status'] = 'reversed'; enqueue()
            assert worker.process_one() == 'attention' and observations() == 2
            assert db.execute('select error_code from editorlm_private.payment_events where event_id=%s', (store.arguments[1],)).fetchone() == ('payment_adjustment_observation_conflict',)
            # Late provider snapshots are retained, never applied over newer facts.
            current.update(status='rejected', updated_at='2026-10-10T02:30:00Z'); enqueue()
            assert worker.process_one() == 'processed' and observations() == 3
            assert db.execute('select projection->>\'status\' from editorlm_private.payment_adjustment_observations order by provider_updated_at desc limit 1').fetchone() == ('approved',)
            current.update(status='reversed', updated_at='2026-10-10T04:00:00Z'); enqueue()
            assert worker.process_one() == 'attention' and observations() == 4
            current.update(id='adj_' + 'f'*26, customer_id='ctm_' + 'f'*26); enqueue()
            assert worker.process_one() == 'attention' and observations() == 4
            assert db.execute('select error_code from editorlm_private.payment_events where event_id=%s', (store.arguments[1],)).fetchone() == ('payment_adjustment_owner_mismatch',)
            assert snapshot() == before and all(request.method == 'GET' for request in calls)
            print('PASS authoritative adjustment reads bind to owned payments, preserve money, retain ordered facts and recover atomic receipts without duplicate effects')
        finally:
            api.close()
