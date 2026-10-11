"""Real signed HTTP -> narrow worker -> authoritative mock GET -> SQL credit grant.

Runs only inside the existing disposable-localhost fixture. No provider account,
API credential, user data, deployed service or real money is accessed.
"""
import calendar
from copy import deepcopy
from datetime import timedelta, timezone
import importlib.util
import json
from pathlib import Path
import secrets
import sys
import time
from uuid import uuid4

import httpx
import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from psycopg.types.json import Jsonb

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'gateway' / 'account-service'))
from fastapi.testclient import TestClient
from email_signin import EmailSignIn
from paddle_api import PaddleAPI, PaddleConfiguration
from paddle_checkout import PaddleCheckout
from paddle_payment import iso
from paddle_webhook import PaddleWebhook, WebhookConfiguration, WEBHOOK_PATH
from payment_store import PaymentStore, PaymentStoreFault
from payment_worker import PaymentWorker
from test_auth import FakeProvider
from test_paddle_api import KEY
from test_paddle_payment import evidence
from test_paddle_webhook import SECRET, signature
from web_app import create_app


def verify(db, web_store, purchases, context, target, manage, *, renew=False, ending=False, lost_checkout=False, missed_webhook=False, old_recheck=None):
    track, plan, local_price = str(uuid4()), str(uuid4()), str(uuid4())
    manage('select public.admin_put_editorlm_track(%s,%s,true,true,0,%s,%s)',
           (track, 'Synthetic payment worker', str(uuid4()), 'Synthetic worker track'))
    manage("select public.admin_put_editorlm_credit_plan(%s,%s,%s,'personal','1200','month',1,array[]::text[],true,true,0,%s,%s,'customer','',0)",
           (plan, track, 'Synthetic paid base', str(uuid4()), 'Synthetic worker plan'))
    definition = {'environment': 'sandbox', 'kind': 'base', 'name': 'Synthetic paid base', 'billing_cycle': 'month',
        'amount_minor': '1000', 'credits': '1200', 'is_public': True, 'terms_version': 'purchase-terms-v1',
        'privacy_version': 'purchase-privacy-v1', 'plan_id': plan, 'plan_revision': 1,
        'capability_id': None, 'machine_resource': None, 'storage_gib': None}
    product, price_id, txn_id = ('pro_' + 'b' * 26, 'pri_' + 'b' * 26, 'txn_' + 'b' * 26)
    manage('select public.admin_put_editorlm_sales_price(%s,0,%s,%s,%s)',
           (local_price, Jsonb(definition), str(uuid4()), 'Synthetic worker price'))
    observed = {'environment': 'sandbox', 'product_id': product, 'price_id': price_id, 'product_active': True, 'price_active': True,
        'currency': 'USD', 'amount_minor': '1000', 'tax_mode': 'included', 'billing_cycle': 'month', 'quantity_min': 1, 'quantity_max': 1, 'trial': False}
    db.execute('select editorlm_private.confirm_sales_price(%s,1,%s,%s,%s,%s)', (local_price, product, price_id, Jsonb(observed), 'b' * 64))
    manage('select public.admin_publish_editorlm_sales_price(%s,1,null,true,%s,%s)',
           (local_price, str(uuid4()), 'Synthetic worker publication'))
    quote = purchases.offer(context.access_token, local_price, 1)
    fields = {key: quote[key] for key in ('price_id', 'price_revision', 'policy_revision', 'offer_sha256')}
    fields.update(action_id=str(uuid4()), terms_version=definition['terms_version'], privacy_version=definition['privacy_version'])
    accepted = purchases.accept(context.access_token, fields)
    _, paid, subscription = evidence('base')
    start = db.execute('select clock_timestamp()').fetchone()[0].astimezone(timezone.utc) - timedelta(seconds=1)
    if renew or ending:
        year, month = (start.year - 1, 12) if start.month == 1 else (start.year, start.month - 1)
        start = start.replace(year=year, month=month, day=min(start.day, 27))
    next_year, next_month = (start.year + 1, 1) if start.month == 12 else (start.year, start.month + 1)
    end = start.replace(year=next_year, month=next_month, day=min(start.day, calendar.monthrange(next_year, next_month)[1]))
    paid.update(id=txn_id, billing_period={'starts_at': iso(start), 'ends_at': iso(end)})
    paid['payments'][0]['captured_at'] = iso(start)
    paid['items'][0]['price'].update(id=price_id, product_id=product)
    paid['details']['line_items'][0].update(price_id=price_id, product={'id': product})
    subscription.update(first_billed_at=iso(start), current_billing_period=paid['billing_period'])
    subscription['items'][0]['price'] = deepcopy(paid['items'][0]['price'])
    transactions = {txn_id: paid}
    lifecycle_race = {'inject': False}
    scan_state = {'enabled': missed_webhook, 'windows': [], 'empty': True}
    calls = []
    def provider(request):
        assert request.url.host == 'sandbox-api.paddle.com'
        calls.append((request.method, request.url.path))
        if request.method=='GET' and request.url.path=='/adjustments':
            assert dict(request.url.params)=={'per_page':'30','order_by':'id[ASC]'}
            return httpx.Response(200,json={'data':[],'meta':{'pagination':{'per_page':30,'has_more':False,'next':''}}})
        if request.method == 'GET' and request.url.path == '/transactions':
            if old_recheck is not None and 'customer_id' in request.url.params:
                assert request.url.params['customer_id'] == paid['customer_id']
                assert request.url.params['origin'] == 'api'
                earlier = 'txn_' + 'a' * 26
                rows, more = [], False
                if not scan_state['empty']:
                    if 'after' not in request.url.params:
                        rows, more = [paid | {'id': earlier, 'custom_data': {'unrelated': True}}], True
                    else:
                        assert request.url.params['after'] == earlier
                        rows = [paid]
                        if old_recheck == 'ambiguous':
                            rows.append(paid | {'id': 'txn_' + 'z' * 26})
                return httpx.Response(200, json={'data': rows, 'meta': {'pagination': {'per_page': 30,
                    'has_more': more, 'next': 'https://sandbox-api.paddle.com/transactions?after=' + earlier}}})
            assert request.url.params['status'] == 'completed'
            assert 'origin' not in request.url.params and 'customer_id' not in request.url.params
            scan_state['windows'].append((request.url.params['updated_at[GTE]'], request.url.params['updated_at[LT]']))
            rows = [paid | {'updated_at': iso(start - timedelta(minutes=1))}] if scan_state['enabled'] and 'after' not in request.url.params else []
            return httpx.Response(200, json={'data': rows, 'meta': {'pagination': {'per_page': 30,
                'has_more': bool(rows), 'next': 'https://sandbox-api.paddle.com/transactions?after=' + txn_id}}})
        if request.method == 'GET' and request.url.path == '/prices/' + price_id:
            return httpx.Response(200, json={'data': paid['items'][0]['price']})
        if request.method == 'POST':
            assert request.url.path == '/transactions'
            payload = json.loads(request.content)
            paid['custom_data'] = deepcopy(payload['custom_data'])
            subscription['custom_data'] = deepcopy(payload['custom_data'])
            if lost_checkout:
                raise httpx.ReadTimeout('Synthetic provider created transaction but reply lost')
            return httpx.Response(201, json={'data': paid | {'status': 'draft'}})
        if request.url.path.startswith('/transactions/'):
            return httpx.Response(200, json={'data': transactions[request.url.path.rsplit('/', 1)[1]]})
        assert request.method == 'GET' and request.url.path == '/subscriptions/' + subscription['id']
        if lifecycle_race['inject']:
            lifecycle_race['inject'] = False
            # A concurrent committed subscription write after the read ticket
            # invalidates it; the stale GET must not overwrite that revision.
            db.execute('update editorlm_private.payment_subscriptions set state=state where subscription_id=%s',
                       (subscription['id'],))
        return httpx.Response(200, json={'data': subscription})
    configuration = PaddleConfiguration(target, 'sandbox', KEY)
    api = PaddleAPI(configuration, transport=httpx.MockTransport(provider))
    role = 'payment_probe_' + secrets.token_hex(8)
    db.execute(sql.SQL('create role {} login inherit').format(sql.Identifier(role)))
    try:
        db.execute(sql.SQL('grant editorlm_payment_worker to {}').format(sql.Identifier(role)))
        values = conninfo_to_dict(web_store.dsn) | {'user': role}
        store = PaymentStore(make_conninfo(**values), configuration, local_test=True)
        store_diagnostic = []
        raw_store_call = store.call
        def diagnose_store(action, *args):
            try:
                result = raw_store_call(action, *args)
            except PaymentStoreFault as error:
                store_diagnostic.append((action, repr(error.__context__)))
                del store_diagnostic[:-8]
                raise
            store_diagnostic.append((action, {key: result.get(key) for key in ('event_id','state','outcome','error_code')}
                                     if isinstance(result, dict) else type(result).__name__))
            del store_diagnostic[:-8]
            return result
        store.call = diagnose_store
        store.verify_authority()
        db.execute(sql.SQL('grant select on public.credit_ledger to {}').format(sql.Identifier(role)))
        try:
            try:
                store.verify_authority()
            except ValueError as error:
                assert str(error) == 'payment_worker_authority_invalid'
            else:
                raise AssertionError('overprivileged payment login passed startup')
        finally:
            db.execute(sql.SQL('revoke select on public.credit_ledger from {}').format(sql.Identifier(role)))
        store.verify_authority()
        checkout = PaddleCheckout(web_store, purchases, api)
        ready = checkout.start(context, accepted['id'])
        assert ready['state'] == ('uncertain' if lost_checkout else 'checkout_ready'), ready
        assert calls.count(('POST', '/transactions')) == 1
        def funding():
            return db.execute('select allowance_tokens,(select count(*) from public.credit_ledger where account_id=%s),'
                '(select count(*) from editorlm_private.paid_credit_allocations where account_id=%s) '
                'from public.embedding_entitlements where account_id=%s', (context.user_id, context.user_id, context.user_id)).fetchone()
        assert funding() == (0, 0, 0)
        # Closed checkout cannot prevent settlement of an existing paid transaction.
        db.execute('update public.embedding_service_config set checkout_enabled=false')
        if old_recheck is not None:
            verify_old_recheck(db, store, api, accepted['id'], paid, subscription, funding, scan_state, calls, old_recheck)
            return
        clock = int(time.time())
        inbox_diagnostic = {}
        receive_inbox = web_store.receive_paddle_event
        def diagnose_inbox(*args):
            inbox_diagnostic.clear()
            try:
                result = receive_inbox(*args)
            except Exception as error:
                inbox_diagnostic['error'] = repr(error)
                inbox_diagnostic['context'] = repr(error.__context__)
                raise
            inbox_diagnostic['receipt'] = result
            return result
        web_store.receive_paddle_event = diagnose_inbox
        webhook = PaddleWebhook(web_store, WebhookConfiguration(target, 'sandbox', SECRET), clock=lambda: clock)
        app = create_app(EmailSignIn(web_store, FakeProvider(), b'r' * 32), target.web_origin, paddle_webhook=webhook)
        with TestClient(app, base_url=target.web_origin) as client:
            def deliver(marker, transaction_id=txn_id, event_type='transaction.completed'):
                event = 'evt_' + marker * 26
                raw = json.dumps({'event_id': event, 'notification_id': 'ntf_' + marker * 26,
                    'event_type': event_type, 'occurred_at': iso(start), 'data': {'id': transaction_id}}).encode()
                result = client.post(WEBHOOK_PATH, content=raw, headers={'Content-Type': 'application/json',
                    'Paddle-Signature': signature(raw, timestamp=clock)})
                assert result.status_code == 200, (result.text, inbox_diagnostic)
                return event
            worker = PaymentWorker(store, api)
            original = store.call
            if missed_webhook:
                # Reject invalid pages and stale/foreign authority without
                # advancing the watermark or inserting an inbox job.
                ticket = original('begin_scan', worker.worker_id)
                assert ticket['after'] is None and ticket['since'].startswith('1970-01-01')
                assert original('begin_scan', str(uuid4())) is None
                projection = {'items': [{'id': txn_id, 'updated_at': iso(start - timedelta(minutes=1))}],
                              'after': txn_id, 'evidence_sha256': 'a' * 64}
                for attempt in (projection | {'after': 'txn_' + 'z' * 26},
                                projection | {'items': projection['items'] * 2},
                                projection | {'items': [{'id': txn_id, 'updated_at': ticket['until']}]},
                                projection | {'private': 'must never be stored'}):
                    try:
                        original('finish_scan', worker.worker_id, ticket['token'], attempt)
                    except PaymentStoreFault:
                        pass
                    else:
                        raise AssertionError('invalid scan page accepted')
                try:
                    original('finish_scan', str(uuid4()), ticket['token'], projection)
                except PaymentStoreFault:
                    pass
                else:
                    raise AssertionError('foreign scan lease accepted')
                assert db.execute('select count(*) from editorlm_private.payment_scan_pages').fetchone() == (0,)
                assert db.execute('select count(*) from editorlm_private.payment_events').fetchone() == (0,)
                # A late SQL failure must roll back both evidence and jobs.
                db.execute("create function public.fail_scan_probe() returns trigger language plpgsql as $$ begin raise exception 'synthetic_scan_failure'; end $$")
                db.execute('create trigger scan_probe before insert on editorlm_private.payment_scan_findings for each row execute function public.fail_scan_probe()')
                try:
                    original('finish_scan', worker.worker_id, ticket['token'], projection)
                except PaymentStoreFault:
                    pass
                else:
                    raise AssertionError('scan SQL failure was not injected')
                db.execute('drop trigger scan_probe on editorlm_private.payment_scan_findings')
                db.execute('drop function public.fail_scan_probe()')
                assert db.execute('select count(*) from editorlm_private.payment_scan_pages').fetchone() == (0,)
                assert db.execute('select count(*) from editorlm_private.payment_events').fetchone() == (0,)
                db.execute("update editorlm_private.payment_scans set lease_until=clock_timestamp()-interval '1 second'")
                try:
                    original('finish_scan', worker.worker_id, ticket['token'], projection)
                except PaymentStoreFault:
                    pass
                else:
                    raise AssertionError('expired scan lease accepted')
                # A committed page with a lost reply remains resumable. It
                # has not completed the window, and cannot grant any money.
                saved = {}
                def lose_page(action, *args):
                    result = original(action, *args)
                    if action == 'finish_scan':
                        saved['args'] = args
                        raise PaymentStoreFault()
                    return result
                store.call = lose_page
                assert worker.reconcile_one() == 'scan_uncertain'
                assert saved, 'page must commit before reply loss'
                store.call = original
                assert original('finish_scan', *saved['args']) == {'complete': False, 'items': 1}
                assert db.execute('select after_id,last_success_at from editorlm_private.payment_scans').fetchone() == (txn_id, None)
                assert funding() == (0, 0, 0)
                assert PaymentWorker(store, api).reconcile_one() == 'scan_completed'
                assert scan_state['windows'][0] == scan_state['windows'][1]
                assert db.execute('select last_success_at is not null,after_id from editorlm_private.payment_scans').fetchone() == (True, None)
                first = db.execute("select event_id from editorlm_private.payment_events where event_type='transaction.reconciled'").fetchone()[0]
                assert first.startswith('reconcile_txn_')
                assert db.execute('select count(*) from editorlm_private.payment_deliveries').fetchone() == (0,)
                scan_state['enabled'] = False
            else:
                first = deliver('a')
                assert deliver('a') == first
            # In the missed-webhook scenario the first settlement happens
            # with no signed delivery at all. A real delivery arrives later.
            second = None if missed_webhook else deliver('b')
            if missed_webhook:
                paid['status'] = 'paid'  # List/GET temporarily disagree.
                assert worker.process_one() == 'retry'
                assert funding() == (0, 0, 0)
                assert db.execute('select state,error_code from editorlm_private.payment_events where event_id=%s',
                                  (first,)).fetchone() == ('queued', 'payment_not_completed')
                paid['status'] = 'completed'
                db.execute("update editorlm_private.payment_events set available_at=clock_timestamp()-interval '1 second' where event_id=%s", (first,))
            if lost_checkout:
                recovered = {'lost': False}
                def lose_recovery(action, *args):
                    if action == 'recover_checkout':
                        try:
                            original(action, *args[:4], args[4] | {'account_id': str(uuid4())}, args[5])
                        except PaymentStoreFault:
                            pass
                        else:
                            raise AssertionError('Recovery accepted a foreign owner reference')
                        assert db.execute('select state from editorlm_private.purchase_intents where id=%s',
                                          (accepted['id'],)).fetchone() == ('uncertain',)
                    result = original(action, *args)
                    if action == 'recover_checkout':
                        recovered['lost'] = True
                        raise PaymentStoreFault()
                    return result
                store.call = lose_recovery
                assert worker.process_one() == 'uncertain'
                assert recovered['lost'], 'Recovery must commit before the synthetic reply loss'
                assert funding() == (0, 0, 0)
                assert db.execute('select state,transaction_id from editorlm_private.purchase_intents where id=%s',
                                  (accepted['id'],)).fetchone() == ('checkout_ready', txn_id)
                assert db.execute('select count(*) from editorlm_private.purchase_checkout_receipts where intent_id=%s',
                                  (accepted['id'],)).fetchone() == (2,)
                store.call = original
                db.execute("update editorlm_private.payment_events set lease_until=clock_timestamp()-interval '1 second' where event_id=%s", (first,))
            loss = {'injected': False}
            def lost(action, *args):
                try:
                    result = original(action, *args)
                except PaymentStoreFault as error:
                    cause = error.__context__
                    raise AssertionError('Synthetic SQL probe failed before loss injection: ' +
                        (cause.diag.message_primary + '\n' + (cause.diag.context or '') if isinstance(cause, psycopg.Error) else type(cause).__name__)) from None
                if action == 'settle':
                    loss['injected'] = True
                    raise PaymentStoreFault()
                return result
            store.call = lost
            assert worker.process_one() == 'uncertain'
            assert loss['injected'], 'Settlement must commit before the lost-reply fault is injected'
            first_funding = (0, 0, 0) if renew or ending else (1200000000, 1, 1)
            assert funding() == first_funding, funding()
            assert db.execute('select state from editorlm_private.payment_events where event_id=%s', (first,)).fetchone() == ('processed',)
            store.call = original
            if missed_webhook:
                assert db.execute('select count(*) from editorlm_private.payment_deliveries').fetchone() == (0,)
                second = deliver('b')
            duplicate_result=PaymentWorker(store, api).process_one()
            assert duplicate_result=='settled',(duplicate_result,store_diagnostic)
            assert funding() == first_funding
            assert db.execute('select count(*) from editorlm_private.settled_purchases where intent_id=%s', (accepted['id'],)).fetchone() == (1,)
            assert db.execute('select count(*) from editorlm_private.payment_settlement_receipts where purchase_id in '
                '(select id from editorlm_private.settled_purchases where intent_id=%s)', (accepted['id'],)).fetchone() == (2,)
            assert db.execute('select ever_paid from public.editorlm_accounts where id=%s', (context.user_id,)).fetchone() == (True,)
            if missed_webhook:
                prior_until = db.execute('select last_success_until from editorlm_private.payment_scans').fetchone()[0]
                db.execute("update editorlm_private.payment_scans set next_run_at=clock_timestamp()-interval '1 second'")
                next_ticket = original('begin_scan', worker.worker_id)
                assert next_ticket['since'] == iso((prior_until - timedelta(minutes=10)).astimezone(timezone.utc))
                assert funding() == (1200000000, 1, 1)
                print('PASS reconciliation finds a paid transaction without a webhook, resumes durable pages and settles once despite a later delivery')
                return
            if ending:
                subscription.update(status='canceled', canceled_at=iso(end), current_billing_period=None)
                deliver('f', subscription['id'], 'subscription.canceled')
                assert PaymentWorker(store, api).process_one() == 'subscription_updated'
                deliver('g', subscription['id'], 'subscription.updated')
                assert PaymentWorker(store, api).process_one() == 'subscription_updated'
                assert db.execute('select state,ended_at from editorlm_private.payment_subscriptions where subscription_id=%s',
                                  (subscription['id'],)).fetchone() == ('ended', end)
                assert funding() == (0, 0, 0)
                # A delayed or inconsistent active read cannot revive a
                # terminal subscription and must leave an actionable record.
                subscription.update(status='active', canceled_at=None, current_billing_period=paid['billing_period'])
                terminal_event = deliver('h', subscription['id'], 'subscription.activated')
                assert PaymentWorker(store, api).process_one() == 'attention'
                assert db.execute('select error_code from editorlm_private.payment_events where event_id=%s',
                                  (terminal_event,)).fetchone() == ('subscription_terminal_conflict',)
                assert db.execute('select state from editorlm_private.payment_subscriptions where subscription_id=%s',
                                  (subscription['id'],)).fetchone() == ('ended',)
                assert funding() == (0, 0, 0)
                print('PASS final provider cancellation remains terminal despite duplicate and contradictory active events')
                return
            if renew:
                # The initial paid window has already ended. Only a verified
                # recurring transaction for the current window may fund it;
                # a subscription.updated notification alone is insufficient.
                renewal_id = 'txn_' + 'r' * 26
                renewal = deepcopy(paid)
                next_year, next_month = (end.year + 1, 1) if end.month == 12 else (end.year, end.month + 1)
                renewal_end = end.replace(year=next_year, month=next_month)
                renewal.update(id=renewal_id, origin='subscription_recurring', invoice_number='renewal-1',
                    billing_period={'starts_at': iso(end), 'ends_at': iso(renewal_end)})
                renewal['payments'][0].update(payment_attempt_id=str(uuid4()), captured_at=iso(end))
                renewal['details']['line_items'][0]['id'] = 'txnitm_' + 'r' * 26
                transactions[renewal_id] = renewal
                subscription['current_billing_period'] = renewal['billing_period']
                deliver('r', renewal_id)
                assert PaymentWorker(store, api).process_one() == 'settled'
                assert funding() == (1200000000, 1, 1), funding()
                deliver('s', renewal_id)
                assert PaymentWorker(store, api).process_one() == 'settled'
                assert funding() == (1200000000, 1, 1)
                assert db.execute("select count(*) from editorlm_private.settled_purchases where intent_id=%s and charge_kind='renewal'",
                                  (accepted['id'],)).fetchone() == (1,)
                assert db.execute('select paid_until from editorlm_private.payment_subscriptions where subscription_id=%s',
                                  (subscription['id'],)).fetchone()[0] == renewal_end
                assert calls.count(('POST', '/transactions')) == 1
                print('PASS recurring payment grants only the current paid month once with checkout disabled')
            # A contradictory authoritative financial read cannot add credit.
            paid['details']['totals']['total'] = '1001'
            third = deliver('c')
            assert PaymentWorker(store, api).process_one() == 'attention'
            assert funding() == (1200000000, 1, 1)
            assert db.execute('select error_code from editorlm_private.payment_events where event_id=%s', (third,)).fetchone() == ('payment_evidence_invalid',)
            run_result=PaymentWorker(store, api).run_once()
            assert run_result == {'scan_completed': 1,'adjustment_scan_completed':1},run_result
            assert funding() == (1200000000, 1, 1)
            # A topup's provider transaction is standalone, but its immutable
            # local offer binds it to the already paid base subscription.
            topup_price = str(uuid4())
            topup_provider_price, topup_product, topup_txn = 'pri_' + 'u' * 26, 'pro_' + 'u' * 26, 'txn_' + 'u' * 26
            topup_definition = definition | {'kind': 'topup', 'name': 'Synthetic topup', 'billing_cycle': 'once',
                                            'credits': '1000', 'plan_id': None, 'plan_revision': None}
            manage('select public.admin_put_editorlm_sales_price(%s,0,%s,%s,%s)',
                   (topup_price, Jsonb(topup_definition), str(uuid4()), 'Synthetic topup price'))
            topup_observed = observed | {'product_id': topup_product, 'price_id': topup_provider_price, 'billing_cycle': 'once'}
            db.execute('select editorlm_private.confirm_sales_price(%s,1,%s,%s,%s,%s)',
                       (topup_price, topup_product, topup_provider_price, Jsonb(topup_observed), 'c' * 64))
            manage('select public.admin_publish_editorlm_sales_price(%s,1,null,true,%s,%s)',
                   (topup_price, str(uuid4()), 'Synthetic topup publication'))
            db.execute('update public.embedding_service_config set checkout_enabled=true')
            topup_quote = purchases.offer(context.access_token, topup_price, 1)
            topup_fields = fields | {key: topup_quote[key] for key in ('price_id', 'price_revision', 'policy_revision', 'offer_sha256')}
            topup_fields['action_id'] = str(uuid4())
            topup_accepted = purchases.accept(context.access_token, topup_fields)
            _, topup, _ = evidence('topup')
            topup['id'] = topup_txn
            topup['payments'][0]['captured_at'] = iso(start)
            topup['items'][0]['price'].update(id=topup_provider_price, product_id=topup_product)
            topup['details']['line_items'][0].update(price_id=topup_provider_price, product={'id': topup_product})
            def topup_provider(request):
                assert request.url.host == 'sandbox-api.paddle.com'
                if request.method == 'POST':
                    assert request.url.path == '/transactions'
                    topup['custom_data'] = json.loads(request.content)['custom_data']
                    return httpx.Response(201, json={'data': topup | {'status': 'draft'}})
                assert request.method == 'GET'
                if request.url.path == '/prices/' + topup_provider_price:
                    return httpx.Response(200, json={'data': topup['items'][0]['price']})
                assert request.url.path == '/transactions/' + topup_txn
                return httpx.Response(200, json={'data': topup})
            topup_api = PaddleAPI(configuration, transport=httpx.MockTransport(topup_provider))
            try:
                assert PaddleCheckout(web_store, purchases, topup_api).start(context, topup_accepted['id'])['state'] == 'checkout_ready'
                db.execute('update public.embedding_service_config set checkout_enabled=false')
                # Force a failure inside the ledger transaction, not a mocked
                # return. No paid flag/receipt/allocation may escape rollback.
                db.execute("""create function editorlm_private.synthetic_worker_rollback() returns trigger language plpgsql as $$
                    begin raise exception 'synthetic_worker_rollback'; end $$;
                    create trigger synthetic_worker_rollback before insert on public.credit_ledger for each row
                      when (new.kind='paid_topup') execute function editorlm_private.synthetic_worker_rollback();""")
                fourth = deliver('d', topup_txn)
                try:
                    assert PaymentWorker(store, topup_api).process_one() == 'uncertain'
                    assert funding() == (1200000000, 1, 1)
                    assert db.execute('select count(*) from editorlm_private.settled_purchases where intent_id=%s', (topup_accepted['id'],)).fetchone() == (0,)
                finally:
                    db.execute('drop trigger synthetic_worker_rollback on public.credit_ledger; drop function editorlm_private.synthetic_worker_rollback()')
                db.execute("update editorlm_private.payment_events set lease_until=clock_timestamp()-interval '1 second' where event_id=%s", (fourth,))
                reclaimed = PaymentWorker(store, topup_api).process_one()
                assert reclaimed == 'settled', (reclaimed, store_diagnostic,
                    db.execute('select event_id,state,error_code,available_at,lease_until from editorlm_private.payment_events order by first_received_at').fetchall())
                assert funding() == (2200000000, 2, 2)
                deliver('e', topup_txn)
                assert PaymentWorker(store, topup_api).process_one() == 'settled'
                assert funding() == (2200000000, 2, 2)
            finally:
                topup_api.close()
            # Lifecycle changes use a committed revision-bound read, never
            # webhook state or a browser completion callback. No new money.
            unchanged = funding()
            def state():
                return db.execute('select state,cancel_at,ended_at from editorlm_private.payment_subscriptions where subscription_id=%s',
                                  (subscription['id'],)).fetchone()
            paid_until = db.execute('select paid_until from editorlm_private.payment_subscriptions where subscription_id=%s',
                                    (subscription['id'],)).fetchone()[0]
            subscription['scheduled_change'] = {'action': 'cancel', 'effective_at': iso(paid_until), 'resume_at': None}
            deliver('f', subscription['id'], 'subscription.updated')
            assert PaymentWorker(store, api).process_one() == 'subscription_updated'
            assert state() == ('active', paid_until, None), state()
            assert funding() == unchanged
            subscription.update(status='past_due', scheduled_change=None)
            stale_event = deliver('g', subscription['id'], 'subscription.past_due')
            lifecycle_race['inject'] = True
            assert PaymentWorker(store, api).process_one() == 'retry'
            assert not lifecycle_race['inject']
            assert state() == ('active', paid_until, None), state()
            assert db.execute('select error_code from editorlm_private.payment_events where event_id=%s',
                              (stale_event,)).fetchone() == ('subscription_read_stale',)
            db.execute("update editorlm_private.payment_events set available_at=clock_timestamp()-interval '1 second' where event_id=%s", (stale_event,))
            assert PaymentWorker(store, api).process_one() == 'subscription_updated'
            assert state() == ('retrying', None, None)
            assert funding() == unchanged
            assert db.execute('select count(*) from editorlm_private.subscription_reads where event_id=%s',
                              (stale_event,)).fetchone() == (2,)
            subscription['status'] = 'active'
            lifecycle_event = deliver('h', subscription['id'], 'subscription.activated')
            lifecycle_loss = {'injected': False}
            def lost_lifecycle(action, *args):
                result = original(action, *args)
                if action == 'apply_lifecycle':
                    lifecycle_loss['injected'] = True
                    raise PaymentStoreFault()
                return result
            store.call = lost_lifecycle
            try:
                assert PaymentWorker(store, api).process_one() == 'uncertain'
                assert lifecycle_loss['injected']
            finally:
                store.call = original
            assert state() == ('active', None, None)
            assert db.execute('select state from editorlm_private.payment_events where event_id=%s',
                              (lifecycle_event,)).fetchone() == ('processed',)
            assert PaymentWorker(store, api).process_one() == 'idle'
            assert funding() == unchanged
            subscription['status'] = 'paused'
            deliver('i', subscription['id'], 'subscription.paused')
            assert PaymentWorker(store, api).process_one() == 'attention'
            assert state() == ('active', None, None) and funding() == unchanged
            print('PASS lifecycle preserves paid funds and rejects stale reads while recovering a lost committed reply')
        for caller in ('anon', 'authenticated', 'service_role', 'editorlm_account_web'):
            with db.transaction():
                db.execute(sql.SQL('set local role {}').format(sql.Identifier(caller)))
                try:
                    with db.transaction():
                        db.execute('select editorlm_payments.claim(%s,%s)', (Jsonb(configuration.target), str(uuid4())))
                except psycopg.errors.InsufficientPrivilege:
                    pass
                else:
                    raise AssertionError('ordinary runtime role can settle payments')
        with store.connection() as connection:
            try:
                with connection.transaction():
                    connection.execute('select editorlm_payments.claim(%s,%s)',
                        (Jsonb(configuration.target | {'environment': 'live'}), str(uuid4())))
            except psycopg.Error:
                pass
            else:
                raise AssertionError('worker accepted a foreign payment environment')
            for statement in ('select * from public.credit_ledger', 'select * from editorlm_web.records',
                              'select editorlm_private.allocate_due_paid_periods(1)'):
                try:
                    with connection.transaction():
                        connection.execute(statement)
                except psycopg.errors.InsufficientPrivilege:
                    pass
                else:
                    raise AssertionError('worker has direct data or ledger authority')
        if not (renew or ending or lost_checkout or missed_webhook or old_recheck):
            from verify_payment_adjustment import verify_payment_adjustment
            verify_payment_adjustment(db, configuration, paid)
            verify_portal(db, context, target)
            from verify_addon_preparation import verify_addon_preparation
            verify_addon_preparation(db,context,manage,definition,configuration,purchases)
            from verify_subscription_upgrade import verify_upgrade_preparation
            verify_upgrade_preparation(db, context, manage, subscription, definition, track, web_store, purchases)
            verify_closure_cancel(db, store, context, subscription)
        print('PASS signed HTTP and authoritative Paddle GET grant exactly one paid credit allocation through narrow worker')
        print('PASS topup SQL rollback preserves funds and a reclaimed lease settles once without duplicate credit')
        if lost_checkout:
            print('PASS paid webhook restores an uncertain checkout and settles once after a lost recovery commit without owner retry')
    finally:
        api.close()
        db.execute(sql.SQL('drop owned by {}').format(sql.Identifier(role)))
        db.execute(sql.SQL('drop role {}').format(sql.Identifier(role)))


