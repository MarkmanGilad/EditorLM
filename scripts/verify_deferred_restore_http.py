"""Undo a confirmed addon removal through existing HTTP consent and SQL."""
from uuid import uuid4
import psycopg

from verify_subscription_upgrade import owner_call


def verify_deferred_restore_http(db,owner,parent,post,fields,client,csrf,confirm,financial,writes,payment):
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    path='/account/renewal-changes'
    with db.transaction(force_rollback=True):
        before=financial()
        confirm(parent)
        payment(parent)
        assert scalar('select state from editorlm_private.renewal_change_preparations where id=%s',(parent,))=='scheduled'
        parent_item=scalar('select to_jsonb(p) from editorlm_private.renewal_change_preparations p where id=%s',(parent,))
        original=parent_item['current_provider_terms']['addon_offers'];assert original
        assert parent_item['retained_addon_offers']==[]
        child=str(uuid4());request={'operation_id':child,'csrf':csrf}
        count=len(writes)
        # Lose the committed restore preparation response; no provider request
        # is sent before the same owned action is recovered and reviewed.
        failed=post(path+'/'+parent+'/restore',request)
        assert failed.status_code==503 and child in failed.text,failed.text
        assert len(writes)==count
        recovered=post(path+'/'+parent+'/restore',request)
        assert recovered.status_code==303,recovered.text
        child_item=scalar('select to_jsonb(p) from editorlm_private.renewal_change_preparations p where id=%s',(child,))
        assert child_item['restore_items'] is True
        assert child_item['retained_addon_offers']==original==child_item['restorable_addon_offers']
        assert child_item['current_provider_terms']['addon_offers']==[]
        try:
            with db.transaction():
                owner_call(db,owner,'select public.prepare_editorlm_renewal_replacement(%s,%s,%s,%s)',
                    (parent,child_item['price_id'],child_item['price_revision'],child))
        except psycopg.Error as error:assert error.diag.message_primary=='renewal_change_action_conflict',error
        else:raise AssertionError('preserving the removed set replayed a different restoration')
        try:
            with db.transaction():
                db.execute("update editorlm_private.renewal_change_preparations set restorable_addon_offers='[]' where id=%s",(child,))
        except psycopg.Error as error:assert error.diag.message_primary=='renewal_preparation_immutable',error
        else:raise AssertionError('restoration evidence was mutable')
        review=client.get(path+'/'+child);assert review.status_code==200,review.text
        assert 'Add-ons retained at renewal' in review.text
        consent=fields(review)|{'consent':'yes'}
        response=post(path+'/'+child+'/confirm',consent);assert response.status_code==303,response.text
        assert len(writes)==count+1
        expected={child_item['offer']['provider_price_id'],*[offer['provider_price_id'] for offer in original]}
        assert {item['price_id'] for item in writes[-1]['items']}==expected
        assert writes[-1]['proration_billing_mode']=='do_not_bill'
        assert financial()==before
        confirm(child)
        payment(child)
        assert scalar('select state from editorlm_private.renewal_change_preparations where id=%s',(parent,))=='superseded'
        assert scalar('select state from editorlm_private.renewal_change_preparations where id=%s',(child,))=='scheduled'
        intent_id=scalar("select context#>>'{intent,id}' from editorlm_private.renewal_change_sends where preparation_id=%s",(child,))
        current=scalar('select editorlm_private.provider_subscription_terms(%s)',(intent_id,))
        future=scalar('select editorlm_private.subscription_invoice_terms(%s,%s)',(intent_id,parent_item['effective_at']))
        superseded=scalar('select editorlm_private.subscription_invoice_terms(%s,%s,%s)',(intent_id,parent_item['effective_at'],parent))
        assert current['addon_offers']==original==future['addon_offers']
        assert superseded['addon_offers']==[] and superseded['renewal_terms_review'] is True
        assert financial()==before
        with db.transaction(force_rollback=True):
            db.execute('update public.embedding_service_config set checkout_enabled=false where singleton')
            replay=post(path+'/'+parent+'/restore',request)
            assert replay.status_code==303,replay.text
        assert len(writes)==count+1 and financial()==before
        for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
            assert not scalar("select has_function_privilege(%s,'editorlm_private.original_deferred_addons(uuid,uuid,uuid,timestamptz)','execute')",(role,))
    print('PASS confirmed addon removal restores the original contract through fresh HTTP consent and one-use SQL permission, preserves superseded invoice terms, and recovers lost replies without money or rights changes')
