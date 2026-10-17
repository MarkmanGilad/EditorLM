"""Explicit, isolated trial runtime; one instance with durable metadata databases."""
import http.client
import json
import os
from pathlib import Path
import threading
import time
from app import Application
from azure import Azure
from service import Fault
from trial_policy import AccountAuthority, TrialPolicy

class ManagedIdentity:
    def __init__(self, connection=http.client.HTTPConnection, clock=time.time):
        self.connection,self.clock=connection,clock
        self.lock=threading.Lock();self.token=None;self.expires=0
    def __call__(self):
        with self.lock:
            if self.token and self.expires > self.clock()+120:
                return {'Authorization':'Bearer '+self.token}
            c=self.connection('169.254.169.254',timeout=10)
            try:
                c.request('GET','/metadata/identity/oauth2/token?api-version=2018-02-01&resource=https%3A%2F%2Fcognitiveservices.azure.com%2F',headers={'Metadata':'true'})
                r=c.getresponse();raw=r.read(65537)
                if r.status!=200 or len(raw)>65536:raise ValueError()
                v=json.loads(raw);token=v['access_token'];expires=int(v['expires_on'])
                if not isinstance(token,str) or not token or any(c.isspace() for c in token) or expires<=self.clock()+120:raise ValueError()
                self.token,self.expires=token,expires
                return {'Authorization':'Bearer '+token}
            except Exception:raise Fault('azure_ocr_unavailable',503) from None
            finally:c.close()

def create_app():
    config_path=Path(os.environ['EDITORLM_OCR_TRIAL_CONFIG'])
    config=json.loads(config_path.read_text())
    if config.get('mode') not in ('account-trial-1000','shared-tokens-50') or config.get('region')!='northeurope':
        raise ValueError('Explicit approved trial mode and region required')
    state=Path(config['stateDirectory'])
    if not state.is_absolute() or not state.is_dir():raise ValueError('Persistent state directory required')
    authority=AccountAuthority(config['accountOrigin'],config['publishableKey'])
    policy=TrialPolicy(state/'trial.sqlite',config.get('accounts',[]),authority,enabled=True,
                       account_limits=config.get('accountPageLimits'),
                       historical_only=config['mode']=='shared-tokens-50')
    if config['mode']=='shared-tokens-50':
        from token_policy import TokenAuthority, TokenPolicy
        policy=TokenPolicy(authority,TokenAuthority(authority,config['workerKey']),policy)
    return Application(state/'jobs.sqlite',Azure(config['azureEndpoint'],ManagedIdentity()),policy)
