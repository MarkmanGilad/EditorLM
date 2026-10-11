"""Internal add-on dispatch against real disposable SQL and synthetic HTTP."""
from copy import deepcopy
import json
from uuid import uuid4

import httpx
import psycopg
from psycopg.types.json import Jsonb

from addon_change_gateway import snapshot
from paddle_addon_dispatch import dispatch_addon
from paddle_addon_preview import addon_preview_observation
from paddle_api import PaddleAPI
from paddle_payment import iso
from payment_store import PaymentStoreFault
from verify_subscription_upgrade import owner_call


def verify_addon_dispatch(db,owner,operation,price,configuration,financial,manage):
    from verify_addon_preparation import preview_value
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    before=financial()
    authorize_sql='select editorlm_private.authorize_addon_send(%s,%s,%s,%s,%s,%s)'
    record_sql='select editorlm_private.record_addon_send(%s,%s,%s,%s,%s,%s)'
    context=scalar('select editorlm_private.addon_context(%s,%s)',(owner,operation))
    assert context['state']=='accepted'
    now=scalar('select clock_timestamp()')
    pending=context|dict(calculated_at=iso(now))
    projection=addon_preview_observation(pending,preview_value(pending))
    def denied(statement,args,code):
        try:
            with db.transaction():scalar(statement,args)
        except psycopg.Error as error:assert error.diag.message_primary==code,error.diag.message_primary
        else:raise AssertionError('expected '+code)
    denied(authorize_sql,(owner,operation,str(uuid4()),str(uuid4()),Jsonb(projection|dict(due_now_minor='999999')),'a'*64),'addon_preview_changed')
    assert scalar('select count(*) from editorlm_private.subscription_addon_sends where preparation_id=%s',(operation,))==0
    with db.transaction(force_rollback=True):
        db.execute("create function editorlm_private.fail_addon_send_test() returns trigger language plpgsql as $$ begin raise exception 'synthetic_addon_send_failure'; end $$")
        db.execute('create trigger zz_addon_send_test after insert on editorlm_private.subscription_addon_sends for each row execute function editorlm_private.fail_addon_send_test()')
        denied(authorize_sql,(owner,operation,str(uuid4()),str(uuid4()),Jsonb(projection),'a'*64),'synthetic_addon_send_failure')
        assert scalar('select state from editorlm_private.subscription_addon_preparations where id=%s',(operation,))=='accepted'
        assert scalar('select count(*) from editorlm_private.subscription_addon_sends where preparation_id=%s',(operation,))==0
    for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
        for signature in ('editorlm_private.authorize_addon_send(uuid,uuid,uuid,uuid,jsonb,text)',
                          'editorlm_private.record_addon_send(uuid,uuid,uuid,uuid,text,text)',
                          'editorlm_private.addon_send_context(uuid,uuid)'):
            assert scalar('select has_function_privilege(%s,%s,\'execute\')',(role,signature)) is False
    for failure,expected in ((None,'observed'),('permission','not_sent'),('timeout','unknown'),('record','uncertain'),('rejection','rejected')):
        with db.transaction(force_rollback=True):
            worker,dispatch=str(uuid4()),str(uuid4());writes=[]
            sample=scalar('select clock_timestamp()')
            preview=preview_value(context|dict(calculated_at=iso(sample)))
            current=deepcopy(preview);current['items'].pop()
            def authorize(projection,evidence):
                value=scalar(authorize_sql,(owner,operation,worker,dispatch,Jsonb(projection),evidence))
                if failure=='permission' and value.get('should_send'):raise PaymentStoreFault()
                return value
            def record(outcome,evidence):
                value=scalar(record_sql,(owner,operation,worker,dispatch,outcome,evidence))
                if failure=='record':raise PaymentStoreFault()
                return value
            def provider(request):
                if request.method=='GET':return httpx.Response(200,json={'data':current})
                if request.url.path.endswith('/preview'):return httpx.Response(200,json={'data':preview})
                assert request.method=='PATCH' and request.url.path=='/subscriptions/'+context['intent']['subscription_id']
                body=json.loads(request.content)
                permit=scalar('select request from editorlm_private.subscription_addon_sends where preparation_id=%s',(operation,))
                assert body==permit and 'next_billed_at' not in body
                writes.append(body)
                if failure=='timeout':raise httpx.ReadTimeout('synthetic lost mutation response')
                if failure=='rejection':return httpx.Response(400,json={'error':{'code':'synthetic_decline'}})
                return httpx.Response(200,json={'data':preview|dict(custom_data=body['custom_data'])})
            api=PaddleAPI(configuration,transport=httpx.MockTransport(provider))
            try:
                assert dispatch_addon(api,context,authorize,record,now=lambda:sample)==expected
                assert len(writes)==(0 if failure=='permission' else 1)
                assert dispatch_addon(api,context,authorize,record,now=lambda:sample)=='reconciliation_pending'
                assert len(writes)==(0 if failure=='permission' else 1)
            finally:api.close()
            receipt=scalar('select editorlm_private.addon_send_context(%s,%s)',(owner,operation))
            assert receipt['should_send'] is False
            state='rejected' if failure in ('permission','rejection') else 'uncertain' if failure=='timeout' else 'observed'
            assert receipt['state']==state
            saved=receipt['result']
            assert scalar(record_sql,(owner,operation,worker,dispatch,saved['outcome'],saved['evidence_sha256']))==saved
            denied(record_sql,(owner,operation,str(uuid4()),dispatch,saved['outcome'],saved['evidence_sha256']),'addon_send_not_authorized')
            denied(record_sql,(owner,operation,worker,dispatch,saved['outcome'],'e'*64),'addon_send_result_conflict')
            public=owner_call(db,owner,'select public.get_editorlm_addon_change(%s)',(operation,))
            snapshot(public,'sandbox')
            assert public['state']==state and 'request' not in public
            if state in ('observed','uncertain'):
                # Age only the disposable preparation to prove uncertainty
                # remains a barrier beyond quote expiry; rollback restores it.
                db.execute('alter table editorlm_private.subscription_addon_preparations disable trigger addon_preparation_immutable')
                try:
                    db.execute("update editorlm_private.subscription_addon_preparations set expires_at=created_at+interval '1 microsecond' where id=%s",(operation,))
                finally:db.execute('alter table editorlm_private.subscription_addon_preparations enable trigger addon_preparation_immutable')
                assert owner_call(db,owner,'select public.get_editorlm_current_addon_change()')['state']==state
                try:
                    with db.transaction():owner_call(db,owner,'select public.prepare_editorlm_addon_change(%s,1,%s)',(price,str(uuid4())))
                except psycopg.Error as error:assert error.diag.message_primary=='subscription_change_already_pending'
                else:raise AssertionError('expired unknown send allowed a competing add-on')
                with db.transaction(force_rollback=True):
                    manifest=dict(controller_id=str(uuid4()),workspace_id=None,resources=[])
                    inventory=scalar('select editorlm_private.record_credit_closure_inventory(%s,%s,%s,%s)',
                        (str(uuid4()),owner,Jsonb(manifest),'a'*64))
                    balance=scalar('select allowance_tokens-used_tokens from public.embedding_entitlements where account_id=%s',(owner,))
                    status=owner_call(db,owner,'select public.request_editorlm_credit_account_closure(%s,%s,%s,%s,%s,%s,%s,true,false)',
                        (str(uuid4()),inventory['id'],inventory['manifest_sha256'],'retain_documents',
                            'Synthetic pending add-on closure',str(balance),'credit-cloud-closure-v1'))
                    assert 'payment_reconciliation_pending' in status['blockers']
            if failure is None:
                # First prove the unknown-payment barrier above. Once a paid
                # receipt exists, the catalog also rejects this now-owned item.
                from verify_addon_payment import verify_addon_payment
                verify_addon_payment(db,owner,operation,configuration,financial,manage)
            assert financial()==before
    print('PASS internal add-on dispatch commits one immutable permit before synthetic PATCH, recovers lost replies without resend and keeps expired uncertainty blocking closure without granting rights')
