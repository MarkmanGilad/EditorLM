"""The visible addon review queue commits one MFA recheck through real HTTP/SQL."""
import html
import json
import secrets
from uuid import uuid4

import httpx
import psycopg
from fastapi.testclient import TestClient
from account_gateway import AccountGateway
from auth_provider import AuthSession
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserSessions
from email_signin import EmailSignIn
from test_auth import MemoryStore
from test_browser import BrowserProvider
from test_admin_web import hidden_fields
from web_app import create_app


def verify_addon_recheck_admin(db,owner,operation):
    administrator='bd000000-0000-4000-8000-000000000001';path='/admin/payment-addons'
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    def admin(statement,args=(),actor=administrator,aal='aal2'):
        with db.transaction():
            db.execute('set local role authenticated')
            db.execute("select set_config('request.jwt.claims',%s,true)",(json.dumps(dict(sub=actor,role='authenticated',aal=aal)),))
            result=scalar(statement,args);db.execute('reset role');return result
    def reject(statement,args,code,**claims):
        try:
            with db.transaction():admin(statement,args,**claims)
        except psycopg.Error as error:assert error.diag.message_primary==code,error.diag.message_primary
        else:raise AssertionError('addon review accepted '+code)
    queue='select public.admin_get_editorlm_addon_queue(%s,%s,%s)'
    apply='select public.admin_recheck_editorlm_addon(%s,%s,%s,%s)'
    operation_sql='select public.admin_get_editorlm_addon_review_operation(%s,%s,%s,%s)'
    listed=admin(queue,('sandbox',0,50));row=next(row for row in listed['rows'] if row['id']==operation)
    reject('select public.admin_preview_editorlm_addon_nonpayment(%s)',(operation,),'addon_nonpayment_fresh_read_required')
    for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
        assert not scalar("select has_table_privilege(%s,'editorlm_private.subscription_addon_reviews','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')",(role,))
        for signature in ('admin_get_editorlm_addon_queue(text,integer,integer)','admin_recheck_editorlm_addon(uuid,text,uuid,text)',
                'admin_get_editorlm_addon_review_operation(uuid,text,uuid,text)'):
            assert scalar("select has_function_privilege(%s,%s,'execute')",(role,'public.'+signature))==(role=='authenticated')
    args=(operation,row['event_id'],str(uuid4()),'Reviewed <addon> uncertainty')
    for statement,values in ((queue,('sandbox',0,50)),(apply,args),(operation_sql,args)):
        reject(statement,values,'admin_required',actor=owner)
        reject(statement,values,'admin_mfa_required',aal='aal1')
    with db.transaction(force_rollback=True):
        db.execute("create function editorlm_private.fail_addon_recheck_test() returns trigger language plpgsql as $$ begin if new.action like 'recheck_addon:%' then raise exception 'synthetic_addon_recheck_audit_failure'; end if; return new; end $$")
        db.execute('create trigger zz_addon_recheck_test before insert on public.editorlm_admin_audit for each row execute function editorlm_private.fail_addon_recheck_test()')
        reject(apply,args,'synthetic_addon_recheck_audit_failure')
        assert admin(operation_sql,args)=={'state':'not_confirmed'}
        assert admin(queue,('sandbox',0,50))==listed
    rpc_map={
        'get_editorlm_admin_context':('select public.get_editorlm_admin_context()',()),
        'admin_get_editorlm_addon_queue':(queue,('p_environment','p_offset','p_limit')),
        'admin_recheck_editorlm_addon':(apply,('p_id','p_expected_event','p_action_id','p_reason')),
        'admin_get_editorlm_addon_review_operation':(operation_sql,('p_id','p_expected_event','p_action_id','p_reason'))}
    calls=[];lose=True
    def rpc(request):
        nonlocal lose
        name=request.url.path.rsplit('/',1)[-1];body=json.loads(request.content);statement,keys=rpc_map[name]
        assert set(body)==set(keys);calls.append(name)
        result=admin(statement,tuple(body[key] for key in keys))
        if name=='admin_recheck_editorlm_addon' and lose:
            lose=False;raise httpx.ReadTimeout('synthetic addon recheck reply lost after commit')
        return httpx.Response(200,json=result)
    now=1000000;origin='https://app.editorlm.com'
    class Provider(BrowserProvider):
        def verified_user(self,token):return super().verified_user(token)|{'id':administrator}
    store=MemoryStore(lambda:now);provider=Provider();sessions=BrowserSessions(store,provider,clock=lambda:now)
    with store.transaction() as tx:cookie=sessions.issue(tx,AuthSession('addon-admin-probe','refresh',3600,administrator),'en')
    context=sessions.read(cookie)
    gateway=AccountGateway('http://127.0.0.1','sb_publishable_fixture',local_test=True,ledger_unit='microcredits',transport=httpx.MockTransport(rpc))
    try:
        with TestClient(create_app(EmailSignIn(store,provider,secrets.token_bytes(32),clock=lambda:now),origin,gateway),base_url=origin) as client:
            client.cookies.set(SESSION_COOKIE,cookie)
            response=client.get(path);assert response.status_code==200,response.text
            assert 'Pending add-on purchases' in response.text and path+'/nonpayment?' in response.text
            fields={key:html.unescape(value) for key,value in hidden_fields(response).items()}
            fields.update(reason=args[-1],confirmed='yes',action_id=args[2])
            for patch in ({'csrf':'bad'},{'confirmed':'no'},{'extra':'bad'}):
                assert client.post(path+'/recheck',data=fields|patch,headers={'origin':origin}).status_code!=200
            done=client.post(path+'/recheck',data=fields,headers={'origin':origin});assert done.status_code==200,done.text
            assert calls.count('admin_recheck_editorlm_addon')==1 and calls.count('admin_get_editorlm_addon_review_operation')==1
            receipt=admin(operation_sql,args)['result']
            assert receipt['outcome']=='queued'
            assert admin(apply,args)==receipt
            next_args=(operation,receipt['event_id'],str(uuid4()),'No duplicate addon scan')
            assert admin(apply,next_args)['outcome']=='already_scheduled'
            reject(apply,(operation,args[1],str(uuid4()),args[-1]),'addon_review_stale')
            assert scalar("select count(*) from editorlm_private.payment_events where event_id=%s",(receipt['event_id'],))==1
            assert scalar('select count(*) from editorlm_private.subscription_addon_payments where preparation_id=%s',(operation,))==0
            try:
                with db.transaction():db.execute('delete from editorlm_private.subscription_addon_reviews')
            except psycopg.Error as error:assert error.diag.message_primary=='payment_evidence_immutable',error.diag.message_primary
            else:raise AssertionError('addon recheck journal was mutable')
            return receipt['event_id']
    finally:gateway.close()
