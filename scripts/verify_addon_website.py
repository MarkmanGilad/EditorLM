"""HTTP acceptance with the real add-on gateway/service and disposable SQL."""
from html import unescape
import re
from unittest.mock import Mock

from fastapi import FastAPI
from fastapi.responses import HTMLResponse
from fastapi.testclient import TestClient

from account_gateway import AccountFault
from addon_change_routes import PATH, register_addon_changes
from browser_sessions import BrowserFault


def verify_addon_website(db, service, context, operation, price, *, financial, before, calls):
    sessions=Mock()
    sessions.read.return_value=context
    sessions.csrf_matches.side_effect=lambda current, value:value==current.csrf
    app=FastAPI()
    for error in (AccountFault, BrowserFault):
        app.add_exception_handler(error,lambda request,error:HTMLResponse('denied',status_code=403))
    def page(title,message='',**kwargs):
        return HTMLResponse(title+message+kwargs.get('form',''),status_code=kwargs.get('status',200))
    origin=service.configuration.deployment.web_origin
    register_addon_changes(app,sessions,service,origin,page)
    with TestClient(app,base_url=origin,follow_redirects=False) as client:
        def post(path,fields,*,expected=303):
            response=client.post(PATH+path,data=dict(csrf=context.csrf,**fields),headers={'origin':origin})
            db.execute('reset role')
            assert response.status_code==expected,(response.status_code,response.text)
            return response
        def get():
            response=client.get(PATH+'/'+operation)
            db.execute('reset role')
            assert response.status_code==200,response.text
            return response
        # The SQL fixture deliberately loses the committed quote reply once.
        fields=dict(operation_id=operation,price_id=price,price_revision='1')
        current=client.get(PATH)
        db.execute('reset role')
        assert current.status_code==303 and current.headers['location']==PATH+'/'+operation
        post('/prepare',fields)
        assert len(calls)==2
        post('/prepare',fields)
        post('/'+operation+'/preview',{})
        assert len(calls)==2,'reloading a persisted quote must not call the provider'
        response=get()
        assert 'Total subscription renewal price' in response.text
        assert 'This add-on does not include extra credits.' in response.text
        assert context.access_token not in response.text
        forms=re.findall(r'<form method="post" action="([^"]+)">(.*?)</form>',response.text,re.S)
        consent_form=next(body for action,body in forms if action==PATH+'/'+operation+'/confirm')
        consent={name:unescape(value) for name,value in re.findall(r'<input type="hidden" name="([^"]+)" value="([^"]*)"',consent_form)}
        assert consent.pop('csrf')==context.csrf
        post('/'+operation+'/confirm',consent,expected=403)
        post('/'+operation+'/confirm',consent|dict(consent='no'),expected=403)
        post('/'+operation+'/confirm',consent|dict(consent='yes',amount_minor='1'),expected=403)
        post('/'+operation+'/confirm',consent|dict(consent='yes',quote_sha256='0'*64),expected=409)
        consent['consent']='yes'
        post('/'+operation+'/confirm',consent)
        post('/'+operation+'/confirm',consent)
        assert 'has not been purchased or activated' in get().text
        assert 'name="consent"' not in get().text
        from verify_addon_website_send import verify_addon_website_send
        verify_addon_website_send(db,service,context,operation,financial)
        post('/'+operation+'/cancel',{})
        post('/'+operation+'/confirm',consent)
        assert 'This preparation was cancelled.' in get().text
        catalog=client.get(PATH)
        db.execute('reset role')
        assert catalog.status_code==200 and 'Choose an add-on' in catalog.text
        assert 'name="price_id" value="'+price+'"' in catalog.text
        assert 'name="price_revision" value="1"' in catalog.text
        assert len(calls)==2 and financial()==before
    print('PASS add-on HTTP review preserves one quote and consent, rejects forged forms, and never charges or grants rights')
