"""Full upgrade invoice settlement against disposable SQL and synthetic Paddle.

The probe exercises the consent-bound send contract as the local database
owner, then uses the restricted worker for financial posting. It never enables
sales or calls an external provider.
"""
from copy import deepcopy
from datetime import timedelta
from uuid import uuid4

import httpx
import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb

from paddle_api import PaddleAPI
from paddle_payment import iso,timestamp
from paddle_upgrade_payment import read_upgrade_payment
from payment_worker import PaymentWorker
from payment_store import PaymentStoreFault
from test_paddle_payment import evidence


def upgrade_invoice_values(permit,preview):
    context=permit['context'];intent=context['intent'];at=permit['authorized_at'];custom=permit['request']['custom_data']
    subscription=deepcopy(preview)|dict(id=intent['subscription_id'],custom_data=custom,updated_at=at)
    _,transaction,_=evidence('base')
    transaction.update(id='txn_'+uuid4().hex[:26],origin='subscription_update',customer_id=intent['customer_id'],
        subscription_id=intent['subscription_id'],custom_data=custom,billing_period=deepcopy(preview['immediate_transaction']['billing_period']),
        created_at=at,updated_at=at,billed_at=at,details=deepcopy(preview['immediate_transaction']['details']),items=[])
    for line,item in zip(transaction['details']['line_items'],subscription['items']):
        line['id']='txnitm_'+uuid4().hex[:26]
        transaction['items'].append(dict(price=deepcopy(item['price']),quantity=1,proration=deepcopy(line['proration'])))
    due=permit['preview_projection']['due_minor']
    transaction['details']['totals']['balance']='0'
    transaction['payments'][0].update(amount=due,captured_at=at)
    if due=='0':transaction['payments']=[]
    old={item['transaction_id']:[] for item in context['paid_items']}
    for adjustment in deepcopy(preview['immediate_transaction']['adjustments']):
        adjustment.update(id='adj_'+uuid4().hex[:26],action='credit',status='approved',credit_applied_to_balance=True,
            customer_id=intent['customer_id'],subscription_id=intent['subscription_id'],currency_code='USD',
            reason='subscription_update',created_at=at)
        for part in adjustment['items']:part['id']='adjitm_'+uuid4().hex[:26]
        old[adjustment['transaction_id']].append(adjustment)
    return transaction,subscription,old