def verify_closure_cancel(db, store, context, subscription):
    """Real consent/lease SQL, synthetic provider, and recovery across lost replies."""
    original = store.call
    old_read = db.execute('select id,worker_id from editorlm_private.subscription_reads '
                          'where account_id=%s order by begun_at desc limit 1', (context.user_id,)).fetchone()
    try:
        original('authorize_closure_cancel', str(old_read[1]), str(old_read[0]), 'a' * 64)
    except PaymentStoreFault:
        pass
    else:
        raise AssertionError('cancellation authorized without closure consent')
    manifest = {'controller_id': str(uuid4()), 'workspace_id': None, 'resources': []}
    inventory = db.execute('select editorlm_private.record_credit_closure_inventory(%s,%s,%s,%s)',
                           (str(uuid4()), context.user_id, Jsonb(manifest), 'a' * 64)).fetchone()[0]
    balance = db.execute('select allowance_tokens-used_tokens from public.embedding_entitlements where account_id=%s',
                         (context.user_id,)).fetchone()[0]
    with db.transaction():
        db.execute('set local role authenticated')
        db.execute("select set_config('request.jwt.claims',%s,true)",
                   (json.dumps({'sub': context.user_id, 'role': 'authenticated', 'aal': 'aal1'}),))
        closure = db.execute('select public.request_editorlm_credit_account_closure(%s,%s,%s,%s,%s,%s,%s,true,false)',
            (str(uuid4()), inventory['id'], inventory['manifest_sha256'], 'retain_documents',
             'Synthetic closure cancellation', str(balance), 'credit-cloud-closure-v1')).fetchone()[0]
    assert 'subscription_cancellation_pending' in closure['blockers'], closure
    original('schedule_rechecks')
    original('schedule_rechecks')
    event = db.execute("select event_id from editorlm_private.payment_events where event_type='subscription.closure'").fetchall()
    assert len(event) == 1, event
    event_id = event[0][0]
    # Keep unrelated rechecks out of this targeted fault injection.
    db.execute("update editorlm_private.payment_events set available_at=clock_timestamp()+interval '1 hour' "
               "where state in ('queued','retry') and event_id<>%s", (event_id,))
    subscription.update(status='active', canceled_at=None, scheduled_change=None)
    calls = []
    def provider(request):
        calls.append(request.method)
        if request.method == 'POST':
            assert request.url.path == '/subscriptions/' + subscription['id'] + '/cancel'
            assert json.loads(request.content) == {'effective_from': 'immediately'}
            assert db.execute('select count(*) from editorlm_private.closure_cancel_sends').fetchone()[0] == 2
            subscription.update(status='canceled', canceled_at=iso(db.execute('select clock_timestamp()').fetchone()[0]))
            raise httpx.ReadTimeout('Synthetic accepted cancellation reply lost')
        assert request.method == 'GET' and request.url.path == '/subscriptions/' + subscription['id']
        return httpx.Response(200, json={'data': subscription})
    def retry():
        db.execute("update editorlm_private.payment_events set available_at=clock_timestamp()-interval '1 second',"
                   "lease_until=case when state='processing' then clock_timestamp()-interval '1 second' else lease_until end "
                   'where event_id=%s', (event_id,))
    def local_state():
        return db.execute('select state,ended_at from editorlm_private.payment_subscriptions where subscription_id=%s',
                           (subscription['id'],)).fetchone()
    before = local_state()
    # An otherwise valid read cannot authorize a send after a concurrent write
    # or after its event lease expires. These are SQL-only negative cases.
    reader = str(uuid4())
    job = original('claim', reader)
    assert job['event_id'] == event_id
    read = original('begin_lifecycle', reader, event_id, job['lease_token'])
    db.execute('update editorlm_private.payment_subscriptions set state=state where subscription_id=%s',
               (subscription['id'],))
    assert original('authorize_closure_cancel', reader, read['read_id'], 'a' * 64) == {'permitted': False}
    retry()
    try:
        original('authorize_closure_cancel', reader, read['read_id'], 'a' * 64)
    except PaymentStoreFault:
        pass
    else:
        raise AssertionError('expired lease authorized cancellation')
    api = PaddleAPI(store.configuration, transport=httpx.MockTransport(provider))
    try:
        # A failed permission commit must prevent the HTTP POST.
        db.execute("create function public.reject_cancel_probe() returns trigger language plpgsql as $$ "
                   "begin raise exception 'synthetic cancellation permit rollback'; end $$")
        db.execute('create trigger reject_cancel_probe before insert on editorlm_private.closure_cancel_sends '
                   'for each row execute function public.reject_cancel_probe()')
        try:
            assert PaymentWorker(store, api).process_one() == 'uncertain'
            assert calls == ['GET'] and local_state() == before
            assert db.execute('select count(*) from editorlm_private.closure_cancel_sends').fetchone() == (0,)
        finally:
            db.execute('drop trigger reject_cancel_probe on editorlm_private.closure_cancel_sends')
            db.execute('drop function public.reject_cancel_probe()')
        retry()
        permission = {}
        def lose_permission(action, *args):
            result = original(action, *args)
            if action == 'authorize_closure_cancel':
                permission['args'] = args
                assert result['permitted'] is True
                raise PaymentStoreFault()
            return result
        store.call = lose_permission
        try:
            assert PaymentWorker(store, api).process_one() == 'uncertain'
        finally:
            store.call = original
        assert calls == ['GET', 'GET'] and local_state() == before
        try:
            replayed=original('authorize_closure_cancel', *permission['args'])
        except PaymentStoreFault as error:
            raise AssertionError('closure permit replay failed: '+repr(error.__context__)) from error
        assert replayed == {'permitted': False}
        try:
            original('authorize_closure_cancel', str(uuid4()), *permission['args'][1:])
        except PaymentStoreFault:
            pass
        else:
            raise AssertionError('foreign worker reused cancellation permission')
        retry()
        assert PaymentWorker(store, api).process_one() == 'retry'
        assert calls == ['GET', 'GET', 'GET', 'POST'] and local_state() == before
        retry()
        def lose_apply(action, *args):
            result = original(action, *args)
            if action == 'apply_lifecycle':
                raise PaymentStoreFault()
            return result
        store.call = lose_apply
        try:
            assert PaymentWorker(store, api).process_one() == 'uncertain'
        finally:
            store.call = original
        assert calls == ['GET', 'GET', 'GET', 'POST', 'GET']
        assert local_state()[0] == 'ended' and local_state()[1] is not None
        db.execute('select editorlm_private.assert_credit_funding(%s)', (context.user_id,))
        after = db.execute('select editorlm_private.credit_closure_status(%s)', (context.user_id,)).fetchone()[0]
        assert after['state'] == 'closing' and 'subscription_cancellation_pending' not in after['blockers'], after
        assert 'resource_confirmation_pending' in after['blockers'], after
        original('schedule_rechecks')
        assert PaymentWorker(store, api).process_one() == 'idle'
        assert calls.count('POST') == 1
        for role in ('anon', 'authenticated', 'service_role', 'editorlm_account_web', 'editorlm_payment_monitor'):
            assert db.execute("select has_function_privilege(%s,'editorlm_payments.authorize_closure_cancel(jsonb,uuid,uuid,text)','EXECUTE')",
                              (role,)).fetchone() == (False,)
        try:
            with db.transaction():
                db.execute('delete from editorlm_private.closure_cancel_sends')
        except psycopg.errors.RaiseException:
            pass
        else:
            raise AssertionError('cancellation evidence was mutable')
        print('PASS closure consent and fresh committed permission precede provider cancel; lost provider and apply replies recover without duplicate cancel')
    finally:
        store.call = original
        api.close()


