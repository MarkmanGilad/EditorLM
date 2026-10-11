"""Paid add-on entitlement admission and replay on disposable SQL only."""
from datetime import timedelta
from uuid import uuid4

import psycopg
from addon_change_gateway import snapshot
from verify_subscription_upgrade import owner_call
from verify_addon_purchase import assert_addon_purchase
from verify_standalone_addon_refunds import verify_standalone_addon_refunds
from verify_addon_payment_review import verify_addon_payment_review


def verify_addon_settlement(db,owner,operation,financial,configuration,manage):
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    statement='select editorlm_private.settle_addon_payment(%s,%s)'
    capability=scalar("select offer->>'capability_id' from editorlm_private.subscription_addon_preparations where id=%s",(operation,))
    assert capability is not None
    before=financial()
    def allowed():return scalar('select editorlm_private.plan_capability_allowed(%s,%s)',(owner,capability))
    assert not allowed(),'synthetic account must start without this capability'
    with db.transaction(force_rollback=True):
        for failure,expected in (('account','account_review'),('subscription','subscription_review')):
            with db.transaction(force_rollback=True):
                if failure=='account':db.execute("update public.editorlm_accounts set status='suspended' where id=%s",(owner,))
                else:db.execute("update editorlm_private.payment_subscriptions set state='ended',ended_at=clock_timestamp() where account_id=%s",(owner,))
                result=scalar(statement,(owner,operation))
                assert result['disposition']==expected and not allowed()
                assert_addon_purchase(db,owner,operation,expected)
                # Reopening the account does not silently reverse a review.
                if failure=='account':db.execute("update public.editorlm_accounts set status='active' where id=%s",(owner,))
                assert scalar(statement,(owner,operation))==result and not allowed()
                assert scalar("select count(*) from public.editorlm_incidents where operation_key=%s",('addon-payment-review:'+operation,))==1
                verify_addon_payment_review(db,owner,operation,expected,configuration,manage,financial)
    with db.transaction(force_rollback=True):
        db.execute("create function editorlm_private.fail_addon_purchase_test() returns trigger language plpgsql as $$ begin if new.kind='addon' then raise exception 'synthetic_addon_purchase_failure'; end if; return new; end $$")
        db.execute('create trigger zz_addon_purchase_test after insert on editorlm_private.settled_purchases for each row execute function editorlm_private.fail_addon_purchase_test()')
        try:
            with db.transaction():scalar(statement,(owner,operation))
        except psycopg.Error as error:assert error.diag.message_primary=='synthetic_addon_purchase_failure',error.diag.message_primary
        else:raise AssertionError('late financial purchase failure did not abort settlement')
        assert scalar('select count(*) from editorlm_private.settled_purchases where addon_preparation_id=%s',(operation,))==0
        assert scalar('select count(*) from editorlm_private.subscription_addon_settlements where preparation_id=%s',(operation,))==0
        assert scalar('select state from editorlm_private.subscription_addon_preparations where id=%s',(operation,))=='observed'
        assert not allowed() and financial()==before
    with db.transaction(force_rollback=True):
        db.execute("create function editorlm_private.fail_addon_rights_test() returns trigger language plpgsql as $$ begin if new.eligible then raise exception 'synthetic_addon_rights_failure'; end if; return new; end $$")
        db.execute('create trigger zz_addon_rights_test after insert or update on public.account_capability_entitlements for each row execute function editorlm_private.fail_addon_rights_test()')
        try:
            with db.transaction():scalar(statement,(owner,operation))
        except psycopg.Error as error:assert error.diag.message_primary=='synthetic_addon_rights_failure',error.diag.message_primary
        else:raise AssertionError('late entitlement write failure did not abort settlement')
        assert scalar('select count(*) from editorlm_private.subscription_addon_settlements where preparation_id=%s',(operation,))==0
        assert scalar('select state from editorlm_private.subscription_addon_preparations where id=%s',(operation,))=='observed'
        assert not allowed() and financial()==before
    with db.transaction(force_rollback=True):
        result=scalar(statement,(owner,operation))
        assert result['disposition']=='settled',result
        purchase=assert_addon_purchase(db,owner,operation,'settled')
        assert allowed(),scalar("select jsonb_build_object('managed',editorlm_private.managed_access_allowed(%s),'rights',(select count(*) from editorlm_private.paid_addon_rights(%s)),'eligible',(select eligible from public.account_capability_entitlements where account_id=%s and capability_id=%s))",(owner,owner,owner,capability))
        assert scalar(statement,(owner,operation))==result
        assert assert_addon_purchase(db,owner,operation,'settled')==purchase
        verify_standalone_addon_refunds(db,owner,operation,configuration,manage,financial)
        from verify_deferred_items import verify_deferred_items
        verify_deferred_items(db,owner,operation,configuration,financial)
        from verify_upgrade_items import verify_upgrade_items
        verify_upgrade_items(db,owner,operation,configuration,financial,manage)
        assert scalar('select count(*) from editorlm_private.subscription_addon_settlements where preparation_id=%s',(operation,))==1
        public=owner_call(db,owner,'select public.get_editorlm_addon_change(%s)',(operation,))
        snapshot(public,'sandbox');assert public['state']=='applied'
        scalar('select editorlm_private.sync_plan_capabilities(%s)',(owner,))
        assert allowed() and financial()==before
        end=scalar('select paid_end from editorlm_private.paid_addon_rights(%s)',(owner,))
        assert scalar('select count(*) from editorlm_private.paid_addon_rights(%s,%s)',(owner,end+timedelta(microseconds=1)))==0
        for status in ('suspended','closing'):
            with db.transaction(force_rollback=True):
                db.execute('update public.editorlm_accounts set status=%s where id=%s',(status,owner))
                assert not allowed() and scalar(statement,(owner,operation))==result
        with db.transaction(force_rollback=True):
            db.execute("update editorlm_private.payment_subscriptions set state='ended',ended_at=clock_timestamp() where account_id=%s",(owner,))
            assert not allowed()
        with db.transaction(force_rollback=True):
            db.execute("update editorlm_private.payment_subscriptions set state='retrying' where account_id=%s",(owner,))
            scalar('select editorlm_private.sync_plan_capabilities(%s)',(owner,))
            assert scalar('select expires_at from public.account_capability_entitlements where account_id=%s and capability_id=%s',(owner,capability)) is None
            assert scalar('select count(*) from editorlm_private.paid_addon_rights(%s,%s)',(owner,end+timedelta(days=1)))==1
            assert financial()[0]==before[0],'dunning cannot grant credits'
            db.execute('update editorlm_private.payment_subscriptions set cancel_at=%s where account_id=%s',(end,owner))
            assert scalar('select count(*) from editorlm_private.paid_addon_rights(%s,%s)',(owner,end+timedelta(microseconds=1)))==0
    assert not allowed() and financial()==before
    for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
        assert not scalar('select has_function_privilege(%s,%s,\'execute\')',(role,'editorlm_private.settle_addon_payment(uuid,uuid)'))
    print('PASS paid add-on capability settlement rolls back late entitlement failure, grants once without credits, preserves review decisions and obeys account subscription expiry and dunning access')
