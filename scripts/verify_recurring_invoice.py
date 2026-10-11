"""Owned historical invoice terms and private financial receipts on local SQL."""
from copy import deepcopy
from uuid import uuid4

import httpx
import psycopg
from psycopg.types.json import Jsonb

from paddle_api import PaddleAPI
from paddle_payment import iso,timestamp
from paddle_recurring_invoice import read_recurring_invoice
from paddle_upgrade import month_boundary
from test_paddle_api import price
from test_paddle_payment import evidence


def verify_recurring_invoice(db,owner,permit,configuration,subscription,financial,manage):
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    original=permit['context']['intent'];start=timestamp(permit['context']['next_billed_at'])
    intent=scalar('select editorlm_private.recurring_invoice_context(%s,%s,%s)',(owner,original['id'],start))
    earlier=scalar('select editorlm_private.subscription_invoice_terms(%s,%s)',
        (original['id'],timestamp(permit['context']['old_billing_period']['starts_at'])))
    assert earlier['addon_offers']==[],'a later purchased item leaked into earlier invoice terms'
    assert intent['addon_offers']==[permit['context']['offer']]
    original_addon=scalar('select projection from editorlm_private.subscription_addon_payments where preparation_id=%s',(permit['preparation_id'],))
    original_lines=scalar('select editorlm_private.invoice_payment_lines(%s,%s)',('sandbox',original_addon['transaction_id']))
    assert original_lines['account_id']==owner and original_lines['purchase_id'] is None
    assert original_lines['addon_preparation_id']==permit['preparation_id']
    assert original_lines['lines']==[dict(line_id=original_addon['line_id'],kind=permit['context']['offer']['kind'],amount_minor=original_addon['charge_minor'])]
    assert scalar('select editorlm_private.invoice_payment_lines(%s,%s)',('live',original_addon['transaction_id'])) is None
    anchor=timestamp(intent['anchor']);months=(start.year-anchor.year)*12+start.month-anchor.month
    cycle=intent['offer']['billing_cycle'];end=month_boundary(anchor,months+(12 if cycle=='year' else 1))
    offers=[intent['offer'],*intent['addon_offers']];amount=sum(int(offer['amount_minor']) for offer in offers)
    before=financial();statement='select editorlm_private.record_recurring_invoice(%s,%s,%s,%s)'
    for credit in (0,amount//3,amount):
        with db.transaction(force_rollback=True):
            _,transaction,_=evidence('base');now=iso(scalar('select clock_timestamp()'))
            transaction.update(id='txn_'+uuid4().hex[:26],origin='subscription_recurring',customer_id=intent['customer_id'],
                subscription_id=intent['subscription_id'],custom_data=deepcopy(intent['provider_custom_data']),
                created_at=now,updated_at=now,billed_at=now,billing_period=dict(starts_at=iso(start),ends_at=iso(end)),items=[])
            lines=[]
            for offer in offers:
                transaction['items'].append(dict(quantity=1,proration=None,price=price()|dict(id=offer['provider_price_id'],
                    product_id=offer['product_id'],unit_price=dict(amount=offer['amount_minor'],currency_code='USD'),
                    billing_cycle=dict(interval=cycle,frequency=1))))
                lines.append(dict(id='txnitm_'+uuid4().hex[:26],price_id=offer['provider_price_id'],quantity=1,proration=None,
                    product={'id':offer['product_id']},totals=dict(subtotal=offer['amount_minor'],tax='0',discount='0',total=offer['amount_minor'])))
            transaction['details']=dict(line_items=lines,totals=dict(subtotal=str(amount),tax='0',total=str(amount),discount='0',
                credit=str(credit),grand_total=str(amount-credit),balance='0',credit_to_balance='0',currency_code='USD'))
            transaction['payments'][0].update(amount=str(amount-credit),captured_at=now)
            if credit==amount:transaction['payments']=[]
            calls=[]
            def provider(request):
                assert request.method=='GET';calls.append(request.url.path)
                if request.url.path=='/transactions/'+transaction['id']:return httpx.Response(200,json={'data':transaction})
                assert request.url.path=='/subscriptions/'+intent['subscription_id']
                return httpx.Response(200,json={'data':subscription})
            api=PaddleAPI(configuration,transport=httpx.MockTransport(provider))
            try:projection,hashes=read_recurring_invoice(api,intent,transaction['id'])
            finally:api.close()
            assert len(calls)==2 and len(hashes)==2
            from verify_recurring_settlement import verify_recurring_settlement
            verify_recurring_settlement(db,owner,original['id'],projection,hashes,financial,configuration,manage)
            from verify_recurring_worker import verify_recurring_worker
            verify_recurring_worker(db,owner,configuration,transaction,subscription,financial)
            args=(owner,original['id'],Jsonb(projection),Jsonb(hashes))
            def denied(values,code):
                try:
                    with db.transaction():scalar(statement,values)
                except psycopg.Error as error:assert error.diag.message_primary==code,error.diag.message_primary
                else:raise AssertionError('expected '+code)
            denied((str(uuid4()),*args[1:]),'recurring_invoice_owner_invalid')
            denied((owner,original['id'],Jsonb(projection|dict(cash_minor=str(amount-credit+1))),Jsonb(hashes)),'recurring_invoice_invalid')
            denied((owner,original['id'],Jsonb(projection|dict(items=projection['items'][:-1])),Jsonb(hashes)),'recurring_invoice_invalid')
            with db.transaction(force_rollback=True):
                db.execute("create function editorlm_private.fail_invoice_test() returns trigger language plpgsql as $$ begin raise exception 'synthetic_recurring_invoice_failure'; end $$")
                db.execute('create trigger zz_invoice_test after insert on editorlm_private.subscription_renewal_invoices for each row execute function editorlm_private.fail_invoice_test()')
                denied(args,'synthetic_recurring_invoice_failure')
                assert scalar('select count(*) from editorlm_private.subscription_renewal_invoices')==0
                assert financial()==before
            receipt=scalar(statement,args)
            assert receipt['projection']==projection and receipt['evidence_sha256']==hashes
            replay=scalar(statement,(owner,original['id'],Jsonb(projection|dict(subscription_state='retrying')),Jsonb(['e'*64]*2)))
            assert replay==receipt,'a replay replaced original invoice evidence'
            denied((owner,original['id'],Jsonb(projection|dict(invoice_id='changed')),Jsonb(hashes)),'recurring_invoice_conflict')
            assert scalar('select count(*) from editorlm_private.subscription_renewal_invoices')==1
            assert financial()==before
            assert scalar('select count(*) from editorlm_private.paid_addon_rights(%s)',(owner,))==0
    for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
        assert not scalar("select has_function_privilege(%s,'editorlm_private.record_recurring_invoice(uuid,uuid,jsonb,jsonb)','execute')",(role,))
    print('PASS recurring invoice evidence binds every historical item and aggregate cash credit to one immutable receipt, rolls back late failure and replays without changing paid rights or base allocations')
