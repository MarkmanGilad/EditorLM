"""Owned paid-item capture, quote and consent on disposable local SQL."""
from copy import deepcopy
from datetime import timedelta
from decimal import Decimal
from uuid import uuid4

import httpx
import psycopg
from psycopg.types.json import Jsonb

from paddle_api import PaddleAPI
from paddle_payment import iso,timestamp
from paddle_upgrade import preview_upgrade,month_boundary
from paddle_upgrade_items import upgrade_item_contract
from sales_catalog import DEFINITION_FIELDS
from subscription_upgrade_gateway import snapshot
from test_paddle_api import price as provider_price
from test_paddle_payment import evidence
from verify_subscription_upgrade import owner_call


def upgrade_items_preview_value(context):
    _,_,value=evidence('base')
    changed=upgrade_item_contract(context);intent=context['intent'];offer=context['offer']
    at=timestamp(context['quote']['calculated_at']);end=timestamp(context['next_billed_at'])
    offers=[offer,*intent['addon_offers']];new=sum(int(item['amount_minor']) for item in offers)
    def totals(amount):return dict(subtotal=str(amount),tax='0',discount='0',total=str(amount),currency_code='USD',
        credit='0',credit_to_balance='0',grand_total=str(amount),balance=str(amount))
    def line(item):return dict(price_id=item['provider_price_id'],quantity=1,product={'id':item['product_id']},
        totals=totals(int(item['amount_minor'])),proration=None)
    def item(terms):return dict(quantity=1,recurring=True,status='active',trial_dates=None,price=provider_price()|dict(
        id=terms['provider_price_id'],product_id=terms['product_id'],billing_cycle=dict(interval=terms['billing_cycle'],frequency=1),
        unit_price=dict(amount=terms['amount_minor'],currency_code='USD')))
    value.update(id=intent['subscription_id'],customer_id=intent['customer_id'],custom_data=intent['provider_custom_data'],
        first_billed_at=intent['anchor'],next_billed_at=iso(end),billing_cycle=dict(interval=offer['billing_cycle'],frequency=1),
        current_billing_period=dict(starts_at=iso(at),ends_at=iso(end)),items=[item(row) for row in offers])
    lines=[]
    for terms in offers:
        value_=line(terms);value_['proration']=dict(rate='1',billing_period=dict(starts_at=iso(at),ends_at=iso(end)));lines.append(value_)
    adjustments=[];credit=0
    groups={}
    for paid in context['paid_items']:
        start,finish=timestamp(paid['paid_start']),timestamp(paid['paid_end'])
        duration=(finish-start)//timedelta(microseconds=1);remaining=(finish-at)//timedelta(microseconds=1)
        amount=int(paid['amount_minor'])*remaining//duration;credit+=amount
        groups.setdefault(paid['transaction_id'],[]).append(dict(item_id=paid['line_id'],type='proration',
            totals=dict(subtotal=str(amount),tax='0',total=str(amount)),proration=dict(
                rate=format(Decimal(remaining)/duration,'.18f'),billing_period=dict(starts_at=iso(at),ends_at=iso(finish)))))
    for transaction,parts in groups.items():
        amount=sum(int(part['totals']['total']) for part in parts)
        adjustments.append(dict(transaction_id=transaction,items=parts,totals=dict(subtotal=str(amount),tax='0',total=str(amount),currency_code='USD')))
    due=max(0,new-credit)
    value['immediate_transaction']=dict(billing_period=dict(starts_at=iso(at),ends_at=iso(end)),adjustments=adjustments,
        details=dict(line_items=lines,totals=totals(new)|dict(credit=str(min(new,credit)),grand_total=str(due),balance=str(due))))
    value['recurring_transaction_details']=dict(line_items=[line(row) for row in offers],totals=totals(new))
    value['next_transaction']=dict(billing_period=dict(starts_at=iso(end),ends_at=iso(month_boundary(at,24 if offer['billing_cycle']=='year' else 2))),
        adjustments=[],details=deepcopy(value['recurring_transaction_details']))
    value['update_summary']=dict(credit=dict(amount=str(credit),currency_code='USD'),charge=dict(amount=str(new),currency_code='USD'),
        result=dict(action='charge' if new>=credit else 'credit',amount=str(abs(new-credit)),currency_code='USD'))
    current=deepcopy(value)
    current.update(items=[item(intent['offer']),*[item(row) for row in intent['addon_offers']]],
        current_billing_period=context['old_billing_period'],next_billed_at=context['old_billing_period']['ends_at'])
    return current,value