def verify_upgrade_invoices(db,owner,action,projection,preview,evidence_hash,configuration,financial,manage,*,followups=True):
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    def rejected(statement,args,code):
        try:
            with db.transaction():scalar(statement,args)
        except psycopg.Error as error:assert error.diag.message_primary==code,error.diag.message_primary
        else:raise AssertionError('expected '+code)
    with db.transaction(force_rollback=True):
        before=financial()
        permit=scalar('select editorlm_private.authorize_subscription_upgrade_send(%s,%s,%s,%s,%s,%s)',
            (owner,action,str(uuid4()),str(uuid4()),Jsonb(projection),evidence_hash))
        assert len(permit['request']['items'])==2
        scalar('select editorlm_private.record_subscription_upgrade_send(%s,%s,%s,%s,%s,%s)',
            (owner,action,permit['worker_id'],permit['dispatch_id'],'unknown','e'*64))
        permit['state']='uncertain'
        original_source=next(item for item in permit['context']['paid_items'] if item['offer']['kind']!='base')
        def original_purchase():
            row=scalar('select (select to_jsonb(p) from editorlm_private.settled_purchases p where environment=%s and transaction_id=%s and line_id=%s)',
                ('sandbox',original_source['transaction_id'],original_source['line_id']))
            if row is None:
                row=scalar('select to_jsonb(p) from editorlm_private.subscription_addon_upgrades p where environment=%s and transaction_id=%s and line_id=%s',
                    ('sandbox',original_source['transaction_id'],original_source['line_id']))
            return row
        original_record=original_purchase()
        assert original_record is not None
        transaction,subscription,old=upgrade_invoice_values(permit,preview);calls=[]
        def provider(request):
            assert request.method=='GET';calls.append(request.url.path)
            if request.url.path=='/transactions/'+transaction['id']:return httpx.Response(200,json={'data':transaction})
            if request.url.path=='/subscriptions/'+subscription['id']:return httpx.Response(200,json={'data':subscription})
            assert request.url.path=='/adjustments';identifier=request.url.params['transaction_id']
            assert identifier in set(old)|{transaction['id']}
            return httpx.Response(200,json={'data':old.get(identifier,[]),
                'meta':{'pagination':{'has_more':False,'per_page':30,'next':''}}})
        api=PaddleAPI(configuration,transport=httpx.MockTransport(provider))
        try:
            proof,hashes=read_upgrade_payment(api,permit,transaction['id'])
            if followups:
                from verify_upgrade_invoice_limits import verify_upgrade_invoice_limits
                verify_upgrade_invoice_limits(db,permit,proof)
            statement='select editorlm_private.record_subscription_upgrade_payment(%s,%s,%s,%s)'
            for variant in ('missing','duplicate','amount','tax','source','hashes'):
                changed=deepcopy(proof);reads=hashes
                if variant=='missing':changed['invoice_lines'].pop()
                elif variant=='duplicate':changed['invoice_lines'].append(deepcopy(changed['invoice_lines'][0]))
                elif variant=='amount':changed['invoice_lines'][0]['amount_minor']='1'
                elif variant=='tax':changed['invoice_lines'][0]['tax_minor']='1'
                elif variant=='source':changed['credit_adjustments'][0]['transaction_id']='txn_'+'z'*26
                else:reads=hashes[:-1]
                code='upgrade_payment_invalid' if len(reads)<4 else 'upgrade_invoice_invalid'
                rejected(statement,(owner,action,Jsonb(changed),Jsonb(reads)),code)
            assert financial()==before
            assert scalar('select count(*) from editorlm_private.subscription_upgrade_payments where preparation_id=%s',(action,))==0
            from verify_subscription_upgrade import verify_upgrade_event_worker
            with db.transaction(force_rollback=True):
                verify_upgrade_event_worker(db,permit,transaction,subscription,old,[],scalar,rejected)
            assert financial()==before
            # The alternate provider representation keeps old credits as
            # negative invoice lines, never as a second source of paid rights.
            with db.transaction(force_rollback=True):
                negative=deepcopy(proof);negative['credit_adjustments']=[]
                sources={item['offer']['provider_price_id']:item for item in permit['context']['paid_items']}
                for credit in permit['preview_projection']['paid_item_credits']:
                    offer=sources[credit['provider_price_id']]['offer'];amount=-int(credit['credit_minor'])
                    negative['invoice_lines'].append(dict(line_id='txnitm_'+uuid4().hex[:26],provider_price_id=offer['provider_price_id'],
                        product_id=offer['product_id'],kind=offer['kind'],quantity=-1,amount_minor=str(amount),subtotal_minor=str(amount),tax_minor='0'))
                saved=scalar(statement,(owner,action,Jsonb(negative),Jsonb(hashes)))
                assert saved['projection']==negative and financial()==before
                assert scalar(statement,(owner,action,Jsonb(negative),Jsonb(hashes)))==saved
                double=deepcopy(negative);double['credit_adjustments']=proof['credit_adjustments']
                rejected(statement,(owner,action,Jsonb(double),Jsonb(hashes)),'upgrade_invoice_invalid')
            class Store:
                target=configuration.target
                def __init__(self):self.job=None;self.error=None;self.calls=[];self.lose=False
                def call(self,method,*args):
                    if method=='claim':job,self.job=self.job,None;return job
                    assert method in ('upgrade_context','settle_upgrade','finish'),method
                    self.calls.append((method,deepcopy(args)))
                    try:
                        with db.transaction():
                            db.execute('set local role editorlm_payment_worker')
                            values=[Jsonb(self.target)]+[Jsonb(arg) if isinstance(arg,(dict,list)) else arg for arg in args]
                            command=sql.SQL('select editorlm_payments.{}({})').format(sql.Identifier(method),sql.SQL(',').join(sql.Placeholder() for _ in values))
                            result=scalar(command,values)
                            db.execute('reset role')
                        if self.lose and method=='settle_upgrade':self.lose=False;raise PaymentStoreFault()
                        return result
                    except Exception as error:self.error=str(error);raise PaymentStoreFault() from None
                    finally:db.execute('reset role')
            store=Store();worker=PaymentWorker(store,api)
            def job():
                event='evt_'+uuid4().hex[:26]
                scalar("select editorlm_private.receive_payment_event('sandbox',%s,%s,'transaction.completed','transaction',%s,clock_timestamp())",
                    (event,'a'*64,transaction['id']))
                jobs=scalar("select jsonb_agg(to_jsonb(e)) from editorlm_private.claim_payment_events('sandbox',%s,100,120) e",(worker.worker_id,))
                return next(item for item in jobs if item['event_id']==event)
            claimed=job()
            with db.transaction(force_rollback=True):
                db.execute("create function editorlm_private.fail_upgrade_period_test() returns trigger language plpgsql as $$ begin raise exception 'synthetic_upgrade_period_failure'; end $$")
                db.execute('create trigger zz_upgrade_period_test after insert on editorlm_private.subscription_addon_upgrades for each row execute function editorlm_private.fail_upgrade_period_test()')
                store.job=deepcopy(claimed)
                assert worker.process_one()=='uncertain',store.error
                assert 'synthetic_upgrade_period_failure' in store.error,store.error
                assert financial()==before
                assert scalar('select count(*) from editorlm_private.subscription_upgrade_payments where preparation_id=%s',(action,))==0
                assert scalar('select count(*) from editorlm_private.subscription_addon_upgrades where upgrade_id=%s',(action,))==0
            store.job=deepcopy(claimed);store.lose=True
            assert worker.process_one()=='uncertain',store.error
            args=next(args for method,args in reversed(store.calls) if method=='settle_upgrade')
            result=store.call('settle_upgrade',*args);after=financial()
            assert after!=before
            assert store.call('settle_upgrade',*args)==result and financial()==after
            purchase=scalar('select to_jsonb(p) from editorlm_private.settled_purchases p where id=%s',(result['purchase_id'],))
            assert purchase['facts']['new_cycle_amount_minor']==permit['context']['offer']['amount_minor']
            assert purchase['facts']['new_cycle_amount_minor']!=proof['new_cycle_amount_minor']
            assert purchase['facts']['invoice_reference']==transaction['id']
            assert all(key not in purchase['facts'] for key in ('due_minor','old_credit_minor','existing_credit_applied_minor','invoice_lines'))
            addon=scalar('select to_jsonb(a) from editorlm_private.subscription_addon_upgrades a where upgrade_id=%s',(action,))
            assert addon['transaction_id']==transaction['id'] and addon['source_transaction_id'] in old
            start=timestamp(proof['paid_start'])
            rights=lambda at:scalar('select jsonb_agg(to_jsonb(r)) from editorlm_private.paid_addon_rights(%s,%s) r',(owner,at))
            # Access is evaluated under today's account/base guards. Historical
            # proof stays in its original immutable purchase, not a backdated
            # access query after that base assignment has been revoked.
            assert original_purchase()==original_record
            assert timestamp(addon['paid_start'])==start
            assert addon['source_line_id']==original_source['line_id']
            assert timestamp(rights(start+timedelta(microseconds=1))[0]['paid_end'])==timestamp(proof['paid_end'])
            sources=scalar('select editorlm_private.upgrade_paid_item_sources(%s,%s,%s)',(owner,result['purchase_id'],start+timedelta(microseconds=1)))
            assert len(sources)==2 and {item['transaction_id'] for item in sources}=={transaction['id']}
            assert {item['line_id'] for item in sources}=={item['line_id'] for item in proof['invoice_lines']}
            duplicate=job();store.job=duplicate;call_count=len(calls)
            assert worker.process_one()=='settled',store.error
            assert calls[call_count:]==['/transactions/'+transaction['id']] and financial()==after
            from verify_invoice_refund_lines import verify_invoice_refund_lines
            verify_invoice_refund_lines(db,owner,proof|{'items':proof['invoice_lines']},configuration,manage,financial,funded_base=True)
            assert financial()==after
            if followups:
                from verify_upgrade_followups import verify_upgrade_followups
                verify_upgrade_followups(db,owner,action,result['purchase_id'],subscription,configuration,financial,manage)
                assert financial()==after
            for signature in ('editorlm_private.validate_upgrade_invoice(jsonb,jsonb,jsonb)',
                    'editorlm_private.upgrade_purchase_facts(jsonb)','editorlm_private.capture_upgrade_addon_periods()'):
                for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
                    assert not scalar('select has_function_privilege(%s,%s,\'execute\')',(role,signature))
            for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
                assert not scalar("select has_table_privilege(%s,'editorlm_private.subscription_addon_upgrades','insert,update,delete')",(role,))
        finally:api.close()
    print('PASS complete upgrade invoice settles base and addon periods atomically, preserves line refunds and history, and recovers lost worker replies')
