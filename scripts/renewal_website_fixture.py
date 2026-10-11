"""Local HTTP/SQL fixture with real owner gateway, service and consent routes.

Only session identity, RPC transport, provider HTTP and legal-document registry
are synthetic. Every admission, preparation, consent and send uses real SQL.
"""
from contextlib import contextmanager,ExitStack
from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import Mock,patch

import httpx
import psycopg
from psycopg.types.json import Jsonb
from fastapi import FastAPI
from fastapi.responses import HTMLResponse
from fastapi.testclient import TestClient

from account_gateway import AccountGateway,AccountFault
from browser_sessions import BrowserFault
import legal_routes
from paddle_api import PaddleAPI
from purchase_configuration import PurchaseConfiguration,PurchaseDocument
from purchase_gateway import PurchaseGateway
from renewal_change_service import RenewalChangeService
from renewal_change_routes import register_renewal_changes


@contextmanager
def renewal_website(db,owner,configuration,policy,provider):
    from verify_subscription_upgrade import owner_call
    with ExitStack() as stack:
        folder=Path(stack.enter_context(TemporaryDirectory(prefix='editorlm-renewal-legal-')))
        documents=[];files={};approved={}
        for kind in ('terms','privacy'):
            version=policy[kind+'_version'];content=('<!doctype html><title>Synthetic '+kind+'</title>').encode()
            name=version+'.html';(folder/name).write_bytes(content);digest=sha256(content).hexdigest()
            files[version]=(name,'text/html');approved[version]=dict(kind=kind,sha256=digest)
            documents.append(PurchaseDocument(kind,version,digest))
        for name,value in (('LEGAL_ROOT',folder),('LEGAL_FILES',files),('SALES_LEGAL_DOCUMENTS',approved)):
            stack.enter_context(patch.object(legal_routes,name,value))
        config=PurchaseConfiguration(configuration.deployment,configuration.environment,tuple(documents))
        rpc_map={
            'get_editorlm_purchase_context':('select public.get_editorlm_purchase_context()',()),
            'get_editorlm_renewal_change':('select public.get_editorlm_renewal_change(%s)',('p_id',)),
            'get_editorlm_current_renewal_change':('select public.get_editorlm_current_renewal_change()',()),
            'prepare_editorlm_renewal_restore':('select public.prepare_editorlm_renewal_restore(%s,%s)',('p_parent','p_action_id')),
            'prepare_editorlm_renewal_replacement':('select public.prepare_editorlm_renewal_replacement(%s,%s,%s,%s)',('p_parent','p_price_id','p_revision','p_action_id')),
            'accept_editorlm_renewal_change':('select public.accept_editorlm_renewal_change(%s,%s,%s,%s,%s)',('p_id','p_action_id','p_quote_sha256','p_terms_version','p_privacy_version'))}
        faults={'prepare':False,'record':False};calls=[]
        def rpc(request):
            assert request.headers['authorization']=='Bearer synthetic-owner'
            name=request.url.path.rsplit('/',1)[-1];args=json.loads(request.content)
            statement,keys=rpc_map[name];assert set(args)==set(keys)
            calls.append(name)
            try:result=owner_call(db,owner,statement,tuple(args[k] for k in keys))
            except psycopg.Error as error:return httpx.Response(400,json={'message':error.diag.message_primary})
            if faults['prepare'] and name.startswith('prepare_editorlm_renewal_'):
                faults['prepare']=False
                raise httpx.ReadTimeout('synthetic committed preparation reply lost')
            # PostgREST represents an absent owner snapshot as JSON null;
            # httpx's json=None would instead construct an empty body.
            return httpx.Response(200,content=json.dumps(result),headers={'content-type':'application/json'})
        gateway=AccountGateway('http://127.0.0.1','sb_publishable_fixture',local_test=True,ledger_unit='microcredits',transport=httpx.MockTransport(rpc))
        stack.callback(gateway.close)
        class Store:
            ledger_unit='microcredits'
            def renewal_change(self,target,actor,operation,verb,data):
                assert target==configuration.target and actor==owner
                with db.transaction():
                    db.execute('set local role editorlm_account_web')
                    result=db.execute('select editorlm_web.renewal_change(%s,%s,%s,%s,%s)',
                        (Jsonb(target),actor,operation,verb,Jsonb(data))).fetchone()[0]
                    db.execute('reset role')
                if faults['record'] and verb=='record':
                    faults['record']=False
                    raise RuntimeError('synthetic committed send receipt reply lost')
                return result
        api=PaddleAPI(configuration,transport=httpx.MockTransport(provider));stack.callback(api.close)
        service=RenewalChangeService(Store(),PurchaseGateway(gateway,config,local_test=True),api)
        context=SimpleNamespace(access_token='synthetic-owner',user_id=owner,csrf='synthetic-csrf',locale='en')
        sessions=Mock();sessions.read.return_value=context;sessions.csrf_matches.side_effect=lambda c,v:v==c.csrf
        app=FastAPI()
        for error in (AccountFault,BrowserFault):app.add_exception_handler(error,lambda request,error:HTMLResponse('denied',status_code=403))
        def page(title,message='',**kwargs):return HTMLResponse(title+message+kwargs.get('form',''),status_code=kwargs.get('status',200))
        register_renewal_changes(app,sessions,service,configuration.deployment.web_origin,page)
        client=stack.enter_context(TestClient(app,base_url=configuration.deployment.web_origin,follow_redirects=False))
        yield client,context,faults,calls
