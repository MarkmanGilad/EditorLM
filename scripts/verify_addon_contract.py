"""Provider configuration survives review without becoming an access grant."""
from copy import deepcopy
from uuid import uuid4

from psycopg.types.json import Jsonb

from paddle_payment import PaymentEvidenceFault
from paddle_subscription import subscription_observation


def verify_addon_contract(db,permit,subscription,financial):
    context=permit['context'];owner=context['intent']['account_id']
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    def current():return scalar('select editorlm_private.provider_subscription_terms(%s)',(context['intent']['id'],))
    before=financial();terms=current()
    assert terms['addon_offers']==[*context['intent']['addon_offers'],context['offer']]
    assert terms['provider_custom_data']==permit['request']['custom_data']
    assert terms['addon_change_id']==permit['preparation_id']
    old=scalar('select editorlm_private.subscription_paid_terms(%s)',(context['intent']['id'],))
    assert old['offer']==terms['offer'] and 'addon_offers' not in old
    intent=context['intent']|dict(addon_offers=terms['addon_offers'],provider_custom_data=terms['provider_custom_data'])
    assert subscription_observation(context['target'],intent,subscription)['state']=='active'
    altered=deepcopy(subscription);altered['items'].pop()
    try:subscription_observation(context['target'],intent,altered)
    except PaymentEvidenceFault:pass
    else:raise AssertionError('missing paid add-on accepted as unchanged provider configuration')
    assert scalar('select count(*) from editorlm_private.paid_addon_rights(%s)',(owner,))==0
    with db.transaction(force_rollback=True):
        db.execute("update public.editorlm_accounts set status='suspended' where id=%s",(owner,))
        receipt=scalar('select editorlm_private.settle_addon_payment(%s,%s)',(owner,permit['preparation_id']))
        assert receipt['disposition']=='account_review' and current()==terms
        assert scalar('select count(*) from editorlm_private.paid_addon_rights(%s)',(owner,))==0
    assert current()==terms and financial()==before
    # Use an actual event lease and runtime-role lifecycle wrapper. The facts
    # above are internal; they must also reach the restricted worker's read.
    with db.transaction(force_rollback=True):
        event,worker='evt_'+uuid4().hex[:26],str(uuid4())
        scalar("select editorlm_private.receive_payment_event('sandbox',%s,%s,'subscription.updated','subscription',%s,clock_timestamp())",
            (event,'a'*64,context['intent']['subscription_id']))
        jobs=scalar("select jsonb_agg(to_jsonb(e)) from editorlm_private.claim_payment_events('sandbox',%s,100,120) e",(worker,))
        job=next(value for value in jobs if value['event_id']==event)
        db.execute('set local role editorlm_payment_worker')
        try:
            read=scalar('select editorlm_payments.begin_lifecycle(%s,%s,%s,%s)',
                (Jsonb(context['target']),worker,event,job['lease_token']))
            observed=subscription_observation(context['target'],read['intent'],subscription)
            assert read['intent']['addon_offers']==terms['addon_offers']
            scalar('select editorlm_payments.apply_lifecycle(%s,%s,%s,%s,%s)',
                (Jsonb(context['target']),worker,read['read_id'],Jsonb(observed),'a'*64))
        finally:db.execute('reset role')
        event='evt_'+uuid4().hex[:26]
        scalar("select editorlm_private.receive_payment_event('sandbox',%s,%s,'transaction.completed','transaction',%s,clock_timestamp())",
            (event,'b'*64,context['intent']['transaction_id']))
        jobs=scalar("select jsonb_agg(to_jsonb(e)) from editorlm_private.claim_payment_events('sandbox',%s,100,120) e",(worker,))
        job=next(value for value in jobs if value['event_id']==event)
        db.execute('set local role editorlm_payment_worker')
        try:
            payment=scalar('select editorlm_payments.lookup(%s,%s,%s,%s,%s,null)',
                (Jsonb(context['target']),worker,event,job['lease_token'],context['intent']['subscription_id']))
            assert not payment['renewal'] and payment['intent']['offer']==old['offer']
            assert payment['intent']['provider_custom_data']==old['provider_custom_data']
            current_intent=payment['intent']['subscription_context']
            assert current_intent['addon_offers']==terms['addon_offers']
            assert subscription_observation(context['target'],current_intent,subscription)['state']=='active'
        finally:db.execute('reset role')
    assert financial()==before
    print('PASS verified add-on provider contract preserves all owned items and latest correlation through account review without changing historical paid terms or granting access')
