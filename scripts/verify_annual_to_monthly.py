"""A paid annual term changes to monthly only at its paid end, locally."""
from copy import deepcopy
import json
from uuid import uuid4

import httpx
from psycopg.types.json import Jsonb

from paddle_api import PaddleAPI
from paddle_payment import iso, timestamp
from paddle_renewal_change import renewal_preview_observation
from paddle_renewal_dispatch import dispatch_renewal_change
from paddle_upgrade import month_boundary
from payment_worker import PaymentWorker
from test_paddle_renewal_change import fixture
from verify_subscription_upgrade import owner_call


def verify_annual_to_monthly(db, annual, annual_response, purchase, Store, configuration):
    owner=annual['intent']['account_id']
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    with db.transaction(force_rollback=True):
        admin=scalar('select account_id::text from public.editorlm_admins where enabled limit 1')
        def manage(statement,args):
            with db.transaction():
                db.execute('set local role authenticated')
                scalar("select set_config('request.jwt.claims',%s,true)",(json.dumps(dict(sub=admin,role='authenticated',aal='aal2')),))
                result=scalar(statement,args);db.execute('reset role');return result
        plan,price,action=str(uuid4()),str(uuid4()),str(uuid4())
        track=scalar('select track_id::text from public.editorlm_plans where id=%s',(annual['offer']['plan_id'],))
        manage("select public.admin_put_editorlm_credit_plan(%s,%s,%s,'personal','50','month',1,array[]::text[],true,true,0,%s,%s,'customer','',0)",
            (plan,track,'Synthetic monthly after annual',str(uuid4()),'Synthetic period transition'))
        definition=dict(environment='sandbox',kind='base',name='Synthetic monthly after annual',billing_cycle='month',
            amount_minor='500',credits='50',is_public=True,terms_version=annual['offer']['terms_version'],
            privacy_version=annual['offer']['privacy_version'],plan_id=plan,plan_revision=1,
            capability_id=None,machine_resource=None,storage_gib=None)
        manage('select public.admin_put_editorlm_sales_price(%s,0,%s,%s,%s)',
            (price,Jsonb(definition),str(uuid4()),'Synthetic monthly price'))
        product,provider_price='pro_'+uuid4().hex[:26],'pri_'+uuid4().hex[:26]
        observed=dict(environment='sandbox',product_id=product,price_id=provider_price,product_active=True,price_active=True,
            currency='USD',amount_minor='500',tax_mode='included',billing_cycle='month',quantity_min=1,quantity_max=1,trial=False)
        scalar('select editorlm_private.confirm_sales_price(%s,1,%s,%s,%s,%s)',(price,product,provider_price,Jsonb(observed),'e'*64))
        manage('select public.admin_publish_editorlm_sales_price(%s,1,null,true,%s,%s)',(price,str(uuid4()),'Synthetic monthly publication'))
        prepared=owner_call(db,owner,'select public.prepare_editorlm_renewal_change(%s,1,%s)',(price,action))
        assert timestamp(prepared['effective_at'])==timestamp(purchase['paid_end'])
        pending=scalar('select editorlm_private.renewal_change_context(%s,%s)',(owner,action))
        assert timestamp(pending['old_billing_period']['starts_at'])==timestamp(purchase['paid_start'])
        assert timestamp(pending['old_billing_period']['ends_at'])==timestamp(purchase['paid_end'])
        _,_,preview=fixture('month')
        intent,offer=pending['intent'],pending['offer']
        preview.update(id=intent['subscription_id'],customer_id=intent['customer_id'],custom_data=intent['provider_custom_data'],
            first_billed_at=intent['anchor'],current_billing_period=pending['old_billing_period'],next_billed_at=pending['next_billed_at'])
        preview['items'][0]['price'].update(id=provider_price,product_id=product)
        for details in (preview['next_transaction']['details'],preview['recurring_transaction_details']):
            details['line_items'][0].update(price_id=provider_price,product={'id':product})
        preview['next_transaction']['billing_period']=dict(starts_at=pending['next_billed_at'],
            ends_at=iso(month_boundary(timestamp(pending['next_billed_at']),1)))
        def web(verb,data):
            with db.transaction():
                db.execute('set local role editorlm_account_web')
                result=scalar('select editorlm_web.renewal_change(%s,%s,%s,%s,%s)',(Jsonb(pending['target']),owner,action,verb,Jsonb(data)))
                db.execute('reset role');return result
        quote=web('offer',dict(projection=renewal_preview_observation(pending,preview),evidence_sha256='e'*64))
        owner_call(db,owner,'select public.accept_editorlm_renewal_change(%s,%s,%s,%s,%s)',
            (action,str(uuid4()),quote['quote_sha256'],offer['terms_version'],offer['privacy_version']))
        pending=web('context',{});permit=None;response=None;sends=[]
        current=deepcopy(annual_response)
        current.update(current_billing_period=dict(starts_at=purchase['paid_start'],ends_at=purchase['paid_end']),
            next_billed_at=purchase['paid_end'],updated_at=iso(scalar('select editorlm_private.test_period_clock()')))
        worker_id,dispatch_id=str(uuid4()),str(uuid4())
        def authorize(projection,digest):
            nonlocal permit
            permit=web('authorize',dict(worker_id=worker_id,dispatch_id=dispatch_id,projection=projection,evidence_sha256=digest))
            return permit
        def record(outcome,digest):
            return web('record',dict(worker_id=worker_id,dispatch_id=dispatch_id,outcome=outcome,evidence_sha256=digest))
        def provider(request):
            nonlocal response
            assert request.url.path.startswith('/subscriptions/'+intent['subscription_id'])
            if request.method=='GET':return httpx.Response(200,json={'data':response or current})
            assert request.method=='PATCH'
            if request.url.path.endswith('/preview'):return httpx.Response(200,json={'data':preview})
            assert json.loads(request.content)==permit['request'];sends.append(request.url.path)
            response=deepcopy(preview)|dict(custom_data=permit['request']['custom_data'],
                updated_at=iso(scalar('select editorlm_private.test_period_clock()')))
            return httpx.Response(200,json={'data':response})
        api=PaddleAPI(configuration,transport=httpx.MockTransport(provider))
        try:
            outcome=dispatch_renewal_change(api,pending,authorize,record)
            assert outcome=='observed',outcome
            store=Store();store.lose=False
            assert PaymentWorker(store,api).process_one()=='subscription_updated',store.last_error
            assert len(sends)==1
            assert scalar('select paid_until from editorlm_private.payment_subscriptions where subscription_id=%s',(intent['subscription_id'],))==timestamp(purchase['paid_end'])
            assert scalar('select to_jsonb(p) from editorlm_private.settled_purchases p where id=%s',(purchase['id'],))==purchase
            from verify_renewal_periods import verify_renewal_periods
            verify_renewal_periods(db,pending,response,Store,configuration)
        finally:api.close()
    print('PASS paid annual to monthly change waits for the annual end, preserves the annual purchase and grants the new monthly period once')
