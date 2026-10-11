"""Terminal lifecycle evidence closes a pending change, never a timeout alone."""
from copy import deepcopy
import json
from uuid import uuid4

import httpx
import psycopg
from psycopg.types.json import Jsonb

from paddle_api import PaddleAPI
from paddle_payment import iso
from payment_store import PaymentStoreFault
from payment_worker import PaymentWorker


def verify_renewal_terminal(db,pending,old,new,Store,configuration,financial_state):
    from verify_subscription_upgrade import owner_call
    owner,action=pending['intent']['account_id'],pending['id']
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    def state():return scalar('select state from editorlm_private.renewal_change_preparations where id=%s',(action,))
    for use_new in (False,True):
        with db.transaction(force_rollback=True):
            response=deepcopy(new if use_new else old)
            response.update(status='canceled',canceled_at=iso(scalar('select clock_timestamp()')),
                updated_at=iso(scalar('select clock_timestamp()')),current_billing_period=None,next_billed_at=None,scheduled_change=None)
            requests=[]
            def provider(request):
                assert request.method=='GET' and request.url.path=='/subscriptions/'+pending['intent']['subscription_id']
                requests.append(request.method)
                return httpx.Response(200,json={'data':deepcopy(response)})
            api=PaddleAPI(configuration,transport=httpx.MockTransport(provider))
            try:
                before=financial_state()
                # Even a canceled provider subscription cannot cut paid access
                # short without the already-required closure/refund authority.
                with db.transaction(force_rollback=True):
                    s=Store();s.lose=False
                    assert PaymentWorker(s,api).process_one()=='attention',s.last_error
                    assert state()!='subscription_ended' and financial_state()==before
                    assert scalar('select count(*) from editorlm_private.renewal_change_endings')==0
                manifest=dict(controller_id=str(uuid4()),workspace_id=None,resources=[])
                inventory=scalar('select editorlm_private.record_credit_closure_inventory(%s,%s,%s,%s)',
                    (str(uuid4()),owner,Jsonb(manifest),'a'*64))
                balance=scalar('select allowance_tokens-used_tokens from public.embedding_entitlements where account_id=%s',(owner,))
                owner_call(db,owner,'select public.request_editorlm_credit_account_closure(%s,%s,%s,%s,%s,%s,%s,true,false)',
                    (str(uuid4()),inventory['id'],inventory['manifest_sha256'],'retain_documents',
                     'Synthetic authorized closure',str(balance),'credit-cloud-closure-v1'))
                response.update(canceled_at=iso(scalar('select clock_timestamp()')),updated_at=iso(scalar('select clock_timestamp()')))
                before=financial_state()
                with db.transaction(force_rollback=True):
                    db.execute("create function editorlm_private.fail_renewal_ending_test() returns trigger language plpgsql as $$ begin raise exception 'synthetic_renewal_ending_failure'; end $$")
                    db.execute('create trigger zz_renewal_ending_test before insert on editorlm_private.renewal_change_endings for each row execute function editorlm_private.fail_renewal_ending_test()')
                    s=Store();s.lose=False
                    assert PaymentWorker(s,api).process_one()=='uncertain'
                    assert 'synthetic_renewal_ending_failure' in s.last_error,s.last_error
                    assert state()!='subscription_ended' and financial_state()==before
                    assert scalar('select count(*) from editorlm_private.renewal_change_endings')==0
                s=Store();s.lose=False;call=s.call;applied=[]
                def lose_reply(method,*args):
                    result=call(method,*args)
                    if method=='apply_lifecycle':
                        applied.append(args)
                        raise PaymentStoreFault()
                    return result
                s.call=lose_reply
                assert PaymentWorker(s,api).process_one()=='uncertain',s.last_error
                assert state()=='subscription_ended' and len(applied)==1
                receipt=scalar('select to_jsonb(e) from editorlm_private.renewal_change_endings e where preparation_id=%s',(action,))
                assert receipt['previous_state']==('scheduled' if use_new else 'uncertain')
                assert scalar('select observation->>\'state\' from editorlm_private.subscription_results where read_id=%s',(receipt['read_id'],))=='ended'
                after=financial_state()
                assert after[2]==before[2],'terminal change handling rewrote a financial purchase'
                assert call('apply_lifecycle',*applied[0])['state']=='ended'
                assert financial_state()==after and state()=='subscription_ended'
                assert scalar('select count(*) from editorlm_private.renewal_change_endings where preparation_id=%s',(action,))==1
                for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
                    for privilege in ('SELECT','INSERT','UPDATE','DELETE','TRUNCATE'):
                        assert not scalar("select has_table_privilege(%s,'editorlm_private.renewal_change_endings',%s)",(role,privilege))
                for statement in ('delete from editorlm_private.renewal_change_endings',
                        'update editorlm_private.renewal_change_endings set previous_state=previous_state'):
                    try:
                        with db.transaction():db.execute(statement)
                    except psycopg.Error as error:assert 'payment_evidence_immutable' in str(error),str(error)
                    else:raise AssertionError('terminal receipt was mutable')
                assert requests and set(requests)=={'GET'}
            finally:api.close()
    print('PASS terminal subscription read closes pending renewal only through paid-coverage-authorized lifecycle receipt; rollback, lost replies and immutable history preserve money and never resend')
