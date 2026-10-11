"""Real local account HTTP/SQL with synthetic Paddle and authenticated sessions."""
from copy import deepcopy
import html
import json
import re
import secrets

import httpx
from fastapi.testclient import TestClient

from auth_provider import AuthSession
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserSessions
from email_signin import EmailSignIn
from paddle_api import PaddleAPI, PaddleConfiguration
from paddle_checkout import PaddleCheckout
from test_paddle_api import KEY, TOKEN
from web_app import create_app


def verify_upgrade_website(db, store, purchases, context, subscription, price):
    from verify_subscription_upgrade import synthetic_upgrade_preview
    class Auth:
        def verified_user(self, token):
            assert token == context.access_token
            return {'id': context.user_id, 'email': 'upgrade@example.invalid', 'factors': []}
        def close(self):
            pass
    def fields(response):
        return {key: html.unescape(value) for key, value in re.findall(r'<input type="hidden" name="([^"]+)" value="([^"]*)"', response.text)}
    calls, writes = [], []
    provider_preview = None
    def provider(request):
        nonlocal provider_preview
        assert request.url.host == 'sandbox-api.paddle.com'
        calls.append((request.method, request.url.path))
        if request.method == 'GET':
            assert request.url.path == '/subscriptions/' + subscription['id']
            return httpx.Response(200, json={'data': deepcopy(subscription) | {'status': 'active'}})
        if request.url.path.endswith('/preview'):
            assert request.method == 'PATCH'
            if provider_preview is None:
                operation = db.execute("select id from editorlm_private.subscription_upgrade_preparations where account_id=%s "
                    "and state='quoted' order by created_at desc limit 1", (context.user_id,)).fetchone()[0]
                preview_context = db.execute('select editorlm_private.subscription_upgrade_preview_context(%s,%s)',
                                            (context.user_id, operation)).fetchone()[0]
                provider_preview = synthetic_upgrade_preview(preview_context, subscription)
            return httpx.Response(200, json={'data': deepcopy(provider_preview)})
        assert request.method == 'PATCH' and request.url.path == '/subscriptions/' + subscription['id']
        body = json.loads(request.content)
        operation = body['custom_data']['editorlm_upgrade_id']
        # This independent connection observes the committed permit before the
        # synthetic provider receives a mutation, not an uncommitted test row.
        permission = db.execute('select request from editorlm_private.subscription_upgrade_sends where preparation_id=%s', (operation,)).fetchone()
        assert permission == (body,), permission
        writes.append(operation)
        return httpx.Response(400, json={'error': {'code': 'synthetic_declined'}})

    auth = Auth()
    sessions = BrowserSessions(store, auth)
    with store.transaction() as tx:
        cookie = sessions.issue(tx, AuthSession(context.access_token, 'synthetic-refresh', 3600, context.user_id), 'en')
    target = purchases.configuration.deployment
    api = PaddleAPI(PaddleConfiguration(target, 'sandbox', KEY, TOKEN), transport=httpx.MockTransport(provider))
    checkout = PaddleCheckout(store, purchases, api)
    app = create_app(EmailSignIn(store, auth, secrets.token_bytes(32)), target.web_origin, purchases.gateway,
                     purchases=purchases, paddle_checkout=checkout)
    # The surrounding fixture owns shared client lifetimes; explicitly check
    # startup authority without closing its gateway at this nested app's exit.
    store.verify_authority()
    client = TestClient(app, base_url=target.web_origin, follow_redirects=False)
    client.cookies.set(SESSION_COOKIE, cookie)
    post = lambda path, values: client.post(path, data=values, headers={'origin': target.web_origin})
    financial_before = db.execute('select (select count(*) from public.credit_ledger),'
                                 '(select count(*) from editorlm_private.settled_purchases)').fetchone()
    original_command = store.subscription_upgrade
    try:
        review = client.get('/account/purchases/review', params={'price': price, 'revision': 1})
        assert review.status_code == 200 and '/account/upgrades/prepare' in review.text, review.text
        preparation = fields(review)
        operation = preparation['operation_id']
        assert client.post('/account/upgrades/prepare', data=preparation, headers={'origin': 'https://wrong.invalid'}).status_code == 403
        assert post('/account/upgrades/prepare', preparation | {'csrf': 'wrong'}).status_code == 403
        assert calls == []
        prepared = post('/account/upgrades/prepare', preparation)
        assert prepared.status_code == 303, prepared.text
        location = prepared.headers['location']
        quote = client.get(location)
        assert quote.status_code == 200 and 'Amount to pay now' in quote.text, quote.text
        assert 'Money credits above are separate' in quote.text and 'First-month credits' in quote.text
        for private in (KEY, context.access_token, subscription['id'], subscription['customer_id'], 'provider_price_id'):
            assert private not in quote.text
        assert client.get('/account/upgrades').headers['location'] == location
        count = len(calls)
        assert client.get(location).status_code == 200 and len(calls) == count, 'GET must not read or mutate Paddle'
        consent = fields(quote) | {'consent': 'yes'}
        assert post(location + '/confirm', consent | {'quote_sha256': 'f'*64}).status_code == 409
        assert post(location + '/confirm', consent | {'environment': 'live'}).status_code == 403
        assert post(location + '/confirm', consent | {'consent': 'no'}).status_code == 403
        assert len(calls) == count and writes == []
        def lose_record(target, owner, action, command, data):
            result = original_command(target, owner, action, command, data)
            if command == 'record':
                raise RuntimeError('synthetic committed outcome reply lost')
            return result
        store.subscription_upgrade = lose_record
        confirmed = post(location + '/confirm', consent)
        assert confirmed.status_code == 303, confirmed.text
        store.subscription_upgrade = original_command
        assert writes == [operation], writes
        current = client.get(location)
        assert current.status_code == 200 and 'did not complete' in current.text, current.text
        db.execute('update public.embedding_service_config set checkout_enabled=false')
        count = len(calls)
        assert post(location + '/confirm', consent).status_code == 303
        assert len(calls) == count and writes == [operation]
        assert client.get('/account/upgrades').headers['location'] == location
        assert db.execute('select (select count(*) from public.credit_ledger),'
                          '(select count(*) from editorlm_private.settled_purchases)').fetchone() == financial_before
        state = db.execute('select state from editorlm_private.subscription_upgrade_preparations where id=%s', (operation,)).fetchone()
        assert state == ('rejected',), state
        # A lost authorization response happens before the HTTP boundary. The
        # same sender can durably witness that it did not send the mutation.
        db.execute('update public.embedding_service_config set checkout_enabled=true')
        provider_preview = None
        review = client.get('/account/purchases/review', params={'price': price, 'revision': 1})
        preparation = fields(review)
        second = post('/account/upgrades/prepare', preparation)
        assert second.status_code == 303, second.text
        second_location = second.headers['location']
        second_quote = client.get(second_location)
        assert second_quote.status_code == 200, (second_quote.status_code,second_quote.text[:1500])
        second_consent = fields(second_quote) | {'consent': 'yes'}
        def lose_authorization(target, owner, action, command, data):
            result = original_command(target, owner, action, command, data)
            if command == 'authorize':
                raise RuntimeError('synthetic committed authorization reply lost')
            return result
        store.subscription_upgrade = lose_authorization
        second_confirmed = post(second_location + '/confirm', second_consent)
        assert second_confirmed.status_code == 303, (second_confirmed.status_code,second_confirmed.text[:1500],second_consent)
        store.subscription_upgrade = original_command
        result = db.execute('select p.state,r.outcome from editorlm_private.subscription_upgrade_preparations p '
            'join editorlm_private.subscription_upgrade_sends s on s.preparation_id=p.id '
            'join editorlm_private.subscription_upgrade_send_results r on r.dispatch_id=s.dispatch_id '
            'where p.id=%s', (preparation['operation_id'],)).fetchone()
        assert result == ('rejected','not_sent'), result
        assert writes == [operation], 'lost permit reply caused a provider mutation'
        assert db.execute('select (select count(*) from public.credit_ledger),'
                          '(select count(*) from editorlm_private.settled_purchases)').fetchone() == financial_before
    finally:
        store.subscription_upgrade = original_command
        db.execute('update public.embedding_service_config set checkout_enabled=true')
        client.close()
        api.close()
    print('PASS real upgrade website and restricted SQL review exact money/credits, enforce CSRF/consent, commit before one synthetic PATCH and recover a lost outcome with checkout closed')