def verify_upgrade_items(db,owner,addition,configuration,financial,manage):
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    def denied(statement,args,code,actor=None):
        try:
            with db.transaction():
                if actor:owner_call(db,actor,statement,args)
                else:scalar(statement,args)
        except psycopg.Error as error:assert error.diag.message_primary==code,error.diag.message_primary
        else:raise AssertionError('expected '+code)
    with db.transaction(force_rollback=True):
        before=financial()
        addon=scalar('select to_jsonb(a) from editorlm_private.subscription_addon_preparations a where id=%s',(addition,))
        base=scalar('select to_jsonb(p) from editorlm_private.settled_purchases p where id=%s',(addon['paid_purchase_id'],))
        track=scalar('select track_id::text from public.editorlm_plans where id=%s',(base['offer']['plan_id'],))
        plan,price,action=str(uuid4()),str(uuid4()),str(uuid4())
        credits=format(Decimal(base['offer']['credit_units'])*2/1000000,'f')
        manage("select public.admin_put_editorlm_credit_plan(%s,%s,%s,'personal',%s,'month',1,array[]::text[],true,true,0,%s,%s,'customer','',0)",
            (plan,track,'Synthetic upgrade with addons',credits,str(uuid4()),'Local complete-item upgrade'))
        definition={key:base['offer'][key] for key in DEFINITION_FIELDS}
        definition.update(plan_id=plan,plan_revision=1,credits=credits,amount_minor=str(int(base['offer']['amount_minor'])+1000),name='Synthetic upgrade with addons')
        manage('select public.admin_put_editorlm_sales_price(%s,0,%s,%s,%s)',(price,Jsonb(definition),str(uuid4()),'Local complete-item upgrade'))
        product,remote='pro_'+uuid4().hex[:26],'pri_'+uuid4().hex[:26]
        observation=dict(environment='sandbox',product_id=product,price_id=remote,product_active=True,price_active=True,
            currency='USD',amount_minor=definition['amount_minor'],tax_mode='included',billing_cycle='month',quantity_min=1,quantity_max=1,trial=False)
        scalar('select editorlm_private.confirm_sales_price(%s,1,%s,%s,%s,%s)',(price,product,remote,Jsonb(observation),'d'*64))
        manage('select public.admin_publish_editorlm_sales_price(%s,1,null,true,%s,%s)',(price,str(uuid4()),'Local complete-item upgrade'))
        before=financial()
        prepared=owner_call(db,owner,'select public.prepare_editorlm_subscription_upgrade(%s,1,%s)',(price,action))
        snapshot(prepared,'sandbox');assert len(prepared['retained_addons'])==1
        def web(command,data):
            with db.transaction():
                db.execute('set local role editorlm_account_web')
                result=scalar('select editorlm_web.subscription_upgrade(%s,%s,%s,%s,%s)',
                    (Jsonb(configuration.target),owner,action,command,Jsonb(data)))
                db.execute('reset role');return result
        context=web('context',{})
        contract=upgrade_item_contract(context)
        assert len(contract['paid_items'])==2
        paid=next(row for row in context['paid_items'] if row['offer']['kind']!='base')
        original=scalar('select to_jsonb(p) from editorlm_private.settled_purchases p where addon_preparation_id=%s',(addition,))
        assert (paid['transaction_id'],paid['line_id'],paid['amount_minor'])==(original['transaction_id'],original['line_id'],original['facts']['amount_minor'])
        denied("update editorlm_private.subscription_upgrade_preparations set paid_items='[]' where id=%s",(action,),'upgrade_preparation_immutable')
        denied('select editorlm_private.upgrade_paid_item_sources(%s,%s,clock_timestamp())',(str(uuid4()),base['id']),'upgrade_paid_items_unavailable')
        current,preview=upgrade_items_preview_value(context);calls=[]
        def provider(request):
            calls.append((request.method,request.url.path))
            assert request.method=='GET' or request.url.path.endswith('/preview')
            return httpx.Response(200,json={'data':current if request.method=='GET' else preview})
        api=PaddleAPI(configuration,transport=httpx.MockTransport(provider))
        try:projection,evidence_hash=preview_upgrade(api,context)
        finally:api.close()
        assert len(calls)==2
        altered=deepcopy(projection);altered['paid_item_credits'][1]['line_id']='txnitm_'+'z'*26
        denied('select editorlm_private.record_subscription_upgrade_offer(%s,%s,%s,%s)',(owner,action,Jsonb(altered),'b'*64),'upgrade_paid_items_credit_invalid')
        with db.transaction(force_rollback=True):
            db.execute("create function editorlm_private.fail_items_quote_test() returns trigger language plpgsql as $$ begin raise exception 'synthetic_items_quote_failure'; end $$")
            db.execute('create trigger zz_items_quote_test after insert on editorlm_private.subscription_upgrade_offers for each row execute function editorlm_private.fail_items_quote_test()')
            denied('select editorlm_private.record_subscription_upgrade_offer(%s,%s,%s,%s)',(owner,action,Jsonb(projection),evidence_hash),'synthetic_items_quote_failure')
            assert scalar('select count(*) from editorlm_private.subscription_upgrade_offers where preparation_id=%s',(action,))==0
            assert financial()==before
        receipt=web('offer',dict(projection=projection,evidence_sha256=evidence_hash))
        assert web('offer',dict(projection=projection,evidence_sha256=evidence_hash))==receipt
        displayed=owner_call(db,owner,'select public.get_editorlm_subscription_upgrade(%s)',(action,));snapshot(displayed,'sandbox')
        assert displayed['money_quote']['new_cycle_amount_minor']==projection['new_cycle_amount_minor']
        assert 'paid_item_credits' not in displayed['money_quote'] and 'transaction_id' not in str(displayed)
        consent=str(uuid4())
        values=(action,consent,receipt['quote_sha256'],displayed['offer']['terms_version'],displayed['offer']['privacy_version'])
        accepted=owner_call(db,owner,'select public.accept_editorlm_subscription_upgrade(%s,%s,%s,%s,%s)',values)
        snapshot(accepted,'sandbox');assert accepted['retained_addons']==displayed['retained_addons']
        assert owner_call(db,owner,'select public.accept_editorlm_subscription_upgrade(%s,%s,%s,%s,%s)',values)==accepted
        with db.transaction(force_rollback=True):
            permission=scalar('select editorlm_private.authorize_subscription_upgrade_send(%s,%s,%s,%s,%s,%s)',
                (owner,action,str(uuid4()),str(uuid4()),Jsonb(projection),evidence_hash))
            assert permission['should_send'] is True
            assert permission['request']['items']==contract['items']
            assert financial()==before
        assert scalar('select count(*) from editorlm_private.subscription_upgrade_sends where preparation_id=%s',(action,))==0
        assert financial()==before
        from verify_upgrade_invoices import verify_upgrade_invoices
        verify_upgrade_invoices(db,owner,action,projection,preview,evidence_hash,configuration,financial,manage)
        assert financial()==before
        for signature in ('editorlm_private.upgrade_paid_item_sources(uuid,uuid,timestamptz)',
                'editorlm_private.upgrade_paid_items_credit(jsonb,jsonb,timestamptz)'):
            for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
                assert not scalar('select has_function_privilege(%s,%s,\'execute\')',(role,signature))
    print('PASS full-item upgrade captures immutable owned paid lines, binds preview and consent, rolls back late quote failure and grants one complete send without changing funding')
