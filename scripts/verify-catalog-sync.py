"""Disposable localhost catalog authority/dispatch acceptance; no provider calls."""
from concurrent.futures import ThreadPoolExecutor
import json
import html
from pathlib import Path
import re
import secrets
import subprocess
import sys
from uuid import uuid4
from types import SimpleNamespace

import httpx
import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'gateway/account-service'))
from test_sales_admin import proposal
from account_gateway import AccountGateway
from catalog_sync import CatalogSync
from paddle_api import PaddleConfiguration, PaddleFault
from paddle_catalog import PaddleCatalogAPI
from test_account_deployment import TARGET as DEPLOYMENT
from test_paddle_api import KEY
from test_auth import MemoryStore
from test_browser import BrowserProvider
from test_admin_web import hidden_fields
from auth_provider import AuthSession
from browser_sessions import BrowserSessions
from browser_routes import SESSION_COOKIE
from email_signin import EmailSignIn
from web_app import create_app
from fastapi.testclient import TestClient

ADMIN = 'bd000000-0000-4000-8000-000000000001'
OTHER = 'bd000000-0000-4000-8000-000000000002'
TARGET = {'environment': 'sandbox', 'project_ref': 'abcdefghijklmnopqrst', 'account_origin': 'https://test-account.editorlm.com'}
PRODUCT, PRICE = 'pro_' + 'p' * 26, 'pri_' + 'r' * 26


