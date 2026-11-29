import unittest
from types import SimpleNamespace
from unittest.mock import Mock

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from browser_sessions import BrowserFault
from transcription_consent_routes import register_transcription_consent
from test_account_deployment import TARGET, USER
from web_app import page


class TranscriptionConsentTests(unittest.TestCase):
    def test_form_requires_origin_csrf_provider_and_explicit_choice(self):
        context = SimpleNamespace(user_id=USER,access_token='local-test',csrf='example-csrf',
                                  email='user@example.invalid',locale='he')
        sessions = SimpleNamespace(read=Mock(return_value=context), csrf_matches=lambda ctx,value:ctx.csrf==value)
        rpc = Mock(return_value={'balanceUnit':'microcredits','providers':{
            name:dict(enabled=True,consented=False,microcreditsPerMinute='1000000',policy='audio-v1:'+name+':1')
            for name in ('openai','azure')}})
        app = FastAPI()
        @app.exception_handler(BrowserFault)
        async def rejected(request,error): return JSONResponse({},403)
        register_transcription_consent(app,sessions,SimpleNamespace(deployment=TARGET,_rpc=rpc),TARGET.web_origin,page)
        with TestClient(app,base_url=TARGET.web_origin,follow_redirects=False) as client:
            path = '/account/transcription-consent'
            response = client.get(path)
            self.assertEqual(response.status_code,200)
            self.assertEqual(response.text.count('type="checkbox"'),2)
            self.assertNotIn('checked',response.text)
            rpc.assert_called_once_with('get_editorlm_transcription_status',context.access_token,{})
            form = dict(provider='azure',policy='audio-v1:azure:1',csrf=context.csrf,consent='yes')
            headers = {'Origin':TARGET.web_origin}
            for edit in ({'csrf':'wrong'},{'consent':'no'},{'provider':'other'},{'account_id':USER}):
                self.assertEqual(client.post(path,data=form|edit,headers=headers).status_code,403)
            self.assertEqual(client.post(path,data=form).status_code,403)
            self.assertEqual(rpc.call_count,1)
            rpc.return_value = dict(accepted=True,provider='azure',policy=form['policy'])
            self.assertEqual(client.post(path,data=form,headers=headers).status_code,303)
            rpc.assert_called_with('accept_editorlm_transcription_consent',context.access_token,
                                   dict(p_provider='azure',p_policy=form['policy']))
