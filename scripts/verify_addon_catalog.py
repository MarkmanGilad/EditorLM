"""Owned add-on inventory against fresh disposable SQL, with no provider I/O."""
from uuid import uuid4

import psycopg
from psycopg.types.json import Jsonb

from addon_change_gateway import AddonChangeGateway
from verify_subscription_upgrade import owner_call


def verify_addon_catalog(db, context, manage, purchases, definition, original):
    owner=context.user_id
    gateway=AddonChangeGateway(purchases)
    def offers(after=None):
        result=gateway.offers(context.access_token,after)
        db.execute('reset role')
        return result
    def create(changes=None,*,confirmed=True,published=True,enabled=True):
        price=str(uuid4());value=definition|dict(changes or {})
        manage('select public.admin_put_editorlm_sales_price(%s,0,%s,%s,%s)',
            (price,Jsonb(value),str(uuid4()),'Synthetic add-on catalog test'))
        if confirmed:
            product,provider='pro_'+uuid4().hex[:26],'pri_'+uuid4().hex[:26]
            observed=dict(environment='sandbox',product_id=product,price_id=provider,product_active=True,price_active=True,
                currency='USD',amount_minor=value['amount_minor'],tax_mode='included',billing_cycle=value['billing_cycle'],
                quantity_min=1,quantity_max=1,trial=False)
            db.execute('select editorlm_private.confirm_sales_price(%s,1,%s,%s,%s,%s)',
                (price,product,provider,Jsonb(observed),'f'*64))
            if published:
                manage('select public.admin_publish_editorlm_sales_price(%s,1,null,%s,%s,%s)',
                    (price,enabled,str(uuid4()),'Synthetic add-on catalog publication'))
        return price
    def grant(actor,price,expires):
        manage('select public.admin_set_editorlm_private_sales_offer(%s,%s,1,%s,%s,%s)',
            (actor,price,expires,str(uuid4()),'Synthetic private catalog offer'))
    with db.transaction(force_rollback=True):
        initial,after=offers()
        assert after is None and [row['price_id'] for row in initial]==[original]
        other=db.execute('select id::text from public.editorlm_accounts where id<>%s limit 1',(owner,)).fetchone()[0]
        hidden=[create(confirmed=False),create(published=False),create(enabled=False),
            create(dict(billing_cycle='year')),create(dict(terms_version='old-terms')),
            create(dict(kind='storage',capability_id=None,storage_gib=32))]
        private=create(dict(is_public=False))
        expires=db.execute("select clock_timestamp()+interval '1 day'").fetchone()[0]
        grant(other,private,expires)
        rows,_=offers()
        assert [row['price_id'] for row in rows]==[original]
        grant(owner,private,expires)
        rows,_=offers()
        assert {row['price_id'] for row in rows}=={original,private}
        db.execute("update editorlm_private.private_sales_offers set expires_at=clock_timestamp()-interval '1 second' where account_id=%s",(owner,))
        assert [row['price_id'] for row in offers()[0]]==[original]
        # Browse and prepare must both reject an expired private grant.
        try:
            with db.transaction():
                owner_call(db,owner,'select public.prepare_editorlm_addon_change(%s,1,%s)',(private,str(uuid4())))
        except psycopg.Error as error:assert error.diag.message_primary=='purchase_offer_unavailable'
        else:raise AssertionError('expired private grant accepted')
        # Catalog inventory cannot reveal prices to an account without a paid base.
        try:
            with db.transaction():owner_call(db,other,'select public.list_editorlm_addon_offers(null)')
        except psycopg.Error as error:assert error.diag.message_primary=='addon_subscription_unavailable'
        else:raise AssertionError('unpaid account browsed add-ons')
        expected={original,*[create(dict(name='Synthetic page '+str(i))) for i in range(50)]}
        first,cursor=offers()
        assert len(first)==50 and cursor==first[-1]['price_id']
        second,final=offers(cursor)
        assert len(second)==1 and final is None
        all_rows=first+second
        ids=[row['price_id'] for row in all_rows]
        assert ids==sorted(expected) and not set(ids)&set(hidden+[private])
        for row in all_rows:
            assert set(row)=={'price_id','price_revision','name','kind','amount_minor','billing_cycle','credit_units',
                             'capability_id','machine_resource','storage_gib'}
            assert row['credit_units']=='0' and row['billing_cycle']=='month'
        for role in ('anon','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
            for signature in ('public.list_editorlm_addon_offers(uuid)','public.get_editorlm_current_addon_change()'):
                assert db.execute('select has_function_privilege(%s,%s,\'execute\')',(role,signature)).fetchone()==(False,)
    print('PASS owned add-on catalog filters private expired disabled incompatible and unconfirmed offers and paginates without leaking provider data or granting rights')
