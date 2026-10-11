"""A real SQL financial receipt from independently read synthetic payment."""
from copy import deepcopy
from uuid import uuid4

import httpx
import psycopg
from psycopg.types.json import Jsonb

from paddle_addon_payment import read_addon_payment
from paddle_api import PaddleAPI
from test_paddle_payment import evidence


def verify_addon_payment(db,owner,operation,configuration,financial,manage):
    from verify_addon_preparation import preview_value
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    permit=scalar('select editorlm_private.addon_send_context(%s,%s)',(owner,operation))
    context=permit['context'];approved=permit['preview_projection']
    preview=preview_value(context|dict(calculated_at=approved['effective_at']))
    subscription=deepcopy(preview)|dict(custom_data=permit['request']['custom_data'])
    for key in ('immediate_transaction','recurring_transaction_details','next_transaction','update_summary'):subscription.pop(key)
    _,transaction,_=evidence('base')
    transaction.update(id='txn_'+uuid4().hex[:26],origin='subscription_update',custom_data=deepcopy(permit['request']['custom_data']),
        customer_id=context['intent']['customer_id'],subscription_id=context['intent']['subscription_id'],
        billing_period=deepcopy(preview['immediate_transaction']['billing_period']),
        created_at=permit['authorized_at'],updated_at=permit['authorized_at'],billed_at=permit['authorized_at'],
        details=deepcopy(preview['immediate_transaction']['details']))
    line=transaction['details']['line_items'][0];line['id']='txnitm_'+uuid4().hex[:26]
    transaction['items']=[dict(price=deepcopy(subscription['items'][-1]['price']),quantity=1,proration=deepcopy(line['proration']))]
    transaction['details']['totals'].update(balance='0',credit=approved['existing_credit_applied_minor'],grand_total=approved['due_now_minor'])
    transaction['payments'][0].update(amount=approved['due_now_minor'],captured_at=permit['authorized_at'])
    if approved['due_now_minor']=='0':transaction['payments']=[]
    calls=[]
    def provider(request):
        calls.append((request.method,request.url.path));assert request.method=='GET'
        if request.url.path=='/transactions/'+transaction['id']:return httpx.Response(200,json={'data':transaction})
        if request.url.path=='/subscriptions/'+context['intent']['subscription_id']:return httpx.Response(200,json={'data':subscription})
        assert request.url.path=='/adjustments' and request.url.params['transaction_id']==transaction['id']
        assert 'status' not in request.url.params
        return httpx.Response(200,json={'data':[],'meta':{'pagination':{'per_page':30,'has_more':False,'next':''}}})
    api=PaddleAPI(configuration,transport=httpx.MockTransport(provider))
    try:projection,hashes=read_addon_payment(api,permit,transaction['id'])
    finally:api.close()
    assert len(calls)==3 and len(hashes)==3
    before=financial();statement='select editorlm_private.record_addon_payment(%s,%s,%s,%s)'
    def denied(args,code):
        try:
            with db.transaction():scalar(statement,args)
        except psycopg.Error as error:assert error.diag.message_primary==code,error.diag.message_primary
        else:raise AssertionError('expected '+code)
    args=(owner,operation,Jsonb(projection),Jsonb(hashes))
    denied((owner,operation,Jsonb(projection|dict(due_minor='999999')),Jsonb(hashes)),'addon_payment_terms_changed')
    denied((owner,operation,Jsonb(projection|dict(card='not allowed')),Jsonb(hashes)),'addon_payment_invalid')
    denied((owner,operation,Jsonb(projection),Jsonb(hashes[:2])),'addon_payment_invalid')
    with db.transaction(force_rollback=True):
        db.execute("create function editorlm_private.fail_addon_payment_test() returns trigger language plpgsql as $$ begin raise exception 'synthetic_addon_payment_failure'; end $$")
        db.execute('create trigger zz_addon_payment_test after insert on editorlm_private.subscription_addon_payments for each row execute function editorlm_private.fail_addon_payment_test()')
        denied(args,'synthetic_addon_payment_failure')
        assert scalar('select count(*) from editorlm_private.subscription_addon_payments where preparation_id=%s',(operation,))==0
        assert financial()==before
    from verify_addon_worker import verify_addon_worker
    verify_addon_worker(db,owner,operation,configuration,transaction,subscription,financial)
    receipt=scalar(statement,args)
    # Simulate an observer losing the successful response, then recovering by
    # the same immutable projection; new read hashes cannot replace the first.
    replay=scalar(statement,(owner,operation,Jsonb(projection),Jsonb(['e'*64]*3)))
    assert replay==receipt and receipt['evidence_sha256']==hashes
    denied((owner,operation,Jsonb(projection|dict(transaction_id='txn_'+'z'*26)),Jsonb(hashes)),'addon_payment_conflict')
    assert scalar('select state from editorlm_private.subscription_addon_preparations where id=%s',(operation,))==permit['state']
    assert financial()==before
    for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
        assert not scalar('select has_function_privilege(%s,%s,\'execute\')',
            (role,'editorlm_private.record_addon_payment(uuid,uuid,jsonb,jsonb)'))
        assert not scalar('select has_table_privilege(%s,%s,\'select,insert,update,delete\')',
            (role,'editorlm_private.subscription_addon_payments'))
    from verify_addon_contract import verify_addon_contract
    verify_addon_contract(db,permit,subscription,financial)
    from verify_recurring_invoice import verify_recurring_invoice
    verify_recurring_invoice(db,owner,permit,configuration,subscription,financial,manage)
    from verify_addon_settlement import verify_addon_settlement
    verify_addon_settlement(db,owner,operation,financial,configuration,manage)
    print('PASS authoritative add-on payment reads bind prorated terms to one immutable SQL receipt, roll back late failures and replay without replacing evidence or granting rights')
