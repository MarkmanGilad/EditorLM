"""Exact signed failure recovery is distinct from old-manifest installation."""
from copy import deepcopy
import unittest

import test_cloud_release as fixtures
from cloud_release_contract import ReleaseError, verify_failure_recovery, verify_release


class RecoveryAuthorizationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):fixtures.SignedReleaseTests.setUpClass()

    def setUp(self):
        self.f=fixtures.SignedReleaseTests();self.f.setUp();self.addCleanup(self.f.tearDown)
        self.previous_raw=self.f.sign(self.f.manifest)
        _,self.previous_state=self.verify(self.previous_raw)
        self.reference={'releaseId':self.f.manifest['releaseId'],'sequence':1,
                        'manifestSha256':self.previous_state['manifestSha256']}
        self.failed=deepcopy(self.f.manifest)
        self.failed.update(sequence=2,releaseId='failed-update',failureRecovery={
            'mode':'restore-verified-previous','previousReleases':[self.reference]})
        self.failed_raw=self.f.sign(self.failed)
        _,self.failed_state=self.verify(self.failed_raw,state=self.previous_state)

    def verify(self,raw,**options):
        return verify_release(raw,self.f.keyring,self.f.anchor['public'],fixtures.NODE,
                              channel='sandbox',base=fixtures.BASE,**options)

    def proof(self,**changes):
        options=dict(channel='sandbox',base=fixtures.BASE,failed_state=self.failed_state,
                     previous_state=self.previous_state)
        options.update(changes)
        return verify_failure_recovery(self.failed_raw,self.f.keyring,self.previous_raw,self.f.keyring,
            self.f.anchor['public'],fixtures.NODE,**options)

    def test_exact_signed_recovery_does_not_lower_floor_or_allow_normal_replay(self):
        before=deepcopy((self.failed_state,self.previous_state))
        previous,proof=self.proof()
        self.assertEqual(previous,self.f.manifest)
        self.assertEqual(proof['restored'],{'releaseId':self.f.manifest['releaseId'],'trust':self.previous_state})
        self.assertEqual(proof['failed'],{'releaseId':'failed-update','trust':self.failed_state})
        self.assertEqual((self.failed_state,self.previous_state),before)
        with self.assertRaisesRegex(ReleaseError,'release_replay'):
            self.verify(self.previous_raw,state=self.failed_state)

    def test_missing_or_different_previous_authorization_is_refused(self):
        for policy in (None,{'mode':'restore-verified-previous','previousReleases':[dict(self.reference,manifestSha256='a'*64)]}):
            candidate=deepcopy(self.failed)
            if policy is None:candidate.pop('failureRecovery')
            else:candidate['failureRecovery']=policy
            self.failed_raw=self.f.sign(candidate);_,self.failed_state=self.verify(self.failed_raw)
            with self.assertRaisesRegex(ReleaseError,'recovery_not_authorized'):self.proof()

    def test_policy_refuses_wildcards_duplicates_future_sequences_and_unknown_modes(self):
        variants=[{'mode':'anything','previousReleases':[self.reference]},
                  {'mode':'restore-verified-previous','previousReleases':[]},
                  {'mode':'restore-verified-previous','previousReleases':[self.reference,self.reference]}]
        for key,value in (('manifestSha256','*'),('releaseId','failed-update'),('sequence',2),('sequence',True)):
            variants.append({'mode':'restore-verified-previous','previousReleases':[dict(self.reference,**{key:value})]})
        variants.append({'mode':'restore-verified-previous','previousReleases':[self.reference]*33})
        for policy in variants:
            with self.subTest(policy=policy),self.assertRaises(ReleaseError):
                self.verify(self.f.sign(dict(self.failed,failureRecovery=policy)))

    def test_both_protected_receipts_must_match_exact_verified_content(self):
        for key in ('failed_state','previous_state'):
            changed=deepcopy(getattr(self,key));changed['manifestSha256']='a'*64
            with self.subTest(key=key),self.assertRaises(ReleaseError):self.proof(**{key:changed})
        changed=deepcopy(self.f.manifest);changed['releaseId']='substituted-previous'
        self.previous_raw=self.f.sign(changed)
        with self.assertRaisesRegex(ReleaseError,'sequence_conflict'):self.proof()

    def test_malformed_protected_receipts_are_not_equal_by_python_coercion(self):
        for target in ('failed_state','previous_state'):
            for field,value in (('keyringVersion',True),('highestSequence',True),('keyringSha256','invalid')):
                changed=deepcopy(getattr(self,target));changed[field]=value
                with self.subTest(target=target,field=field),self.assertRaisesRegex(ReleaseError,'recovery_binding_invalid'):
                    self.proof(**{target:changed})

    def test_policy_is_signed_and_cannot_be_added_to_an_existing_envelope(self):
        import base64,json
        envelope=json.loads(self.failed_raw)
        payload=json.loads(base64.b64decode(envelope['payload']))
        payload['failureRecovery']['previousReleases'][0]['manifestSha256']='b'*64
        envelope['payload']=base64.b64encode(json.dumps(payload).encode()).decode()
        self.failed_raw=json.dumps(envelope).encode()
        with self.assertRaisesRegex(ReleaseError,'signature_invalid'):self.proof()

    def test_same_version_keyring_substitution_is_not_recovery_authority(self):
        ring=deepcopy(self.f.ring);ring['keys'][0]['notAfter']-=1
        changed_ring=self.f.sign(ring,self.f.anchor)
        _,changed_state=verify_release(self.failed_raw,changed_ring,self.f.anchor['public'],fixtures.NODE,
            channel='sandbox',base=fixtures.BASE)
        with self.assertRaisesRegex(ReleaseError,'keyring_conflict'):
            verify_failure_recovery(self.failed_raw,changed_ring,self.previous_raw,self.f.keyring,
                self.f.anchor['public'],fixtures.NODE,channel='sandbox',base=fixtures.BASE,
                failed_state=changed_state,previous_state=self.previous_state)


if __name__=='__main__':unittest.main()
