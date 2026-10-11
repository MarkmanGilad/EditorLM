"""Restricted SQL + mocked mail acceptance; called only by disposable probe."""
import json
from pathlib import Path
import secrets
import sys
from uuid import uuid4

import httpx
from psycopg import sql
from psycopg.conninfo import make_conninfo

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'gateway' / 'account-service'))
from account_deployment import AccountDeployment
from payment_notice import NoticeConfiguration
from payment_store import PaymentStoreFault
from trial_retention_notice import TrialRetentionSender
from trial_retention_worker import TrialRetentionStore, TrialRetentionWorker
from flow_store import FlowStore
from secret_records import RecordCipher
from payment_health import TrialHealth
from email_signin import EmailSignIn
from test_auth import FakeProvider
from web_app import create_app
from fastapi.testclient import TestClient


def verify(db, parameters, name, account, at, current):
    # Earlier journal fixtures remain intact but no longer qualify for new
    # notices. Their already dispatched receipts still remain unresolved.
    db.execute('update public.editorlm_accounts set ever_paid=true')
    at(61)
    deployment = AccountDeployment('credits-new-azure', 'a' * 20, 'https://billing-test.editorlm.com', 'microcredits')
    config = NoticeConfiguration(deployment, 'sandbox', 're_synthetic_only_key', 'alerts@example.invalid',
                                 'unused@example.invalid', 'reply@example.invalid')
    db.execute('insert into editorlm_private.payment_deployment(environment,project_ref,account_origin) values(%s,%s,%s)',
               ('sandbox', deployment.project_ref, deployment.web_origin))
    role = 'trial_probe_' + secrets.token_hex(8)
    web_role = 'trial_health_probe_' + secrets.token_hex(8)
    try:
        db.execute(sql.SQL('create role {} login inherit').format(sql.Identifier(role)))
        db.execute(sql.SQL('grant editorlm_trial_notifier to {}').format(sql.Identifier(role)))
        store = TrialRetentionStore(make_conninfo(host='127.0.0.1', port=parameters['port'], dbname=name,
            user=role, password='', sslmode='disable'), config, local_test=True)
        connection = store.connection
        def timed_connection():
            result = connection()
            result.execute("select set_config('editorlm.test_retention_time',%s,false)", (current[0].isoformat(),))
            result.commit()
            return result
        store.connection = timed_connection
        store.verify_authority()
        db.execute(sql.SQL('create role {} login inherit').format(sql.Identifier(web_role)))
        db.execute(sql.SQL('grant editorlm_account_web to {}').format(sql.Identifier(web_role)))
        web = FlowStore(make_conninfo(host='127.0.0.1', port=parameters['port'], dbname=name,
            user=web_role, password='', sslmode='disable'), RecordCipher('test', {'test': secrets.token_bytes(32)}),
            ledger_unit='microcredits')
        web.verify_authority()
        assert web.trial_notifier_health(store.target) == {'healthy': False}
        run_a, run_b = str(uuid4()), str(uuid4())
        assert store.call('heartbeat', run_a, False, False) == {'recorded': True}
        assert web.trial_notifier_health(store.target) == {'healthy': False}
        assert store.call('heartbeat', run_a, True, True) == {'recorded': True}
        complete = db.execute('select completed_at from editorlm_private.trial_notifier_health').fetchone()
        store.call('heartbeat', run_a, True, True)
        assert db.execute('select completed_at from editorlm_private.trial_notifier_health').fetchone() == complete
        flow = EmailSignIn(web, FakeProvider(), secrets.token_bytes(32))
        health_reader = TrialHealth(web, deployment, 'sandbox')
        with TestClient(create_app(flow, deployment.web_origin, trial_health=health_reader),
                        base_url=deployment.web_origin) as client:
            response = client.get('/healthz/trial-notifications')
            assert (response.status_code, response.json()) == (200, {'status': 'ok'})
            assert client.get('/healthz/payments').status_code == 503
            store.call('heartbeat', run_b, False, False)
            assert store.call('heartbeat', run_a, True, True) == {'recorded': False}
            store.call('heartbeat', run_b, True, False)
            health_reader.checked_at = None
            response = client.get('/healthz/trial-notifications')
            assert (response.status_code, response.json()) == (503, {'status': 'unavailable'})
        try:
            store.call('heartbeat', run_b, True, True)
        except PaymentStoreFault:
            pass
        else:
            raise AssertionError('trial completion cannot change its outcome on replay')
        run_c = str(uuid4())
        store.call('heartbeat', run_c, False, False)
        store.call('heartbeat', run_c, True, True)
        for offset, expected in (('-6 minutes', True), ('-11 minutes', False), ('1 minute', False)):
            db.execute('update editorlm_private.trial_notifier_health set completed_at=clock_timestamp()+%s::interval', (offset,))
            assert web.trial_notifier_health(store.target) == {'healthy': expected}
        try:
            web.trial_notifier_health(store.target | {'environment': 'live'})
        except Exception:
            pass
        else:
            raise AssertionError('foreign environment was accepted')
        for statement in ('select * from editorlm_private.trial_notifier_health',
                          "select editorlm_retention.heartbeat('{}',gen_random_uuid(),false,false)"):
            try:
                with web.transaction() as tx: tx.connection.execute(statement)
            except Exception as error: assert getattr(error, 'sqlstate', None) == '42501'
            else: raise AssertionError('web health reader obtained write or table authority')
        print('PASS trial freshness has independent target-bound SQL receipts, immutable completion time, ten-minute expiry and read-only HTTP health without Paddle')
        for statement in ('select * from auth.users', 'select * from public.credit_ledger',
                          'select * from editorlm_private.trial_notifier_health',
                          'select * from editorlm_private.trial_retention_cases',
                          "select editorlm_payments.claim('{}',gen_random_uuid())",
                          "select editorlm_private.plan_trial_retention(gen_random_uuid())"):
            try:
                with store.connection() as restricted: restricted.execute(statement)
            except Exception as error: assert getattr(error, 'sqlstate', None) == '42501'
            else: raise AssertionError('trial notifier exceeded its authority')
        db.execute(sql.SQL('grant execute on function editorlm_retention.status(jsonb) to {}').format(sql.Identifier('editorlm_payment_monitor')))
        # The normal monitor must reject even a seemingly harmless extra
        # retention function, because its audited contract is a closed set.
        from payment_monitor import MonitorStore
        other = 'trial_monitor_probe_' + secrets.token_hex(8)
        db.execute(sql.SQL('create role {} login inherit').format(sql.Identifier(other)))
        try:
            db.execute(sql.SQL('grant editorlm_payment_monitor to {}').format(sql.Identifier(other)))
            db.execute(sql.SQL('grant usage on schema editorlm_retention to {}').format(sql.Identifier(other)))
            monitor = MonitorStore(make_conninfo(host='127.0.0.1', port=parameters['port'], dbname=name,
                user=other, password='', sslmode='disable'), config, local_test=True)
            try: monitor.verify_authority()
            except ValueError: pass
            else: raise AssertionError('monitor accepted unrelated retention authority')
        finally:
            db.execute(sql.SQL('drop owned by {}').format(sql.Identifier(other)))
            db.execute(sql.SQL('drop role {}').format(sql.Identifier(other)))
            db.execute('revoke execute on function editorlm_retention.status(jsonb) from editorlm_payment_monitor')

        calls = []
        def provider(request):
            body = json.loads(request.content)
            calls.append((request.headers['Idempotency-Key'], body))
            return httpx.Response(200, json={'id': str(uuid4())})
        worker = TrialRetentionWorker(store, config, transport=httpx.MockTransport(provider))
        first = account()
        outcome=worker.send_one()
        assert outcome=='accepted',('first synthetic trial notice',outcome,'provider_calls',len(calls))
        assert len(calls) == 1 and calls[0][1]['to'] == [first[0] + '@example.invalid']
        assert worker.send_one() == 'idle' and len(calls) == 1
        receipt = db.execute('select n.id,n.accepted_at,c.delete_not_before from editorlm_private.trial_retention_notices n '
            'join editorlm_private.trial_retention_cases c on c.id=n.case_id where c.account_id=%s', (first[0],)).fetchone()
        assert receipt[2] > receipt[1]

        changed = account(); job = store.call('prepare_notice')
        assert job['notice']['account_id'] == changed[0]
        sender = TrialRetentionSender(config, transport=httpx.MockTransport(provider))
        # No direct send here: use the same configured closed template to get
        # a valid digest; the changed SQL recipient must still veto the claim.
        try: route = sender.route_hash(job['notice'])
        finally: sender.close()
        db.execute('update auth.users set email=%s where id=%s', ('changed@example.invalid', changed[0]))
        try: store.call('claim_notice', job, route)
        except PaymentStoreFault: pass
        else: raise AssertionError('prepared old recipient was accepted')
        assert worker.send_one() == 'accepted'
        assert len(calls) == 2 and calls[-1][1]['to'] == ['changed@example.invalid']

        paid = account(); job = store.call('prepare_notice')
        assert job['notice']['account_id'] == paid[0]
        db.execute('update public.editorlm_accounts set ever_paid=true where id=%s', (paid[0],))
        assert store.call('claim_notice', job, 'b' * 64)['send_allowed'] is False
        assert len(calls) == 2

        lost = account(); real_call = store.call; fail = [True]
        def lose_claim(action, *args):
            result = real_call(action, *args)
            if action == 'claim_notice' and fail[0]:
                assert args[0]['notice']['account_id'] == lost[0]
                assert result['send_allowed'] is True
                fail[0] = False
                raise PaymentStoreFault()
            return result
        store.call = lose_claim
        assert worker.send_one() == 'uncertain' and len(calls) == 2
        assert fail == [False], 'lost-claim test must reach its committed fault injection'
        store.call = real_call
        replay_outcome = worker.send_one()
        assert replay_outcome == 'idle' and len(calls) == 2, ('lost-claim replay', replay_outcome, 'provider_calls', len(calls))
        at(62)
        assert store.call('status')['unresolved'] >= 1

        recovered = account(); fail = [True]
        def lose_finish(action, *args):
            result = real_call(action, *args)
            if action == 'finish_notice' and fail[0]:
                fail[0] = False
                raise PaymentStoreFault()
            return result
        store.call = lose_finish
        assert worker.send_one() == 'accepted' and len(calls) == 3
        store.call = real_call
        assert db.execute('select count(*) from editorlm_private.trial_notice_results r '
            'join editorlm_private.trial_retention_notices n on n.id=r.notice_id '
            'join editorlm_private.trial_retention_cases c on c.id=n.case_id where c.account_id=%s', (recovered[0],)).fetchone() == (1,)
        assert worker.send_one() == 'idle' and len(calls) == 3
        monitored = worker.run_monitored()
        assert monitored['status'] == 'attention' and monitored['unresolved'] >= 1
        assert web.trial_notifier_health(store.target) == {'healthy': False}
        assert len(calls) == 3
        print('PASS restricted trial worker uses verified recipients, cancels paid claims, never resends lost claims and replays only durable delivery receipts')
    finally:
        for name_ in (web_role, role):
            if db.execute('select 1 from pg_roles where rolname=%s', (name_,)).fetchone():
                db.execute(sql.SQL('drop owned by {}').format(sql.Identifier(name_)))
                db.execute(sql.SQL('drop role {}').format(sql.Identifier(name_)))
