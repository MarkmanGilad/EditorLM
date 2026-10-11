"""Purchase website to real disposable SQL; Auth, legal files and HTTP are synthetic."""
from contextlib import ExitStack
from hashlib import sha256
import html
import json
from pathlib import Path
import re
import secrets
import sys
from uuid import uuid4
from tempfile import TemporaryDirectory
from unittest.mock import patch

import httpx
import psycopg
from psycopg import sql
from psycopg.conninfo import make_conninfo
from psycopg.types.json import Jsonb
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'gateway' / 'account-service'))
from account_deployment import AccountDeployment
from account_gateway import AccountGateway
from auth_provider import AuthSession
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserSessions
from email_signin import EmailSignIn
from flow_store import FlowStore
import legal_routes
from purchase_configuration import PurchaseConfiguration, PurchaseDocument
from purchase_gateway import PurchaseGateway
from purchase_routes import PATH
from paddle_api import PaddleAPI, PaddleConfiguration
from paddle_checkout import PaddleCheckout
from secret_records import RecordCipher
from test_paddle_api import KEY, TOKEN, CUSTOMER, PRICE as PROVIDER_PRICE, PRODUCT, TRANSACTION, price, transaction
from web_app import create_app

# Earlier SQL suites bind their own accounts, including accounts 5 and 6.
# Give this first-purchase HTTP probe a fresh identity, never alter their evidence.
USER = str(uuid4())
OTHER = 'bce00000-0000-4000-8000-000000000005'
PRICE = 'bce00000-0000-4000-8000-000000000103'


class SyntheticAuth:
    def verified_user(self, token):
        assert token == 'synthetic-purchase'
        return {'id': USER, 'email': 'purchase@example.invalid', 'email_confirmed_at': '2026-10-01T00:00:00Z', 'factors': []}

    def close(self):
        pass


def hidden(response):
    return {key: html.unescape(value) for key, value in re.findall(r'<input type="hidden" name="([^"]+)" value="([^"]*)"', response.text)}


