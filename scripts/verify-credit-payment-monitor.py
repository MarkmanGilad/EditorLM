"""Real restricted SQL monitor plus an in-process email provider. Local only."""
import importlib.util
import json
from pathlib import Path
import secrets
import sys
from uuid import uuid4

import httpx
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'gateway' / 'account-service'))
from paddle_api import PaddleConfiguration
from payment_monitor import MonitorStore, PaymentMonitor
from payment_notice import NoticeConfiguration, NoticeSender
from payment_notice_admin import PaymentNoticeAdmin, review
from payment_store import PaymentStore, PaymentStoreFault
from test_paddle_api import KEY


def verify(db, web_store, purchases, context, target, manage):
    config = NoticeConfiguration(target, 'sandbox', 're_synthetic_only_key', 'alerts@example.invalid',
                                 'operator@example.invalid', 'reply@example.invalid')
    roles = ['monitor_probe_' + secrets.token_hex(8), 'heartbeat_probe_' + secrets.token_hex(8)]
    senders = []
    try:
        for role, group in zip(roles, ('editorlm_payment_monitor', 'editorlm_payment_worker')):
            db.execute(sql.SQL('create role {} login inherit').format(sql.Identifier(role)))
            db.execute(sql.SQL('grant {} to {}').format(sql.Identifier(group), sql.Identifier(role)))
        values = conninfo_to_dict(web_store.dsn)
        store = MonitorStore(make_conninfo(**(values | {'user': roles[0]})), config, local_test=True)
        payment = PaymentStore(make_conninfo(**(values | {'user': roles[1]})), PaddleConfiguration(target, 'sandbox', KEY), local_test=True)
        store.verify_authority()
        payment.verify_authority()
        assert web_store.payment_monitor_health(store.target) == {'healthy': False}
        run_a, run_b = str(uuid4()), str(uuid4())
        assert store.call('heartbeat', run_a, False, False) == {'recorded': True}
        assert web_store.payment_monitor_health(store.target) == {'healthy': False}
        assert store.call('heartbeat', run_a, True, True) == {'recorded': True}
        assert web_store.payment_monitor_health(store.target) == {'healthy': True}
        completed = db.execute('select completed_at from editorlm_private.payment_monitor_health').fetchone()
        assert store.call('heartbeat', run_a, True, True) == {'recorded': True}
        assert db.execute('select completed_at from editorlm_private.payment_monitor_health').fetchone() == completed
        store.call('heartbeat', run_b, False, False)
        assert store.call('heartbeat', run_a, True, True) == {'recorded': False}
        store.call('heartbeat', run_b, True, False)
        assert web_store.payment_monitor_health(store.target) == {'healthy': False}
        try:
            store.call('heartbeat', run_b, True, True)
        except PaymentStoreFault:
            pass
        else:
            raise AssertionError('a completed unhealthy run cannot become healthy on replay')
        run_c = str(uuid4())
        store.call('heartbeat', run_c, False, False)
        store.call('heartbeat', run_c, True, True)
        for offset in ('-6 minutes', '1 minute'):
            db.execute('update editorlm_private.payment_monitor_health set completed_at=clock_timestamp()+%s::interval', (offset,))
            assert web_store.payment_monitor_health(store.target) == {'healthy': False}
        try:
            web_store.payment_monitor_health(store.target | {'environment': 'live'})
        except Exception:
            pass
        else:
            raise AssertionError('a foreign environment must not report health')
        for client, statement in ((store, 'select * from public.credit_ledger'),
                                  (store, 'select * from editorlm_private.payment_monitor_health'),
                                  (store, "select editorlm_web.payment_monitor_health('{}'::jsonb)"),
                                  (store, "select editorlm_payments.claim('{}'::jsonb,gen_random_uuid())"),
                                  (payment, "select editorlm_monitor.refresh('{}'::jsonb)")):
            try:
                with client.connection() as connection:
                    connection.execute(statement)
            except Exception as error:
                assert getattr(error, 'sqlstate', None) == '42501'
            else:
                raise AssertionError('financial and monitor authority must remain separate')
        db.execute(sql.SQL('grant select on public.credit_ledger to {}').format(sql.Identifier(roles[0])))
        try:
            try:
                store.verify_authority()
            except ValueError:
                pass
            else:
                raise AssertionError('monitor accepted excess table authority')
        finally:
            db.execute(sql.SQL('revoke select on public.credit_ledger from {}').format(sql.Identifier(roles[0])))
        assert store.call('refresh') == {'healthy': True, 'conditions': 0, 'failed_notices': 0}
        db.execute("insert into editorlm_private.payment_worker_health values('sandbox',gen_random_uuid(),clock_timestamp()-interval '10 minutes',clock_timestamp()-interval '10 minutes')")
        db.execute("insert into editorlm_private.payment_scans(environment,last_success_at) values('sandbox',clock_timestamp()-interval '10 minutes')")
        assert store.call('refresh')['conditions'] == 2
        assert store.call('refresh')['conditions'] == 2
        assert db.execute('select count(*) from editorlm_private.payment_notice_outbox').fetchone() == (2,)
        accepted, calls = {}, []
        mode = {'value': 'lost'}
        def provider(request):
            assert str(request.url) == 'https://api.resend.com/emails' and request.method == 'POST'
            key = request.headers['Idempotency-Key']
            body = json.loads(request.content)
            assert body['to'] == ['operator@example.invalid']
            calls.append((key, bytes(request.content)))
            if mode['value'] == 'rejected':
                return httpx.Response(429, json={'error': 'synthetic quota'})
            if key in accepted:
                assert accepted[key][0] == bytes(request.content), 'retry changed a pinned message'
            else:
                accepted[key] = (bytes(request.content), str(uuid4()))
            if mode['value'] == 'lost':
                mode['value'] = 'accepted'
                raise httpx.ReadTimeout('synthetic accepted send with lost reply')
            return httpx.Response(200, json={'id': accepted[key][1]})
        sender = NoticeSender(config, transport=httpx.MockTransport(provider)); senders.append(sender)
        monitor = PaymentMonitor(store, sender)
        assert monitor.send_one() == 'unknown'
        first = db.execute('select id from editorlm_private.payment_notice_outbox where attempts=1').fetchone()[0]
        key = 'editorlm-payment/' + str(first)
        db.execute("update editorlm_private.payment_notice_outbox set available_at=clock_timestamp()+interval '1 day' where id<>%s", (first,))
        assert monitor.send_one() == 'idle', 'backoff cannot send early'
        assert len(calls) == 1
        assert db.execute('select extract(epoch from available_at-first_attempt_at) between 59 and 65 '
                          'from editorlm_private.payment_notice_outbox where id=%s', (first,)).fetchone() == (True,)
        db.execute("update editorlm_private.payment_notice_outbox set available_at=clock_timestamp()-interval '1 second' where id=%s", (first,))
        real_call = store.call
        saved = {}
        def lost_commit(action, *args):
            result = real_call(action, *args)
            if action == 'finish_notice':
                saved['args'] = args
                raise PaymentStoreFault()
            return result
        store.call = lost_commit
        assert monitor.send_one() == 'uncertain'
        store.call = real_call
        assert saved and real_call('finish_notice', *saved['args'])['outcome'] == 'accepted'
        assert len(accepted) == 1 and calls[0] == calls[1]
        assert db.execute('select state,provider_id is not null from editorlm_private.payment_notice_outbox where id=%s',
                          (first,)).fetchone() == ('accepted', True)
        assert monitor.send_one() == 'idle'
        assert len(calls) == 2
        assert db.execute('select count(*) from public.editorlm_incidents where notified_at is not null').fetchone() == (0,)
        # A distinct heartbeat writer can recover health while the notification
        # process holds no Paddle credential or financial write capability.
        worker = str(uuid4())
        payment.call('heartbeat', worker, False)
        payment.call('heartbeat', worker, True)
        db.execute("update editorlm_private.payment_scans set last_success_at=clock_timestamp() where environment='sandbox'")
        assert store.call('refresh')['healthy'] is True
        assert db.execute("select count(*) from editorlm_private.payment_notice_outbox where state='cancelled'").fetchone() == (1,)
        result = monitor.run_once()
        assert result == {'health': {'healthy': True, 'conditions': 0, 'failed_notices': 0}, 'notices': {'accepted': 1}}
        assert db.execute("select count(*) from editorlm_private.payment_notice_outbox where kind='recovery'").fetchone() == (1,)
        # Recovery stops an old unknown send from being retried after its
        # recovery message; it never claims that the old mail was undelivered.
        db.execute("insert into public.editorlm_incidents(operation_key,code) values('payment-event:sandbox:recovered-probe','payment_probe_recovered')")
        store.call('refresh')
        stopped = store.call('claim_notice', monitor.worker_id, config.route_hash)
        store.call('finish_notice', monitor.worker_id, stopped['notice']['id'], stopped['token'], 'unknown', None)
        db.execute("update public.editorlm_incidents set resolved_at=clock_timestamp() where operation_key='payment-event:sandbox:recovered-probe'")
        store.call('refresh')
        assert db.execute('select state,error_code from editorlm_private.payment_notice_outbox where id=%s',
                          (stopped['notice']['id'],)).fetchone() == ('cancelled', 'condition_recovered')
        assert monitor.run_once()['notices'] == {'accepted': 1}
        # Several incidents of one condition/account/day yield one notice.
        for number in range(2):
            db.execute("insert into public.editorlm_incidents(operation_key,account_id,code) values(%s,%s,'payment_event_review_required')",
                       ('payment-event:sandbox:synthetic-' + str(number), context.user_id))
        store.call('refresh')
        db.execute("update editorlm_private.payment_alert_conditions set opened_at=opened_at-interval '2 hours' where active")
        store.call('refresh'); store.call('refresh')
        assert db.execute("select kind,count(*) from editorlm_private.payment_notice_outbox where code='payment_event_review_required' group by kind order by kind").fetchall() == [('escalation', 1), ('incident', 1)]
        # The send lease is owner-bound. A late SQL failure does not leave a
        # receipt falsely claiming that acceptance was recorded successfully.
        job = store.call('claim_notice', monitor.worker_id, config.route_hash)
        try:
            store.call('finish_notice', str(uuid4()), job['notice']['id'], job['token'], 'accepted', str(uuid4()))
        except PaymentStoreFault:
            pass
        else:
            raise AssertionError('foreign notice lease accepted')
        mail = sender.send(job['notice'])
        db.execute("create function public.fail_notice_probe() returns trigger language plpgsql as $$ begin if new.state='accepted' then raise exception 'synthetic_notice_failure'; end if; return new; end $$")
        db.execute('create trigger notice_probe before update on editorlm_private.payment_notice_outbox for each row execute function public.fail_notice_probe()')
        try:
            try:
                store.call('finish_notice', monitor.worker_id, job['notice']['id'], job['token'], mail['outcome'], mail['provider_id'])
            except PaymentStoreFault:
                pass
            else:
                raise AssertionError('late notice SQL failure missing')
            assert db.execute('select count(*) from editorlm_private.payment_notice_receipts where notice_id=%s',
                              (job['notice']['id'],)).fetchone() == (0,)
        finally:
            db.execute('drop trigger notice_probe on editorlm_private.payment_notice_outbox')
            db.execute('drop function public.fail_notice_probe()')
        store.call('finish_notice', monitor.worker_id, job['notice']['id'], job['token'], mail['outcome'], mail['provider_id'])
        monitor.run_once()
        # Retry 1/5/15/60-minute spacing and route changes use the same frozen
        # notice. The provider sees no send under the new recipient/key route.
        db.execute("insert into public.editorlm_incidents(operation_key,account_id,code) values('payment-checkout:sandbox:synthetic',%s,'checkout_outcome_unknown')", (context.user_id,))
        store.call('refresh')
        mode['value'] = 'rejected'
        for delay in (60, 300, 900, 3600):
            assert monitor.send_one() == 'rejected'
            pending = db.execute("select id from editorlm_private.payment_notice_outbox where code='checkout_outcome_unknown'").fetchone()[0]
            assert db.execute('select extract(epoch from available_at-clock_timestamp()) between %s and %s from editorlm_private.payment_notice_outbox where id=%s',
                              (delay - 2, delay + 1, pending)).fetchone() == (True,)
            db.execute("update editorlm_private.payment_notice_outbox set available_at=clock_timestamp()-interval '1 second' where id=%s", (pending,))
        changed = NoticeConfiguration(target, 'sandbox', config.api_key, config.sender, 'changed@example.invalid', config.reply_to)
        changed_sender = NoticeSender(changed, transport=httpx.MockTransport(lambda _: (_ for _ in ()).throw(AssertionError('changed route sent'))))
        senders.append(changed_sender)
        assert PaymentMonitor(store, changed_sender).send_one() == 'blocked'
        assert db.execute('select state,error_code from editorlm_private.payment_notice_outbox where id=%s',
                          (pending,)).fetchone() == ('failed', 'route_changed')
        # Simulate an expired provider dedup window on a claimed health notice.
        store.call('refresh')
        expired = store.call('claim_notice', monitor.worker_id, config.route_hash)
        db.execute('alter table editorlm_private.payment_notice_outbox disable trigger payment_notice_identity')
        try:
            db.execute("update editorlm_private.payment_notice_outbox set first_attempt_at=clock_timestamp()-interval '24 hours' where id=%s", (expired['notice']['id'],))
        finally:
            db.execute('alter table editorlm_private.payment_notice_outbox enable trigger payment_notice_identity')
        before = len(calls)
        assert store.call('refresh')['failed_notices'] == 2
        assert db.execute('select state,error_code from editorlm_private.payment_notice_outbox where id=%s',
                          (expired['notice']['id'],)).fetchone() == ('failed', 'retry_window_expired')
        assert len(calls) == before
        # Only an MFA administrator can acknowledge treatment. An audit-write
        # failure rolls back review; replay uses the same durable action receipt.
        list_sql = 'select public.admin_get_editorlm_failed_notices(%s,false,0,50)'
        listing = manage(list_sql, ('sandbox',))
        assert listing['total'] == 2 and len(listing['rows']) == 2
        class LocalNoticeGateway:
            ledger_unit = 'microcredits'
            def _rpc(self, name, token, args):
                assert name == 'admin_get_editorlm_failed_notices' and token == 'synthetic-admin'
                return manage('select public.admin_get_editorlm_failed_notices(%s,%s,%s,%s)',
                              (args['p_environment'], args['p_reviewed'], args['p_offset'], args['p_limit']))
        notice_admin = PaymentNoticeAdmin(LocalNoticeGateway())
        assert notice_admin.list('synthetic-admin', 'sandbox') == listing
        assert manage(list_sql, ('live',))['total'] == 0
        for row in listing['rows']:
            assert 'route_hash' not in row and row['review'] is None
        for owner, aal in ((context.user_id, 'aal2'), ('bd000000-0000-4000-8000-000000000001', 'aal1')):
            try:
                with db.transaction():
                    db.execute('set local role authenticated')
                    db.execute("select set_config('request.jwt.claims',%s,true)",
                               (json.dumps(dict(sub=owner, role='authenticated', aal=aal)),))
                    db.execute(list_sql, ('sandbox',))
            except Exception as error:
                assert str(error).splitlines()[0] in ('admin_required', 'admin_mfa_required')
            else:
                raise AssertionError('failed notice list bypassed admin/MFA')
        for role in ('anon', 'service_role', 'editorlm_account_web', 'editorlm_payment_worker', 'editorlm_payment_monitor'):
            assert db.execute("select has_function_privilege(%s,'public.admin_review_editorlm_failed_notice(uuid,uuid,text)','EXECUTE')",
                              (role,)).fetchone() == (False,)
        action_id = str(uuid4())
        args = (str(pending), action_id, 'Reviewed route failure and contacted the operator')
        apply_sql = 'select public.admin_review_editorlm_failed_notice(%s,%s,%s)'
        receipt_sql = 'select public.admin_get_editorlm_notice_review_operation(%s,%s,%s)'
        assert manage(receipt_sql, args) == {'state': 'not_confirmed'}
        db.execute("create function public.fail_review_probe() returns trigger language plpgsql as $$ begin raise exception 'synthetic_review_audit_failure'; end $$")
        db.execute('create trigger review_probe before insert on public.editorlm_admin_audit for each row execute function public.fail_review_probe()')
        try:
            try:
                manage(apply_sql, args)
            except Exception as error:
                assert 'synthetic_review_audit_failure' in str(error)
            else:
                raise AssertionError('late audit failure missing')
            assert db.execute('select count(*) from editorlm_private.payment_notice_reviews').fetchone() == (0,)
        finally:
            db.execute('drop trigger review_probe on public.editorlm_admin_audit')
            db.execute('drop function public.fail_review_probe()')
        saved_review = manage(apply_sql, args)
        assert review(saved_review)['reason'] == args[2]
        assert saved_review['notice_id'] == str(pending) and saved_review['action_id'] == action_id
        assert manage(apply_sql, args) == saved_review
        assert manage(receipt_sql, args) == {'state': 'committed', 'result': saved_review}
        for changed, expected in (((str(pending), action_id, 'Changed reason'), 'action_conflict'),
                                  ((str(pending), str(uuid4()), args[2]), 'payment_notice_already_reviewed'),
                                  ((str(first), str(uuid4()), args[2]), 'payment_notice_not_failed')):
            try:
                manage(apply_sql, changed)
            except Exception as error:
                assert expected in str(error)
            else:
                raise AssertionError('review conflict or non-failure accepted')
        assert store.call('refresh')['failed_notices'] == 1
        reviewed = manage('select public.admin_get_editorlm_failed_notices(%s,true,0,50)', ('sandbox',))
        assert reviewed['total'] == 1 and reviewed['rows'][0]['review'] == saved_review
        assert notice_admin.list('synthetic-admin', 'sandbox', True) == reviewed
        manage(apply_sql, (expired['notice']['id'], str(uuid4()), 'Investigated expired uncertain send; no duplicate send authorized'))
        assert store.call('refresh')['failed_notices'] == 0
        assert db.execute("select count(*) from editorlm_private.payment_notice_outbox where state='failed'").fetchone() == (2,)
        assert db.execute("select count(*) from public.editorlm_incidents where resolved_at is null and operation_key like 'payment-%'").fetchone()[0] > 0
        assert len(calls) == before, 'review must never send mail'
        try:
            db.execute('update editorlm_private.payment_notice_reviews set reason=reason')
        except Exception:
            pass
        else:
            raise AssertionError('review history mutable')
        assert db.execute('select count(*) from public.credit_ledger where account_id=%s', (context.user_id,)).fetchone() == (0,)
        for number in range(2):
            db.execute("insert into public.editorlm_incidents(operation_key,account_id,code) values(%s,%s,'payment_dispute_review_required')",
                       ('payment-dispute:sandbox:probe-'+str(number), context.user_id))
        store.call('refresh'); store.call('refresh')
        assert db.execute("select count(*) from editorlm_private.payment_notice_outbox where code='payment_dispute_review_required' and kind='incident'").fetchone() == (1,)
        assert db.execute('select count(*) from public.credit_ledger where account_id=%s', (context.user_id,)).fetchone() == (0,)
        assert len(calls) == before, 'detecting a dispute only queues its notification'
        print('PASS dispute holds produce one durable account notification without financial authority or immediate mail')
        db.execute("insert into editorlm_private.adjustment_scans(environment,last_success_at) values('sandbox',clock_timestamp()-interval '10 minutes')")
        store.call('refresh'); store.call('refresh')
        assert db.execute("select count(*) from editorlm_private.payment_notice_outbox where code='adjustment_scan_stale' and kind='incident'").fetchone()==(1,)
        assert db.execute("select active from editorlm_private.payment_alert_conditions where code='adjustment_scan_stale'").fetchone()==(True,)
        db.execute("update editorlm_private.adjustment_scans set last_success_at=clock_timestamp() where environment='sandbox'")
        store.call('refresh')
        assert db.execute("select active from editorlm_private.payment_alert_conditions where code='adjustment_scan_stale'").fetchone()==(False,)
        assert len(calls)==before and db.execute('select count(*) from public.credit_ledger where account_id=%s',(context.user_id,)).fetchone()==(0,)
        print('PASS adjustment inventory freshness is monitored independently, deduplicated and cleared after a complete pass without financial authority')
        print('PASS independent monitor detects stale worker and scan, deduplicates conditions and sends recovery without financial authority')
        print('PASS notice outbox pins payload and route, survives lost replies and late SQL failure, retries with backoff and stops before expired provider deduplication')
        print('PASS MFA administrator reviews failed notices atomically and idempotently without resending, claiming delivery or changing financial/incident state')
    finally:
        for sender in senders:
            sender.close()
        for role in roles:
            db.execute(sql.SQL('drop owned by {}').format(sql.Identifier(role)))
            db.execute(sql.SQL('drop role {}').format(sql.Identifier(role)))


if __name__ == '__main__':
    spec = importlib.util.spec_from_file_location('isolated_checkout', ROOT / 'scripts' / 'verify-credit-checkout-isolated.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.main(after_checkout=verify)