def coordinator_checks(call, web, draft):
    """Real catalog SQL behind actual account/provider wire adapters."""
    PRODUCT, PRICE = None, None
    class Store(MemoryStore):
        ledger_unit = 'microcredits'
        lost = None

        def catalog_sync(self, target, actor, operation, action, data):
            assert target == TARGET and actor == ADMIN
            result = web(operation, action, data)
            if self.lost == action:
                self.lost = None
                raise RuntimeError('synthetic_lost_database_reply')
            return result

    auth_level = {'aal': 'aal2'}
    def rpc(request):
        assert request.url.host == '127.0.0.1'
        assert request.headers['authorization'] == 'Bearer synthetic-admin'
        method = request.url.path.rsplit('/', 1)[-1]
        args = json.loads(request.content)
        signatures = {
            'get_editorlm_admin_context': [],
            'admin_get_editorlm_sales_price': ['p_id', 'p_revision'],
            'admin_get_editorlm_catalog_sync': ['p_price_id', 'p_revision'],
            'admin_prepare_editorlm_catalog_sync': ['p_price_id', 'p_revision', 'p_expected_sha256', 'p_mode',
                'p_tax_category', 'p_product', 'p_price', 'p_action_id', 'p_reason'],
        }
        names = signatures[method]
        assert set(args) == set(names)
        try:
            result = call('select public.' + method + '(' + ','.join('%s' for _ in names) + ')', tuple(args[n] for n in names), aal=auth_level['aal'])
            return httpx.Response(200, content=json.dumps(result), headers={'content-type': 'application/json'})
        except psycopg.Error as error:
            return httpx.Response(400, json={'message': error.diag.message_primary})

    store = Store(lambda: 1000000)
    context = SimpleNamespace(user_id=ADMIN, access_token='synthetic-admin')
    config = PaddleConfiguration(DEPLOYMENT, 'sandbox', KEY)
    requests, inventory, behavior = [], {}, {'post': 'timeout'}

    def provider(request):
        assert request.url.host == 'sandbox-api.paddle.com'
        requests.append((request.method, request.url.path))
        path = request.url.path
        if request.method == 'POST':
            body = json.loads(request.content)
            value = body | {'id': PRODUCT if path == '/products' else PRICE, 'status': 'active'}
            inventory[value['id']] = value
            if behavior['post'] == 'timeout':
                raise httpx.ReadTimeout('synthetic provider timeout')
            if behavior['post'] == 'reject':
                inventory.pop(value['id'])
                return httpx.Response(400, json={'error': {'code': 'invalid_request', 'detail': 'synthetic rejection'}})
            return httpx.Response(201, json={'data': value})
        if path in {'/products', '/prices'}:
            prefix = 'pro_' if path == '/products' else 'pri_'
            return httpx.Response(200, json={'data': [v for k, v in sorted(inventory.items()) if k.startswith(prefix)],
                'meta': {'pagination': {'per_page': 30, 'has_more': False, 'next': ''}}})
        return httpx.Response(200, json={'data': inventory[path.rsplit('/', 1)[-1]]})

    with httpx.MockTransport(rpc) as account_transport, httpx.MockTransport(provider) as provider_transport:
        gateway = AccountGateway('http://127.0.0.1', 'sb_publishable_fixture', local_test=True,
                                 ledger_unit='microcredits', transport=account_transport)
        gateway.deployment = DEPLOYMENT
        api = PaddleCatalogAPI(config, transport=provider_transport)
        service = CatalogSync(store, gateway, api)
        try:
            def prepare():
                nonlocal PRODUCT, PRICE
                PRODUCT, PRICE = 'pro_' + uuid4().hex[:26], 'pri_' + uuid4().hex[:26]
                row = draft()
                return service.prepare(context, row, 'create', 'saas', None, None, str(uuid4()), 'Synthetic sync approval')

            item = prepare(); op = item['id']; receipt = str(uuid4())
            assert service.get(context, item['price_id'], 1) == item
            assert service.send(context, op, 'product', receipt)['state'] == 'product_uncertain'
            assert service.send(context, op, 'product', receipt)['send_allowed'] is False
            assert service.send(context, op, 'product', str(uuid4()))['send_allowed'] is False
            assert requests == [('POST', '/products')]
            assert service.inventory(context, op)['candidates'] == [PRODUCT]
            saved_tags = inventory[PRODUCT]['custom_data']
            inventory[PRODUCT]['custom_data'] = {}
            try: service.recover_product(context, op, PRODUCT, str(uuid4()))
            except PaddleFault: pass
            else: raise AssertionError('foreign product accepted')
            assert service.inspect(context, op)['state'] == 'product_uncertain'
            inventory[PRODUCT]['custom_data'] = saved_tags
            assert service.recover_product(context, op, PRODUCT, str(uuid4()))['state'] == 'product_ready'
            assert service.send(context, op, 'price', str(uuid4()))['state'] == 'price_uncertain'
            assert service.inventory(context, op)['candidates'] == [PRICE]
            assert service.confirm(context, op, str(uuid4()), recovered_price=PRICE)['state'] == 'confirmed'
            previous = len(requests)
            assert service.confirm(context, op, str(uuid4()))['state'] == 'confirmed'
            assert len(requests) == previous
            assert sum(method == 'POST' for method, _ in requests) == 2
            print('PASS catalog service resolves both uncertain POSTs through matching inventory and fresh GETs without another creation')

            behavior['post'] = 'success'
            item = prepare(); op = item['id']; receipt = str(uuid4()); store.lost = 'begin_product'
            previous = len(requests)
            try: service.send(context, op, 'product', receipt)
            except RuntimeError as error: assert str(error) == 'synthetic_lost_database_reply'
            else: raise AssertionError('expected lost begin reply')
            assert service.send(context, op, 'product', receipt)['send_allowed'] is False
            assert len(requests) == previous
            # Even an inventory with no matching item does not reopen the fence.
            assert service.inventory(context, op)['candidates'] == []
            assert service.send(context, op, 'product', str(uuid4()))['send_allowed'] is False

            item = prepare(); op = item['id']; receipt = str(uuid4()); store.lost = 'finish_product'
            try: service.send(context, op, 'product', receipt)
            except RuntimeError: pass
            else: raise AssertionError('expected lost finish reply')
            previous = len(requests)
            assert service.send(context, op, 'product', receipt)['state'] == 'product_ready'
            assert len(requests) == previous
            assert service.send(context, op, 'price', str(uuid4()))['state'] == 'verify_ready'
            store.lost = 'confirm'
            try: service.confirm(context, op, str(uuid4()))
            except RuntimeError: pass
            else: raise AssertionError('expected lost confirmation reply')
            previous = len(requests)
            assert service.confirm(context, op, str(uuid4()))['state'] == 'confirmed'
            assert len(requests) == previous
            print('PASS catalog service lost begin prevents POST and lost finish or confirmation recovers committed state')

            behavior['post'] = 'reject'
            item = prepare(); op = item['id']; receipt = str(uuid4())
            assert service.send(context, op, 'product', receipt)['state'] == 'product_rejected'
            previous = len(requests)
            assert service.send(context, op, 'product', receipt)['send_allowed'] is False
            assert len(requests) == previous
            behavior['post'] = 'success'
            assert service.send(context, op, 'product', str(uuid4()))['state'] == 'product_ready'
            assert len(requests) == previous + 1
            print('PASS definitive provider rejection permits only a new explicitly approved attempt')

            class Browser(BrowserProvider):
                def verified_user(self, token):
                    return super().verified_user(token) | {'id': ADMIN}

            browser = Browser()
            sessions = BrowserSessions(store, browser, clock=store.clock)
            with store.transaction() as tx:
                cookie = sessions.issue(tx, AuthSession('synthetic-admin', 'synthetic-refresh', 3600, ADMIN), 'en')
            csrf = sessions.read(cookie).csrf
            app = create_app(EmailSignIn(store, browser, secrets.token_bytes(32), clock=store.clock),
                             DEPLOYMENT.web_origin, gateway, catalog_sync=service)
            with TestClient(app, base_url=DEPLOYMENT.web_origin, follow_redirects=False) as client:
                client.cookies.set(SESSION_COOKIE, cookie)
                path = '/admin/sales-prices/sync'
                def post(suffix, fields, origin=DEPLOYMENT.web_origin):
                    return client.post(path + suffix, data=fields, headers={'origin': origin})
                def fields(response, action=None):
                    assert response.status_code == 200, response.text
                    forms = re.findall(r'<form\b[^>]*>(.*?)</form>', response.text, re.S)
                    for form in forms:
                        values = {k: html.unescape(v) for k, v in hidden_fields(SimpleNamespace(text=form)).items()}
                        if action is None and 'price' in values or action is not None and values.get('action') == action:
                            return values
                    raise AssertionError('form missing: ' + str(action))

                row = draft()
                PRODUCT, PRICE = 'pro_' + uuid4().hex[:26], 'pri_' + uuid4().hex[:26]
                url = path + '?price=' + row['id'] + '&revision=1'
                initial = client.get(url)
                assert 'Paddle tax category' in initial.text, (initial.status_code, initial.text)
                form = fields(initial) | {'mode': 'create', 'tax_category': 'saas', 'product': '', 'provider_price': '',
                                          'reason': 'Synthetic <review> & consent'}
                before = len(requests)
                assert post('/preview', form, 'https://foreign.invalid').status_code == 403
                assert post('/preview', form | {'csrf': 'bad'}).status_code == 403
                assert post('/preview', form | {'unreviewed': 'value'}).status_code == 403
                assert client.get(url + '&revision=1').status_code == 403
                auth_level['aal'] = 'aal1'
                assert post('/preview', form).headers['location'] == '/admin/mfa'
                auth_level['aal'] = 'aal2'
                reviewed = post('/preview', form)
                assert 'Synthetic &lt;review&gt; &amp; consent' in reviewed.text
                reviewed_form = fields(reviewed)
                assert len(requests) == before
                saved = post('/prepare', reviewed_form)
                assert saved.status_code == 303, saved.text
                assert post('/prepare', reviewed_form).headers['location'] == saved.headers['location']
                assert len(requests) == before
                behavior['post'] = 'timeout'
                product_form = fields(client.get(url), 'product')
                assert post('/action', product_form).status_code == 303
                before = len(requests)
                assert post('/action', product_form).status_code == 303
                assert len(requests) == before
                unresolved = client.get(url)
                inventory_page = post('/action', fields(unresolved, 'inventory'))
                recovered = post('/action', fields(inventory_page, 'recover'))
                assert recovered.status_code == 303, recovered.text
                behavior['post'] = 'success'
                assert post('/action', fields(client.get(url), 'price')).status_code == 303
                assert post('/action', fields(client.get(url), 'confirm')).status_code == 303
                done = client.get(url)
                assert 'Paddle product and price verified' in done.text
                assert service.catalog.get('synthetic-admin', row['id'], 1)['enabled'] is False
                assert not any(k == 'product' for k in re.findall('name="action" value="([^"]+)"', done.text))
                print('PASS catalog admin HTTP preview consent MFA CSRF replay recovery and confirmation through real SQL without publication')

                # Existing Sandbox catalog items can be linked without any POST
                # to Paddle. A price changed after review must remain unconfirmed.
                linked_row = draft()
                external_product, external_price = 'pro_' + uuid4().hex[:26], 'pri_' + uuid4().hex[:26]
                inventory[external_product] = inventory[PRODUCT] | {'id': external_product, 'custom_data': None}
                inventory[external_price] = inventory[PRICE] | {'id': external_price, 'product_id': external_product, 'custom_data': None}
                linked_url = path + '?price=' + linked_row['id'] + '&revision=1'
                linked_fields = fields(client.get(linked_url)) | {'mode': 'link', 'tax_category': 'saas',
                    'product': external_product, 'provider_price': external_price, 'reason': 'Reviewed existing Sandbox items'}
                post_count = sum(method == 'POST' for method, _ in requests)
                assert post('/prepare', fields(post('/preview', linked_fields))).status_code == 303
                confirm_form = fields(client.get(linked_url), 'confirm')
                inventory[external_price]['unit_price'] = {'amount': '999', 'currency_code': 'USD'}
                refused = post('/action', confirm_form)
                assert refused.status_code == 409
                assert service.get(context, linked_row['id'], 1)['state'] == 'verify_ready'
                assert not service.catalog.get('synthetic-admin', linked_row['id'], 1)['provider_confirmed']
                inventory[external_price]['unit_price'] = {'amount': '1000', 'currency_code': 'USD'}
                assert post('/action', confirm_form).status_code == 303
                assert 'Paddle product and price verified' in client.get(linked_url).text
                assert sum(method == 'POST' for method, _ in requests) == post_count
                assert not service.catalog.get('synthetic-admin', linked_row['id'], 1)['enabled']
                assert KEY not in done.text and 'synthetic-admin' not in done.text
                print('PASS existing Sandbox product and price are linked through admin HTTP without provider creation and changed price is refused')
        finally:
            gateway.close()
            api.close()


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
                db.execute('select editorlm_private.bind_payment_deployment(%s,%s,%s)', tuple(TARGET.values()))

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

                def draft():
                    return call('select public.admin_put_editorlm_sales_price(%s,0,%s,%s,%s)',
                        (str(uuid4()), Jsonb(proposal()), str(uuid4()), 'Synthetic catalog price'))

                prepare_sql = 'select public.admin_prepare_editorlm_catalog_sync(%s,%s,%s,%s,%s,%s,%s,%s,%s)'
                def preparation(row, mode='create', operation=None):
                    return (row['id'], row['revision'], row['definition_sha256'], mode, 'saas',
                            PRODUCT if mode == 'link' else None, PRICE if mode == 'link' else None,
                            operation or str(uuid4()), 'Synthetic catalog approval')

                def web(op, action, data, **kwargs):
                    return call('select editorlm_web.catalog_sync(%s,%s,%s,%s,%s)',
                        (Jsonb(TARGET), kwargs.pop('owner', ADMIN), op, action, Jsonb(data)),
                        role=kwargs.pop('role', 'editorlm_account_web'), **kwargs)

                row = draft(); arguments = preparation(row)
                rejected(lambda: call(prepare_sql, arguments, aal='aal1'), 'admin_mfa_required')
                rejected(lambda: call(prepare_sql, arguments, actor=OTHER), 'admin_required')
                operation = call(prepare_sql, arguments)
                assert call(prepare_sql, arguments) == operation
                rejected(lambda: call(prepare_sql, preparation(row)), 'catalog_sync_already_prepared')
                rejected(lambda: call(prepare_sql, arguments[:-1] + ('Changed reason',)), 'conflict')
                for role in ('anon', 'authenticated', 'service_role'):
                    rejected(lambda: web(operation['id'], 'inspect', {}, role=role), 'permission denied')
                rejected(lambda: web(operation['id'], 'inspect', {}, owner=OTHER), 'admin_required')
                rejected(lambda: call('select count(*) from editorlm_private.catalog_sync_operations', role='editorlm_account_web'), 'permission denied')
                print('PASS catalog preparation MFA, exact replay, single version and restricted authority')

                ids = [str(uuid4()), str(uuid4())]
                def begin_concurrent(dispatch):
                    with psycopg.connect(**params, dbname=name, autocommit=True) as connection:
                        return web(operation['id'], 'begin_product', {'receipt_id': dispatch}, connection=connection)
                with ThreadPoolExecutor(max_workers=2) as executor:
                    results = list(executor.map(begin_concurrent, ids))
                assert sum(result['send_allowed'] for result in results) == 1
                dispatched = next(result for result in results if result['send_allowed'])
                dispatch = dispatched['dispatch_id']
                assert web(operation['id'], 'begin_product', {'receipt_id': dispatch})['send_allowed'] is False
                assert web(operation['id'], 'begin_product', {'receipt_id': str(uuid4())})['send_allowed'] is False
                finish = dict(receipt_id=str(uuid4()), dispatch_id=dispatch, outcome='unknown', provider_id=None, evidence_sha256=None)
                uncertain = web(operation['id'], 'finish_product', finish)
                assert uncertain['state'] == 'product_uncertain'
                assert web(operation['id'], 'finish_product', finish) == uncertain
                assert web(operation['id'], 'begin_product', {'receipt_id': str(uuid4())})['send_allowed'] is False
                rejected(lambda: web(operation['id'], 'finish_product', finish | {'outcome': 'created', 'provider_id': PRODUCT,
                    'evidence_sha256': 'a' * 64}), 'catalog_sync_receipt_conflict')
                print('PASS concurrent send fence and unknown result survive lost replies without another send')

                recovered = web(operation['id'], 'recover_product', dict(receipt_id=str(uuid4()), product_id=PRODUCT, evidence_sha256='b' * 64))
                assert recovered['state'] == 'product_ready'
                price_begin = web(operation['id'], 'begin_price', {'receipt_id': str(uuid4())})
                assert price_begin['send_allowed']
                finish_price = dict(receipt_id=str(uuid4()), dispatch_id=price_begin['dispatch_id'], outcome='created',
                                    provider_id=PRICE, evidence_sha256='c' * 64)
                ready = web(operation['id'], 'finish_price', finish_price)
                assert ready['state'] == 'verify_ready'
                observation = dict(environment='sandbox', product_id=PRODUCT, price_id=PRICE, product_active=True,
                    price_active=True, currency='USD', amount_minor='1000', tax_mode='included', billing_cycle='once',
                    quantity_min=1, quantity_max=1, trial=False)
                confirmation = dict(receipt_id=str(uuid4()), observation=observation, evidence_sha256='d' * 64)
                rejected(lambda: web(operation['id'], 'confirm', confirmation | {'observation': observation | {'amount_minor': '1'}}),
                         'sales_price_observation_mismatch')
                # A late failure must roll back both confirmation and state transition.
                db.execute("create function editorlm_private.test_catalog_fail() returns trigger language plpgsql as $$ begin raise exception 'synthetic_catalog_failure'; end $$")
                db.execute("create trigger test_catalog_fail before insert on editorlm_private.catalog_sync_receipts for each row when (new.action='confirm') execute function editorlm_private.test_catalog_fail()")
                rejected(lambda: web(operation['id'], 'confirm', confirmation), 'synthetic_catalog_failure')
                assert web(operation['id'], 'inspect', {})['state'] == 'verify_ready'
                assert db.execute('select count(*) from editorlm_private.sales_price_confirmations').fetchone()[0] == 0
                db.execute('drop trigger test_catalog_fail on editorlm_private.catalog_sync_receipts')
                confirmed = web(operation['id'], 'confirm', confirmation)
                assert confirmed['state'] == 'confirmed'
                assert web(operation['id'], 'confirm', confirmation) == confirmed
                assert db.execute('select count(*) from editorlm_private.sales_price_confirmations').fetchone()[0] == 1
                assert db.execute('select enabled from editorlm_private.sales_prices where id=%s', (row['id'],)).fetchone() == (False,)
                assert db.execute('select checkout_enabled from public.embedding_service_config').fetchone() == (False,)
                assert db.execute('select count(*) from public.credit_ledger').fetchone()[0] == 0
                rejected(lambda: db.execute('delete from editorlm_private.catalog_sync_receipts'), 'sales_price_evidence_immutable')
                print('PASS fresh observation confirmation is atomic, immutable, nonfinancial and does not publish or open checkout')

                linked = call(prepare_sql, preparation(draft(), 'link'))
                assert linked['state'] == 'verify_ready'
                rejected(lambda: web(linked['id'], 'begin_product', {'receipt_id': str(uuid4())}), 'catalog_sync_state_conflict')
                changed = draft(); pending = call(prepare_sql, preparation(changed))
                call('select public.admin_put_editorlm_sales_price(%s,1,%s,%s,%s)',
                     (changed['id'], Jsonb(proposal(amount_minor='1100')), str(uuid4()), 'Synthetic revised price'))
                rejected(lambda: web(pending['id'], 'begin_product', {'receipt_id': str(uuid4())}), 'catalog_sync_offer_changed')
                db.execute('update public.editorlm_admins set enabled=false where account_id=%s', (ADMIN,))
                rejected(lambda: web(linked['id'], 'inspect', {}), 'admin_required')
                print('PASS existing-item linking cannot send and revised offers or disabled administrators cannot dispatch')
                db.execute('update public.editorlm_admins set enabled=true where account_id=%s', (ADMIN,))
                coordinator_checks(call, web, draft)
                assert db.execute('select count(*) from public.credit_ledger').fetchone()[0] == 0
                assert db.execute('select checkout_enabled from public.embedding_service_config').fetchone() == (False,)
                assert db.execute('select count(*) from editorlm_private.sales_prices where enabled').fetchone()[0] == 0
        finally:
            manager.execute(sql.SQL('drop database {}').format(sql.Identifier(name)))


if __name__ == '__main__': main()
