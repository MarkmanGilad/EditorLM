"""MFA HTTP/SQL completion after actual worker reads of synthetic refunds."""
from copy import deepcopy
import html
import json
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import httpx
import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb
from fastapi import FastAPI
from fastapi.responses import HTMLResponse
from fastapi.testclient import TestClient

from account_gateway import AccountGateway,AccountFault
from browser_sessions import BrowserFault
from paddle_api import PaddleAPI
from paddle_payment import iso
from payment_worker import PaymentWorker
from renewal_payment_resolution_routes import PATH,register_renewal_payment_resolution
from test_admin_web import hidden_fields
from test_paddle_adjustment import adjustment

ADMIN='bd000000-0000-4000-8000-000000000001'


def verify_renewal_payment_resolution(db,purchase_id,Store,configuration,financial_state,*,incident_key=None,admin=ADMIN):
    incident_key=incident_key or 'paid-review:'+purchase_id
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    def authorized(statement,args=(),actor=admin,aal='aal2'):
        with db.transaction():
            db.execute('set local role authenticated')
            db.execute("select set_config('request.jwt.claims',%s,true)",(json.dumps(dict(sub=actor,role='authenticated',aal=aal)),))
            result=scalar(statement,args)
            db.execute('reset role')
            return result
    def reject(statement,args,expected,**claims):
        try:authorized(statement,args,**claims)
        except psycopg.Error as error:assert expected in str(error),str(error)
        else:raise AssertionError('expected '+expected)
    preview_sql='select public.admin_preview_editorlm_renewal_payment_resolution(%s)'
    resolve_sql='select public.admin_resolve_editorlm_renewal_payment(%s,%s,%s,%s)'
    queue_sql="select public.admin_get_editorlm_renewal_payment_queue('sandbox',0,50)"
    with db.transaction(force_rollback=True):
        purchase=scalar('select to_jsonb(p) from editorlm_private.settled_purchases p where id=%s',(purchase_id,))
        before=financial_state()
        reject(preview_sql,(purchase_id,),'admin_required',actor=purchase['account_id'])
        reject(preview_sql,(purchase_id,),'admin_mfa_required',aal='aal1')
        reject(preview_sql,(purchase_id,),'renewal_payment_full_refund_required')
        assert authorized(queue_sql)['total']==1
        reject("select public.admin_get_editorlm_renewal_payment_queue('live',0,50)",(),'purchase_environment_mismatch')
        for offset,limit in ((-1,50),(0,0),(0,101),(None,50),(0,None)):
            reject("select public.admin_get_editorlm_renewal_payment_queue('sandbox',%s,%s)",(offset,limit),'renewal_payment_review_invalid')
        assert authorized("select public.admin_get_editorlm_renewal_payment_queue('sandbox',1,1)")=={'total':1,'items':[]}
        for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
            for privilege in ('SELECT','INSERT','UPDATE','DELETE','TRUNCATE'):
                assert not scalar("select has_table_privilege(%s,'editorlm_private.renewal_payment_resolutions',%s)",(role,privilege))
            assert not scalar("select has_function_privilege(%s,'editorlm_private.renewal_payment_resolution_preview(uuid)','EXECUTE')",(role,))
            for signature in ('admin_get_editorlm_renewal_payment_queue(text,integer,integer)',
                    'admin_preview_editorlm_renewal_payment_resolution(uuid)',
                    'admin_resolve_editorlm_renewal_payment(uuid,text,uuid,text)',
                    'admin_get_editorlm_renewal_payment_resolution_operation(uuid,text,uuid,text)'):
                assert scalar('select has_function_privilege(%s,%s,\'EXECUTE\')',(role,'public.'+signature))==(role=='authenticated')
        current=None; reads=[]
        def provider(request):
            assert request.method=='GET' and request.url.path=='/adjustments'
            assert request.url.params['id']==current['id']
            reads.append(current['id'])
            return httpx.Response(200,json={'data':[deepcopy(current)],'meta':{'pagination':{
                'has_more':False,'per_page':30,'estimated_total':1,'next':''}}})
        class RefundStore(Store):
            def call(self,method,*args):
                if method!='record_adjustment':return super().call(method,*args)
                with db.transaction():
                    db.execute('set local role editorlm_payment_worker')
                    values=[Jsonb(self.target)]+[Jsonb(v) if isinstance(v,dict) else v for v in args]
                    result=scalar(sql.SQL('select editorlm_payments.record_adjustment({})').format(
                        sql.SQL(',').join(sql.Placeholder() for _ in values)),values)
                    db.execute('reset role')
                    return result
        api=PaddleAPI(configuration,transport=httpx.MockTransport(provider))
        store=RefundStore(); store.lose=False; worker=PaymentWorker(store,api)
        def deliver():
            event='renewal_refund_'+str(uuid4())
            scalar("select editorlm_private.receive_payment_event('sandbox',%s,%s,'adjustment.updated','adjustment',%s,clock_timestamp())",
                (event,'d'*64,current['id']))
            outcome=worker.process_one()
            assert outcome=='attention',(outcome,store.last_error,scalar('select error_code from editorlm_private.payment_events where event_id=%s',(event,)),reads)
        def fresh():
            p=authorized("select public.admin_preview_editorlm_adjustment_recheck('sandbox',%s)",(current['id'],))
            authorized("select public.admin_request_editorlm_adjustment_recheck('sandbox',%s,%s,%s,%s)",
                (current['id'],p['preview_sha256'],str(uuid4()),'Synthetic fresh refund read'))
            assert worker.process_one() in ('processed','attention')
        refunds=[]
        try:
            amount=int(purchase['facts']['amount_minor'])
            for part in (amount//2,amount-amount//2):
                current=adjustment()
                current.update(id='adj_'+uuid4().hex[:26],transaction_id=purchase['transaction_id'],
                    subscription_id=purchase['subscription_id'],customer_id=purchase['facts']['customer_id'],
                    created_at=iso(scalar('select clock_timestamp()')),updated_at=iso(scalar('select clock_timestamp()')))
                current['items'][0].update(item_id=purchase['line_id'],amount=str(part),totals={'subtotal':str(part),'tax':'0','total':str(part)})
                current['totals'].update(subtotal=str(part),tax='0',total=str(part),fee='0',earnings=str(part))
                deliver()
                p=authorized("select public.admin_preview_editorlm_refund('sandbox',%s,'cancel_unused')",(current['id'],))
                authorized("select public.admin_decide_editorlm_refund('sandbox',%s,'cancel_unused',%s,%s,%s)",
                    (current['id'],p['preview_sha256'],str(uuid4()),'Synthetic full financial refund'))
                refunds.append(deepcopy(current))
                if len(refunds)==1:reject(preview_sql,(purchase_id,),'renewal_payment_full_refund_required')
            reject(preview_sql,(purchase_id,),'adjustment_fresh_read_required')
            for current in refunds:fresh()
            proposed=authorized(preview_sql,(purchase_id,))
            assert proposed['amount_minor']==proposed['refund_minor']==str(amount) and len(proposed['proofs'])==2
            args=(purchase_id,proposed['preview_sha256'],str(uuid4()),'Verified full refund <reason>')
            with db.transaction(force_rollback=True):
                fresh()
                reject(resolve_sql,args,'renewal_payment_review_stale')
            with db.transaction(force_rollback=True):
                db.execute("create function editorlm_private.fail_renewal_resolution_audit_test() returns trigger language plpgsql as $$ begin if new.action like 'resolve_renewal_payment:%' then raise exception 'synthetic_renewal_resolution_audit_failure'; end if; return new; end $$")
                db.execute('create trigger zz_renewal_resolution_audit_test before insert on public.editorlm_admin_audit for each row execute function editorlm_private.fail_renewal_resolution_audit_test()')
                reject(resolve_sql,args,'synthetic_renewal_resolution_audit_failure')
                assert scalar('select count(*) from editorlm_private.renewal_payment_resolutions where purchase_id=%s',(purchase_id,))==0
                assert scalar('select resolved_at is null from public.editorlm_incidents where operation_key=%s',(incident_key,))
            # Real HTTP forms and AccountGateway, with only Auth/session and
            # transport replaced; every authorization/receipt uses actual SQL.
            rpc_map={
                'get_editorlm_admin_context':('select public.get_editorlm_admin_context()',()),
                'admin_get_editorlm_renewal_payment_queue':('select public.admin_get_editorlm_renewal_payment_queue(%s,%s,%s)',('p_environment','p_offset','p_limit')),
                'admin_preview_editorlm_renewal_payment_resolution':(preview_sql,('p_purchase',)),
                'admin_resolve_editorlm_renewal_payment':(resolve_sql,('p_purchase','p_preview_sha256','p_action_id','p_reason')),
                'admin_get_editorlm_renewal_payment_resolution_operation':('select public.admin_get_editorlm_renewal_payment_resolution_operation(%s,%s,%s,%s)',('p_purchase','p_preview_sha256','p_action_id','p_reason'))}
            calls=[]; lose=True
            def rpc(request):
                nonlocal lose
                name=request.url.path.rsplit('/',1)[-1]; body=json.loads(request.content)
                statement,keys=rpc_map[name]; assert set(body)==set(keys)
                calls.append(name)
                try:result=authorized(statement,tuple(body[k] for k in keys))
                except psycopg.Error as error:return httpx.Response(400,json={'message':error.diag.message_primary})
                if name=='admin_resolve_editorlm_renewal_payment' and lose:
                    lose=False
                    raise httpx.ReadTimeout('synthetic committed resolution reply lost')
                return httpx.Response(200,json=result)
            gateway=AccountGateway('http://127.0.0.1','sb_publishable_fixture',local_test=True,ledger_unit='microcredits',transport=httpx.MockTransport(rpc))
            context=SimpleNamespace(access_token='synthetic-access',user_id=admin,csrf='synthetic-csrf',locale='en')
            sessions=Mock(); sessions.read.return_value=context; sessions.csrf_matches.side_effect=lambda c,v:v==c.csrf
            app=FastAPI()
            for error in (AccountFault,BrowserFault):app.add_exception_handler(error,lambda request,error:HTMLResponse('denied',status_code=403))
            def page(title,message='',**kwargs):return HTMLResponse(title+message+kwargs.get('form',''),status_code=kwargs.get('status',200))
            origin='https://billing.example.invalid'
            register_renewal_payment_resolution(app,sessions,gateway,origin,page)
            with TestClient(app,base_url=origin,follow_redirects=False) as client:
                try:
                    fields={'csrf':context.csrf,'purchase_id':purchase_id,'reason':args[-1]}
                    p=client.post(PATH+'/preview',data=fields,headers={'origin':origin}); assert p.status_code==200,p.text
                    assert '&lt;reason&gt;' in p.text
                    fields={k:html.unescape(v) for k,v in hidden_fields(p).items()}|{'confirmed':'yes'}
                    for extra in ({'csrf':'wrong'},{'confirmed':'no'},{'extra':'forbidden'}):
                        assert client.post(PATH+'/resolve',data=fields|extra,headers={'origin':origin}).status_code==403
                    done=client.post(PATH+'/resolve',data=fields,headers={'origin':origin});assert done.status_code==200,done.text
                    assert calls.count('admin_resolve_editorlm_renewal_payment')==1
                    assert calls.count('admin_get_editorlm_renewal_payment_resolution_operation')==1
                    assert authorized(queue_sql)['total']==0 and financial_state()==before
                    assert scalar('select resolved_at is not null from public.editorlm_incidents where operation_key=%s',(incident_key,))
                    for statement in ('update editorlm_private.renewal_payment_resolutions set reason=reason',
                            'delete from editorlm_private.renewal_payment_resolutions',
                            'truncate editorlm_private.renewal_payment_resolutions'):
                        try:
                            with db.transaction():db.execute(statement)
                        except psycopg.Error as error:assert 'payment_evidence_immutable' in str(error),str(error)
                        else:raise AssertionError('resolution evidence was mutable')
                    # Same-time contradictory provider evidence must reopen the
                    # incident even though the earlier refund decisions persist.
                    with db.transaction(force_rollback=True):
                        current=deepcopy(refunds[0]);current['status']='reversed'
                        deliver()
                        assert authorized(queue_sql)['total']==1
                        assert scalar('select resolved_at is null from public.editorlm_incidents where operation_key=%s',(incident_key,))
                        reject(preview_sql,(purchase_id,),'renewal_payment_full_refund_required')
                        assert client.post(PATH+'/resolve',data=fields,headers={'origin':origin}).status_code==200
                        assert authorized(queue_sql)['total']==1 and financial_state()==before
                    # Later authoritative reversal reopens the same review.
                    current=deepcopy(refunds[0]); current.update(status='reversed',updated_at=iso(scalar('select clock_timestamp()')))
                    deliver()
                    assert authorized(queue_sql)['total']==1
                    assert scalar('select resolved_at is null from public.editorlm_incidents where operation_key=%s',(incident_key,))
                    reject(preview_sql,(purchase_id,),'renewal_payment_full_refund_required')
                    assert client.post(PATH+'/resolve',data=fields,headers={'origin':origin}).status_code==200
                    assert authorized(queue_sql)['total']==1,'historical receipt replay dismissed a reopened review'
                    assert financial_state()==before
                finally:gateway.close()
        finally:api.close()
    print('PASS full-refund renewal review uses fresh proof, MFA HTTP/SQL consent and durable receipts; partial coverage, stale views and audit failure cannot close it, while reversal reopens without rights')
