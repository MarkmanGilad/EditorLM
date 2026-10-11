"""Website purchase uses actual owner RPC, restricted SQL and synthetic Paddle."""
from copy import deepcopy
import json
from unittest.mock import Mock
from uuid import uuid4

from fastapi import FastAPI
from fastapi.responses import HTMLResponse
from fastapi.testclient import TestClient
import httpx
import psycopg
from psycopg.types.json import Jsonb

from account_gateway import AccountFault
from addon_change_routes import PATH, register_addon_changes
from addon_change_service import AddonChangeService
from browser_sessions import BrowserFault
from paddle_api import PaddleAPI
from paddle_payment import iso


def verify_addon_website_send(db, original, context, operation, financial):
    from verify_addon_preparation import preview_value
    before=financial()
    target=original.configuration.target
    origin=original.configuration.deployment.web_origin
    def scalar(sql,args=()):return db.execute(sql,args).fetchone()[0]
    for failure in (None,'permission','timeout','record','rejection','changed_quote','closed'):
        with db.transaction(force_rollback=True):
            calls=[];writes=[]
            pending=original.store.addon_change(target,context.user_id,operation,'context',{})
            sample=scalar('select clock_timestamp()')
            preview=preview_value(pending|dict(calculated_at=iso(sample)))
            current=deepcopy(preview);current['items'].pop()
            class Store:
                ledger_unit='microcredits'
                def addon_change(self,binding,actor,action,verb,data):
                    # The real website privilege boundary rejects widened
                    # command shapes and enforces owner/environment binding.
                    if failure=='changed_quote' and verb=='authorize':
                        data=data|dict(projection=data['projection']|dict(due_now_minor='999999'))
                    value=original.store.addon_change(binding,actor,action,verb,data)
                    if (failure=='permission' and verb=='authorize') or (failure=='record' and verb=='record'):
                        raise RuntimeError('synthetic committed reply lost')
                    return value
            def provider(request):
                nonlocal preview
                calls.append((request.method,request.url.path))
                if request.method=='GET':return httpx.Response(200,json=dict(data=current))
                if request.url.path.endswith('/preview'):
                    preview=preview_value(pending|dict(calculated_at=iso(scalar('select clock_timestamp()'))))
                    return httpx.Response(200,json=dict(data=preview))
                assert request.method=='PATCH' and request.url.path=='/subscriptions/'+pending['intent']['subscription_id']
                body=json.loads(request.content)
                saved=scalar('select request from editorlm_private.subscription_addon_sends where preparation_id=%s',(operation,))
                assert saved==body,'provider write must follow the committed exact permission'
                writes.append(body)
                if failure=='timeout':raise httpx.ReadTimeout('synthetic provider reply lost')
                if failure=='rejection':return httpx.Response(400,json=dict(error=dict(code='synthetic_decline')))
                return httpx.Response(200,json=dict(data=preview|dict(custom_data=body['custom_data'])))
            api=PaddleAPI(original.configuration,transport=httpx.MockTransport(provider))
            try:
                service=AddonChangeService(Store(),original.purchases,api)
                sessions=Mock();sessions.read.return_value=context
                sessions.csrf_matches.side_effect=lambda actor,value:value==actor.csrf
                app=FastAPI()
                for error in (AccountFault,BrowserFault):
                    app.add_exception_handler(error,lambda request,error:HTMLResponse('denied',status_code=403))
                def page(title,message='',**kwargs):
                    return HTMLResponse(title+message+kwargs.get('form',''),status_code=kwargs.get('status',200))
                register_addon_changes(app,sessions,service,origin,page)
                with TestClient(app,base_url=origin,follow_redirects=False) as client:
                    endpoint=PATH+'/'+operation+'/send'
                    response=client.get(PATH+'/'+operation)
                    db.execute('reset role')
                    assert response.status_code==200 and 'Purchase add-on' in response.text
                    assert not calls
                    if failure=='closed':db.execute('update public.embedding_service_config set checkout_enabled=false')
                    response=client.post(endpoint,data=dict(csrf=context.csrf),headers=dict(origin=origin))
                    db.execute('reset role')
                    assert response.status_code==(409 if failure in ('changed_quote','closed') else 303),(failure,response.status_code,response.text)
                    expected='accepted' if failure in ('changed_quote','closed') else 'rejected' if failure in ('permission','rejection') else 'uncertain' if failure=='timeout' else 'observed'
                    assert scalar('select state from editorlm_private.subscription_addon_preparations where id=%s',(operation,))==expected
                    assert len(writes)==(0 if failure in ('permission','changed_quote','closed') else 1)
                    if expected!='accepted':
                        prior=list(calls)
                        for _ in range(2):
                            response=client.post(endpoint,data=dict(csrf=context.csrf),headers=dict(origin=origin))
                            db.execute('reset role')
                            assert response.status_code==303
                        assert calls==prior,'retry must not preview or send again after a durable dispatch'
                        response=client.get(PATH+'/'+operation)
                        db.execute('reset role')
                        assert '/send' not in response.text and 'Payment is confirmed.' not in response.text
                    assert financial()==before
                    assert scalar('select count(*) from editorlm_private.settled_purchases where kind=\'addon\'')==0
            finally:api.close()
    # The only newly exposed verbs retain strict shape, owner and environment
    # checks. No direct private-function privileges were added.
    for actor,binding,data,code in (
        (str(uuid4()),target,{},'request_not_allowed'),
        (context.user_id,target|dict(project_ref='wrong'),{},'purchase_environment_mismatch'),
        (context.user_id,target,dict(extra=True),'addon_change_invalid')):
        try:
            with db.transaction():
                db.execute('set local role editorlm_account_web')
                scalar('select editorlm_web.addon_change(%s,%s,%s,\'authorize\',%s)',(Jsonb(binding),actor,operation,Jsonb(data)))
        except psycopg.Error as error:assert error.diag.message_primary==code,error.diag.message_primary
        else:raise AssertionError('website authority widened')
    assert financial()==before
    print('PASS addon website purchase commits exact permission before one synthetic send, rejects changed quotes and closed checkout, recovers lost replies without resend and grants no premature access')
