"""Owner consent, one-use permission and retained paid rights on disposable SQL."""
from copy import deepcopy
from datetime import timedelta
from uuid import uuid4

import psycopg
from psycopg.types.json import Jsonb

from paddle_payment import iso, timestamp, provider_tags
from paddle_renewal_change import renewal_preview_observation
from paddle_renewal_dispatch import expected_request, renewal_change_observation
from paddle_upgrade import month_boundary
from renewal_change_gateway import snapshot
from test_paddle_renewal_change import fixture
from verify_subscription_upgrade import owner_call


def verify_deferred_items(db, owner, addon_operation, configuration, financial):
    from verify_deferred_items_website import verify_deferred_items_website
    verify_deferred_items_website(db,owner,configuration,financial)
    def scalar(statement,args=()): return db.execute(statement,args).fetchone()[0]
    def denied(statement,args,expected,actor=None):
        try:
            with db.transaction():
                (owner_call(db,actor,statement,args) if actor else scalar(statement,args))
        except psycopg.Error as error:
            assert expected in str(error),str(error)
        else: raise AssertionError('Expected '+expected)
    for signature in ('public.prepare_editorlm_renewal_items(uuid,integer,uuid,uuid[])','public.get_editorlm_subscription_items()'):
        for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
            assert scalar("select has_function_privilege(%s,%s,'execute')",(role,signature)) is (role=='authenticated')
    with db.transaction(force_rollback=True):
        before=financial()
        addon=scalar('select to_jsonb(a) from editorlm_private.subscription_addon_preparations a where id=%s',(addon_operation,))
        base=scalar('select to_jsonb(p) from editorlm_private.settled_purchases p where id=%s',(addon['paid_purchase_id'],))
        terms=scalar('select editorlm_private.subscription_terms(%s,%s)',(base['intent_id'],base['paid_start']))
        price,revision=terms['price_id'],int(terms['price_revision'])
        removed=addon['price_id']; action=str(uuid4())
        owned_inventory=owner_call(db,owner,'select public.get_editorlm_subscription_items()',())
        assert owned_inventory['base_price_id']==price and owned_inventory['addons'][0]['price_id']==removed
        assert 'provider_price_id' not in str(owned_inventory) and 'subscription_id' not in owned_inventory
        prepare='select public.prepare_editorlm_renewal_items(%s,%s,%s,%s::uuid[])'
        for values in ([removed,removed],[str(uuid4())],[price],[None]):
            denied(prepare,(price,revision,str(uuid4()),values),'renewal_change_items_invalid',owner)
        denied(prepare,(price,revision,str(uuid4()),[]),'renewal_change_requires_downgrade',owner)
        rights=scalar('select coalesce(jsonb_agg(to_jsonb(x)),\'[]\') from editorlm_private.paid_addon_rights(%s) x',(owner,))
        assert rights
        initial=owner_call(db,owner,prepare,(price,revision,action,[removed]))
        snapshot(initial,'sandbox')
        assert initial['addon_changes']['retained']==[]
        assert initial['addon_changes']['removed'][0]['price_id']==removed
        assert owner_call(db,owner,prepare,(price,revision,action,[removed]))==initial
        denied(prepare,(price,revision,action,[]),'renewal_change_action_conflict',owner)
        other=str(scalar("select a.id from public.editorlm_accounts a join auth.users u on u.id=a.auth_user_id "
            "where a.id<>%s and a.id=a.auth_user_id and a.status<>'deleted' and u.email_confirmed_at is not null "
            "and not exists(select 1 from editorlm_private.settled_purchases p where p.account_id=a.id and p.kind='base') limit 1",(owner,)))
        foreign_inventory=owner_call(db,other,'select public.get_editorlm_subscription_items()',())
        assert foreign_inventory is None  # Shared catalog IDs alone cannot establish account ownership.
        denied(prepare,(price,revision,action,[removed]),'renewal_change_not_found',other)
        denied("update editorlm_private.renewal_change_preparations set retained_addon_offers='[]',removal_price_ids='{}' where id=%s",
            (action,),'renewal_preparation_immutable')
        context=scalar('select editorlm_private.renewal_change_context(%s,%s)',(owner,action))
        assert context['retained_addon_offers']==[] and len(context['intent']['addon_offers'])==1
        assert financial()==before
        _,_,preview=fixture()
        offer=context['offer']; amount=offer['amount_minor']; end=timestamp(context['next_billed_at'])
        preview.update(id=context['intent']['subscription_id'],customer_id=context['intent']['customer_id'],
            first_billed_at=context['intent']['anchor'],custom_data=provider_tags(context['target'],context['intent']),
            current_billing_period=deepcopy(context['old_billing_period']),next_billed_at=context['next_billed_at'],
            billing_cycle={'interval':offer['billing_cycle'],'frequency':1})
        preview['items'][0]['price'].update(id=offer['provider_price_id'],product_id=offer['product_id'],
            unit_price={'amount':amount,'currency_code':'USD'},billing_cycle=preview['billing_cycle'])
        preview['next_transaction']['billing_period']={'starts_at':iso(end),
            'ends_at':iso(month_boundary(end,12 if offer['billing_cycle']=='year' else 1))}
        for details in (preview['next_transaction']['details'],preview['recurring_transaction_details']):
            line=details['line_items'][0]
            line.update(price_id=offer['provider_price_id'],product={'id':offer['product_id']})
            line['totals'].update(subtotal=amount,tax='0',total=amount)
            details['totals'].update(subtotal=amount,tax='0',total=amount)
        preview['next_transaction']['details']['totals'].update(grand_total=amount,balance=amount)
        projection=renewal_preview_observation(context,preview)
        denied('select editorlm_private.record_renewal_change_offer(%s,%s,%s,%s)',
            (owner,action,Jsonb(projection|{'recurring_amount_minor':str(int(amount)+1)}),'a'*64),'renewal_change_preview_mismatch')
        quote=scalar('select editorlm_private.record_renewal_change_offer(%s,%s,%s,%s)',(owner,action,Jsonb(projection),'a'*64))
        displayed=owner_call(db,owner,'select public.get_editorlm_renewal_change(%s)',(action,))
        snapshot(displayed,'sandbox')
        consent=str(uuid4())
        accepted=owner_call(db,owner,'select public.accept_editorlm_renewal_change(%s,%s,%s,%s,%s)',
            (action,consent,quote['quote_sha256'],displayed['consent_terms']['terms_version'],displayed['consent_terms']['privacy_version']))
        snapshot(accepted,'sandbox')
        worker,dispatch=str(uuid4()),str(uuid4())
        authorization='select editorlm_private.authorize_renewal_change(%s,%s,%s,%s,%s,%s)'
        args=(owner,action,worker,dispatch,Jsonb(projection),'b'*64)
        permit=scalar(authorization,args)
        assert permit['request']==expected_request(permit['context'],permit)
        assert len(permit['request']['items'])==1 and permit['request']['items'][0]['price_id']==offer['provider_price_id']
        assert scalar(authorization,args)['should_send'] is False
        assert financial()==before
        response=preview|{'custom_data':permit['request']['custom_data'],'updated_at':permit['authorized_at']}
        proof=renewal_change_observation(permit,response)
        # Actual narrow worker lease and confirmation. All fixture event leases
        # are rolled back with this isolated scenario.
        job=None
        for _ in range(100):
            with db.transaction():
                db.execute('set local role editorlm_payment_worker')
                candidate=scalar('select editorlm_payments.claim(%s,%s)',(Jsonb(configuration.target),worker))
                db.execute('reset role')
            if candidate is None: break
            if candidate['event_id']=='renewal_change_'+dispatch:
                job=candidate;break
        assert job,'deferred change event was not claimable'
        confirm_args=(Jsonb(configuration.target),worker,job['event_id'],job['lease_token'],action,Jsonb(proof),'c'*64)
        statement='select editorlm_payments.confirm_renewal_change(%s,%s,%s,%s,%s,%s,%s)'
        with db.transaction():
            db.execute('set local role editorlm_payment_worker')
            assert scalar(statement,confirm_args)['confirmed']
            assert scalar(statement,confirm_args)['confirmed']
            db.execute('reset role')
        assert scalar('select state from editorlm_private.renewal_change_preparations where id=%s',(action,))=='scheduled'
        assert scalar('select editorlm_private.provider_subscription_terms(%s)',(base['intent_id'],))['addon_offers']==[]
        historical=scalar('select editorlm_private.subscription_invoice_terms(%s,%s)',(base['intent_id'],end-timedelta(microseconds=1)))
        future=scalar('select editorlm_private.subscription_invoice_terms(%s,%s)',(base['intent_id'],end))
        assert historical['addon_offers'][0]['provider_price_id']==addon['offer']['provider_price_id']
        assert future['addon_offers']==[]
        assert scalar('select coalesce(jsonb_agg(to_jsonb(x)),\'[]\') from editorlm_private.paid_addon_rights(%s) x',(owner,))==rights
        assert financial()==before
    print('PASS deferred addon removal binds owner consent and one-use full-item permission, preserves paid rights and historical invoices, and changes only future provider terms')
