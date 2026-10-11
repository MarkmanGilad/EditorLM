"""Later paid cycles and another complete upgrade, on local rollback fixtures."""
from copy import deepcopy
from datetime import timedelta
from decimal import Decimal
from uuid import uuid4

from psycopg.types.json import Jsonb
from paddle_payment import iso,timestamp
from paddle_upgrade import upgrade_preview_observation
from sales_catalog import DEFINITION_FIELDS
from test_paddle_payment import evidence
from verify_subscription_upgrade import owner_call


def verify_upgrade_followups(db,owner,action,purchase_id,subscription,configuration,financial,manage):
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    base=scalar('select to_jsonb(p) from editorlm_private.settled_purchases p where id=%s',(purchase_id,))
    permit=scalar('select to_jsonb(p) from editorlm_private.subscription_upgrade_sends p where preparation_id=%s',(action,))
    expected=permit['context']['intent']['addon_offers']
    current=financial()
    current_rights=scalar("select jsonb_agg(to_jsonb(r)) from editorlm_private.paid_addon_rights(%s) r",(owner,))
    full=sum(int(item['amount_minor']) for item in [base['offer'],*expected])
    for credit in (0,full//3,full):
        with db.transaction(force_rollback=True):
            _,transaction,_=evidence('base');now=iso(scalar('select clock_timestamp()'))
            transaction.update(id='txn_'+uuid4().hex[:26],origin='subscription_recurring',
                customer_id=subscription['customer_id'],subscription_id=subscription['id'],
                custom_data=deepcopy(subscription['custom_data']),created_at=now,updated_at=now,billed_at=now,
                billing_period=deepcopy(subscription['next_transaction']['billing_period']),
                items=[dict(price=deepcopy(item['price']),quantity=1,proration=None) for item in subscription['items']],
                details=deepcopy(subscription['next_transaction']['details']))
            transaction['details']['totals'].update(balance='0',credit=str(credit),grand_total=str(full-credit))
            for line in transaction['details']['line_items']:line.update(id='txnitm_'+uuid4().hex[:26],proration=None)
            transaction['payments'][0].update(amount=str(full-credit),captured_at=now)
            if credit==full:transaction['payments']=[]
            def settled():
                renewal=scalar('select to_jsonb(p) from editorlm_private.settled_purchases p where transaction_id=%s',(transaction['id'],))
                assert renewal['offer']==base['offer'] and renewal['charge_kind']=='renewal'
                assert renewal['first_period_deduction_units']==0,'a renewal repeated the upgrade credit deduction'
                assert scalar('select count(*) from editorlm_private.paid_credit_allocations where transaction_id=%s',(transaction['id'],))==0
                assert scalar('select to_jsonb(p) from editorlm_private.settled_purchases p where id=%s',(purchase_id,))==base
                assert scalar("select jsonb_agg(to_jsonb(r)) from editorlm_private.paid_addon_rights(%s) r",(owner,))==current_rights
                start=timestamp(transaction['billing_period']['starts_at']);end=timestamp(transaction['billing_period']['ends_at'])
                rights=scalar('select jsonb_agg(to_jsonb(r)) from editorlm_private.paid_addon_rights(%s,%s) r',(owner,start+timedelta(seconds=1)))
                assert len(rights)==len(expected) and all(timestamp(row['paid_end'])==end for row in rights)
                sources=scalar('select editorlm_private.upgrade_paid_item_sources(%s,%s,%s)',(owner,renewal['id'],start+timedelta(seconds=1)))
                assert {item['transaction_id'] for item in sources}=={transaction['id']}
                assert {item['line_id'] for item in sources}=={item['id'] for item in transaction['details']['line_items']}
                invoice=scalar('select projection from editorlm_private.subscription_renewal_invoices where transaction_id=%s',(transaction['id'],))
                assert invoice['cash_minor']==str(full-credit) and invoice['credit_minor']==str(credit)
            from verify_recurring_worker import verify_recurring_worker
            verify_recurring_worker(db,owner,configuration,transaction,subscription,financial,after_settlement=settled)
        assert financial()==current
    with db.transaction(force_rollback=True):
        track=scalar('select track_id::text from public.editorlm_plans where id=%s',(base['offer']['plan_id'],))
        plan,price,following=str(uuid4()),str(uuid4()),str(uuid4())
        credits=format(Decimal(base['offer']['credit_units'])*2/1000000,'f')
        manage("select public.admin_put_editorlm_credit_plan(%s,%s,%s,'personal',%s,'month',1,array[]::text[],true,true,0,%s,%s,'customer','',0)",
            (plan,track,'Synthetic following full upgrade',credits,str(uuid4()),'Local repeated full upgrade'))
        definition={key:base['offer'][key] for key in DEFINITION_FIELDS}
        definition.update(plan_id=plan,plan_revision=1,credits=credits,amount_minor=str(int(base['offer']['amount_minor'])+1000),name='Synthetic following full upgrade')
        manage('select public.admin_put_editorlm_sales_price(%s,0,%s,%s,%s)',(price,Jsonb(definition),str(uuid4()),'Local repeated full upgrade'))
        product,remote='pro_'+uuid4().hex[:26],'pri_'+uuid4().hex[:26]
        observed=dict(environment='sandbox',product_id=product,price_id=remote,product_active=True,price_active=True,
            currency='USD',amount_minor=definition['amount_minor'],tax_mode='included',billing_cycle='month',quantity_min=1,quantity_max=1,trial=False)
        scalar('select editorlm_private.confirm_sales_price(%s,1,%s,%s,%s,%s)',(price,product,remote,Jsonb(observed),'d'*64))
        manage('select public.admin_publish_editorlm_sales_price(%s,1,null,true,%s,%s)',(price,str(uuid4()),'Local repeated full upgrade'))
        prepared=owner_call(db,owner,'select public.prepare_editorlm_subscription_upgrade(%s,1,%s)',(price,following))
        assert prepared['retained_addons'] and prepared['state']=='waiting'
        context=scalar('select editorlm_private.subscription_upgrade_preview_context(%s,%s)',(owner,following))
        assert len(context['paid_items'])==2 and {item['transaction_id'] for item in context['paid_items']}=={base['transaction_id']}
        assert next(item for item in context['paid_items'] if item['offer']['kind']=='base')['amount_minor']==base['offer']['amount_minor']
        from verify_upgrade_items import upgrade_items_preview_value
        _,preview=upgrade_items_preview_value(context);projection=upgrade_preview_observation(context,preview)
        receipt=scalar('select editorlm_private.record_subscription_upgrade_offer(%s,%s,%s,%s)',(owner,following,Jsonb(projection),'e'*64))
        owner_call(db,owner,'select public.accept_editorlm_subscription_upgrade(%s,%s,%s,%s,%s)',
            (following,str(uuid4()),receipt['quote_sha256'],prepared['offer']['terms_version'],prepared['offer']['privacy_version']))
        from verify_upgrade_invoices import verify_upgrade_invoices
        verify_upgrade_invoices(db,owner,following,projection,preview,'e'*64,configuration,financial,manage,followups=False)
    assert financial()==current
    print('PASS full-item upgrade renewals retain exact cash and credit with no early allocation or repeated deduction; a second upgrade binds every source to the first invoice')
