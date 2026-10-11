"""Bounded trial tests; synthetic identities, no network or provider charges."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
import uuid

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'gateway/ocr-service'))
from trial_policy import TrialPolicy, AccountAuthority, CONSENT_VERSION, LIMIT
from service import Fault, Service
from app import Application

def uid(): return str(uuid.uuid4())
class Authority:
    def authenticate(self, token): return token
    def authorize(self, token): pass
class Provider:
    def __init__(self): self.calls=0
    def submit(self,*args): self.calls+=1; return uid()

class TrialTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name);self.owner=uid();self.other=uid()
        self.db=self.root/'trial.sqlite'
        self.policy=self.policy_for(self.owner)
    def policy_for(self, owner):
        p=TrialPolicy(self.db,[self.owner,self.other],Authority(),enabled=True)
        p.authenticate(owner)
        return p
    def accept(self,p,owner): p.consent(owner,CONSENT_VERSION)
    def test_consent_is_required_before_upload_and_not_granted_by_install(self):
        with self.assertRaisesRegex(Fault,'consent_required'): self.policy.admit(self.owner)
        self.accept(self.policy,self.owner);self.policy.admit(self.owner)
        self.assertFalse(self.policy.status(self.other)['consented'])
        with self.assertRaises(Fault): self.policy.authenticate(uid())
    def test_account_allowance_survives_workspace_rebuild_and_reconsent(self):
        self.accept(self.policy,self.owner)
        for _ in range(62): self.policy.reserve(self.owner,uid(),16)
        job=uid();self.policy.reserve(self.owner,job,8);self.policy.before_submit(self.owner,job)
        p=self.policy_for(self.owner);self.accept(p,self.owner)
        p.reserve(self.owner,job,8);p.capture(self.owner,job,8);p.capture(self.owner,job,8)
        self.assertEqual(p.status(self.owner)['used'],1000)
        with self.assertRaisesRegex(Fault,'allowance_required'): p.reserve(self.owner,uid(),1)
        other=self.policy_for(self.other);self.accept(other,self.other);other.reserve(self.other,uid(),16)
        self.assertEqual(other.status(self.other)['remaining'],984)
    def test_explicit_account_limit_preserves_usage_and_other_accounts(self):
        self.accept(self.policy,self.owner)
        for _ in range(62): self.policy.reserve(self.owner,uid(),16)
        job=uid();self.policy.reserve(self.owner,job,8)
        self.policy.before_submit(self.owner,job);self.policy.capture(self.owner,job,8)
        p=TrialPolicy(self.db,[self.owner,self.other],Authority(),enabled=True,
                      account_limits={self.owner:10000})
        p.authenticate(self.owner)
        self.assertEqual(p.status(self.owner)['used'],1000)
        self.assertEqual(p.status(self.owner)['remaining'],9000)
        p.reserve(self.owner,job,8)
        self.assertEqual(p.status(self.owner)['used'],1000)
        p.reserve(self.owner,uid(),16)
        self.assertEqual(p.status(self.owner)['used'],1016)
        self.assertEqual(p.status(self.other)['limit'],1000)
        self.assertFalse(p.status(self.other)['consented'])
        for _ in range(561): p.reserve(self.owner,uid(),16)
        p.reserve(self.owner,uid(),8)
        self.assertEqual(p.status(self.owner)['used'],10000)
        with self.assertRaisesRegex(Fault,'allowance_required'): p.reserve(self.owner,uid(),1)

    def test_account_limit_config_rejects_invalid_or_unlisted_grants(self):
        for value in [[], {uid():10000}, {self.owner:True}, {self.owner:0},
                      {self.owner:-1}, {self.owner:1.5}, {self.owner:'10000'}]:
            with self.assertRaises(ValueError):
                TrialPolicy(self.db,[self.owner],Authority(),enabled=True,account_limits=value)

    def test_concurrent_reservations_cannot_exceed_the_cap(self):
        self.accept(self.policy,self.owner)
        for _ in range(62): self.policy.reserve(self.owner,uid(),16)
        def reserve(_):
            p=self.policy_for(self.owner)
            try: p.reserve(self.owner,uid(),8);return True
            except Fault: return False
        with ThreadPoolExecutor(max_workers=4) as pool: results=list(pool.map(reserve,range(4)))
        self.assertEqual(sum(results),1);self.assertEqual(self.policy.status(self.owner)['used'],LIMIT)
    def test_only_pre_submit_failure_restores_allowance(self):
        self.accept(self.policy,self.owner)
        a,b=uid(),uid();self.policy.reserve(self.owner,a,16);self.policy.release(self.owner,a)
        self.assertEqual(self.policy.status(self.owner)['used'],0)
        self.policy.reserve(self.owner,b,16);self.policy.before_submit(self.owner,b);self.policy.release(self.owner,b)
        self.assertEqual(self.policy.status(self.owner)['used'],16)
        with self.assertRaises(Fault): self.policy.capture(self.other,b,16)
    def test_provider_is_not_called_when_trial_is_exhausted(self):
        self.accept(self.policy,self.owner)
        for _ in range(62): self.policy.reserve(self.owner,uid(),16)
        self.policy.reserve(self.owner,uid(),8)
        provider=Provider();svc=Service(self.root/'jobs.sqlite',provider,self.policy)
        with self.assertRaises(Fault): svc.submit(self.owner,uid(),b'data',hashlib.sha256(b'data').hexdigest(),1,'application/pdf')
        self.assertEqual(provider.calls,0)
    def test_quota_denied_job_resumes_after_grant_once_with_same_identity(self):
        self.accept(self.policy,self.owner)
        for _ in range(62): self.policy.reserve(self.owner,uid(),16)
        self.policy.reserve(self.owner,uid(),8)
        provider=Provider();provider.poll=lambda _: {'status':'running'}
        svc=Service(self.root/'jobs.sqlite',provider,self.policy)
        job=uid();data=b'data';sha=hashlib.sha256(data).hexdigest()
        for _ in range(2):
            with self.assertRaisesRegex(Fault,'allowance_required'):
                svc.submit(self.owner,job,data,sha,16,'application/pdf')
        self.assertEqual(provider.calls,0)
        with self.assertRaisesRegex(Fault,'request_invalid'):
            svc.submit(self.other,job,data,sha,16,'application/pdf')
        p=TrialPolicy(self.db,[self.owner,self.other],Authority(),enabled=True,
                      account_limits={self.owner:10000})
        resumed=Service(self.root/'jobs.sqlite',provider,p)
        def submit(_):
            p.authenticate(self.owner)
            return resumed.submit(self.owner,job,data,sha,16,'application/pdf')
        with ThreadPoolExecutor(max_workers=4) as pool:
            replies=list(pool.map(submit,range(4)))
        self.assertTrue(all(r['status']=='running' for r in replies))
        self.assertEqual(provider.calls,1)
        self.assertEqual(p.status(self.owner)['used'],1016)
        self.assertEqual(resumed.owned(self.owner,job)['id'],job)

    def test_quota_recovery_never_revives_provider_or_uncertain_work(self):
        self.accept(self.policy,self.owner)
        provider=Provider();svc=Service(self.root/'jobs.sqlite',provider,self.policy)
        data=b'data';sha=hashlib.sha256(data).hexdigest()
        for state,failure,provider_id,receipt in [
            ('failed','azure_ocr_provider_failed',None,None),
            ('failed','azure_ocr_allowance_required',uid(),None),
            ('failed','azure_ocr_allowance_required',None,'a'*64),
            ('submission_unknown','azure_ocr_submission_unknown',None,None)]:
            job=uid();svc.submit(self.owner,job,data,sha,1,'application/pdf')
            svc.update(job,state=state,failure=failure,provider_id=provider_id,receipt=receipt)
            calls=provider.calls
            with self.assertRaises(Fault):svc.submit(self.owner,job,data,sha,1,'application/pdf')
            self.assertEqual(provider.calls,calls)

    def test_consent_http_is_bounded_authenticated_and_versioned(self):
        app=Application(self.root/'jobs.sqlite',Provider(),self.policy)
        def request(path,method,body=b'',token=None):
            env=dict(PATH_INFO=path,REQUEST_METHOD=method,HTTP_AUTHORIZATION='Bearer '+(token or self.owner),CONTENT_TYPE='application/json',CONTENT_LENGTH=str(len(body)))
            env['wsgi.input']=io.BytesIO(body);headers=[]
            raw=b''.join(app(env,lambda status,h:headers.append(status)))
            return headers[0],json.loads(raw)
        self.assertFalse(request('/v1/trial/status','GET')[1]['consented'])
        self.assertTrue(request('/v1/trial/consent','POST',json.dumps(dict(version=CONSENT_VERSION)).encode())[1]['consented'])
        self.assertTrue(request('/v1/trial/consent','POST',b'{"version":"wrong"}')[0].startswith('409'))
        self.assertTrue(request('/v1/trial/status','GET',token=uid())[0].startswith('403'))
        self.assertTrue(request('/v1/trial/consent','POST',b'x'*257)[0].startswith('400'))




class AuthorityTests(unittest.TestCase):
    def test_verified_identity_and_existing_non_metering_entitlement_rpc(self):
        owner=uid();calls=[];replies=[(200,dict(id=owner,email_confirmed_at="verified")),(200,"allowed")]
        class Connection:
            def __init__(self,host,timeout): self.host=host;self.closed=False
            def request(self,method,path,body,headers): calls.append((self.host,method,path,body,headers))
            def getresponse(self):
                status,value=replies.pop(0)
                class Reply:
                    def read(self,limit): return json.dumps(value).encode()
                r=Reply();r.status=status;return r
            def close(self):self.closed=True
        authority=AccountAuthority('https://synthetic.supabase.co','synthetic-public-key',Connection)
        self.assertEqual(authority.authenticate('synthetic-token'),owner);authority.authorize('synthetic-token')
        self.assertEqual(calls[1][2],'/rest/v1/rpc/authorize_capability_transport_request')
        self.assertEqual(calls[0][4]['Authorization'],'Bearer synthetic-token')
        for status,value in [(302,{}),(500,{'private':'never surfaced'}),(200,{'id':owner}), (200,'x'*131073)]:
            replies[:]=[(status,value)]
            with self.assertRaises(Fault) as raised: authority.authenticate('synthetic-token')
            self.assertNotIn('private',str(raised.exception))
        for origin in ['http://synthetic.supabase.co','https://synthetic.supabase.co/else','https://synthetic.supabase.co.evil.test']:
            with self.assertRaises(ValueError):AccountAuthority(origin,'key')


class RuntimeTests(unittest.TestCase):
    def test_identity_uses_only_imds_and_refreshes_before_expiry(self):
        from trial_runtime import ManagedIdentity
        calls=[];now=[1000];responses=[{'access_token':'one','expires_on':'1500'},{'access_token':'two','expires_on':'2000'}]
        class Connection:
            def __init__(self,host,timeout):self.host=host
            def request(self,method,path,headers):calls.append((self.host,method,path,headers))
            def getresponse(self):
                value=responses.pop(0)
                class Reply:
                    status=200
                    def read(self,limit):return json.dumps(value).encode()
                return Reply()
            def close(self):pass
        credential=ManagedIdentity(Connection,lambda:now[0])
        self.assertEqual(credential(),{'Authorization':'Bearer one'})
        self.assertEqual(credential(),{'Authorization':'Bearer one'});self.assertEqual(len(calls),1)
        now[0]=1450;self.assertEqual(credential(),{'Authorization':'Bearer two'})
        self.assertEqual(calls[0][0],'169.254.169.254');self.assertEqual(calls[0][3],{'Metadata':'true'})
        responses[:]=[{'access_token':'private bad token','expires_on':'3000'}];now[0]=1950
        with self.assertRaisesRegex(Fault,'^azure_ocr_unavailable$'):credential()

if __name__=='__main__': unittest.main()
