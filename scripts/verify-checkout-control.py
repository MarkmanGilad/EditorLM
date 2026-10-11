"""Fresh localhost checkout gate acceptance. No provider or deployed service calls."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from hashlib import sha256
import html
import json
from pathlib import Path
import re
import secrets
import subprocess
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'gateway/account-service'))
from test_sales_admin import proposal
import httpx
import legal_routes
from account_gateway import AccountGateway
from auth_provider import AuthSession
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserSessions
from catalog_sync import CatalogSync
from checkout_control import CheckoutControl
from email_signin import EmailSignIn
from paddle_api import PaddleAPI, PaddleConfiguration
from paddle_catalog import PaddleCatalogAPI
from paddle_checkout import PaddleCheckout
from paddle_webhook import PaddleWebhook, WebhookConfiguration
from purchase_configuration import PurchaseConfiguration, PurchaseDocument
from purchase_gateway import PurchaseGateway
from test_account_deployment import TARGET as DEPLOYMENT
from test_admin_web import hidden_fields
from test_auth import MemoryStore
from test_browser import BrowserProvider
from test_paddle_api import KEY, TOKEN
from test_paddle_webhook import SECRET
from web_app import create_app
from fastapi.testclient import TestClient

ADMIN = 'be000000-0000-4000-8000-000000000001'
OTHER = 'be000000-0000-4000-8000-000000000002'
TARGET = {'environment': 'sandbox', 'project_ref': 'abcdefghijklmnopqrst', 'account_origin': 'https://test-account.editorlm.com'}
PRODUCT, PRICE = 'pro_' + 'p' * 26, 'pri_' + 'r' * 26
TOPUP_PRODUCT, TOPUP_PRICE = 'pro_' + 't' * 26, 'pri_' + 'u' * 26


def website_checks(db, call, web):
    state = {'aal': 'aal2', 'lost': None, 'amount': '1000'}
    provider_calls = []
    allowed = {'get_editorlm_admin_context', 'admin_get_editorlm_checkout_status', 'admin_prepare_editorlm_checkout_open',
               'admin_get_editorlm_checkout_open', 'admin_close_editorlm_checkout', 'admin_put_editorlm_purchase_policy'}

    def rpc(request):
        assert request.url.host == '127.0.0.1' and request.headers['authorization'] == 'Bearer synthetic-admin'
        name = request.url.path.rsplit('/', 1)[-1]
        assert name in allowed
        args = json.loads(request.content)
        assert all(re.fullmatch('p_[a-z0-9_]+', key) for key in args)
        statement = sql.SQL('select public.{}({})').format(sql.Identifier(name),
            sql.SQL(',').join(sql.SQL('{} => %s').format(sql.Identifier(k)) for k in args))
        try:
            result = call(statement, tuple(args.values()), aal=state['aal'])
        except psycopg.Error as error:
            return httpx.Response(400, json={'message': error.diag.message_primary})
        if state['lost'] == name:
            state['lost'] = None
            raise httpx.ReadError('synthetic lost committed reply')
        return httpx.Response(200, content=json.dumps(result), headers={'content-type': 'application/json'})

    def provider(request):
        assert request.url.host == 'sandbox-api.paddle.com' and request.method == 'GET'
        provider_calls.append(request.url.path)
        topup = request.url.path.endswith(TOPUP_PRODUCT) or request.url.path.endswith(TOPUP_PRICE)
        product_id, price_id = (TOPUP_PRODUCT, TOPUP_PRICE) if topup else (PRODUCT, PRICE)
        if request.url.path == '/products/' + product_id:
            value = {'id': product_id, 'name': 'Credits pack', 'type': 'standard', 'status': 'active', 'tax_category': 'saas'}
        else:
            assert request.url.path == '/prices/' + price_id
            value = {'id': price_id, 'product_id': product_id, 'name': 'Credits pack', 'type': 'standard', 'status': 'active',
                'unit_price': {'amount': state['amount'], 'currency_code': 'USD'}, 'tax_mode': 'internal', 'unit_price_overrides': [],
                'billing_cycle': None if topup else {'interval': 'month', 'frequency': 1}, 'trial_period': None, 'quantity': {'minimum': 1, 'maximum': 1}}
        return httpx.Response(200, json={'data': value})

    class Store(MemoryStore):
        ledger_unit = 'microcredits'
        lost = None
        health_failure = False

        def checkout_readiness(self, target, actor, request, action, data):
            assert target == TARGET and actor == ADMIN
            if self.health_failure and action == 'health':
                raise RuntimeError('synthetic monitor connection failure')
            result = web(request, action, data)
            if self.lost == action:
                self.lost = None
                raise RuntimeError('synthetic lost committed readiness reply')
            return result

    class Auth(BrowserProvider):
        def verified_user(self, token): return super().verified_user(token) | {'id': ADMIN}

    with ExitStack() as stack:
        root = Path(stack.enter_context(TemporaryDirectory(prefix='editorlm-checkout-legal-')))
        files, approved, documents = {}, {}, []
        for kind, version in [('terms', 'sales-v1'), ('privacy', 'privacy-v1')]:
            content = ('<!doctype html><html><body>Synthetic ' + kind + '</body></html>').encode()
            (root / (version + '.html')).write_bytes(content)
            files[version] = (version + '.html', 'text/html')
            approved[version] = {'kind': kind, 'sha256': sha256(content).hexdigest()}
            documents.append(PurchaseDocument(kind, version, sha256(content).hexdigest()))
        for key, value in [('LEGAL_ROOT', root), ('LEGAL_FILES', files), ('SALES_LEGAL_DOCUMENTS', approved)]:
            stack.enter_context(patch.object(legal_routes, key, value))
        gateway = AccountGateway('http://127.0.0.1', 'sb_publishable_fixture', local_test=True,
                                 ledger_unit='microcredits', transport=httpx.MockTransport(rpc))
        gateway.deployment = DEPLOYMENT
        stack.callback(gateway.close)
        store, auth = Store(lambda: 1000000), Auth()
        purchases = PurchaseGateway(gateway, PurchaseConfiguration(DEPLOYMENT, 'sandbox', tuple(documents)), local_test=True)
        catalog_api = PaddleCatalogAPI(PaddleConfiguration(DEPLOYMENT, 'sandbox', KEY), transport=httpx.MockTransport(provider))
        stack.callback(catalog_api.close)
        def no_payment(request): raise AssertionError('readiness attempted a payment call')
        payment_api = PaddleAPI(PaddleConfiguration(DEPLOYMENT, 'sandbox', KEY, TOKEN), transport=httpx.MockTransport(no_payment))
        stack.callback(payment_api.close)
        catalog = CatalogSync(store, gateway, catalog_api)
        checkout = PaddleCheckout(store, purchases, payment_api)
        webhook = PaddleWebhook(store, WebhookConfiguration(DEPLOYMENT, 'sandbox', SECRET))
        service = CheckoutControl(store, gateway, DEPLOYMENT, purchases=purchases, checkout=checkout, webhook=webhook, catalog=catalog)
        sessions = BrowserSessions(store, auth, clock=store.clock)
        with store.transaction() as tx:
            cookie = sessions.issue(tx, AuthSession('synthetic-admin', 'synthetic-refresh', 3600, ADMIN), 'en')
        app = create_app(EmailSignIn(store, auth, secrets.token_bytes(32), clock=store.clock), DEPLOYMENT.web_origin, gateway,
                        purchases=purchases, paddle_checkout=checkout, paddle_webhook=webhook, catalog_sync=catalog, checkout_control=service)
        client = stack.enter_context(TestClient(app, base_url=DEPLOYMENT.web_origin, follow_redirects=False))
        client.cookies.set(SESSION_COOKIE, cookie)
        path = '/admin/checkout'
        def post(suffix, fields, origin=DEPLOYMENT.web_origin):
            return client.post(path + suffix, data=fields, headers={'origin': origin})
        def fields(response, action):
            assert response.status_code in (200, 503), (response.status_code, response.text)
            for form in re.findall(r'<form\b[^>]*>(.*?)</form>', response.text, re.S):
                value = {k: html.unescape(v) for k, v in hidden_fields(SimpleNamespace(text=form)).items()}
                if value.get('action') == action: return value
            raise AssertionError('form not found: ' + action + ': ' + response.text[-1400:])
        db.execute("update editorlm_private.payment_monitor_health set healthy=true,completed_at=clock_timestamp()")
        page = client.get(path)
        policy = fields(page, 'policy') | {'quote_seconds': '600', 'reason': 'Synthetic policy <approval>'}
        assert post('/preview', policy, 'https://foreign.invalid').status_code == 403
        assert post('/preview', policy | {'csrf': 'bad'}).status_code == 403
        state['aal'] = 'aal1'
        assert post('/preview', policy).headers['location'] == '/admin/mfa'
        state['aal'] = 'aal2'
        reviewed = post('/preview', policy)
        assert 'Synthetic policy &lt;approval&gt;' in reviewed.text
        state['lost'] = 'admin_put_editorlm_purchase_policy'
        lost = post('/apply', fields(reviewed, 'policy'))
        assert lost.status_code == 503
        assert post('/apply', fields(lost, 'policy')).status_code == 303
        assert db.execute("select revision,quote_seconds from editorlm_private.purchase_policies where environment='sandbox'").fetchone() == (2, 600)
        opening = fields(client.get(path), 'open') | {'approval_reference': 'Synthetic acceptance report', 'reason': 'Synthetic gate review'}
        reviewed = fields(post('/preview', opening), 'open')
        state['lost'] = 'admin_prepare_editorlm_checkout_open'
        lost = post('/apply', reviewed)
        assert lost.status_code == 503
        saved = post('/apply', fields(lost, 'open'))
        assert saved.status_code == 303, saved.text
        location = saved.headers['location']
        pending = client.get(location)
        verify = fields(pending, 'verify')
        assert post('/operation', verify | {'action': 'enable'}).status_code == 409
        state['amount'] = '999'
        assert post('/operation', verify).status_code == 409
        assert db.execute('select checkout_enabled from public.embedding_service_config').fetchone() == (False,)
        state['amount'] = '1000'; store.lost = 'record'
        assert post('/operation', verify).status_code == 409
        ready = client.get(location)
        assert post('/operation', fields(ready, 'verify')).status_code == 303
        enable = fields(client.get(location), 'enable')
        original = (root / 'sales-v1.html').read_bytes()
        (root / 'sales-v1.html').write_text('changed synthetic terms', encoding='utf8')
        assert post('/operation', enable).status_code == 409
        (root / 'sales-v1.html').write_bytes(original)
        store.lost = 'enable'
        assert post('/operation', enable).status_code == 409
        assert db.execute('select checkout_enabled from public.embedding_service_config').fetchone() == (True,)
        assert post('/operation', enable).status_code == 303
        assert 'This opening was recorded' in client.get(location).text
        store.health_failure = True
        (root / 'sales-v1.html').write_text('changed synthetic terms after opening', encoding='utf8')
        before = len(provider_calls)
        closing = fields(client.get(path), 'close') | {'reason': 'Synthetic stop during monitor failure'}
        reviewed_close = fields(post('/preview', closing), 'close')
        state['lost'] = 'admin_close_editorlm_checkout'
        lost = post('/apply', reviewed_close)
        assert lost.status_code == 503
        assert post('/apply', fields(lost, 'close')).status_code == 303
        assert post('/operation', enable).status_code == 303
        assert db.execute('select checkout_enabled from public.embedding_service_config').fetchone() == (False,)
        assert len(provider_calls) == before and len(provider_calls) == 6
        assert db.execute('select count(*) from public.credit_ledger').fetchone()[0] == 0
        print('PASS real checkout admin HTTP binds reviewed legal policy MFA CSRF and staged GET proofs; lost replies recover without reopening or charging')


def main():
    if len(sys.argv) != 2 or not sys.argv[1].isdigit() or not 1024 <= int(sys.argv[1]) <= 65535:
        raise ValueError('localhost_port_required')
    params = dict(host='127.0.0.1', hostaddr='127.0.0.1', port=sys.argv[1], user='postgres',
                  password='', sslmode='disable', connect_timeout=15)
    name = 'editorlm_billing_test_' + secrets.token_hex(8) + '_credits'
    assert re.fullmatch('editorlm_billing_test_[a-f0-9]{16}_credits', name)
    baseline = subprocess.run(['node', '-e',
        "require('./scripts/prepare-accounts-baseline.cjs').prepareBaseline(process.cwd(),{ledgerUnit:'microcredits'}).then(x=>process.stdout.write(x.sql)).catch(()=>process.exit(1))"],
        cwd=ROOT, capture_output=True, text=True, encoding='utf8', timeout=30, check=True).stdout
    with psycopg.connect(**params, dbname='postgres', autocommit=True) as manager:
        manager.execute(sql.SQL('create database {}').format(sql.Identifier(name)))
        try:
            with psycopg.connect(**params, dbname=name, autocommit=True) as db:
                db.execute("""create schema auth;
                    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
                    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
                    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
                    create function auth.role() returns text language sql stable as $$ select auth.jwt()->>'role' $$;
                    grant usage on schema auth to anon,authenticated,service_role;""")
                db.execute(baseline)
                for who in (ADMIN, OTHER):
                    db.execute('insert into auth.users values(%s,%s,clock_timestamp())', (who, who + '@example.invalid'))
                db.execute("update public.editorlm_accounts set status='active'")
                db.execute('insert into public.editorlm_admins(account_id) values(%s)', (ADMIN,))

                def call(statement, args=(), *, role='authenticated', actor=ADMIN, aal='aal2', connection=None):
                    connection = connection or db
                    with connection.transaction():
                        connection.execute(sql.SQL('set local role {}').format(sql.Identifier(role)))
                        connection.execute("select set_config('request.jwt.claims',%s,true)",
                            (json.dumps({'sub': actor, 'role': role, 'aal': aal}),))
                        return connection.execute(statement, args).fetchone()[0]

                def rejected(callback, message):
                    try: callback()
                    except psycopg.Error as error: assert message in error.diag.message_primary, error.diag.message_primary
                    else: raise AssertionError('expected rejection: ' + message)

                def status(): return call('select public.admin_get_editorlm_checkout_status()')
                def close(revision, enabled, action=None):
                    return call('select public.admin_close_editorlm_checkout(%s,%s,%s,%s)',
                                (revision, enabled, action or str(uuid4()), 'Synthetic stop admission'))
                def web(request, action, data=None, **kwargs):
                    return call('select editorlm_web.checkout_readiness(%s,%s,%s,%s,%s)',
                        (Jsonb(TARGET), kwargs.pop('owner', ADMIN), request, action, Jsonb({} if data is None else data)),
                        role=kwargs.pop('role', 'editorlm_account_web'), **kwargs)
                prepare_sql = 'select public.admin_prepare_editorlm_checkout_open(%s,%s,%s,%s,%s,%s)'
                def preparation(action=None):
                    current = status()
                    return (current['revision'], current['enabled'], current['catalog_sha256'],
                            'Synthetic operations approval record', action or str(uuid4()), 'Synthetic opening review')
                def prepare(): return call(prepare_sql, preparation())

                initial = status()
                assert initial['enabled'] is False and initial['target'] is None and initial['revision'] == 0
                assert 'purchase_deployment_unconfigured' in initial['problems']
                rejected(lambda: call('select public.admin_get_editorlm_checkout_status()', aal='aal1'), 'admin_mfa_required')
                rejected(lambda: call('select public.admin_get_editorlm_checkout_status()', actor=OTHER), 'admin_required')
                rejected(lambda: prepare(), 'checkout_not_ready')
                closing = str(uuid4())
                assert close(0, False, closing) == {'enabled': False, 'revision': 1}
                assert close(0, False, closing) == {'enabled': False, 'revision': 1}
                db.execute('select editorlm_private.bind_payment_deployment(%s,%s,%s)', tuple(TARGET.values()))
                call('select public.admin_put_editorlm_purchase_policy(%s,0,900,%s,%s,%s,%s)',
                     ('sandbox', 'sales-v1', 'privacy-v1', str(uuid4()), 'Synthetic purchase policy'))
                track, plan = str(uuid4()), str(uuid4())
                call('select public.admin_put_editorlm_track(%s,%s,true,true,0,%s,%s)', (track, 'Synthetic track', str(uuid4()), 'Synthetic track'))
                call("select public.admin_put_editorlm_credit_plan(%s,%s,'Synthetic base','personal','1200','month',1,array[]::text[],true,true,0,%s,%s,'customer','',0)",
                     (plan, track, str(uuid4()), 'Synthetic plan'))
                call("select public.admin_put_editorlm_credit_rate('embedding','text-embedding-3-large','1',true,0,%s,%s)",
                     (str(uuid4()), 'Synthetic embedding rate'))
                definition = proposal(kind='base', billing_cycle='month', credits='1200', plan_id=plan, plan_revision=1)
                row = call('select public.admin_put_editorlm_sales_price(%s,0,%s,%s,%s)',
                           ('00000000-0000-4000-8000-000000000001', Jsonb(definition), str(uuid4()), 'Synthetic base price'))
                sync = call("select public.admin_prepare_editorlm_catalog_sync(%s,1,%s,'link','saas',%s,%s,%s,%s)",
                            (row['id'], row['definition_sha256'], PRODUCT, PRICE, str(uuid4()), 'Synthetic existing catalog'))
                observation = dict(environment='sandbox', product_id=PRODUCT, price_id=PRICE, product_active=True,
                    price_active=True, currency='USD', amount_minor='1000', tax_mode='included', billing_cycle='month',
                    quantity_min=1, quantity_max=1, trial=False)
                call('select editorlm_web.catalog_sync(%s,%s,%s,%s,%s)',
                    (Jsonb(TARGET), ADMIN, sync['id'], 'confirm', Jsonb({'receipt_id': str(uuid4()), 'evidence_sha256': 'a' * 64, 'observation': observation})),
                    role='editorlm_account_web')
                call('select public.admin_publish_editorlm_sales_price(%s,1,null,true,%s,%s)',
                     (row['id'], str(uuid4()), 'Synthetic published base'))
                assert status()['problems'] == ['checkout_topup_price_missing']
                rejected(lambda: prepare(), 'checkout_not_ready')
                topup = call('select public.admin_put_editorlm_sales_price(%s,0,%s,%s,%s)',
                             ('00000000-0000-4000-8000-000000000002', Jsonb(proposal()), str(uuid4()), 'Synthetic topup only'))
                topup_product, topup_price = TOPUP_PRODUCT, TOPUP_PRICE
                linked = call("select public.admin_prepare_editorlm_catalog_sync(%s,1,%s,'link','saas',%s,%s,%s,%s)",
                              (topup['id'], topup['definition_sha256'], topup_product, topup_price, str(uuid4()), 'Synthetic topup link'))
                call('select editorlm_web.catalog_sync(%s,%s,%s,%s,%s)',
                     (Jsonb(TARGET), ADMIN, linked['id'], 'confirm', Jsonb({'receipt_id': str(uuid4()), 'evidence_sha256': 'd' * 64,
                      'observation': observation | {'product_id': topup_product, 'price_id': topup_price, 'billing_cycle': 'once'}})), role='editorlm_account_web')
                call('select public.admin_publish_editorlm_sales_price(%s,1,null,true,%s,%s)',
                     (topup['id'], str(uuid4()), 'Synthetic topup publication'))
                assert status()['problems'] == []
                arguments = preparation()
                rejected(lambda: call(prepare_sql, arguments, aal='aal1'), 'admin_mfa_required')
                opening = call(prepare_sql, arguments)
                assert call(prepare_sql, arguments) == opening
                rejected(lambda: call(prepare_sql, arguments[:-1] + ('Different reason',)), 'conflict')
                for role in ('anon', 'authenticated', 'service_role'):
                    rejected(lambda: web(opening['id'], 'inspect', role=role), 'permission denied')
                rejected(lambda: web(opening['id'], 'inspect', owner=OTHER), 'admin_required')
                rejected(lambda: call('select * from editorlm_private.checkout_open_requests', role='editorlm_account_web'), 'permission denied')
                print('PASS checkout defaults closed, MFA and private authority hold, preparation is stable and close works without payment setup')

                request = opening['id']
                inspect = web(request, 'inspect')
                assert inspect['verified_count'] == 0 and inspect['next']['offer']['id'] == row['id']
                assert inspect['worker_healthy'] is False
                rejected(lambda: web(request, 'enable'), 'checkout_not_ready')
                def proof(): return {'receipt_id': str(uuid4()), 'price_id': row['id'], 'revision': 1,
                                     'evidence_sha256': 'b' * 64, 'observation': observation}
                evidence = proof()
                rejected(lambda: web(request, 'record', evidence | {'observation': observation | {'amount_minor': '1'}}), 'checkout_control_invalid')
                checked = web(request, 'record', evidence)
                assert checked['verified_count'] == 1 and checked['next']['offer']['id'] == topup['id']
                def topup_proof():
                    return proof() | {'price_id': topup['id'], 'observation': observation | {
                        'product_id': TOPUP_PRODUCT, 'price_id': TOPUP_PRICE, 'billing_cycle': 'once'}}
                checked = web(request, 'record', topup_proof())
                assert checked['verified_count'] == 2 and checked['next'] is None
                assert web(request, 'record', evidence)['verified_count'] == 2
                rejected(lambda: web(request, 'record', evidence | {'evidence_sha256': 'c' * 64}), 'checkout_control_receipt_conflict')
                rejected(lambda: web(request, 'enable'), 'checkout_not_ready')
                db.execute("insert into editorlm_private.payment_worker_health values('sandbox',gen_random_uuid(),clock_timestamp(),clock_timestamp())")
                db.execute("insert into editorlm_private.payment_monitor_health values('sandbox',gen_random_uuid(),clock_timestamp(),gen_random_uuid(),clock_timestamp(),true)")
                db.execute("insert into editorlm_private.payment_scans(environment,last_success_at) values('sandbox',clock_timestamp())")
                db.execute("insert into editorlm_private.adjustment_scans(environment,last_success_at) values('sandbox',clock_timestamp())")
                assert web(None, 'health') == {'healthy': True}
                db.execute("update editorlm_private.payment_worker_health set completed_at=clock_timestamp()-interval '6 minutes'")
                rejected(lambda: web(request, 'enable'), 'checkout_not_ready')
                db.execute("update editorlm_private.payment_worker_health set completed_at=clock_timestamp()")
                print('PASS opening requires exact fresh provider observations plus worker monitor payment and adjustment freshness')

                db.execute("create function editorlm_private.test_checkout_fail() returns trigger language plpgsql as $$ begin raise exception 'synthetic_checkout_failure'; end $$")
                db.execute("create trigger test_checkout_fail before insert on public.editorlm_admin_audit for each row when (new.action='checkout_open_verified') execute function editorlm_private.test_checkout_fail()")
                rejected(lambda: web(request, 'enable'), 'synthetic_checkout_failure')
                assert status()['enabled'] is False and status()['revision'] == 1
                assert web(request, 'inspect')['state'] == 'prepared'
                db.execute('drop trigger test_checkout_fail on public.editorlm_admin_audit')
                enabled = web(request, 'enable')
                assert enabled['state'] == 'applied' and enabled['result'] == {'enabled': True, 'revision': 2}
                assert web(request, 'enable') == enabled
                assert close(2, True) == {'enabled': False, 'revision': 3}
                assert web(request, 'enable') == enabled
                assert status()['enabled'] is False
                assert db.execute("select count(*) from public.editorlm_admin_audit where action='checkout_open_verified'").fetchone()[0] == 1
                print('PASS late audit failure rolls back admission and revision; lost opening reply replays once and cannot reopen after closure')

                stale = prepare()
                old = proof()
                db.execute("insert into editorlm_private.checkout_price_checks values(%s,%s,%s,1,%s,%s,clock_timestamp()-interval '6 minutes')",
                           (stale['id'], old['receipt_id'], row['id'], old['evidence_sha256'], Jsonb(observation)))
                assert web(stale['id'], 'inspect')['verified_count'] == 0
                rejected(lambda: web(stale['id'], 'enable'), 'checkout_not_ready')
                expired = prepare()
                db.execute("update editorlm_private.checkout_open_requests set expires_at=clock_timestamp()-interval '1 second' where id=%s", (expired['id'],))
                rejected(lambda: web(expired['id'], 'inspect'), 'checkout_control_expired')
                changed = prepare()
                call("select public.admin_put_editorlm_credit_rate('embedding','text-embedding-3-large','2',true,1,%s,%s)",
                     (str(uuid4()), 'Synthetic revised rate'))
                rejected(lambda: web(changed['id'], 'inspect'), 'checkout_control_changed')
                print('PASS expired provider evidence, expired review and changed local rate cannot open checkout')

                competing = [prepare(), prepare()]
                for pending in competing:
                    web(pending['id'], 'record', proof())
                    web(pending['id'], 'record', topup_proof())
                def enable_concurrent(pending):
                    with psycopg.connect(**params, dbname=name, autocommit=True) as connection:
                        try: return web(pending['id'], 'enable', connection=connection)['state']
                        except psycopg.Error as error: return error.diag.message_primary
                with ThreadPoolExecutor(max_workers=2) as executor:
                    results = list(executor.map(enable_concurrent, competing))
                assert sorted(results) == ['applied', 'checkout_control_changed'], results
                assert status()['revision'] == 4
                db.execute("update editorlm_private.payment_monitor_health set healthy=false")
                assert close(4, True) == {'enabled': False, 'revision': 5}
                assert db.execute('select count(*) from public.credit_ledger').fetchone()[0] == 0
                assert db.execute('select count(*) from editorlm_private.paid_credit_allocations').fetchone()[0] == 0
                print('PASS competing openings commit once; stopping unhealthy checkout never grants credits or changes paid allocations')
                website_checks(db, call, web)
                # Required offer kinds cannot be omitted when opening, even
                # though settlement and the close control remain available.
                call('select public.admin_publish_editorlm_sales_price(%s,1,1,false,%s,%s)',
                     (row['id'], str(uuid4()), 'Synthetic disable subscription offer'))
                assert status()['problems'] == ['checkout_base_price_missing']
                rejected(lambda: prepare(), 'checkout_not_ready')
                call('select public.admin_publish_editorlm_sales_price(%s,1,1,true,%s,%s)',
                     (row['id'], str(uuid4()), 'Synthetic restore subscription offer'))
                call('select public.admin_publish_editorlm_sales_price(%s,1,1,false,%s,%s)',
                     (topup['id'], str(uuid4()), 'Synthetic disable topup offer'))
                assert status()['problems'] == ['checkout_topup_price_missing']
                rejected(lambda: prepare(), 'checkout_not_ready')
                call('select public.admin_publish_editorlm_sales_price(%s,1,1,true,%s,%s)',
                     (topup['id'], str(uuid4()), 'Synthetic restore topup offer'))
                db.execute('update public.editorlm_tracks set active=false where id=%s', (track,))
                assert status()['problems'] == ['checkout_catalog_invalid']
                rejected(lambda: prepare(), 'checkout_not_ready')
                db.execute('update public.editorlm_tracks set active=true where id=%s', (track,))
                call("select public.admin_put_editorlm_credit_rate('embedding','text-embedding-3-large','2',false,2,%s,%s)",
                     (str(uuid4()), 'Synthetic disable embedding rate'))
                assert status()['problems'] == ['checkout_embedding_rate_missing']
                rejected(lambda: prepare(), 'checkout_not_ready')
                assert close(status()['revision'], False)['enabled'] is False
                print('PASS readiness requires subscription and topup offers with an active plan track and full rates before opening')
        finally:
            manager.execute(sql.SQL('drop database {}').format(sql.Identifier(name)))


if __name__ == '__main__': main()
