"""Real removal HTTP routes and SQL, with synthetic session/legal/provider data."""
from copy import deepcopy
import html
import json
import re
from types import SimpleNamespace
from uuid import uuid4
from urllib.parse import urlencode

import httpx
from fastapi import FastAPI
from fastapi.responses import HTMLResponse
from fastapi.testclient import TestClient
from psycopg import sql
from psycopg.types.json import Jsonb

from account_gateway import AccountFault
from browser_sessions import BrowserFault
from paddle_api import PaddleAPI
from paddle_payment import iso, timestamp, provider_tags
from paddle_upgrade import month_boundary
from paddle_deferred_items import deferred_items
from paddle_renewal_dispatch import renewal_change_observation
from purchase_gateway import PurchaseGateway
from renewal_change_routes import register_renewal_changes, PATH
from renewal_change_service import RenewalChangeService
from test_paddle_renewal_change import fixture
from verify_subscription_upgrade import owner_call


def verify_deferred_items_website(db,owner,configuration,financial):
    def scalar(statement,args=()): return db.execute(statement,args).fetchone()[0]
    with db.transaction(force_rollback=True):
        before=financial()
        policy=owner_call(db,owner,'select public.get_editorlm_purchase_context()',())['policy']
        documents=[SimpleNamespace(kind=kind,version=policy[kind+'_version']) for kind in ('terms','privacy')]
        legal={doc.kind:{'version':doc.version,'url':configuration.deployment.web_origin+'/legal/'+doc.version} for doc in documents}
        context=SimpleNamespace(user_id=owner,access_token='synthetic-owner-token',csrf='synthetic-csrf',locale='en')
        class Gateway:
            lost=True
            lost_restore=True
            def _rpc(self,name,token,args):
                assert token==context.access_token
                assert name in ('get_editorlm_purchase_context','get_editorlm_subscription_items','get_editorlm_current_renewal_change',
                    'get_editorlm_renewal_change','prepare_editorlm_renewal_items','accept_editorlm_renewal_change',
                    'prepare_editorlm_renewal_restore')
                statement=sql.SQL('select public.{}({})').format(sql.Identifier(name),sql.SQL(',').join(
                    sql.SQL('{} => %s'+('::uuid[]' if key=='p_remove_prices' else '')).format(sql.Identifier(key)) for key in args))
                result=owner_call(db,owner,statement,list(args.values()))
                if name=='prepare_editorlm_renewal_items' and self.lost:
                    self.lost=False
                    raise AccountFault('account_service_unavailable')
                if name=='prepare_editorlm_renewal_restore' and self.lost_restore:
                    self.lost_restore=False
                    raise AccountFault('account_service_unavailable')
                return result
        class Store:
            ledger_unit='microcredits'
            def renewal_change(self,target,user,operation,action,data):
                assert target==configuration.target and user==owner
                with db.transaction():
                    db.execute('set local role editorlm_account_web')
                    result=scalar('select editorlm_web.renewal_change(%s,%s,%s,%s,%s)',
                        (Jsonb(target),user,operation,action,Jsonb(data)))
                    db.execute('reset role')
                    return result
        purchases=SimpleNamespace(gateway=Gateway(),configuration=SimpleNamespace(target=configuration.target,
            environment=configuration.environment,documents=documents,legal=lambda:legal,verify_documents=lambda:None))
        purchases.context=lambda token,for_new_purchase=False:PurchaseGateway.context(purchases,token,for_new_purchase=for_new_purchase)
        def evidence(pending):
            _,_,preview=fixture()
            intent,offer=pending['intent'],pending['offer'];amount=offer['amount_minor']
            preview.update(id=intent['subscription_id'],customer_id=intent['customer_id'],first_billed_at=intent['anchor'],
                custom_data=provider_tags(pending['target'],intent),current_billing_period=deepcopy(pending['old_billing_period']),
                next_billed_at=pending['next_billed_at'],billing_cycle={'interval':offer['billing_cycle'],'frequency':1})
            template=deepcopy(preview['items'][0])
            def item(terms):
                value=deepcopy(template)
                value['price'].update(id=terms['provider_price_id'],product_id=terms['product_id'],
                    unit_price={'amount':terms['amount_minor'],'currency_code':'USD'},
                    billing_cycle={'interval':terms['billing_cycle'],'frequency':1})
                return value
            retained=[offer,*pending['retained_addon_offers']]
            amount=str(sum(int(row['amount_minor']) for row in retained))
            preview['items']=[item(row) for row in retained]
            for details in (preview['next_transaction']['details'],preview['recurring_transaction_details']):
                details['line_items']=[{'price_id':row['provider_price_id'],'quantity':1,'product':{'id':row['product_id']},
                    'totals':{'subtotal':row['amount_minor'],'tax':'0','total':row['amount_minor'],'discount':'0'},'proration':None}
                    for row in retained]
                details['totals'].update(subtotal=amount,tax='0',total=amount)
            preview['next_transaction']['details']['totals'].update(grand_total=amount,balance=amount)
            preview['next_transaction']['billing_period']={'starts_at':pending['next_billed_at'],
                'ends_at':iso(month_boundary(timestamp(pending['next_billed_at']),12 if offer['billing_cycle']=='year' else 1))}
            current=deepcopy(preview)
            current['items']=[item(intent['offer']),*[item(x) for x in intent['addon_offers']]]
            return current,preview
        provider_calls=[];writes=[];remote=None
        def provider(request):
            nonlocal remote
            provider_calls.append((request.method,request.url.path))
            if request.method=='GET' and remote is not None:
                return httpx.Response(200,json={'data':deepcopy(remote)})
            if request.method=='GET' or request.url.path.endswith('/preview'):
                action=scalar("select id from editorlm_private.renewal_change_preparations where account_id=%s and state in ('waiting','quoted','accepted') order by created_at desc limit 1",(owner,))
                pending=scalar('select editorlm_private.renewal_change_context(%s,%s)',(owner,action))
                current,preview=evidence(pending)
                if request.method=='GET': return httpx.Response(200,json={'data':current})
                body=json.loads(request.content)
                assert body['items']==deferred_items(pending)
                assert body['proration_billing_mode']=='do_not_bill'
                return httpx.Response(200,json={'data':preview})
            body=json.loads(request.content)
            permit=scalar('select to_jsonb(s) from editorlm_private.renewal_change_sends s where preparation_id=%s',
                (body['custom_data']['editorlm_renewal_change_id'],))
            assert body==permit['request'] and body['proration_billing_mode']=='do_not_bill'
            assert scalar('select count(*) from editorlm_private.renewal_change_consents where preparation_id=%s',
                (permit['preparation_id'],))==1
            writes.append(body)
            _,preview=evidence(permit['context'])
            remote=preview|{'custom_data':body['custom_data'],'updated_at':permit['authorized_at']}
            return httpx.Response(200,json={'data':deepcopy(remote)})
        api=PaddleAPI(configuration,transport=httpx.MockTransport(provider))
        def confirm_configuration(operation):
            permit=scalar('select to_jsonb(s) from editorlm_private.renewal_change_sends s where preparation_id=%s',(operation,))
            observed=api.get('subscriptions',permit['context']['intent']['subscription_id'])
            proof=renewal_change_observation(permit,observed.data)
            worker=str(uuid4());job=None
            for _ in range(100):
                with db.transaction():
                    db.execute('set local role editorlm_payment_worker')
                    candidate=scalar('select editorlm_payments.claim(%s,%s)',(Jsonb(configuration.target),worker))
                    db.execute('reset role')
                if candidate is None:break
                if candidate['event_id']=='renewal_change_'+permit['dispatch_id']:
                    job=candidate;break
            assert job,'configuration event was not claimable'
            args=(Jsonb(configuration.target),worker,job['event_id'],job['lease_token'],operation,Jsonb(proof),observed.sha256)
            with db.transaction():
                db.execute('set local role editorlm_payment_worker')
                result=scalar('select editorlm_payments.confirm_renewal_change(%s,%s,%s,%s,%s,%s,%s)',args)
                assert result['confirmed']
                assert scalar('select editorlm_payments.confirm_renewal_change(%s,%s,%s,%s,%s,%s,%s)',args)==result
                db.execute('reset role')
        service=RenewalChangeService(Store(),purchases,api)
        sessions=SimpleNamespace(read=lambda cookie:context,csrf_matches=lambda user,value:value==context.csrf)
        app=FastAPI()
        for kind in (AccountFault,BrowserFault):app.add_exception_handler(kind,lambda request,error:HTMLResponse('denied',status_code=403))
        def page(title,message='',**kwargs):return HTMLResponse(title+message+kwargs.get('form',''),status_code=kwargs.get('status',200))
        register_renewal_changes(app,sessions,service,configuration.deployment.web_origin,page)
        def fields(response):return {key:html.unescape(value) for key,value in re.findall(r'<input type="hidden" name="([^"]+)" value="([^"]*)"',response.text)}
        with TestClient(app,base_url=configuration.deployment.web_origin,follow_redirects=False) as client:
            def post(path,data):return client.post(path,content=urlencode(data),headers={
                'origin':configuration.deployment.web_origin,'content-type':'application/x-www-form-urlencoded'})
            try:
                selector=client.get(PATH+'/items');assert selector.status_code==200,selector.text
                selected=re.findall(r'name="remove_prices" value="([^"]+)"',selector.text);assert len(selected)==1
                form=fields(selector)|{'remove_prices':selected[0]};action=form['operation_id']
                assert post(PATH+'/items/prepare',form|{'csrf':'wrong'}).status_code==403
                assert provider_calls==[]
                failed=post(PATH+'/items/prepare',form);assert failed.status_code==503 and action in failed.text,failed.text
                assert provider_calls==[] and scalar('select count(*) from editorlm_private.renewal_change_preparations where id=%s',(action,))==1
                recovered=post(PATH+'/items/prepare',form);assert recovered.status_code==303,recovered.text
                assert writes==[]
                review=client.get(PATH+'/'+action);assert review.status_code==200,review.text
                assert 'Add-ons removed at renewal' in review.text and 'no refund' in review.text
                assert selected[0] not in review.text  # Display uses names; private selection remains bound by the quote.
                consent=fields(review)|{'consent':'yes'}
                confirmed=post(PATH+'/'+action+'/confirm',consent);assert confirmed.status_code==303,confirmed.text
                assert len(writes)==1 and financial()==before
                assert scalar('select state from editorlm_private.renewal_change_preparations where id=%s',(action,))=='observed'
                assert post(PATH+'/'+action+'/confirm',consent).status_code==303
                assert len(writes)==1 and financial()==before
                from verify_deferred_restore_http import verify_deferred_restore_http
                from verify_deferred_payment import verify_deferred_payment
                payment=lambda operation:verify_deferred_payment(db,owner,operation,deepcopy(remote),configuration,financial)
                verify_deferred_restore_http(db,owner,action,post,fields,client,context.csrf,confirm_configuration,financial,writes,payment)
            finally:api.close()
    print('PASS removal selector and real owner HTTP/SQL recover a lost preparation, bind displayed addon consent and send one exact no-bill request without changing paid rights')