def main(*, after_checkout=None, recover_provider=False):
    database, port = sys.argv[1:]
    if not re.fullmatch(r'editorlm_billing_test_[a-f0-9]{16}_credits', database) or not port.isdigit() or not 1024 <= int(port) <= 65535:
        raise ValueError('disposable_local_database_required')
    with psycopg.connect(host='127.0.0.1', hostaddr='127.0.0.1', port=port, dbname=database, user='postgres', password='', sslmode='disable', connect_timeout=15, autocommit=True) as connection, ExitStack() as stack:
        from local_postgres_test import disposable_connection_budget
        stack.enter_context(disposable_connection_budget(port))
        connection.execute('insert into auth.users values(%s,%s,clock_timestamp())', (USER, 'purchase@example.invalid'))
        connection.execute("update public.editorlm_accounts set status='active' where id=%s", (USER,))
        assert connection.execute('select count(*) from editorlm_private.payment_customers where account_id=%s', (USER,)).fetchone() == (0,)
        root = Path(stack.enter_context(TemporaryDirectory(prefix='editorlm-purchase-web-')))
        documents, files, registered = [], {}, {}
        for kind in ('terms', 'privacy'):
            version = 'purchase-' + kind + '-v1'
            content = ('<!doctype html><html><body>Synthetic ' + kind + '</body></html>').encode()
            (root / (version + '.html')).write_bytes(content)
            digest = sha256(content).hexdigest()
            documents.append(PurchaseDocument(kind, version, digest))
            files[version] = (version + '.html', 'text/html')
            registered[version] = {'kind': kind, 'sha256': digest}
        for name, value in (('LEGAL_ROOT', root), ('LEGAL_FILES', files), ('SALES_LEGAL_DOCUMENTS', registered)):
            stack.enter_context(patch.object(legal_routes, name, value))
        target = AccountDeployment('credits-new-azure', 'abcdefghijklmnopqrst', 'https://test-account.editorlm.com', 'microcredits')
        configuration = PurchaseConfiguration(target, 'sandbox', tuple(documents))
        state = {'lost': False, 'owner': USER, 'writes': 0, 'malformed': False}
        allowed = {'get_editorlm_purchase_context', 'list_editorlm_purchase_offers', 'get_editorlm_purchase_offer',
            'get_editorlm_purchase_by_action', 'prepare_editorlm_purchase_intent', 'get_editorlm_purchase_intent', 'cancel_editorlm_purchase_intent',
            'get_editorlm_subscription_upgrade', 'prepare_editorlm_subscription_upgrade', 'cancel_editorlm_subscription_upgrade',
            'accept_editorlm_subscription_upgrade', 'get_editorlm_current_subscription_upgrade',
            'get_editorlm_renewal_change', 'get_editorlm_current_renewal_change', 'prepare_editorlm_renewal_change',
            'prepare_editorlm_renewal_replacement','prepare_editorlm_renewal_restore',
            'accept_editorlm_renewal_change', 'cancel_editorlm_renewal_change',
            'get_editorlm_addon_change','prepare_editorlm_addon_change','accept_editorlm_addon_change','cancel_editorlm_addon_change',
            'list_editorlm_addon_offers','get_editorlm_current_addon_change'}

        def transport(request):
            assert request.url.host == '127.0.0.1' and request.headers['authorization'] == 'Bearer synthetic-purchase'
            name, args = request.url.path.rsplit('/', 1)[-1], json.loads(request.content)
            assert name in allowed and all(re.fullmatch(r'p_[a-z_0-9]+', key) for key in args)
            if name == 'prepare_editorlm_purchase_intent':
                state['writes'] += 1
            try:
                with connection.transaction():
                    connection.execute('set local role authenticated')
                    connection.execute("select set_config('request.jwt.claims',%s,true)", (json.dumps({'sub': state['owner'], 'role': 'authenticated', 'aal': 'aal1'}),))
                    statement = sql.SQL('select public.{}({})').format(sql.Identifier(name), sql.SQL(',').join(sql.SQL('{} => %s').format(sql.Identifier(k)) for k in args))
                    result = connection.execute(statement, list(args.values())).fetchone()[0]
            except psycopg.Error as error:
                state['last_rpc_error']=(name,error.diag.message_primary)
                return httpx.Response(400, json={'message': error.diag.message_primary})
            if state['lost'] and name == 'prepare_editorlm_purchase_intent':
                state['lost'] = False
                raise httpx.ReadError('Synthetic committed reply lost')
            if state['malformed'] and name == 'get_editorlm_purchase_offer':
                result['offer']['credit_units'] = '999'
            # HTTPX's json=None omits the body; PostgREST returns JSON null for
            # an absent action. Preserve that actual wire contract in the fake.
            return httpx.Response(200, content=json.dumps(result), headers={'content-type': 'application/json'})

        def funding():
            return connection.execute('select (select count(*) from public.credit_ledger),(select count(*) from editorlm_private.paid_credit_allocations),(select jsonb_agg(to_jsonb(e) order by account_id) from public.embedding_entitlements e)').fetchone()

        before = funding()
        gateway = AccountGateway('http://127.0.0.1', 'sb_publishable_fixture', local_test=True, ledger_unit='microcredits', transport=httpx.MockTransport(transport))
        stack.callback(gateway.close)
        purchases = PurchaseGateway(gateway, configuration, local_test=True)
        role = 'purchase_probe_' + secrets.token_hex(8)
        connection.execute(sql.SQL('create role {} login inherit').format(sql.Identifier(role)))
        def drop_role():
            connection.execute(sql.SQL('drop owned by {}').format(sql.Identifier(role)))
            connection.execute(sql.SQL('drop role {}').format(sql.Identifier(role)))
        stack.callback(drop_role)
        connection.execute(sql.SQL('grant editorlm_account_web to {}').format(sql.Identifier(role)))
        store = FlowStore(make_conninfo(host='127.0.0.1', port=port, dbname=database, user=role, sslmode='disable'),
                          RecordCipher('test', {'test': secrets.token_bytes(32)}), ledger_unit='microcredits')
        provider = SyntheticAuth()
        sessions = BrowserSessions(store, provider)
        with store.transaction() as tx:
            cookie = sessions.issue(tx, AuthSession('synthetic-purchase', 'synthetic-refresh', 3600, USER), 'he')
        csrf = sessions.read(cookie).csrf
        provider_calls = []
        provider_objects = {}
        logical_time = [1000.0]
        earlier_transaction = 'txn_' + 'a' * 26
        def paddle_transport(request):
            assert request.url.host == 'sandbox-api.paddle.com'
            assert request.headers['authorization'] == 'Bearer ' + KEY
            provider_calls.append((request.method, request.url.path))
            if request.method == 'GET':
                if request.url.path == '/prices/' + PROVIDER_PRICE:
                    return httpx.Response(200, json={'data': price()})
                assert recover_provider
                kind = request.url.path.split('/')[1]
                value = provider_objects[kind]
                if request.url.path == '/' + kind:
                    more = kind == 'transactions' and not request.url.params.get('after')
                    data = value | {'id': earlier_transaction, 'custom_data': {}} if more else value
                    return httpx.Response(200, json={'data': [data], 'meta': {'pagination': {'per_page': 30,
                        'has_more': more, 'next': 'https://sandbox-api.paddle.com/' + kind + '?after=' + data['id'], 'estimated_total': -1}}})
                assert request.url.path == '/' + kind + '/' + value['id']
                return httpx.Response(200, json={'data': value})
            payload = json.loads(request.content)
            purpose = 'paddle_customer' if request.url.path == '/customers' else 'paddle_checkout'
            # Inspect through a separate connection: this proves the journal was
            # actually committed, not merely written in a still-open transaction.
            record = connection.execute('select id,sealed from editorlm_web.records where purpose=%s and account_id=%s', (purpose, USER)).fetchall()
            assert len(record) == 1
            value = store.cipher.open(purpose, record[0][0], record[0][1])
            assert value['phase'] == 'sending'
            assert KEY not in record[0][1] and 'synthetic-purchase' not in record[0][1]
            assert payload['custom_data']['editorlm_account_id'] == USER
            if request.url.path == '/customers':
                provider_objects['customers'] = payload | {'id': CUSTOMER, 'status': 'active'}
                if recover_provider:
                    raise httpx.ReadTimeout('Synthetic customer created but reply lost')
                return httpx.Response(201, json={'data': provider_objects['customers']})
            assert request.url.path == '/transactions'
            provider_objects['transactions'] = transaction(payload) | {'origin': 'api', 'payments': []}
            if recover_provider:
                raise httpx.ReadTimeout('Synthetic transaction created but reply lost')
            return httpx.Response(201, json={'data': provider_objects['transactions']})
        api = PaddleAPI(PaddleConfiguration(target, 'sandbox', KEY, TOKEN), transport=httpx.MockTransport(paddle_transport))
        stack.callback(api.close)
        checkout = PaddleCheckout(store, purchases, api, clock=lambda: logical_time[0])
        app = create_app(EmailSignIn(store, provider, secrets.token_bytes(32)), target.web_origin, gateway,
                         purchases=purchases, paddle_checkout=checkout)
        client = stack.enter_context(TestClient(app, base_url=target.web_origin, follow_redirects=False))
        client.cookies.set(SESSION_COOKIE, cookie)
        post = lambda path, fields: client.post(path, data=fields, headers={'origin': target.web_origin})
        revision = connection.execute('select published_revision from editorlm_private.sales_prices where id=%s', (PRICE,)).fetchone()[0]
        review_url = PATH + '/review?price=' + PRICE + '&revision=' + str(revision)
        try:
            assert client.get(PATH).status_code == 409
            connection.execute('update public.embedding_service_config set checkout_enabled=true')
            catalog=client.get(PATH)
            assert catalog.status_code == 200,(catalog.status_code,state.get('last_rpc_error'),catalog.text)
            assert client.get(PATH + '?after=invalid').status_code in (409, 503)
            assert client.get(review_url + '&revision=1').status_code == 403
            review = client.get(review_url)
            assert review.status_code == 200, review.text
            assert 'Terms of sale' in review.text and 'policy_revision' in review.text
            assert 'synthetic-purchase' not in review.text and 'provider_price_id' not in review.text
            assert 'checked' not in review.text
            fields = hidden(review) | {'consent': 'yes'}
            writes = state['writes']
            for altered in (fields | {'csrf': 'wrong'}, {k: v for k, v in fields.items() if k != 'consent'}, fields | {'amount_minor': '1'}):
                assert post(PATH + '/accept', altered).status_code == 403
            assert client.post(PATH + '/accept', data=fields, headers={'origin': 'https://outside.invalid'}).status_code == 403
            assert state['writes'] == writes
            changed = post(PATH + '/accept', fields | {'offer_sha256': 'b' * 64})
            assert changed.status_code == 409, changed.text
            state['malformed'] = True
            assert client.get(review_url).status_code == 503
            state['malformed'] = False
            state['lost'] = True
            uncertain = post(PATH + '/accept', fields)
            assert uncertain.status_code == 503 and 'result is uncertain' in uncertain.text
            recovery = hidden(uncertain) | {'consent': 'yes'}
            assert recovery == fields
            writes = state['writes']
            connection.execute('update public.embedding_service_config set checkout_enabled=false')
            recovered = post(PATH + '/accept', recovery)
            assert recovered.status_code == 303 and state['writes'] == writes
            location = recovered.headers['location']
            status = client.get(location)
            assert status.status_code == 200 and 'payment is not confirmed' in status.text
            conflicted = post(PATH + '/accept', recovery | {'offer_sha256': 'c' * 64})
            assert conflicted.status_code == 409, (conflicted.status_code, conflicted.text[:1500])
            state['owner'] = OTHER
            assert client.get(location).status_code == 409
            assert post(location + '/cancel', {'csrf': csrf}).status_code == 409
            state['owner'] = USER
            assert post(location + '/cancel', {'csrf': csrf}).status_code == 303
            assert 'request was cancelled' in client.get(location).text
            assert connection.execute('select count(*) from editorlm_private.purchase_intents where account_id=%s and action_id=%s', (USER, fields['action_id'])).fetchone()[0] == 1
            connection.execute('update public.embedding_service_config set checkout_enabled=true')
            # Publish a separate synthetic provider-shaped price. Existing
            # immutable catalog confirmations are preserved.
            price_id = str(uuid4())
            definition = {'environment': 'sandbox', 'kind': 'service', 'name': 'Synthetic setup checkout', 'billing_cycle': 'once',
                'amount_minor': '1000', 'credits': '0', 'is_public': True, 'terms_version': 'purchase-terms-v1',
                'privacy_version': 'purchase-privacy-v1', 'plan_id': None, 'plan_revision': None, 'capability_id': None,
                'machine_resource': None, 'storage_gib': None}
            def manage(statement, args):
                with connection.transaction():
                    connection.execute('set local role authenticated')
                    connection.execute("select set_config('request.jwt.claims',%s,true)",
                        (json.dumps({'sub': 'bd000000-0000-4000-8000-000000000001', 'role': 'authenticated', 'aal': 'aal2'}),))
                    return connection.execute(statement, args).fetchone()[0]
            manage('select public.admin_put_editorlm_sales_price(%s,0,%s,%s,%s)',
                   (price_id, Jsonb(definition), str(uuid4()), 'Synthetic checkout test'))
            observed = {'environment': 'sandbox', 'product_id': PRODUCT, 'price_id': PROVIDER_PRICE, 'product_active': True,
                'price_active': True, 'currency': 'USD', 'amount_minor': '1000', 'tax_mode': 'included', 'billing_cycle': 'once',
                'quantity_min': 1, 'quantity_max': 1, 'trial': False}
            connection.execute('select editorlm_private.confirm_sales_price(%s,1,%s,%s,%s,%s)',
                (price_id, PRODUCT, PROVIDER_PRICE, Jsonb(observed), 'a' * 64))
            manage('select public.admin_publish_editorlm_sales_price(%s,1,null,true,%s,%s)',
                   (price_id, str(uuid4()), 'Synthetic checkout publication'))
            reviewed = client.get(PATH + '/review?price=' + price_id + '&revision=1')
            assert reviewed.status_code == 200, reviewed.text
            accepted = post(PATH + '/accept', hidden(reviewed) | {'consent': 'yes'})
            assert accepted.status_code == 303, accepted.text
            purchase_path = accepted.headers['location']
            purchase_id = purchase_path.rsplit('/', 1)[-1]
            assert '/checkout' in client.get(purchase_path).text
            for forged in ({'csrf': 'wrong'}, {'csrf': csrf, 'amount_minor': '1'}):
                assert post(purchase_path + '/checkout', forged).status_code == 403
            assert client.post(purchase_path + '/checkout', data={'csrf': csrf}, headers={'origin': 'https://outside.invalid'}).status_code == 403
            state['owner'] = OTHER
            assert post(purchase_path + '/checkout', {'csrf': csrf}).status_code == 503
            state['owner'] = USER
            assert provider_calls == []
            original_command = store.paddle_checkout
            dispatch_actions = []
            def lose_finish(*args):
                dispatch_actions.append(args[3])
                result = original_command(*args)
                if args[3] == 'finish':
                    raise RuntimeError('Synthetic committed checkout reply lost')
                return result
            if recover_provider:
                assert post(purchase_path + '/checkout', {'csrf': csrf}).status_code == 503
                assert provider_calls.count(('POST', '/customers')) == 1
                assert provider_calls.count(('POST', '/transactions')) == 0
                logical_time[0] += 61
                assert post(purchase_path + '/checkout', {'csrf': csrf}).status_code == 303
                assert connection.execute('select state from editorlm_private.purchase_intents where id=%s', (purchase_id,)).fetchone() == ('uncertain',)
                logical_time[0] += 61
            store.paddle_checkout = lose_finish
            assert post(purchase_path + '/checkout', {'csrf': csrf}).status_code == 503
            if recover_provider:
                record = connection.execute("select id,sealed from editorlm_web.records where purpose='paddle_checkout' and account_id=%s", (USER,)).fetchone()
                saved = store.cipher.open('paddle_checkout', record[0], record[1])
                assert saved['reconciliation']['after'] == earlier_transaction and not saved['reconciliation']['complete']
                logical_time[0] += 2
                assert post(purchase_path + '/checkout', {'csrf': csrf}).status_code == 503
            assert provider_calls.count(('POST', '/customers')) == 1, (provider_calls, dispatch_actions)
            assert provider_calls.count(('POST', '/transactions')) == 1
            store.paddle_checkout = original_command
            # Restart the service object while retaining only its real SQL store.
            checkout = PaddleCheckout(store, purchases, api, clock=lambda: logical_time[0])
            assert checkout.start(sessions.read(cookie), purchase_id)['state'] == 'checkout_ready'
            result = post(purchase_path + '/checkout', {'csrf': csrf})
            assert result.status_code == 303 and result.headers['location'] == purchase_path + '/pay', result.text
            assert provider_calls.count(('POST', '/transactions')) == 1
            assert connection.execute('select count(*) from editorlm_private.purchase_checkout_receipts where intent_id=%s', (purchase_id,)).fetchone() == (2 if recover_provider else 1,)
            payment = client.get(purchase_path + '/pay')
            assert payment.status_code == 200 and TOKEN in payment.text and TRANSACTION in payment.text
            assert KEY not in payment.text and 'synthetic-purchase' not in payment.text
            assert 'https://cdn.paddle.com' in payment.headers['content-security-policy']
            assert 'https://cdn.paddle.com' not in client.get(purchase_path).headers['content-security-policy']
            assert client.get('/assets/paddle-checkout.js').status_code == 200
            link = client.get(PATH + '/pay?_ptxn=' + TRANSACTION)
            assert link.status_code == 303 and link.headers['location'] == purchase_path + '/pay'
            assert client.get(PATH + '/pay?_ptxn=' + TRANSACTION + '&_ptxn=' + TRANSACTION).status_code == 403
            assert client.get(purchase_path + '/pay?transaction=forged').status_code == 403
            state['owner'] = OTHER
            assert client.get(purchase_path + '/pay').status_code == 503
            state['owner'] = USER
            for wrong_target, owner in ((configuration.target | {'environment': 'live'}, USER), (configuration.target, OTHER)):
                try:
                    store.paddle_checkout(wrong_target, owner, purchase_id, 'inspect', {})
                except psycopg.Error:
                    pass
                else:
                    raise AssertionError('wrong target or owner accepted')
            for caller in ('anon', 'authenticated', 'service_role'):
                with connection.transaction():
                    connection.execute(sql.SQL('set local role {}').format(sql.Identifier(caller)))
                    try:
                        with connection.transaction():
                            connection.execute('select editorlm_web.paddle_checkout(%s,%s,%s,%s,%s)',
                                (Jsonb(configuration.target), USER, purchase_id, 'inspect', Jsonb({})))
                    except psycopg.errors.InsufficientPrivilege:
                        pass
                    else:
                        raise AssertionError('non-website role dispatched checkout')
            assert funding() == before
            if after_checkout is not None:
                after_checkout(connection, store, purchases, sessions.read(cookie), target, manage)
                before = funding()  # Later legal-page tampering still cannot change this state.
            (root / 'purchase-terms-v1.html').write_text('tampered', encoding='utf-8')
            assert client.get(review_url).status_code == 409
            assert funding() == before
        finally:
            connection.execute('update public.embedding_service_config set checkout_enabled=false')
        print('PASS local purchase website and real SQL consent recovery without payment')
        print('PASS local Paddle checkout with encrypted SQL dispatch and one synthetic transaction')
        if recover_provider:
            print('PASS lost customer and transaction replies recover through durable pagination and SQL receipts without another POST')


if __name__ == '__main__':
    main()
