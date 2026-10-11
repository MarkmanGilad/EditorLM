"""Committed local HTTP/SQL renewal-change flow with a synthetic Paddle API."""
from copy import deepcopy
import html
import json
import re
import secrets
from uuid import uuid4

import httpx
from fastapi.testclient import TestClient
from psycopg import sql
from psycopg.types.json import Jsonb

from auth_provider import AuthSession
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserSessions
from email_signin import EmailSignIn
from paddle_api import PaddleAPI, PaddleConfiguration
from paddle_checkout import PaddleCheckout
from paddle_payment import iso, timestamp
from paddle_upgrade import month_boundary
from payment_worker import PaymentWorker
from test_paddle_api import KEY, TOKEN
from test_paddle_renewal_change import fixture
from web_app import create_app


def verify_renewal_website(db,store,purchases,context,subscription,manage,definition):
    price=str(uuid4())
    proposal=definition|{'amount_minor':'500','name':'Synthetic cheaper renewal'}
    manage('select public.admin_put_editorlm_sales_price(%s,0,%s,%s,%s)',
        (price,Jsonb(proposal),str(uuid4()),'Synthetic website deferred price'))
    observed={'environment':'sandbox','product_id':'pro_'+uuid4().hex[:26],'price_id':'pri_'+uuid4().hex[:26],
        'product_active':True,'price_active':True,'currency':'USD','amount_minor':'500','tax_mode':'included',
        'billing_cycle':'month','quantity_min':1,'quantity_max':1,'trial':False}
    db.execute('select editorlm_private.confirm_sales_price(%s,1,%s,%s,%s,%s)',
        (price,observed['product_id'],observed['price_id'],Jsonb(observed),'d'*64))
    manage('select public.admin_publish_editorlm_sales_price(%s,1,null,true,%s,%s)',
        (price,str(uuid4()),'Synthetic website deferred publication'))
    class Auth:
        def verified_user(self,token):
            assert token==context.access_token
            return {'id':context.user_id,'email':'renewal@example.invalid','factors':[]}
        def close(self):pass
    def fields(response):
        return {k:html.unescape(v) for k,v in re.findall(r'<input type="hidden" name="([^"]+)" value="([^"]*)"',response.text)}
    calls,writes=[],[]
    def provider(request):
        assert request.url.host=='sandbox-api.paddle.com'
        calls.append((request.method,request.url.path))
        if request.method=='GET':
            assert request.url.path=='/subscriptions/'+subscription['id']
            return httpx.Response(200,json={'data':deepcopy(subscription)|{'status':'active',
                'next_billed_at':subscription['current_billing_period']['ends_at']}})
        assert request.method=='PATCH'
        if request.url.path.endswith('/preview'):
            operation=db.execute("select id from editorlm_private.renewal_change_preparations where account_id=%s "
                "and state in ('waiting','quoted','accepted') order by created_at desc limit 1",(context.user_id,)).fetchone()[0]
            pending=db.execute('select editorlm_private.renewal_change_context(%s,%s)',(context.user_id,operation)).fetchone()[0]
            _,_,preview=fixture()
            intent,offer=pending['intent'],pending['offer']
            preview.update(customer_id=intent['customer_id'],custom_data=intent['provider_custom_data'],
                first_billed_at=intent['anchor'],current_billing_period=pending['old_billing_period'],next_billed_at=pending['next_billed_at'])
            preview['items'][0]['price'].update(id=offer['provider_price_id'],product_id=offer['product_id'])
            for details in (preview['next_transaction']['details'],preview['recurring_transaction_details']):
                details['line_items'][0].update(price_id=offer['provider_price_id'],product={'id':offer['product_id']})
            preview['next_transaction']['billing_period']={'starts_at':pending['next_billed_at'],
                'ends_at':iso(month_boundary(timestamp(pending['next_billed_at']),1))}
            return httpx.Response(200,json={'data':preview})
        assert request.url.path=='/subscriptions/'+subscription['id']
        body=json.loads(request.content); operation=body['custom_data']['editorlm_renewal_change_id']
        # Separate connection from the website store observes the committed
        # consent and one-use permit before any provider mutation is sent.
        row=db.execute('select s.request,c.quote_sha256 from editorlm_private.renewal_change_sends s '
            'join editorlm_private.renewal_change_consents c on c.preparation_id=s.preparation_id '
            'where s.preparation_id=%s',(operation,)).fetchone()
        assert row==(body,body['custom_data']['editorlm_renewal_quote_sha256']),row
        writes.append(operation)
        return httpx.Response(400,json={'error':{'code':'synthetic_declined'}})
    auth=Auth(); sessions=BrowserSessions(store,auth)
    with store.transaction() as tx:
        cookie=sessions.issue(tx,AuthSession(context.access_token,'synthetic-refresh',3600,context.user_id),'en')
    target=purchases.configuration.deployment
    api=PaddleAPI(PaddleConfiguration(target,'sandbox',KEY,TOKEN),transport=httpx.MockTransport(provider))
    checkout=PaddleCheckout(store,purchases,api)
    app=create_app(EmailSignIn(store,auth,secrets.token_bytes(32)),target.web_origin,purchases.gateway,
        purchases=purchases,paddle_checkout=checkout)
    client=TestClient(app,base_url=target.web_origin,follow_redirects=False)
    client.cookies.set(SESSION_COOKIE,cookie)
    post=lambda path,values:client.post(path,data=values,headers={'origin':target.web_origin})
    original=store.renewal_change
    before=db.execute('select (select count(*) from public.credit_ledger),'
        '(select count(*) from editorlm_private.settled_purchases)').fetchone()
    try:
        review=client.get('/account/purchases/review',params={'price':price,'revision':1})
        assert review.status_code==200 and '/account/upgrades/prepare' in review.text,review.text
        preparation=fields(review); operation=preparation['operation_id']
        assert post('/account/upgrades/prepare',preparation|{'csrf':'wrong'}).status_code==403
        assert calls==[]
        def lose_offer(*args):
            result=original(*args)
            if args[3]=='offer':raise RuntimeError('synthetic committed quote reply lost')
            return result
        store.renewal_change=lose_offer
        failed=post('/account/upgrades/prepare',preparation)
        assert failed.status_code==409 and '/account/renewal-changes/prepare' in failed.text,failed.text
        store.renewal_change=original
        saved=db.execute('select state from editorlm_private.renewal_change_preparations where id=%s',(operation,)).fetchone()
        assert saved==('quoted',),(saved,calls)
        count=len(calls)
        # Replaying the original POST recovers automatic routing, rather than
        # hitting the competing-upgrade barrier or creating another operation.
        prepared=post('/account/upgrades/prepare',preparation)
        assert prepared.status_code==303 and len(calls)==count,prepared.text
        location='/account/renewal-changes/'+operation
        assert prepared.headers['location']==location
        quote=client.get(location)
        assert quote.status_code==200 and 'Expected next payment' in quote.text,quote.text
        for private in (KEY,context.access_token,subscription['id'],subscription['customer_id'],'provider_price_id'):
            assert private not in quote.text
        assert client.get('/account/renewal-changes').headers['location']==location
        assert client.get(location).status_code==200 and len(calls)==count
        consent=fields(quote)|{'consent':'yes'}
        assert post(location+'/confirm',consent|{'quote_sha256':'f'*64}).status_code==409
        assert post(location+'/confirm',consent|{'environment':'live'}).status_code==403
        assert post(location+'/confirm',consent|{'consent':'no'}).status_code==403
        assert writes==[] and len(calls)==count
        def lose_record(*args):
            result=original(*args)
            if args[3]=='record':raise RuntimeError('synthetic committed outcome reply lost')
            return result
        store.renewal_change=lose_record
        confirmed=post(location+'/confirm',consent)
        assert confirmed.status_code==303,confirmed.text
        store.renewal_change=original
        assert writes==[operation]
        assert 'did not complete' in client.get(location).text
        db.execute('update public.embedding_service_config set checkout_enabled=false')
        count=len(calls)
        assert post(location+'/confirm',consent).status_code==303
        assert len(calls)==count and writes==[operation]
        assert db.execute('select (select count(*) from public.credit_ledger),'
            '(select count(*) from editorlm_private.settled_purchases)').fetchone()==before
        assert db.execute('select state from editorlm_private.renewal_change_preparations where id=%s',(operation,)).fetchone()==('rejected',)
        class WorkerStore:
            target=api.configuration.target
            def call(self,method,*args):
                assert method in ('claim','pending_renewal_change','begin_lifecycle','apply_lifecycle','finish'),method
                with db.transaction():
                    db.execute('set local role editorlm_payment_worker')
                    values=[Jsonb(self.target)]+[Jsonb(value) if isinstance(value,dict) else value for value in args]
                    statement=sql.SQL('select editorlm_payments.{}({})').format(sql.Identifier(method),
                        sql.SQL(',').join(sql.Placeholder() for _ in values))
                    result=db.execute(statement,values).fetchone()[0]
                return result
        # Drain the real reconciliation event through the worker, even though
        # the HTTP rejection already prevented a change. Do not erase events
        # or weaken later nonpayment checks to hide unfinished reconciliation.
        assert PaymentWorker(WorkerStore(),api).process_one()=='subscription_updated'
        assert db.execute("select state from editorlm_private.payment_events where event_id="
            "'renewal_change_'||(select dispatch_id::text from editorlm_private.renewal_change_sends where preparation_id=%s)",
            (operation,)).fetchone()==('processed',)
        assert writes==[operation]
    finally:
        store.renewal_change=original
        db.execute('update public.embedding_service_config set checkout_enabled=true')
        client.close(); api.close()
    print('PASS renewal website: automatic cheaper-plan routing, exact consent, committed one-use permit, lost quote/outcome recovery and no financial mutation')
