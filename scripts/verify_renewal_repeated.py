"""Repeated deferred replacements retain a single future contract and paid history."""
from copy import deepcopy
from contextlib import ExitStack
import html
import json
from uuid import uuid4

import httpx
from psycopg.types.json import Jsonb

from paddle_api import PaddleAPI
from paddle_payment import iso,timestamp
from paddle_upgrade import month_boundary
from payment_worker import PaymentWorker
from renewal_change_routes import PATH
from renewal_website_fixture import renewal_website
from test_admin_web import hidden_fields


def verify_renewal_repeated(db,original,current,current_response,Store,configuration,financial_state):
    owner=current['intent']['account_id']
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    def state(identifier):return scalar('select state from editorlm_private.renewal_change_preparations where id=%s',(identifier,))
    with db.transaction(force_rollback=True):
        before=financial_state();chain=[original['id'],current['id']];receipts=[];sends=[]
        response=deepcopy(current_response);parent=current['id'];preview=None;pending=None
        original_price=db.execute('select price_id::text,price_revision from editorlm_private.renewal_change_preparations where id=%s',
            (original['id'],)).fetchone()
        # The enclosing restoration fixture changed legal policy. Publish a
        # current revision through MFA catalog operations; never revive the
        # stale offer or rewrite its already-confirmed commercial snapshot.
        admin=scalar('select account_id::text from public.editorlm_admins where enabled limit 1')
        def manage(statement,args):
            with db.transaction():
                db.execute('set local role authenticated')
                db.execute("select set_config('request.jwt.claims',%s,true)",
                    (json.dumps(dict(sub=admin,role='authenticated',aal='aal2')),))
                result=scalar(statement,args)
                db.execute('reset role')
                return result
        proposal=scalar('select definition from editorlm_private.sales_price_versions where price_id=%s and revision=%s',original_price)
        policy=scalar("select jsonb_build_object('terms_version',terms_version,'privacy_version',privacy_version) from editorlm_private.purchase_policies where environment='sandbox'")
        proposal=proposal|policy
        manage('select public.admin_put_editorlm_sales_price(%s,%s,%s,%s,%s)',
            (*original_price,Jsonb(proposal),str(uuid4()),'Synthetic current legal revision'))
        revision=original_price[1]+1
        provider_price='pri_'+uuid4().hex[:26];product=original['offer']['product_id']
        observed=dict(environment='sandbox',product_id=product,price_id=provider_price,product_active=True,price_active=True,
            currency='USD',amount_minor=proposal['amount_minor'],tax_mode='included',billing_cycle=proposal['billing_cycle'],
            quantity_min=1,quantity_max=1,trial=False)
        scalar('select editorlm_private.confirm_sales_price(%s,%s,%s,%s,%s,%s)',
            (original_price[0],revision,product,provider_price,Jsonb(observed),'b'*64))
        manage('select public.admin_publish_editorlm_sales_price(%s,%s,%s,true,%s,%s)',
            (original_price[0],revision,original_price[1],str(uuid4()),'Synthetic current legal publication'))
        original_price=(original_price[0],revision)
        paid=scalar('select jsonb_build_object(\'price\',base_price_id,\'until\',paid_until) from editorlm_private.payment_subscriptions where subscription_id=%s',
            (current['intent']['subscription_id'],))
        def provider(request):
            nonlocal response,preview,pending
            assert request.url.path.startswith('/subscriptions/'+current['intent']['subscription_id'])
            if request.method=='GET':return httpx.Response(200,json={'data':deepcopy(response)})
            assert request.method=='PATCH'
            if request.url.path.endswith('/preview'):
                pending=scalar('select editorlm_private.renewal_change_context(%s,%s)',(owner,action))
                offer=pending['offer'];amount=offer['amount_minor'];cycle=offer['billing_cycle']
                assert pending['intent']['provider_custom_data']==response['custom_data']
                preview=deepcopy(response)
                preview['billing_cycle']={'interval':cycle,'frequency':1}
                preview['items'][0]['price'].update(id=offer['provider_price_id'],product_id=offer['product_id'],
                    unit_price={'amount':amount,'currency_code':'USD'},billing_cycle=preview['billing_cycle'])
                totals=dict(subtotal=amount,tax='0',discount='0',total=amount)
                line=dict(price_id=offer['provider_price_id'],quantity=1,product={'id':offer['product_id']},totals=totals,proration=None)
                preview.update(immediate_transaction=None,update_summary=None,
                    recurring_transaction_details=dict(line_items=[deepcopy(line)],totals=totals|{'currency_code':'USD'}),
                    next_transaction=dict(billing_period=dict(starts_at=pending['next_billed_at'],
                        ends_at=iso(month_boundary(timestamp(pending['next_billed_at']),12 if cycle=='year' else 1))),adjustments=[],
                        details=dict(line_items=[deepcopy(line)],totals=totals|dict(currency_code='USD',credit='0',credit_to_balance='0',grand_total=amount,balance=amount))))
                return httpx.Response(200,json={'data':deepcopy(preview)})
            permission=scalar('select to_jsonb(s) from editorlm_private.renewal_change_sends s where preparation_id=%s',(action,))
            assert json.loads(request.content)==permission['request'] and state(parent)=='scheduled'
            assert scalar('select quote_sha256 from editorlm_private.renewal_change_consents where preparation_id=%s',(action,))==permission['quote_sha256']
            sends.append(permission['preparation_id'])
            response=deepcopy(preview)|dict(custom_data=permission['request']['custom_data'],updated_at=iso(scalar('select clock_timestamp()')))
            return httpx.Response(200,json={'data':deepcopy(response)})
        api=PaddleAPI(configuration,transport=httpx.MockTransport(provider))
        resources=ExitStack()
        try:
            client,context,faults,_=resources.enter_context(renewal_website(db,owner,configuration,policy,provider))
            def post(path,values):return client.post(path,data=values,headers={'origin':configuration.deployment.web_origin})
            # Change back to the original deferred offer, restore the paid
            # contract, then choose the deferred offer again before renewal.
            for index,restore in enumerate((False,True,False)):
                action=str(uuid4())
                destination=PATH+'/'+parent+('/restore' if restore else '/replace')
                values=dict(csrf=context.csrf,operation_id=action)
                if not restore:values|=dict(price_id=original_price[0],price_revision=str(original_price[1]))
                assert post(destination,values|{'csrf':'wrong'}).status_code==403
                if index==0:
                    faults['prepare']=True
                    lost=post(destination,values);assert lost.status_code==503,lost.text
                    assert state(action)=='waiting' and len(sends)==index
                prepared=post(destination,values);assert prepared.status_code==303,prepared.text
                location=PATH+'/'+action
                assert prepared.headers['location']==location and state(action)=='quoted' and state(parent)=='scheduled'
                quote_page=client.get(location);assert quote_page.status_code==200,quote_page.text
                assert policy['terms_version'] in quote_page.text and policy['privacy_version'] in quote_page.text
                consent={k:html.unescape(v) for k,v in hidden_fields(quote_page).items()}|{'consent':'yes'}
                for invalid in ({'consent':'no'},{'csrf':'wrong'},{'unexpected':'field'}):
                    assert post(location+'/confirm',consent|invalid).status_code==403
                assert len(sends)==index
                faults['record']=True
                confirmed=post(location+'/confirm',consent);assert confirmed.status_code==303,confirmed.text
                assert state(parent)=='scheduled' and state(action)=='observed'
                assert post(location+'/confirm',consent).status_code==303 and len(sends)==index+1
                store=Store();store.lose=False
                assert PaymentWorker(store,api).process_one()=='subscription_updated',store.last_error
                assert state(parent)=='superseded' and state(action)=='scheduled'
                receipts.append((store,store.confirmation));chain.append(action)
                for previous_store,receipt in receipts:
                    assert previous_store.call('confirm_renewal_change',*receipt)['confirmed'] is True
                assert all(state(previous)=='superseded' for previous in chain[:-1])
                assert state(action)=='scheduled'
                assert scalar("select count(*) from editorlm_private.renewal_change_preparations where subscription_id=%s and state='scheduled'",(current['intent']['subscription_id'],))==1
                future=scalar('select editorlm_private.subscription_terms(%s,%s)',(current['intent']['id'],pending['next_billed_at']))
                provider_terms=scalar('select editorlm_private.provider_subscription_terms(%s)',(current['intent']['id'],))
                assert future['renewal_change_id']==provider_terms['renewal_change_id']==action
                assert future['provider_custom_data']==provider_terms['provider_custom_data']==response['custom_data']
                history=scalar('select editorlm_private.subscription_terms(%s,%s)',(current['intent']['id'],pending['old_billing_period']['starts_at']))
                assert history['price_id']==paid['price']
                assert scalar('select jsonb_build_object(\'price\',base_price_id,\'until\',paid_until) from editorlm_private.payment_subscriptions where subscription_id=%s',
                    (current['intent']['subscription_id'],))==paid
                after=financial_state()
                assert [after[i] for i in (0,1,2,4)]==[before[i] for i in (0,1,2,4)]
                parent=action
            assert len(sends)==len(set(sends))==3
            from verify_renewal_periods import verify_renewal_periods
            verify_renewal_periods(db,pending,response,Store,configuration)
        finally:
            resources.close();api.close()
    print('PASS three successive renewal replacements through real HTTP consent and SQL preserve paid rights, recover lost replies, keep one future contract and reject old receipt rewinds')
