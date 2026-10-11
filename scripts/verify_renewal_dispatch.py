"""Deferred send, lost reply and renewal settlement on the disposable SQL fixture."""
from copy import deepcopy
import json
from uuid import uuid4

import httpx
import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb

from paddle_api import PaddleAPI, PaddleConfiguration
from paddle_payment import iso, timestamp
from paddle_renewal_dispatch import dispatch_renewal_change
from payment_store import PaymentStoreFault
from payment_worker import PaymentWorker
from test_account_deployment import TARGET
from test_paddle_api import KEY
from test_paddle_payment import evidence


def verify_renewal_dispatch(db,owner,action,preview,web,financial_state):
    from verify_subscription_upgrade import owner_call
    def scalar(statement,args=()):
        return db.execute(statement,args).fetchone()[0]
    with db.transaction(force_rollback=True):
        pending=web('context',{})
        before=financial_state()
        worker_id,dispatch_id=str(uuid4()),str(uuid4())
        permit=None; response=None; mutations=[]; authorization=[]; current_transaction=None
        old=deepcopy(preview)
        old_offer=pending['intent']['offer']
        old.update(id=pending['intent']['subscription_id'],custom_data=pending['intent']['provider_custom_data'])
        old['items'][0]['price'].update(id=old_offer['provider_price_id'],product_id=old_offer['product_id'],
            unit_price={'amount':old_offer['amount_minor'],'currency_code':'USD'},
            billing_cycle={'interval':old_offer['billing_cycle'],'frequency':1})
        old['billing_cycle']={'interval':old_offer['billing_cycle'],'frequency':1}
        def provider(request):
            nonlocal response
            if request.method=='GET':
                value=current_transaction if request.url.path.startswith('/transactions/') else response or old
                return httpx.Response(200,json={'data':value})
            if request.url.path.endswith('/preview'):
                return httpx.Response(200,json={'data':preview})
            assert permit is not None and json.loads(request.content)==permit['request']
            assert scalar('select state from editorlm_private.renewal_change_preparations where id=%s',(action,))=='dispatching'
            # Even a direct MFA request cannot schedule a review while the
            # original sender still owns an active dispatch window.
            active_event=scalar('select event_id from editorlm_private.renewal_change_review_event(%s)',(action,))
            try:
                with db.transaction():
                    db.execute('set local role authenticated')
                    db.execute("select set_config('request.jwt.claims',%s,true)",
                        (json.dumps({'sub':'bd000000-0000-4000-8000-000000000001','role':'authenticated','aal':'aal2'}),))
                    scalar('select public.admin_recheck_editorlm_renewal_change(%s,%s,%s,%s)',
                        (action,active_event,str(uuid4()),'Synthetic active sender review'))
            except psycopg.Error as error:assert 'renewal_change_send_active' in str(error),str(error)
            else:raise AssertionError('active dispatch window admitted operator recheck')
            mutations.append(request.url.path)
            response=deepcopy(preview)|{'id':pending['intent']['subscription_id'],
                'custom_data':permit['request']['custom_data'],'updated_at':iso(scalar('select clock_timestamp()'))}
            raise httpx.ReadTimeout('synthetic provider applied change; response lost')
        api=PaddleAPI(PaddleConfiguration(TARGET,'sandbox',KEY),transport=httpx.MockTransport(provider))
        # Use this fixture's already-validated deployment binding.
        assert api.configuration.target==pending['target']
        def authorize(projection,digest):
            nonlocal permit
            data={'worker_id':worker_id,'dispatch_id':dispatch_id,'projection':projection,'evidence_sha256':digest}
            authorization.append(data)
            result=web('authorize',data)
            if result.get('should_send'): permit=result
            return result
        def record(outcome,digest):
            return web('record',{'worker_id':worker_id,'dispatch_id':dispatch_id,'outcome':outcome,'evidence_sha256':digest})
        try:
            assert dispatch_renewal_change(api,pending,authorize,record)=='unknown'
            assert len(mutations)==1 and financial_state()==before
            assert web('authorize',authorization[0])['should_send'] is False
            try:
                with db.transaction():
                    owner_call(db,owner,'select public.cancel_editorlm_renewal_change(%s)',(action,))
            except psycopg.errors.RaiseException as error:
                assert 'renewal_change_already_sent' in str(error),str(error)
            else:
                raise AssertionError('a dispatched change was locally cancelled')
            class Store:
                target=pending['target']
                lose=True
                job=None
                confirmation=None
                last_error=None
                def call(self,method,*args):
                    assert method in ('claim','pending_renewal_change','confirm_renewal_change','begin_lifecycle',
                        'apply_lifecycle','finish','lookup','settle','periods'),method
                    try:
                        with db.transaction():
                            db.execute('set local role editorlm_payment_worker')
                            values=[Jsonb(self.target)]+[Jsonb(v) if isinstance(v,dict) else v for v in args]
                            statement=sql.SQL('select editorlm_payments.{}({})').format(sql.Identifier(method),sql.SQL(',').join(sql.Placeholder() for _ in values))
                            result=scalar(statement,values)
                            db.execute('reset role')
                    except Exception as error:
                        self.last_error=str(error)
                        raise PaymentStoreFault() from None
                    if method=='claim': self.job=result
                    if method=='confirm_renewal_change':
                        self.confirmation=args
                        if self.lose:
                            self.lose=False
                            raise PaymentStoreFault()
                    return result
            store=Store(); worker=PaymentWorker(store,api)
            from verify_renewal_terminal import verify_renewal_terminal
            verify_renewal_terminal(db,pending,old,response,Store,api.configuration,financial_state)
            from verify_renewal_admin import verify_renewal_admin
            verify_renewal_admin(db,pending,response,Store,api.configuration,financial_state)
            from verify_renewal_event_order import verify_payment_before_configuration_event
            verify_payment_before_configuration_event(db,pending,preview,response,Store,api.configuration,financial_state)
            with db.transaction(force_rollback=True):
                db.execute("create function editorlm_private.fail_renewal_confirmation_test() returns trigger language plpgsql as $$ begin if new.state='scheduled' then raise exception 'synthetic_confirmation_failure'; end if; return new; end $$")
                db.execute("create trigger zz_confirmation_test after update on editorlm_private.renewal_change_preparations for each row execute function editorlm_private.fail_renewal_confirmation_test()")
                assert worker.process_one()=='uncertain'
                assert 'synthetic_confirmation_failure' in store.last_error
                assert scalar('select count(*) from editorlm_private.renewal_change_confirmations where preparation_id=%s',(action,))==0
                assert scalar('select state from editorlm_private.renewal_change_preparations where id=%s',(action,))=='uncertain'
                assert financial_state()==before
            store.last_error=None
            assert worker.process_one()=='uncertain',store.last_error
            assert scalar('select state from editorlm_private.renewal_change_preparations where id=%s',(action,))=='scheduled'
            assert financial_state()==before
            assert store.call('confirm_renewal_change',*store.confirmation)['confirmed'] is True
            assert worker.process_subscription(store.job)=='subscription_updated',store.last_error
            after=financial_state()
            assert [after[i] for i in (0,1,2,4)]==[before[i] for i in (0,1,2,4)]
            intent=pending['intent']['id']
            old_terms=scalar('select editorlm_private.subscription_terms(%s,%s)',(intent,pending['old_billing_period']['starts_at']))
            future_terms=scalar('select editorlm_private.subscription_terms(%s,%s)',(intent,pending['next_billed_at']))
            provider_terms=scalar('select editorlm_private.provider_subscription_terms(%s)',(intent,))
            assert old_terms['offer']['provider_price_id']==old_offer['provider_price_id']
            assert future_terms['offer']['provider_price_id']==pending['offer']['provider_price_id']
            assert timestamp(old_terms['ends_at'])==timestamp(pending['next_billed_at'])
            assert future_terms['provider_custom_data']==provider_terms['provider_custom_data']==response['custom_data']
            assert scalar('select editorlm_private.subscription_paid_terms(%s)',(intent,))['price_id']==old_terms['price_id']
            from verify_renewal_replacement import verify_renewal_replacement
            verify_renewal_replacement(db,pending,response,Store,api.configuration,financial_state)
            # A paid future window is retained, but does not mint the next
            # month's credits before that period begins.
            _,current_transaction,_=evidence('base')
            current_transaction.update(id='txn_'+uuid4().hex[:26],origin='subscription_recurring',
                customer_id=pending['intent']['customer_id'],subscription_id=pending['intent']['subscription_id'],
                custom_data=response['custom_data'],billing_period=deepcopy(preview['next_transaction']['billing_period']))
            current_transaction['items'][0]['price']=deepcopy(response['items'][0]['price'])
            totals=deepcopy(preview['next_transaction']['details']['totals']); totals['balance']='0'
            line=deepcopy(preview['next_transaction']['details']['line_items'][0]); line.update(id='txnitm_'+uuid4().hex[:26],proration=None)
            current_transaction['details']={'totals':totals,'line_items':[line]}
            current_transaction['payments'][0].update(amount=pending['offer']['amount_minor'],captured_at=iso(scalar('select clock_timestamp()')))
            def enqueue():
                event='renewal_test_'+str(uuid4())
                scalar("select editorlm_private.receive_payment_event('sandbox',%s,%s,'transaction.completed','transaction',%s,clock_timestamp())",
                    (event,'e'*64,current_transaction['id']))
            enqueue()
            with db.transaction(force_rollback=True):
                db.execute("create function editorlm_private.fail_renewal_settlement_test() returns trigger language plpgsql as $$ begin raise exception 'synthetic_renewal_settlement_failure'; end $$")
                db.execute("create trigger zz_renewal_settlement_test after insert on editorlm_private.payment_settlement_receipts for each row execute function editorlm_private.fail_renewal_settlement_test()")
                assert worker.process_one()=='uncertain'
                assert 'synthetic_renewal_settlement_failure' in store.last_error
                assert scalar('select count(*) from editorlm_private.settled_purchases where transaction_id=%s',(current_transaction['id'],))==0
                assert scalar('select state from editorlm_private.renewal_change_preparations where id=%s',(action,))=='scheduled'
                assert scalar('select editorlm_private.subscription_paid_terms(%s)',(intent,))['price_id']==old_terms['price_id']
                assert financial_state()[0]==before[0]
            store.last_error=None
            result=worker.process_one()
            assert result=='settled',(result,store.last_error)
            new=scalar('select to_jsonb(p) from editorlm_private.settled_purchases p where transaction_id=%s',(current_transaction['id'],))
            assert new['charge_kind']=='renewal' and new['offer']['provider_price_id']==pending['offer']['provider_price_id']
            assert timestamp(new['anchor'])==timestamp(pending['next_billed_at'])
            assert scalar('select count(*) from editorlm_private.paid_period_receipts where purchase_id=%s',(new['id'],))==0
            assert financial_state()[0]==before[0] and financial_state()[4]==before[4]
            assert scalar('select state from editorlm_private.renewal_change_preparations where id=%s',(action,))=='applied'
            assert scalar('select editorlm_private.subscription_paid_terms(%s)',(intent,))['price_id']==future_terms['price_id']
            enqueue()
            assert worker.process_one()=='settled',store.last_error
            assert scalar('select count(*) from editorlm_private.settled_purchases where transaction_id=%s',(current_transaction['id'],))==1
            assert len(mutations)==1
            from verify_renewal_event_order import verify_historical_payment_after_change
            verify_historical_payment_after_change(db,pending,response,Store,api.configuration,financial_state)
        finally:
            api.close()
    print('PASS one-use deferred send survives lost provider/confirmation replies, preserves old rights, binds future terms and settles one future renewal without early credits')
