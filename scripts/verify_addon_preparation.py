"""Add-on consent on disposable SQL; no provider writes or paid grants."""
from copy import deepcopy
from datetime import timedelta
from decimal import Decimal
from uuid import uuid4

import psycopg
import httpx
from psycopg.types.json import Jsonb

from paddle_addon_preview import addon_preview_observation
from addon_change_gateway import snapshot
from addon_change_service import AddonChangeService
from paddle_api import PaddleAPI
from paddle_payment import timestamp,iso
from paddle_upgrade import month_boundary
from test_paddle_api import price as provider_price
from test_paddle_payment import evidence
from verify_subscription_upgrade import owner_call


def preview_value(context):
    """Synthetic exact provider projection of this real SQL preparation."""
    _,_,value=evidence('base')
    intent,offer=context['intent'],context['offer']
    start,end=(timestamp(context['old_billing_period'][key]) for key in ('starts_at','ends_at'))
    at=timestamp(context['calculated_at'])
    fraction=Decimal((end-at)//timedelta(microseconds=1))/((end-start)//timedelta(microseconds=1))
    charge=int(int(offer['amount_minor'])*fraction)
    desired=[intent['offer'],*intent['addon_offers'],offer]
    def totals(amount):
        return dict(subtotal=str(amount),tax='0',discount='0',total=str(amount),currency_code='USD',
            credit='0',credit_to_balance='0',grand_total=str(amount),balance=str(amount))
    def line(item,amount):
        return dict(price_id=item['provider_price_id'],quantity=1,product={'id':item['product_id']},totals=totals(amount),proration=None)
    cycle=dict(interval=intent['offer']['billing_cycle'],frequency=1)
    value.update(id=intent['subscription_id'],customer_id=intent['customer_id'],custom_data=intent['provider_custom_data'],
        first_billed_at=intent['anchor'],current_billing_period=context['old_billing_period'],next_billed_at=iso(end),billing_cycle=cycle,
        items=[dict(quantity=1,recurring=True,status='active',trial_dates=None,price=provider_price()|dict(
            id=item['provider_price_id'],product_id=item['product_id'],billing_cycle=cycle,
            unit_price=dict(amount=item['amount_minor'],currency_code='USD'))) for item in desired])
    immediate=line(offer,charge)
    immediate['proration']=dict(rate=format(fraction,'.18f'),billing_period=dict(starts_at=iso(at),ends_at=iso(end)))
    value['immediate_transaction']=dict(billing_period=dict(starts_at=iso(at),ends_at=iso(end)),adjustments=[],
        details=dict(line_items=[immediate],totals=totals(charge)))
    recurring=sum(int(item['amount_minor']) for item in desired)
    details=dict(line_items=[line(item,int(item['amount_minor'])) for item in desired],totals=totals(recurring))
    value['recurring_transaction_details']=deepcopy(details)
    value['next_transaction']=dict(billing_period=dict(starts_at=iso(end),ends_at=iso(month_boundary(end,12 if cycle['interval']=='year' else 1))),
        adjustments=[],details=deepcopy(details))
    value['update_summary']=dict(credit=dict(amount='0',currency_code='USD'),charge=dict(amount=str(charge),currency_code='USD'),
        result=dict(action='charge',amount=str(charge),currency_code='USD'))
    return value


def verify_addon_preparation(db,context,manage_admin,base_definition,configuration,purchases):
    owner=context.user_id
    target=configuration.target
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    def manage(statement,args):
        value=manage_admin(statement,args);db.execute('reset role');return value
    def denied(statement,args,code,actor=None):
        try:
            with db.transaction():
                if actor:owner_call(db,actor,statement,args)
                else:scalar(statement,args)
        except psycopg.Error as error:assert code in str(error),str(error)
        else:raise AssertionError('expected '+code)
    def financial():
        # Base/credit state must not change; addon purchases are verified separately.
        return [scalar("select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]') from "+table+' x'+
                (" where kind<>'addon'" if table=='editorlm_private.settled_purchases' else ''))
            for table in ('public.credit_ledger','public.editorlm_plan_assignments','public.embedding_entitlements',
                'editorlm_private.settled_purchases','editorlm_private.paid_credit_allocations','editorlm_private.payment_subscriptions')]
    with db.transaction(force_rollback=True):
        db.execute('update public.embedding_service_config set checkout_enabled=true')
        from verify_addon_cloud_resources import verify_addon_cloud_resources
        verify_addon_cloud_resources(db,manage)
        price,action=str(uuid4()),str(uuid4())
        definition=base_definition|dict(kind='capability',name='Synthetic professional add-on',credits='0',amount_minor='2000',
            capability_id='medical.il-disability',plan_id=None,plan_revision=None)
        manage('select public.admin_put_editorlm_sales_price(%s,0,%s,%s,%s)',(price,Jsonb(definition),str(uuid4()),'Synthetic addon proposal'))
        product,provider='pro_'+uuid4().hex[:26],'pri_'+uuid4().hex[:26]
        observed=dict(environment='sandbox',product_id=product,price_id=provider,product_active=True,price_active=True,
            currency='USD',amount_minor='2000',tax_mode='included',billing_cycle='month',quantity_min=1,quantity_max=1,trial=False)
        scalar('select editorlm_private.confirm_sales_price(%s,1,%s,%s,%s,%s)',(price,product,provider,Jsonb(observed),'f'*64))
        manage('select public.admin_publish_editorlm_sales_price(%s,1,null,true,%s,%s)',(price,str(uuid4()),'Synthetic addon publication'))
        from verify_addon_catalog import verify_addon_catalog
        verify_addon_catalog(db,context,manage,purchases,definition,price)
        before=financial()
        prepare='select public.prepare_editorlm_addon_change(%s,1,%s)'
        initial=owner_call(db,owner,prepare,(price,action))
        snapshot(initial,'sandbox')
        assert initial['state']=='waiting' and initial['money_quote'] is None
        assert owner_call(db,owner,'select public.get_editorlm_current_addon_change()')==initial
        assert 'provider_price_id' not in initial['offer']
        assert owner_call(db,owner,prepare,(price,action))==initial
        denied(prepare,(str(uuid4()),action),'addon_change_action_conflict',owner)
        denied(prepare,(price,str(uuid4())),'subscription_change_already_pending',owner)
        other=scalar('select id::text from public.editorlm_accounts where id<>%s and status<>\'deleted\' limit 1',(owner,))
        assert owner_call(db,other,'select public.get_editorlm_addon_change(%s)',(action,)) is None
        assert owner_call(db,other,'select public.get_editorlm_current_addon_change()') is None
        denied(prepare,(price,action),'addon_change_not_found',other)
        def web(verb,data):
            with db.transaction():
                db.execute('set local role editorlm_account_web')
                result=scalar('select editorlm_web.addon_change(%s,%s,%s,%s,%s)',(Jsonb(target),owner,action,verb,Jsonb(data)))
                db.execute('reset role');return result
        pending=web('context',{})
        projection=addon_preview_observation(pending,preview_value(pending))
        denied('select editorlm_private.record_addon_quote(%s,%s,%s,%s)',
            (owner,action,Jsonb(projection|{'charge_minor':'999999'}),'a'*64),'addon_preview_mismatch')
        denied('select editorlm_private.record_addon_quote(%s,%s,%s,%s)',
            (owner,action,Jsonb(projection|{'extra':'no'}),'a'*64),'addon_preview_invalid')
        quote=web('offer',dict(projection=projection,evidence_sha256='a'*64))
        assert web('offer',dict(projection=projection,evidence_sha256='b'*64))==quote
        consent=str(uuid4());accept='select public.accept_editorlm_addon_change(%s,%s,%s,%s,%s)'
        args=(action,consent,quote['quote_sha256'],definition['terms_version'],definition['privacy_version'])
        denied(accept,(action,consent,'e'*64,*args[3:]),'addon_consent_invalid',owner)
        with db.transaction(force_rollback=True):
            db.execute('update editorlm_private.payment_subscriptions set lifecycle_revision=lifecycle_revision+1 where account_id=%s',(owner,))
            denied(accept,args,'addon_subscription_changed',owner)
        with db.transaction(force_rollback=True):
            db.execute("create function editorlm_private.fail_addon_consent_test() returns trigger language plpgsql as $$ begin raise exception 'synthetic_addon_consent_failure'; end $$")
            db.execute('create trigger zz_addon_consent_test after insert on editorlm_private.subscription_addon_consents for each row execute function editorlm_private.fail_addon_consent_test()')
            denied(accept,args,'synthetic_addon_consent_failure',owner)
            assert scalar('select count(*) from editorlm_private.subscription_addon_consents where preparation_id=%s',(action,))==0
        accepted=owner_call(db,owner,accept,args)
        snapshot(accepted,'sandbox')
        assert accepted['state']=='accepted' and owner_call(db,owner,accept,args)==accepted
        assert financial()==before
        for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
            for table in ('subscription_addon_preparations','subscription_addon_quotes','subscription_addon_consents'):
                assert not scalar("select has_table_privilege(%s,%s,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')",(role,'editorlm_private.'+table))
            assert scalar("select has_function_privilege(%s,'public.prepare_editorlm_addon_change(uuid,integer,uuid)','EXECUTE')",(role,)) is (role=='authenticated')
            assert scalar("select has_function_privilege(%s,'editorlm_web.addon_change(jsonb,uuid,uuid,text,jsonb)','EXECUTE')",(role,)) is (role=='editorlm_account_web')
        for table in ('subscription_addon_quotes','subscription_addon_consents'):
            denied('delete from editorlm_private.'+table+' where preparation_id=%s',(action,),'payment_evidence_immutable')
        from verify_addon_dispatch import verify_addon_dispatch
        verify_addon_dispatch(db,owner,action,price,configuration,financial,manage)
        cancelled=owner_call(db,owner,'select public.cancel_editorlm_addon_change(%s)',(action,))
        assert cancelled['state']=='cancelled'
        assert owner_call(db,owner,accept,args)['state']=='cancelled','replayed consent must not revive a cancelled request'
        for kind,amount in (('subscription_upgrade','2000'),('renewal_change','500')):
            alternative=str(uuid4())
            manage('select public.admin_put_editorlm_sales_price(%s,0,%s,%s,%s)',
                (alternative,Jsonb(base_definition|dict(amount_minor=amount)),str(uuid4()),'Synthetic competing change'))
            other_product,other_provider='pro_'+uuid4().hex[:26],'pri_'+uuid4().hex[:26]
            scalar('select editorlm_private.confirm_sales_price(%s,1,%s,%s,%s,%s)',
                (alternative,other_product,other_provider,Jsonb(observed|dict(product_id=other_product,price_id=other_provider,amount_minor=amount)),'e'*64))
            manage('select public.admin_publish_editorlm_sales_price(%s,1,null,true,%s,%s)',
                (alternative,str(uuid4()),'Synthetic competing publication'))
            blocked=str(uuid4())
            owner_call(db,owner,prepare,(price,blocked))
            prepare_other='select public.prepare_editorlm_'+kind+'(%s,1,%s)'
            denied(prepare_other,(alternative,str(uuid4())),'subscription_change_already_pending',owner)
            owner_call(db,owner,'select public.cancel_editorlm_addon_change(%s)',(blocked,))
            competing=str(uuid4())
            owner_call(db,owner,prepare_other,(alternative,competing))
            denied(prepare,(price,str(uuid4())),'subscription_change_already_pending',owner)
            owner_call(db,owner,'select public.cancel_editorlm_'+kind+'(%s)',(competing,))
        following=str(uuid4())
        assert owner_call(db,owner,prepare,(price,following))['state']=='waiting'
        assert financial()==before
        # Actual website service/RPC transport, SQL role boundary and provider
        # preview. Lose the committed quote reply; recover without a new GET.
        class Store:
            ledger_unit='microcredits'
            lose=True
            def addon_change(self,binding,actor,operation,verb,data):
                assert binding==target and actor==owner
                with db.transaction():
                    db.execute('set local role editorlm_account_web')
                    result=scalar('select editorlm_web.addon_change(%s,%s,%s,%s,%s)',(Jsonb(binding),actor,operation,verb,Jsonb(data)))
                    db.execute('reset role')
                if verb=='offer' and self.lose:
                    self.lose=False;raise RuntimeError('synthetic saved quote reply lost')
                return result
        store=Store();calls=[]
        pending=store.addon_change(target,owner,following,'context',{})
        preview=preview_value(pending);current=deepcopy(preview);current['items'].pop()
        def provider_request(request):
            calls.append((request.method,request.url.path))
            if request.method=='GET':return httpx.Response(200,json={'data':current})
            assert request.method=='PATCH' and request.url.path.endswith('/preview')
            return httpx.Response(200,json={'data':preview})
        api=PaddleAPI(configuration,transport=httpx.MockTransport(provider_request))
        try:
            service=AddonChangeService(store,purchases,api)
            from verify_addon_website import verify_addon_website
            verify_addon_website(db,service,context,following,price,financial=financial,before=before,calls=calls)
        finally:api.close()
    print('PASS add-on preparation binds owned paid terms and complete quote, preserves durable consent through failures and replay, and grants no money or rights')