def verify_portal(db, owner_context, target):
    from account_gateway import AccountGateway
    from auth_provider import AuthSession
    from browser_routes import SESSION_COOKIE
    from browser_sessions import BrowserSessions
    from paddle_portal import PaddlePortal
    from paddle_portal_routes import PATH
    from test_auth import MemoryStore
    from test_browser import BrowserProvider
    from test_paddle_portal import LINK
    config = PaddleConfiguration(target, 'sandbox', KEY)
    caller = {'id': owner_context.user_id}
    def rpc(request):
        assert str(request.url) == target.supabase_origin + '/rest/v1/rpc/get_editorlm_portal_context'
        assert request.headers['authorization'] == 'Bearer portal-probe'
        args = json.loads(request.content)
        try:
            with db.transaction():
                db.execute('set local role authenticated')
                db.execute("select set_config('request.jwt.claims',%s,true)",
                           (json.dumps({'sub': caller['id'], 'role': 'authenticated', 'aal': 'aal1'}),))
                result = db.execute('select public.get_editorlm_portal_context(%s,%s)',
                                    (args['p_subscription'], args['p_offset'])).fetchone()[0]
            return httpx.Response(200, json=result)
        except psycopg.Error as error:
            return httpx.Response(400, json={'message': error.diag.message_primary})
    customer, sub = db.execute('select customer_id,subscription_id from editorlm_private.payment_subscriptions where account_id=%s',
                               (owner_context.user_id,)).fetchone()
    calls = []
    def provider(request):
        assert str(request.url) == config.origin + '/customers/' + customer + '/portal-sessions'
        assert request.method == 'POST'
        ids = json.loads(request.content)['subscription_ids']; calls.append(ids)
        assert ids in ([], [sub])
        row = {key: LINK + '?action=' + key + '&subscription_id=' + sub + '&token=pga_local_temporary'
               for key in ('cancel_subscription', 'update_subscription_payment_method')}
        return httpx.Response(201, json={'data': {'id': 'cpls_' + 'p' * 26, 'customer_id': customer,
            'created_at': '2026-10-10T00:00:00Z', 'urls': {'general': {'overview': LINK + '?action=overview&token=pga_local_temporary'},
            'subscriptions': [row | {'id': sub}] if ids else []}}})
    gateway = AccountGateway(target.supabase_origin + '/rest/v1', 'sb_publishable_fixture', deployment=target,
        ledger_unit='microcredits', transport=httpx.MockTransport(rpc))
    api = PaddleAPI(config, transport=httpx.MockTransport(provider))
    portal = PaddlePortal(gateway, api)
    now = 1000000
    class PortalAuth(BrowserProvider):
        def verified_user(self, token):
            assert token in ('portal-probe', 'rotated-access')
            return {'id': owner_context.user_id, 'email': 'portal@example.invalid',
                    'email_confirmed_at': '2026-10-01T00:00:00Z', 'factors': []}
    memory, browser = MemoryStore(lambda: now), PortalAuth()
    sessions = BrowserSessions(memory, browser, clock=lambda: now)
    with memory.transaction() as tx:
        cookie = sessions.issue(tx, AuthSession('portal-probe', 'portal-refresh', 3600, owner_context.user_id), 'en')
    context = sessions.read(cookie)
    snapshot_sql = ('select (select jsonb_agg(to_jsonb(x) order by id) from public.credit_ledger x),'
                    '(select jsonb_agg(to_jsonb(x) order by subscription_id) from editorlm_private.payment_subscriptions x)')
    before = db.execute(snapshot_sql).fetchone()
    original = db.execute('select status from public.editorlm_accounts where id=%s', (context.user_id,)).fetchone()[0]
    # No purchases are enabled, yet the owner can manage an existing contract.
    db.execute('update public.embedding_service_config set checkout_enabled=false where singleton')
    try:
        with TestClient(create_app(EmailSignIn(memory, browser, secrets.token_bytes(32), clock=lambda: now),
                target.web_origin, gateway, paddle_portal=portal), base_url=target.web_origin, follow_redirects=False) as client:
            client.cookies.set(SESSION_COOKIE, cookie)
            for status in ('active', 'suspended', 'closing'):
                db.execute('update public.editorlm_accounts set status=%s where id=%s', (status, context.user_id))
                page = client.get(PATH)
                assert page.status_code == 200, page.text
                assert 'pga_local_temporary' not in page.text
                response = client.post(PATH + '/open', data={'csrf': context.csrf, 'action': 'cancel_subscription', 'subscription': sub},
                                       headers={'origin': target.web_origin})
                assert response.status_code == 303 and 'subscription_id=' + sub in response.headers['location']
                assert response.headers['cache-control'] == 'no-store'
            count = len(calls)
            response = client.post(PATH + '/open', data={'csrf': context.csrf, 'action': 'cancel_subscription', 'subscription': 'sub_' + 'z' * 26},
                                   headers={'origin': target.web_origin})
            assert response.status_code == 503 and len(calls) == count
            caller['id'] = 'bd000000-0000-4000-8000-000000000001'
            response = client.post(PATH + '/open', data={'csrf': context.csrf, 'action': 'cancel_subscription', 'subscription': sub},
                                   headers={'origin': target.web_origin})
            assert response.status_code == 503 and len(calls) == count
            caller['id'] = context.user_id
            db.execute('update auth.users set email_confirmed_at=null where id=%s', (context.user_id,))
            try:
                response = client.get(PATH)
                assert response.status_code != 200 and len(calls) == count
            finally:
                db.execute('update auth.users set email_confirmed_at=clock_timestamp() where id=%s', (context.user_id,))
        assert db.execute(snapshot_sql).fetchone() == before, 'portal navigation changed money or lifecycle'
        for role in ('anon', 'service_role', 'editorlm_account_web', 'editorlm_payment_worker', 'editorlm_payment_monitor'):
            assert db.execute("select has_function_privilege(%s,'public.get_editorlm_portal_context(text,integer)','EXECUTE')",
                              (role,)).fetchone() == (False,)
        print('PASS real account HTTP and SQL open only the owner portal with checkout closed, preserving money and cancellation state')
    finally:
        db.execute('update public.editorlm_accounts set status=%s where id=%s', (original, context.user_id))
        gateway.close(); api.close()


