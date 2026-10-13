"""Offline token policy/lifecycle acceptance; no provider calls or user data."""
import hashlib
from pathlib import Path
import sys
import tempfile
import unittest
import uuid
from types import SimpleNamespace
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'gateway/ocr-service'))
from service import Service,Fault
from trial_policy import TrialPolicy,CONSENT_VERSION
from token_policy import TokenPolicy,PRICE_VERSION

def uid():return str(uuid.uuid4())

class TokenTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name);self.owner=uid();self.old=uid();self.actions=[];self.approved=True
        self.identity=SimpleNamespace(authenticate=lambda token:self.owner,authorize=lambda token:None)
        self.trial=TrialPolicy(self.root/'trial.sqlite',[self.old],self.identity,enabled=True)
        self.ledger=SimpleNamespace(status=lambda token:dict(allowed=True,remainingTokens=500000),
            approved=lambda token:self.approved,action=self.action)
        self.policy=TokenPolicy(self.identity,self.ledger,self.trial)
        self.policy.authenticate('verified')
    def action(self,owner,job,action,pages=None):
        self.actions.append((owner,job,action,pages))
        return dict(state='reserved',dispatched=True,chargedTokens=pages*50 if pages else 0)
    def test_new_verified_account_uses_shared_balance_without_enrollment_or_popup(self):
        self.assertNotIn(self.owner,self.trial.accounts)
        self.assertEqual(self.policy.status(self.owner)['remaining'],10000)
        self.policy.reserve(self.owner,uid(),16)
        self.assertEqual(self.actions[-1][2:],('reserve',16))
    def test_missing_onboarding_consent_or_wrong_account_blocks_before_reservation(self):
        self.approved=False
        with self.assertRaisesRegex(Fault,'consent_required'):self.policy.reserve(self.owner,uid(),1)
        self.assertEqual(self.actions,[])
        with self.assertRaisesRegex(Fault,'consent_required'):self.policy.consent(self.owner,CONSENT_VERSION)
        with self.assertRaisesRegex(Fault,'authentication_required'):self.policy.status(self.old)
    def test_historical_trial_receipt_remains_uncharged(self):
        job=uid()
        with self.trial.db() as db:db.execute('INSERT INTO trial_pages VALUES(?,?,?,?,?,?)',(job,self.old,2,'reserved',1,0))
        self.policy.capture(self.old,job,2)
        self.assertEqual(self.actions,[])
        with self.trial.db() as db:self.assertEqual(db.execute('SELECT state FROM trial_pages WHERE job=?',(job,)).fetchone()[0],'completed')
    def test_lost_billing_dispatch_response_retries_without_uncertain_provider_submission(self):
        calls=[];job=uid();attempts=0
        provider=SimpleNamespace(submit=lambda *args:calls.append(True) or uid())
        service=Service(self.root/'jobs.sqlite',provider,self.policy)
        original=self.ledger.action
        def action(owner,job,verb,pages=None):
            nonlocal attempts
            if verb=='dispatch':
                attempts+=1
                if attempts==1:raise Fault('azure_ocr_unavailable',503)
            return original(owner,job,verb,pages)
        self.ledger.action=action
        args=(self.owner,job,b'fixture',hashlib.sha256(b'fixture').hexdigest(),1,'application/pdf')
        with self.assertRaisesRegex(Fault,'unavailable'):service.submit(*args)
        self.assertEqual(calls,[]);self.assertEqual(service.owned(self.owner,job)['state'],'reserving')
        self.assertEqual(service.submit(*args)['status'],'running');self.assertEqual(len(calls),1)
    def test_definite_pre_submit_denial_never_calls_provider_and_releases_hold(self):
        provider=SimpleNamespace(submit=lambda *args:self.fail('provider must not run'))
        service=Service(self.root/'jobs.sqlite',provider,self.policy);job=uid()
        original=self.ledger.action
        def action(owner,job,verb,pages=None):
            if verb=='dispatch':raise Fault('azure_ocr_allowance_required',403)
            return original(owner,job,verb,pages)
        self.ledger.action=action
        with self.assertRaises(Fault):service.submit(self.owner,job,b'x',hashlib.sha256(b'x').hexdigest(),1,'application/pdf')
        self.assertEqual(service.owned(self.owner,job)['state'],'failed')
        self.assertEqual(self.actions[-1][2],'release')

if __name__=='__main__':unittest.main()
