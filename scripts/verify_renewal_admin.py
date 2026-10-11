"""MFA HTTP/SQL rechecks of uncertain deferred changes, entirely local."""
from copy import deepcopy
import html
import json
import re
from types import SimpleNamespace
from uuid import uuid4

import httpx
import psycopg
from fastapi import FastAPI
from fastapi.responses import HTMLResponse
from fastapi.testclient import TestClient
from psycopg import sql

from account_gateway import AccountFault
from browser_sessions import BrowserFault
from paddle_api import PaddleAPI
from payment_worker import PaymentWorker
from renewal_change_admin import RenewalChangeAdmin
from renewal_change_admin_routes import PATH, register_renewal_change_admin_routes


ADMIN='bd000000-0000-4000-8000-000000000001'


def verify_renewal_admin(db,pending,response,store_factory,configuration,financial_state):
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    with db.transaction(force_rollback=True):
        before=financial_state()
        calls=[]; correct=False
        def provider(request):
            assert request.method=='GET' and request.url.path=='/subscriptions/'+pending['intent']['subscription_id']
            calls.append(request.method)
            value=deepcopy(response)
            if not correct:value['custom_data']={}
            return httpx.Response(200,json={'data':value})
        api=PaddleAPI(configuration,transport=httpx.MockTransport(provider))
        store=store_factory(); store.lose=False
        worker=PaymentWorker(store,api)
        try:
            assert worker.process_one()=='attention',store.last_error
            event=store.job['event_id']
            assert scalar('select state from editorlm_private.renewal_change_preparations where id=%s',(pending['id'],))=='uncertain'
            identity={'actor':ADMIN,'aal':'aal2','lose':False}
            def manage(name,args):
                assert name in ('get_editorlm_admin_context','admin_get_editorlm_renewal_change_queue',
                    'admin_recheck_editorlm_renewal_change','admin_get_editorlm_renewal_change_review_operation')
                with db.transaction():
                    db.execute('set local role authenticated')
                    db.execute("select set_config('request.jwt.claims',%s,true)",
                        (json.dumps({'sub':identity['actor'],'role':'authenticated','aal':identity['aal']}),))
                    statement=sql.SQL('select public.{}({})').format(sql.Identifier(name),
                        sql.SQL(',').join(sql.SQL('{} => %s').format(sql.Identifier(key)) for key in args))
                    value=scalar(statement,list(args.values()))
                    db.execute('reset role')
                return value
            class Gateway:
                ledger_unit='microcredits'
                def admin_context(self,token):
                    return self._rpc('get_editorlm_admin_context',token,{})['mfa_required']
                def _rpc(self,name,token,args):
                    assert token=='synthetic-admin'
                    try:value=manage(name,args)
                    except psycopg.Error as error:raise AccountFault(error.diag.message_primary) from None
                    if name=='admin_recheck_editorlm_renewal_change' and identity['lose']:
                        raise AccountFault('account_service_unavailable')
                    return value
            gateway=Gateway(); admin=RenewalChangeAdmin(gateway)
            for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
                for signature in ('admin_get_editorlm_renewal_change_queue(text,integer,integer)',
                    'admin_recheck_editorlm_renewal_change(uuid,text,uuid,text)',
                    'admin_get_editorlm_renewal_change_review_operation(uuid,text,uuid,text)'):
                    assert scalar("select has_function_privilege(%s,%s,'EXECUTE')",(role,'public.'+signature)) is (role=='authenticated')
                assert not scalar("select has_table_privilege(%s,'editorlm_private.renewal_change_reviews','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')",(role,))
            selected=next(row for row in admin.list('synthetic-admin','sandbox')['rows'] if row['id']==pending['id'])
            assert selected['event_id']==event and selected['event_state']=='attention' and selected['review'] is None
            assert admin.list('synthetic-admin','live')['rows']==[]
            assert admin.list('synthetic-admin','sandbox',50)['rows']==[]
            action=str(uuid4()); reason='Provider support responded; read again <safely>'
            args={'p_id':pending['id'],'p_expected_event':event,'p_action_id':action,'p_reason':reason}
            for actor,aal,expected in ((pending['intent']['account_id'],'aal2','admin_required'),(ADMIN,'aal1','admin_mfa_required')):
                identity.update(actor=actor,aal=aal)
                for name,values in (('admin_get_editorlm_renewal_change_queue',{'p_environment':'sandbox','p_offset':0,'p_limit':50}),
                    ('admin_recheck_editorlm_renewal_change',args),('admin_get_editorlm_renewal_change_review_operation',args)):
                    try:gateway._rpc(name,'synthetic-admin',values)
                    except AccountFault as error:assert error.code==expected,error.code
                    else:raise AssertionError('non-MFA operator accepted')
            identity.update(actor=ADMIN,aal='aal2')
            count=scalar('select count(*) from editorlm_private.payment_events')
            with db.transaction(force_rollback=True):
                db.execute("create function editorlm_private.fail_renewal_review_test() returns trigger language plpgsql as $$ begin raise exception 'synthetic_renewal_review_failure'; end $$")
                db.execute('create trigger zz_renewal_review_test before insert on public.editorlm_admin_audit for each row execute function editorlm_private.fail_renewal_review_test()')
                try:gateway._rpc('admin_recheck_editorlm_renewal_change','synthetic-admin',args)
                except AccountFault as error:assert error.code=='synthetic_renewal_review_failure',error.code
                else:raise AssertionError('late audit failure accepted')
                assert scalar('select count(*) from editorlm_private.payment_events')==count
                assert scalar('select count(*) from editorlm_private.renewal_change_reviews where preparation_id=%s',(pending['id'],))==0
            context=SimpleNamespace(access_token='synthetic-admin',csrf='synthetic-csrf',locale='en')
            class Sessions:
                def read(self,cookie):return context
                def csrf_matches(self,context,value):return context.csrf==value
            app=FastAPI()
            for fault in (AccountFault,BrowserFault):
                app.add_exception_handler(fault,lambda request,error:HTMLResponse('denied',status_code=403))
            def page(title,message='',**kwargs):return HTMLResponse(title+message+kwargs.get('form',''),status_code=kwargs.get('status',200))
            origin=configuration.target['account_origin']
            register_renewal_change_admin_routes(app,Sessions(),gateway,origin,page)
            with TestClient(app,base_url=origin,follow_redirects=False) as client:
                queue=client.get(PATH)
                assert queue.status_code==200 and pending['id'] in queue.text,queue.text
                values={key:html.unescape(value) for key,value in re.findall(r'<input type="hidden" name="([^"]+)" value="([^"]*)"',queue.text)}
                values.update(action_id=action,reason=reason,confirmed='yes')
                post=lambda data:client.post(PATH+'/recheck',data=data,headers={'origin':origin})
                assert post(values|{'csrf':'wrong'}).status_code==403
                assert post(values|{'environment':'live'}).status_code==403
                assert post(values|{'confirmed':'no'}).status_code==403
                assert scalar('select count(*) from editorlm_private.payment_events')==count
                identity['lose']=True
                result=post(values)
                assert result.status_code==200 and 'Recheck queued' in result.text,result.text
                identity['lose']=False
                assert post(values).status_code==200
                assert scalar('select count(*) from editorlm_private.payment_events')==count+1
                assert post(values|{'reason':'changed'}).status_code==409
                assert post(values|{'action_id':str(uuid4())}).status_code==409
                queued=next(row for row in admin.list('synthetic-admin','sandbox')['rows'] if row['id']==pending['id'])
                assert queued['event_id']=='renewal_change_admin_'+action and queued['review']['reason']==reason
                duplicate=admin.apply('synthetic-admin',pending['id'],queued['event_id'],str(uuid4()),reason)
                assert duplicate['outcome']=='already_scheduled'
                try:
                    with db.transaction():
                        db.execute('delete from editorlm_private.renewal_change_reviews where action_id=%s',(action,))
                except psycopg.Error as error:assert 'immutable' in str(error),str(error)
                else:raise AssertionError('operator review evidence was deleted')
                assert financial_state()==before
                assert scalar('select state from editorlm_private.renewal_change_preparations where id=%s',(pending['id'],))=='uncertain'
                assert scalar('select count(*) from editorlm_private.renewal_change_confirmations where preparation_id=%s',(pending['id'],))==0
                correct=True
                assert worker.process_one()=='subscription_updated',store.last_error
                assert scalar('select state from editorlm_private.renewal_change_preparations where id=%s',(pending['id'],))=='scheduled'
                assert admin.list('synthetic-admin','sandbox')['rows']==[]
                assert post(values).status_code==200,'lost action receipt must survive eventual confirmation'
                final=admin.apply('synthetic-admin',pending['id'],queued['event_id'],str(uuid4()),reason)
                assert final['outcome']=='no_longer_pending'
                assert scalar('select count(*) from editorlm_private.payment_events')==count+1
                assert financial_state()[0]==before[0] and financial_state()[4]==before[4]
                assert calls==['GET','GET','GET'],'operator recheck sent a mutation or bypassed authoritative reads'
        finally:
            api.close()
    print('PASS MFA deferred-change HTTP/SQL recheck survives late audit failure and lost replies, queues once and only worker GET can confirm without money or another send')
