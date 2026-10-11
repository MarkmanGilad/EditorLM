"""Deferred-plan preparation against actual disposable PostgreSQL, no Paddle."""
from uuid import uuid4

import psycopg
from psycopg.types.json import Jsonb


def verify_renewal_change(db, context, manage_admin, definition, track, upgrade_price, *, cycle='month'):
    from verify_subscription_upgrade import owner_call
    from paddle_renewal_change import renewal_preview_observation
    from test_paddle_renewal_change import fixture
    from paddle_upgrade import month_boundary
    from paddle_payment import timestamp, iso

    owner = context.user_id
    def manage(statement, args):
        result = manage_admin(statement, args)
        # The enclosing rollback fixture turns the helper's transaction into
        # a savepoint, so SET LOCAL ROLE otherwise survives the helper return.
        db.execute('reset role')
        return result
    def scalar(statement, args=()):
        return db.execute(statement, args).fetchone()[0]
    def denied(statement, args, expected, actor=None):
        try:
            with db.transaction():
                if actor:
                    owner_call(db, actor, statement, args)
                else:
                    scalar(statement, args)
        except psycopg.Error as error:
            assert expected in str(error), str(error)
        else:
            raise AssertionError('expected rejection: '+expected)
    def financial_state():
        return [scalar('select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),\'[]\') from '+name+' x')
            for name in ('public.credit_ledger', 'public.editorlm_plan_assignments',
                         'editorlm_private.settled_purchases', 'editorlm_private.payment_subscriptions',
                         'editorlm_private.paid_credit_allocations')]

    signatures = ['get_editorlm_renewal_change(uuid)', 'get_editorlm_current_renewal_change()', 'prepare_editorlm_renewal_change(uuid,integer,uuid)',
        'accept_editorlm_renewal_change(uuid,uuid,text,text,text)', 'cancel_editorlm_renewal_change(uuid)']
    for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
        for signature in signatures:
            assert scalar("select has_function_privilege(%s,%s,'EXECUTE')", (role,'public.'+signature)) is (role=='authenticated')
        assert scalar("select has_function_privilege(%s,'editorlm_web.renewal_change(jsonb,uuid,uuid,text,jsonb)','EXECUTE')",
                      (role,)) is (role=='editorlm_account_web')
        for name in ('renewal_change_preparations','renewal_change_offers','renewal_change_consents'):
            assert not scalar("select has_table_privilege(%s,%s,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')", (role,'editorlm_private.'+name))

    with db.transaction(force_rollback=True):
        plan, price = str(uuid4()), str(uuid4())
        manage("select public.admin_put_editorlm_credit_plan(%s,%s,%s,'personal','100','month',1,array[]::text[],true,true,0,%s,%s,'customer','',0)",
               (plan,track,'Synthetic reduced plan',str(uuid4()),'Synthetic renewal plan'))
        proposal = definition | {'plan_id': plan, 'credits': '100', 'amount_minor': '500', 'name': 'Synthetic downgrade', 'billing_cycle':cycle}
        manage('select public.admin_put_editorlm_sales_price(%s,0,%s,%s,%s)',
               (price,Jsonb(proposal),str(uuid4()),'Synthetic deferred price'))
        observed = {'environment':'sandbox','product_id':'pro_'+uuid4().hex[:26],'price_id':'pri_'+uuid4().hex[:26],
            'product_active':True,'price_active':True,'currency':'USD','amount_minor':'500','tax_mode':'included',
            'billing_cycle':cycle,'quantity_min':1,'quantity_max':1,'trial':False}
        scalar('select editorlm_private.confirm_sales_price(%s,1,%s,%s,%s,%s)',
            (price,observed['product_id'],observed['price_id'],Jsonb(observed),'a'*64))
        manage('select public.admin_publish_editorlm_sales_price(%s,1,null,true,%s,%s)',
            (price,str(uuid4()),'Synthetic deferred publication'))
        before = financial_state()
        action = str(uuid4())
        prepare = 'select public.prepare_editorlm_renewal_change(%s,1,%s)'
        initial = owner_call(db,owner,prepare,(price,action))
        assert initial['state']=='waiting' and initial['money_quote'] is None
        assert 'provider_price_id' not in initial['offer'] and 'product_id' not in initial['offer']
        assert owner_call(db,owner,prepare,(price,action))==initial
        assert owner_call(db,owner,'select public.get_editorlm_current_renewal_change()',())==initial
        denied(prepare,(upgrade_price,action),'renewal_change_action_conflict',owner)
        other = str(scalar("select id from public.editorlm_accounts where id<>%s and status<>'deleted' limit 1",(owner,)))
        assert owner_call(db,other,'select public.get_editorlm_renewal_change(%s)',(action,)) is None
        other_current=owner_call(db,other,'select public.get_editorlm_current_renewal_change()',())
        assert other_current is None or other_current['id']!=action
        denied(prepare,(price,action),'renewal_change_not_found',other)
        denied('select public.cancel_editorlm_renewal_change(%s)',(action,),'renewal_change_not_found',other)
        denied('select public.prepare_editorlm_subscription_upgrade(%s,1,%s)',
               (upgrade_price,str(uuid4())),'subscription_change_already_pending',owner)
        denied(prepare,(price,str(uuid4())),'subscription_change_already_pending',owner)
        pending = scalar('select editorlm_private.renewal_change_context(%s,%s)',(owner,action))
        assert pending['next_billed_at']==initial['effective_at']
        _, _, preview = fixture(cycle)
        intent, offer = pending['intent'], pending['offer']
        preview.update(customer_id=intent['customer_id'], custom_data=intent['provider_custom_data'],
            first_billed_at=intent['anchor'], current_billing_period=pending['old_billing_period'], next_billed_at=pending['next_billed_at'])
        preview['items'][0]['price'].update(id=offer['provider_price_id'],product_id=offer['product_id'])
        for details in (preview['next_transaction']['details'],preview['recurring_transaction_details']):
            details['line_items'][0].update(price_id=offer['provider_price_id'],product={'id':offer['product_id']})
        preview['next_transaction']['billing_period']={'starts_at':pending['next_billed_at'],
            'ends_at':iso(month_boundary(timestamp(pending['next_billed_at']),12 if cycle=='year' else 1))}
        projection = renewal_preview_observation(pending,preview)
        def web(action_name, data):
            with db.transaction():
                db.execute('set local role editorlm_account_web')
                result=scalar('select editorlm_web.renewal_change(%s,%s,%s,%s,%s)',
                    (Jsonb(pending['target']),owner,action,action_name,Jsonb(data)))
                db.execute('reset role')
                return result
        assert web('context',{})==pending
        quote=web('offer',{'projection':projection,'evidence_sha256':'b'*64})
        assert web('offer',{'projection':projection,'evidence_sha256':'c'*64})==quote
        denied('select editorlm_private.record_renewal_change_offer(%s,%s,%s,%s)',
            (owner,action,Jsonb(projection|{'due_now_minor':'1'}),'c'*64),'renewal_change_preview_mismatch')
        denied('select editorlm_private.record_renewal_change_offer(%s,%s,%s,%s)',
            (owner,action,Jsonb(projection|{'private_payload':'forbidden'}),'c'*64),'renewal_change_preview_invalid')
        consent=str(uuid4())
        accept='select public.accept_editorlm_renewal_change(%s,%s,%s,%s,%s)'
        args=(action,consent,quote['quote_sha256'],offer['terms_version'],offer['privacy_version'])
        denied(accept,(action,consent,'f'*64,*args[3:]),'renewal_change_consent_invalid',owner)
        with db.transaction(force_rollback=True):
            db.execute('update editorlm_private.payment_subscriptions set lifecycle_revision=lifecycle_revision+1 where account_id=%s',(owner,))
            denied(accept,args,'renewal_change_subscription_changed',owner)
        # Inject a late failure and prove both immutable consent and state roll back.
        with db.transaction(force_rollback=True):
            db.execute("create function editorlm_private.fail_renewal_test() returns trigger language plpgsql as $$ begin raise exception 'synthetic_renewal_failure'; end $$")
            db.execute("create trigger zz_renewal_test after update on editorlm_private.renewal_change_preparations for each row execute function editorlm_private.fail_renewal_test()")
            denied(accept,args,'synthetic_renewal_failure',owner)
            assert scalar('select count(*) from editorlm_private.renewal_change_consents where preparation_id=%s',(action,))==0
            assert owner_call(db,owner,'select public.get_editorlm_renewal_change(%s)',(action,))['state']=='quoted'
        accepted=owner_call(db,owner,accept,args)
        assert accepted['state']=='accepted' and accepted['money_quote']['due_now_minor']=='0'
        assert financial_state()==before
        from verify_renewal_dispatch import verify_renewal_dispatch
        verify_renewal_dispatch(db,owner,action,preview,web,financial_state)
        for table in ('renewal_change_offers','renewal_change_consents'):
            denied('delete from editorlm_private.'+table+' where preparation_id=%s',(action,),'immutable')
        db.execute('update public.embedding_service_config set checkout_enabled=false')
        assert owner_call(db,owner,accept,args)==accepted
        assert owner_call(db,owner,prepare,(price,action))==accepted
        denied(prepare,(price,str(uuid4())),'checkout_closed',owner)
        cancelled=owner_call(db,owner,'select public.cancel_editorlm_renewal_change(%s)',(action,))
        assert cancelled['state']=='cancelled' and financial_state()==before
        db.execute('update public.embedding_service_config set checkout_enabled=true')
        upgrade=str(uuid4())
        owner_call(db,owner,'select public.prepare_editorlm_subscription_upgrade(%s,1,%s)',(upgrade_price,upgrade))
        denied(prepare,(price,str(uuid4())),'subscription_change_already_pending',owner)
        owner_call(db,owner,'select public.cancel_editorlm_subscription_upgrade(%s)',(upgrade,))
        # A new deferred request is allowed after an explicit cancellation.
        assert owner_call(db,owner,prepare,(price,str(uuid4())))['state']=='waiting'
        assert financial_state()==before
        # Exact full paid-year boundary, independent of the monthly allocation
        # receipt. Synthetic additional settlement exists only inside rollback.
        with db.transaction(force_rollback=True):
            db.execute("update editorlm_private.renewal_change_preparations set state='cancelled' where account_id=%s and state='waiting'",(owner,))
            annual=str(uuid4())
            scalar("insert into editorlm_private.settled_purchases(id,intent_id,charge_kind,offer,account_id,environment,transaction_id,line_id,invoice_id,kind,subscription_id,facts,facts_sha256,evidence_sha256,assignment_id,paid_at,anchor,paid_start,paid_end,disposition) "
                "select %s,intent_id,'renewal',offer||jsonb_build_object('billing_cycle','year'),account_id,environment,%s,line_id,invoice_id,kind,subscription_id,"
                "facts,facts_sha256,evidence_sha256,assignment_id,paid_at,anchor,paid_start+interval '1 microsecond',"
                "editorlm_private.credit_month_boundary(paid_start+interval '1 microsecond',12),disposition from editorlm_private.settled_purchases where id=%s returning paid_end",
                (annual,'txn_'+uuid4().hex[:26],scalar('select paid_purchase_id from editorlm_private.renewal_change_preparations where id=%s',(action,))))
            db.execute('update editorlm_private.payment_subscriptions set paid_until=(select paid_end from editorlm_private.settled_purchases where id=%s) where account_id=%s',(annual,owner))
            year_item=owner_call(db,owner,prepare,(price,str(uuid4())))
            assert timestamp(year_item['effective_at'])==scalar('select paid_end from editorlm_private.settled_purchases where id=%s',(annual,))
            assert timestamp(year_item['effective_at'])>timestamp(initial['effective_at'])
        with db.transaction(force_rollback=True):
            db.execute("update editorlm_private.renewal_change_preparations set state='cancelled' where account_id=%s and state='waiting'",(owner,))
            db.execute("update editorlm_private.payment_subscriptions set paid_until=clock_timestamp()+interval '29 minutes' where account_id=%s",(owner,))
            denied(prepare,(price,str(uuid4())),'renewal_change_subscription_unavailable',owner)
        with db.transaction(force_rollback=True):
            db.execute("update editorlm_private.renewal_change_preparations set state='cancelled' where account_id=%s and state='waiting'",(owner,))
            cheaper=str(uuid4())
            manage('select public.admin_put_editorlm_sales_price(%s,0,%s,%s,%s)',
                (cheaper,Jsonb(definition|{'amount_minor':'500'}),str(uuid4()),'Synthetic same allocation lower price'))
            observed=observed|{'product_id':'pro_'+uuid4().hex[:26],'price_id':'pri_'+uuid4().hex[:26],
                'billing_cycle':definition['billing_cycle']}
            scalar('select editorlm_private.confirm_sales_price(%s,1,%s,%s,%s,%s)',
                (cheaper,observed['product_id'],observed['price_id'],Jsonb(observed),'d'*64))
            manage('select public.admin_publish_editorlm_sales_price(%s,1,null,true,%s,%s)',
                (cheaper,str(uuid4()),'Synthetic cheaper publication'))
            denied('select public.prepare_editorlm_subscription_upgrade(%s,1,%s)',
                (cheaper,str(uuid4())),'upgrade_requires_non_decreasing_price',owner)
            assert owner_call(db,owner,prepare,(cheaper,str(uuid4())))['effective_at']==initial['effective_at']
        assert financial_state()==before
    print('PASS deferred renewal preparation, provider preview, consent, ownership, mutual exclusion, rollback and recovery preserve all paid rights: '+cycle)