def verify_old_recheck(db, store, api, intent_id, paid, subscription, funding, scan_state, calls, mode):
    # Time travel is confined to this disposable fixture. Production immutable
    # purchase evidence and its ordinary update rules are never changed.
    db.execute('alter table editorlm_private.purchase_intents disable trigger purchase_identity_immutable')
    try:
        db.execute("update editorlm_private.purchase_intents set dispatched_at=dispatched_at-interval '1 day' where id=%s", (intent_id,))
    finally:
        db.execute('alter table editorlm_private.purchase_intents enable trigger purchase_identity_immutable')
    assert store.call('schedule_rechecks') == {'scheduled': 1}
    assert store.call('schedule_rechecks') == {'scheduled': 0}
    event = db.execute("select event_id from editorlm_private.payment_rechecks where kind='checkout'").fetchone()[0]
    worker = PaymentWorker(store, api)
    # A failure writing the completion receipt happens after both progress
    # and incident writes. Neither may survive without that atomic receipt.
    db.execute("create function public.fail_recheck_probe() returns trigger language plpgsql as $$ begin raise exception 'synthetic_recheck_failure'; end $$")
    db.execute('create trigger recheck_probe before insert on editorlm_private.payment_event_results for each row execute function public.fail_recheck_probe()')
    try:
        assert worker.process_one() == 'uncertain'
        assert db.execute("select progress from editorlm_private.payment_rechecks where kind='checkout'").fetchone() == (None,)
        assert db.execute('select count(*) from public.editorlm_incidents where operation_key=%s',
                          ('payment-checkout:sandbox:' + intent_id,)).fetchone() == (0,)
    finally:
        db.execute('drop trigger recheck_probe on editorlm_private.payment_event_results')
        db.execute('drop function public.fail_recheck_probe()')
    db.execute("update editorlm_private.payment_events set lease_until=clock_timestamp()-interval '1 second' where event_id=%s", (event,))
    real_call = store.call
    denied = set()
    def check_lease(action, *args):
        if action in {'pending_checkout', 'save_checkout_scan'}:
            try:
                real_call(action, str(uuid4()), *args[1:])
            except PaymentStoreFault:
                denied.add(action)
            else:
                raise AssertionError('foreign reconciliation worker accepted')
        return real_call(action, *args)
    store.call = check_lease
    # Empty history cannot release the uncertain intent or allow another POST.
    assert worker.process_one() == 'retry'
    store.call = real_call
    assert denied == {'pending_checkout', 'save_checkout_scan'}
    assert db.execute('select state from editorlm_private.purchase_intents where id=%s', (intent_id,)).fetchone() == ('uncertain',)
    assert db.execute('select state,error_code from editorlm_private.payment_events where event_id=%s',
                      (event,)).fetchone() == ('queued', 'checkout_not_found')
    assert funding() == (0, 0, 0)
    assert db.execute("select count(*) from public.editorlm_incidents where operation_key=%s and resolved_at is null and code='checkout_outcome_unknown'",
                      ('payment-checkout:sandbox:' + intent_id,)).fetchone() == (1,)
    def due():
        db.execute("update editorlm_private.payment_events set available_at=clock_timestamp()-interval '1 second' where event_id=%s", (event,))
    due()
    scan_state['empty'] = False
    original = store.call
    lost = {'committed': False}
    def lose_page(action, *args):
        result = original(action, *args)
        if action == 'save_checkout_scan':
            lost['committed'] = True
            raise PaymentStoreFault()
        return result
    store.call = lose_page
    assert worker.process_one() == 'uncertain'
    assert lost['committed']
    store.call = original
    progress = db.execute("select progress from editorlm_private.payment_rechecks where kind='checkout'").fetchone()[0]
    assert progress['after'] == 'txn_' + 'a' * 26 and not progress['complete']
    assert store.call('schedule_rechecks') == {'scheduled': 0}
    due()
    if mode == 'canceled':
        paid.update(status='canceled', payments=[])
    # The next worker resumes the second page, with no website credentials.
    if mode == 'ambiguous':
        assert PaymentWorker(store, api).process_one() == 'attention'
        assert db.execute('select state from editorlm_private.purchase_intents where id=%s', (intent_id,)).fetchone() == ('uncertain',)
        assert db.execute('select error_code from editorlm_private.payment_events where event_id=%s',
                          (event,)).fetchone() == ('checkout_reconciliation_conflict',)
        assert funding() == (0, 0, 0)
        assert original('schedule_rechecks') == {'scheduled': 0}
        assert db.execute("select count(*) from public.editorlm_incidents where operation_key=%s and resolved_at is null and code='payment_event_review_required'",
                          ('payment-event:sandbox:' + event,)).fetchone() == (1,)
        print('PASS ambiguous old checkout stays visible for attention without another POST or a credit grant')
        return
    store.call = lose_page
    lost['committed'] = False
    assert PaymentWorker(store, api).process_one() == 'uncertain'
    assert lost['committed']
    store.call = original
    assert db.execute('select state from editorlm_private.payment_events where event_id=%s', (event,)).fetchone() == ('processed',)
    expected = 'failed' if mode == 'canceled' else 'checkout_ready'
    assert db.execute('select state from editorlm_private.purchase_intents where id=%s', (intent_id,)).fetchone() == (expected,)
    assert funding() == (0, 0, 0)
    assert calls.count(('POST', '/transactions')) == 1
    assert db.execute('select resolved_at is not null from public.editorlm_incidents where operation_key=%s',
                      ('payment-checkout:sandbox:' + intent_id,)).fetchone() == (True,)
    if mode == 'canceled':
        assert PaymentWorker(store, api).process_one() == 'idle'
        assert original('schedule_rechecks') == {'scheduled': 0}
        print('PASS authoritative unpaid cancellation resolves an old uncertain checkout without granting or resending')
        return
    # A known old checkout is also scheduled independently of time-window
    # scanning. Two jobs for one transaction still produce one allocation.
    assert original('schedule_rechecks') == {'scheduled': 1}
    assert original('schedule_rechecks') == {'scheduled': 0}
    assert PaymentWorker(store, api).process_one() == 'settled'
    assert PaymentWorker(store, api).process_one() == 'settled'
    assert funding() == (1200000000, 1, 1)
    assert db.execute('select count(*) from editorlm_private.payment_deliveries').fetchone() == (0,)
    # Age only the synthetic receipt to exercise lifecycle rechecks without
    # waiting five minutes. Keep immutable financial evidence protected.
    db.execute('alter table editorlm_private.settled_purchases disable trigger user')
    try:
        db.execute("update editorlm_private.settled_purchases set recorded_at=recorded_at-interval '1 day' where intent_id=%s", (intent_id,))
    finally:
        db.execute('alter table editorlm_private.settled_purchases enable trigger user')
    subscription['status'] = 'past_due'
    assert original('schedule_rechecks') == {'scheduled': 1}
    assert original('schedule_rechecks') == {'scheduled': 0}
    assert PaymentWorker(store, api).process_one() == 'subscription_updated'
    assert db.execute('select state from editorlm_private.payment_subscriptions where subscription_id=%s',
                      (subscription['id'],)).fetchone() == ('retrying',)
    assert funding() == (1200000000, 1, 1)
    subscription['status'] = 'active'
    db.execute("update editorlm_private.payment_rechecks set next_due=clock_timestamp()-interval '1 second' where kind='subscription'")
    assert original('schedule_rechecks') == {'scheduled': 1}
    assert PaymentWorker(store, api).process_one() == 'subscription_updated'
    assert funding() == (1200000000, 1, 1)
    print('PASS old unresolved checkout resumes durable read-only pages and known transaction and subscription rechecks need no webhook')


if __name__ == '__main__':
    spec = importlib.util.spec_from_file_location('isolated_checkout', ROOT / 'scripts' / 'verify-credit-checkout-isolated.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    if len(sys.argv) == 3 and sys.argv[2] == '--recheck':
        sys.argv.pop()
        for mode in ('paid', 'canceled', 'ambiguous'):
            module.main(after_checkout=lambda *args: verify(*args, lost_checkout=True, old_recheck=mode))
    elif len(sys.argv) == 3 and sys.argv[2] == '--base-only':
        sys.argv.pop()
        module.main(after_checkout=verify)
    elif len(sys.argv) == 3 and sys.argv[2] in ('--lost-checkout','--missed-webhook'):
        scenario=sys.argv.pop()
        module.main(after_checkout=lambda *args: verify(*args,lost_checkout=scenario=='--lost-checkout',missed_webhook=scenario=='--missed-webhook'))
    else:
        module.main(after_checkout=verify)
        module.main(after_checkout=lambda *args: verify(*args, renew=True))
        module.main(after_checkout=lambda *args: verify(*args, ending=True))
        module.main(after_checkout=lambda *args: verify(*args, lost_checkout=True))
        module.main(after_checkout=lambda *args: verify(*args, missed_webhook=True))
