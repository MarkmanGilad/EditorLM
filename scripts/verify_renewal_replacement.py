"""Replacement of a provider-confirmed future change, on disposable SQL only."""
from copy import deepcopy
import json
from uuid import uuid4

import httpx
import psycopg
from psycopg.types.json import Jsonb

from paddle_api import PaddleAPI
from paddle_payment import iso, timestamp
from paddle_renewal_change import renewal_preview_observation
from paddle_renewal_dispatch import dispatch_renewal_change
from paddle_upgrade import month_boundary
from payment_worker import PaymentWorker


def verify_renewal_replacement(db, parent, provider_parent, Store, configuration, financial_state):
    from verify_subscription_upgrade import owner_call
    owner, parent_id = parent['intent']['account_id'], parent['id']
    def scalar(statement, args=()):
        return db.execute(statement, args).fetchone()[0]
    def state(action):
        return scalar('select state from editorlm_private.renewal_change_preparations where id=%s', (action,))
    def denied(statement, args, expected, actor=owner):
        try:
            with db.transaction():
                owner_call(db, actor, statement, args)
        except psycopg.Error as error:
            assert expected in str(error), str(error)
        else:
            raise AssertionError('expected '+expected)
    prepare = 'select public.prepare_editorlm_renewal_replacement(%s,%s,%s,%s)'
    for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
        assert scalar("select has_function_privilege(%s,'public.prepare_editorlm_renewal_replacement(uuid,uuid,integer,uuid)','EXECUTE')",
            (role,)) is (role=='authenticated')
        assert scalar("select has_function_privilege(%s,'public.prepare_editorlm_renewal_restore(uuid,uuid)','EXECUTE')",
            (role,)) is (role=='authenticated')
        for signature in ('editorlm_private.original_renewal_change_context(uuid,uuid)',
                          'editorlm_private.renewal_replacement_offer(uuid,text,uuid,uuid,integer)',
                          'editorlm_payments.original_confirm_renewal_change(jsonb,uuid,text,uuid,uuid,jsonb,text)'):
            assert not scalar("select has_function_privilege(%s,%s,'EXECUTE')", (role,signature))

    with db.transaction(force_rollback=True):
        before = financial_state()
        base = db.execute('select base_price_id::text,base_revision from editorlm_private.payment_subscriptions '
                          'where environment=%s and subscription_id=%s',
                          (parent['intent']['environment'],parent['intent']['subscription_id'])).fetchone()
        action = str(uuid4())
        # The paid contract remains restorable after catalog withdrawal and a
        # legal-policy revision. Its commercial definition/hash stay original.
        db.execute('update editorlm_private.sales_prices set enabled=false,published_revision=null where id=%s',(base[0],))
        db.execute("update editorlm_private.purchase_policies set revision=revision+1,terms_version='replacement-terms',privacy_version='replacement-privacy' where environment=%s",
                   (parent['intent']['environment'],))
        args = (parent_id,*base,action)
        receipt = owner_call(db,owner,'select public.prepare_editorlm_renewal_restore(%s,%s)',(parent_id,action))
        assert receipt['replaces_id']==parent_id and receipt['item']['state']=='waiting'
        assert receipt['item']['offer']['definition_sha256']==parent['intent']['offer']['definition_sha256']
        assert receipt['item']['offer']['terms_version']==parent['intent']['offer']['terms_version']
        assert receipt['item']['consent_terms']=={'terms_version':'replacement-terms','privacy_version':'replacement-privacy'}
        assert state(parent_id)=='scheduled' and financial_state()==before
        assert owner_call(db,owner,prepare,args)==receipt
        denied(prepare,(str(uuid4()),*base,action),'renewal_change_action_conflict')
        other = str(scalar('select id from public.editorlm_accounts where id<>%s limit 1',(owner,)))
        denied(prepare,args,'renewal_change_not_found',other)
        denied(prepare,(parent_id,*base,str(uuid4())),'subscription_change_already_pending')
        with db.transaction(force_rollback=True):
            db.execute('update public.embedding_service_config set checkout_enabled=false')
            assert owner_call(db,owner,prepare,args)==receipt
            assert owner_call(db,owner,'select public.prepare_editorlm_renewal_restore(%s,%s)',(parent_id,action))==receipt
            denied(prepare,(parent_id,*base,str(uuid4())),'checkout_closed')
        # Cancelling an unsent replacement leaves the confirmed parent intact.
        with db.transaction(force_rollback=True):
            owner_call(db,owner,'select public.cancel_editorlm_renewal_change(%s)',(action,))
            assert state(action)=='cancelled' and state(parent_id)=='scheduled'
            assert financial_state()==before
        def web(verb,data):
            with db.transaction():
                db.execute('set local role editorlm_account_web')
                result=scalar('select editorlm_web.renewal_change(%s,%s,%s,%s,%s)',
                    (Jsonb(configuration.target),owner,action,verb,Jsonb(data)))
                db.execute('reset role')
                return result
        pending=web('context',{})
        assert pending['intent']['offer']==parent['offer']
        assert pending['intent']['provider_custom_data']==provider_parent['custom_data']
        assert pending['old_billing_period']==parent['old_billing_period']
        assert pending['next_billed_at']==parent['next_billed_at']
        offer=pending['offer']; amount=offer['amount_minor']; cycle=offer['billing_cycle']
        preview=deepcopy(provider_parent)
        preview['billing_cycle']={'interval':cycle,'frequency':1}
        preview['items'][0]['price'].update(id=offer['provider_price_id'],product_id=offer['product_id'],
            unit_price={'amount':amount,'currency_code':'USD'},billing_cycle=preview['billing_cycle'])
        totals={'subtotal':amount,'tax':'0','discount':'0','total':amount}
        line={'price_id':offer['provider_price_id'],'quantity':1,'product':{'id':offer['product_id']},
            'totals':deepcopy(totals),'proration':None}
        preview.update(immediate_transaction=None,update_summary=None,
            recurring_transaction_details={'line_items':[deepcopy(line)],'totals':totals|{'currency_code':'USD'}},
            next_transaction={'billing_period':{'starts_at':pending['next_billed_at'],
                'ends_at':iso(month_boundary(timestamp(pending['next_billed_at']),12 if cycle=='year' else 1))},
                'adjustments':[],'details':{'line_items':[deepcopy(line)],'totals':totals|{
                    'currency_code':'USD','credit':'0','credit_to_balance':'0','grand_total':amount,'balance':amount}}})
        quote=web('offer',{'projection':renewal_preview_observation(pending,preview),'evidence_sha256':'a'*64})
        denied('select public.accept_editorlm_renewal_change(%s,%s,%s,%s,%s)',
            (action,str(uuid4()),quote['quote_sha256'],offer['terms_version'],offer['privacy_version']),
            'renewal_change_consent_invalid')
        owner_call(db,owner,'select public.accept_editorlm_renewal_change(%s,%s,%s,%s,%s)',
            (action,str(uuid4()),quote['quote_sha256'],'replacement-terms','replacement-privacy'))
        pending=web('context',{})
        permission=None; response=deepcopy(provider_parent); sends=[]
        sender,dispatch=str(uuid4()),str(uuid4())
        def provider(request):
            nonlocal response
            if request.method=='GET':
                return httpx.Response(200,json={'data':response})
            if request.url.path.endswith('/preview'):
                return httpx.Response(200,json={'data':preview})
            assert permission is not None and json.loads(request.content)==permission['request']
            assert state(parent_id)=='scheduled' and state(action)=='dispatching'
            sends.append(request.url.path)
            response=deepcopy(preview)|{'custom_data':permission['request']['custom_data'],
                'updated_at':iso(scalar('select clock_timestamp()'))}
            raise httpx.ReadTimeout('synthetic replacement succeeded; response lost')
        def authorize(projection,digest):
            nonlocal permission
            permission=web('authorize',{'worker_id':sender,'dispatch_id':dispatch,
                'projection':projection,'evidence_sha256':digest})
            return permission
        def record(outcome,digest):
            return web('record',{'worker_id':sender,'dispatch_id':dispatch,'outcome':outcome,'evidence_sha256':digest})
        api=PaddleAPI(configuration,transport=httpx.MockTransport(provider))
        try:
            assert dispatch_renewal_change(api,pending,authorize,record)=='unknown'
            assert len(sends)==1 and state(parent_id)=='scheduled' and state(action)=='uncertain'
            assert financial_state()==before
            denied('select public.cancel_editorlm_renewal_change(%s)',(action,),'renewal_change_already_sent')
            # A payment that won the race is preserved. A subsequent provider
            # read-back cannot rewrite which contract that paid window bought.
            with db.transaction(force_rollback=True):
                db.execute("insert into editorlm_private.settled_purchases(id,intent_id,charge_kind,offer,account_id,environment,transaction_id,line_id,invoice_id,kind,subscription_id,facts,facts_sha256,evidence_sha256,assignment_id,paid_at,anchor,paid_start,paid_end,disposition) "
                    "select %s,intent_id,'renewal',offer,account_id,environment,%s,line_id,invoice_id,kind,subscription_id,facts,facts_sha256,evidence_sha256,assignment_id,paid_at,anchor,%s,%s,disposition "
                    "from editorlm_private.settled_purchases where id=(select paid_purchase_id from editorlm_private.renewal_change_preparations where id=%s)",
                    (str(uuid4()),'txn_'+uuid4().hex[:26],pending['next_billed_at'],preview['next_transaction']['billing_period']['ends_at'],action))
                paid_before=financial_state()
                denied(prepare,(parent_id,*base,str(uuid4())),'renewal_replacement_paid_period_changed')
                blocked=Store(); blocked.lose=False
                assert PaymentWorker(blocked,api).process_one()=='uncertain',blocked.last_error
                assert 'renewal_replacement_paid_period_changed' in blocked.last_error,blocked.last_error
                assert state(parent_id)=='scheduled' and state(action)=='uncertain' and financial_state()==paid_before
            # Failure after both state updates must restore the parent and child.
            with db.transaction(force_rollback=True):
                db.execute("create function editorlm_private.fail_replacement_test() returns trigger language plpgsql as $$ begin if new.id='"+action+"'::uuid and new.state='scheduled' then raise exception 'synthetic_replacement_failure'; end if; return new; end $$")
                db.execute('create trigger zz_replacement_test after update on editorlm_private.renewal_change_preparations for each row execute function editorlm_private.fail_replacement_test()')
                failed=Store(); failed.lose=False
                assert PaymentWorker(failed,api).process_one()=='uncertain',failed.last_error
                assert 'synthetic_replacement_failure' in failed.last_error,failed.last_error
                assert state(parent_id)=='scheduled' and state(action)=='uncertain'
                assert financial_state()==before
            store=Store(); store.lose=False
            assert PaymentWorker(store,api).process_one()=='subscription_updated',store.last_error
            assert state(parent_id)=='superseded' and state(action)=='scheduled'
            assert scalar('select count(*) from editorlm_private.renewal_change_confirmations where preparation_id in (%s,%s)',(parent_id,action))==2
            assert store.call('confirm_renewal_change',*store.confirmation)['confirmed'] is True
            intent=parent['intent']['id']
            future=scalar('select editorlm_private.subscription_terms(%s,%s)',(intent,parent['next_billed_at']))
            assert future['renewal_change_id']==action and future['price_id']==base[0]
            assert scalar('select editorlm_private.provider_subscription_terms(%s)',(intent,))['renewal_change_id']==action
            assert scalar('select editorlm_private.subscription_terms(%s,%s)',(intent,parent['old_billing_period']['starts_at']))['price_id']==base[0]
            after=financial_state()
            assert [after[i] for i in (0,1,2,4)]==[before[i] for i in (0,1,2,4)]
            assert owner_call(db,owner,prepare,args)['item']['state']=='scheduled'
            denied(prepare,(parent_id,*base,str(uuid4())),'renewal_replacement_parent_changed')
            assert len(sends)==1
            from verify_renewal_repeated import verify_renewal_repeated
            verify_renewal_repeated(db,parent,pending,response,Store,configuration,financial_state)
            from verify_renewal_replacement_payment import verify_replacement_payments
            verify_replacement_payments(db,parent,provider_parent,pending,response,Store,configuration,financial_state)
        finally:
            api.close()
    print('PASS renewal replacement preserves parent/paid history, restores withdrawn commercial terms with new legal consent, rolls back atomically and never charges')
