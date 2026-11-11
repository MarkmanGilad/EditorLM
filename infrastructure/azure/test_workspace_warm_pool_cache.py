"""Real signed cache reuse, immutable slot release and no owner credential grant."""
from copy import deepcopy
import json
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import test_workspace_billing_release as release_fixture
import test_workspace_warm_pool_contract as warm_fixture
from cloud_release_contract import ReleaseError
from workspace_target import target
from workspace_warm_pool_cache import WarmCache, script, PREFIX, release_pointer
from workspace_warm_pool_cache_guest import prepare_cache, prepare_browser
from workspace_warm_pool_contract import slot_intent
from workspace_warm_pool_guest import GuestReadiness, PREFIX as READY
from workspace_warm_pool_runtime import compose


class WarmCacheTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):release_fixture.ReleaseTests.setUpClass()

    def setUp(self):
        self.f=release_fixture.ReleaseTests('runTest');self.f.setUp();self.addCleanup(self.f.doCleanups)
        self.i=self.f.i;self.root=self.i.s.f.root
        self.selected=self.f.broker._checked(self.f.pointer,None)
        self.config=dict(self.i.s.release_configuration,channel='sandbox')
        self.identity=Mock()

    def cache(self,pointer=None):
        return prepare_cache(pointer or self.f.pointer,self.config,self.i.delivery,root=self.root,
            identity=self.identity,session=self.i.http)

    def test_real_signed_bytes_are_reused_without_http_or_user_file_changes(self):
        trust=self.cache()
        self.assertEqual(trust,self.selected['trust'])
        self.assertGreater(self.i.http.get.call_count,0)
        self.i.http.get.reset_mock()
        self.assertEqual(self.cache(),trust)
        self.i.http.get.assert_not_called()
        self.i.personal_unchanged()
        self.assertGreaterEqual(self.identity.call_count,5)

    def test_corrupt_cache_is_not_ready_and_retry_repairs_only_signed_bytes(self):
        self.cache()
        artifact=next((self.root/'.release-cache').glob('*.artifact'))
        expected=artifact.read_bytes();artifact.write_bytes(b'corrupt')
        self.i.http.get.reset_mock()
        self.cache()
        self.assertEqual(artifact.read_bytes(),expected)
        self.assertGreater(self.i.http.get.call_count,0)
        self.i.personal_unchanged()

    def test_wrong_operator_pointer_and_identity_change_never_report_ready(self):
        self.cache()
        with self.assertRaises(ReleaseError):self.cache(dict(self.f.pointer,manifestSha256='0'*64))
        self.identity.side_effect=ValueError('owner appeared')
        self.i.http.get.reset_mock()
        with self.assertRaisesRegex(ValueError,'owner appeared'):self.cache()
        self.i.http.get.assert_not_called()

    def test_control_dispatch_binds_receipt_and_uses_only_read_only_immutable_links(self):
        f=warm_fixture.WarmContractTests('runTest');f.setUp()
        f.config.update(warmPoolRelease=self.f.pointer,releaseBroker=self.i.s.release_configuration)
        intent=slot_intent(f.config,warm_fixture.SLOT,100);challenge='c'*64
        receipt=dict(schemaVersion=1,slotId=intent['slotId'],azureVmId=warm_fixture.SLOT,
            challenge=challenge,manifestSha256=self.f.pointer['manifestSha256'],state='software-cached',
            browserReceiptSha256='b'*64)
        azure=SimpleNamespace(scope=target(f.config).scope,command=Mock(return_value=PREFIX+json.dumps(receipt)))
        check=Mock(return_value=self.selected)
        cache=WarmCache(f.config,azure,storage=self.f.storage,check=check)
        self.assertEqual(cache(intent,warm_fixture.SLOT,challenge),receipt)
        check.assert_called_once_with(f.config['releaseBroker'],None,self.f.pointer)
        generated=azure.command.call_args.args[1]
        compile(generated.split("<<'EDITORLM_CACHE_SCRIPT'\n",1)[1].rsplit('EDITORLM_CACHE_SCRIPT',1)[0],'<cache>','exec')
        for call in self.f.storage.read_link.call_args_list:
            self.assertEqual(call.args[1],300)
            self.assertTrue(call.args[0].startswith(('artifacts/','manifests/','keyrings/')))
        for change in ({'manifestSha256':'0'*64},{'challenge':'a'*64},{'schemaVersion':True},{'state':'running'},
                       {'browserReceiptSha256':None},{'browserReceiptSha256':'unverified'}):
            azure.command.return_value=PREFIX+json.dumps(receipt|change)
            with self.assertRaises(ReleaseError):cache(intent,warm_fixture.SLOT,challenge)
        azure.command.return_value=PREFIX+json.dumps(receipt)+'\n'+PREFIX+json.dumps(receipt)
        with self.assertRaises(ReleaseError):cache(intent,warm_fixture.SLOT,challenge)
        self.assertNotIn('sig=',json.dumps(intent))

    def test_standby_overlay_preparation_shares_the_dispatch_and_always_revokes_its_grant(self):
        f=warm_fixture.WarmContractTests('runTest');f.setUp()
        f.config.update(warmPoolRelease=self.f.pointer,releaseBroker=self.i.s.release_configuration)
        intent=slot_intent(f.config,warm_fixture.SLOT,100);challenge='c'*64
        receipt=dict(schemaVersion=1,slotId=intent['slotId'],azureVmId=warm_fixture.SLOT,
            challenge=challenge,manifestSha256=self.f.pointer['manifestSha256'],state='software-cached',
            browserReceiptSha256='b'*64)
        azure=SimpleNamespace(scope=target(f.config).scope,
            command=Mock(return_value=PREFIX+json.dumps(receipt)+'\nEDITORLM_WARM_OVERLAY=prepared'))
        overlay=dict(issue=Mock(return_value='n'*43),revoke=Mock(),assets=Path('assets'),overlayHash='d'*64,
                     origin=target(f.config).control_origin)
        cache=WarmCache(f.config,azure,storage=self.f.storage,check=Mock(return_value=self.selected),overlay=overlay)
        with patch('workspace_bootstrap.warm_overlay_script',return_value='echo EDITORLM_WARM_OVERLAY=present\n') as build:
            self.assertEqual(cache(intent,warm_fixture.SLOT,challenge),receipt)
        build.assert_called_once_with(Path('assets'),'d'*64,'n'*43,control_origin=overlay['origin'])
        self.assertEqual(azure.command.call_count,1)
        generated=azure.command.call_args.args[1]
        self.assertLess(generated.index('EDITORLM_CACHE_SCRIPT'),generated.index('echo EDITORLM_WARM_OVERLAY=present'))
        overlay['revoke'].assert_called_once_with('n'*43)
        self.assertEqual(cache.overlay_state,'prepared')
        # With the readiness probe, preparation sits between both fence checks.
        fenced=READY+json.dumps(dict(schemaVersion=1,slotId=intent['slotId'],azureVmId=warm_fixture.SLOT,
            challenge=challenge,state='fenced-ready'))
        azure.command.return_value=fenced+'\n'+PREFIX+json.dumps(receipt)+'\nEDITORLM_WARM_OVERLAY=present\n'+fenced
        with patch('workspace_bootstrap.warm_overlay_script',return_value='echo OVERLAY_STEP\n'):
            self.assertEqual(cache(intent,warm_fixture.SLOT,challenge,probe='echo PROBE'),receipt)
        generated=azure.command.call_args.args[1]
        self.assertTrue(generated.startswith('echo PROBE\n') and generated.endswith('\necho PROBE'))
        self.assertLess(generated.index('EDITORLM_CACHE_SCRIPT'),generated.index('OVERLAY_STEP'))
        self.assertEqual(overlay['revoke'].call_count,2)
        # A failed dispatch still revokes; a broken builder never blocks readiness.
        azure.command.side_effect=TimeoutError()
        with patch('workspace_bootstrap.warm_overlay_script',return_value=''):
            with self.assertRaises(TimeoutError):cache(intent,warm_fixture.SLOT,challenge)
        self.assertEqual(overlay['revoke'].call_count,3)
        azure.command.side_effect=None;azure.command.return_value=PREFIX+json.dumps(receipt)
        with patch('workspace_bootstrap.warm_overlay_script',side_effect=ValueError('invalid')):
            self.assertEqual(cache(intent,warm_fixture.SLOT,challenge),receipt)
        self.assertNotIn('EDITORLM_WARM_OVERLAY',azure.command.call_args.args[1])
        self.assertEqual(overlay['revoke'].call_count,4)
        self.assertIsNone(cache.overlay_state)

    def test_enabled_runtime_cannot_start_with_os_only_policy(self):
        f=warm_fixture.WarmContractTests('runTest');f.setUp()
        with self.assertRaisesRegex(ReleaseError,'warm_cache_pointer_invalid'):
            compose(SimpleNamespace(configuration=f.config),clock=lambda:100)

    def test_pointer_tampering_is_rejected_before_execution(self):
        for change in ({'highestSequence':True},{'manifestBlob':'channels/sandbox.json'},
                       {'keyringBlobSha256':'http://elsewhere'},{'extra':'ignored'}):
            with self.assertRaises(ReleaseError):release_pointer(self.f.pointer|change)

    def test_guest_ready_requires_cache_and_rechecks_fence_afterwards(self):
        f=warm_fixture.WarmContractTests('runTest');f.setUp()
        f.config.update(warmPoolRelease=self.f.pointer,releaseBroker=self.i.s.release_configuration)
        intent=slot_intent(f.config,warm_fixture.SLOT,100);challenge='c'*64
        receipt=dict(schemaVersion=1,slotId=intent['slotId'],azureVmId=warm_fixture.SLOT,challenge=challenge,state='fenced-ready')
        azure=SimpleNamespace(scope=target(f.config).scope,command=Mock(return_value=READY+json.dumps(receipt)))
        guest=GuestReadiness(f.config,azure)
        guest.cache=WarmCache(f.config,azure,storage=self.f.storage,check=Mock(return_value=self.selected))
        cached=dict(schemaVersion=1,slotId=intent['slotId'],azureVmId=warm_fixture.SLOT,challenge=challenge,
            state='software-cached',manifestSha256=self.f.pointer['manifestSha256'],browserReceiptSha256='b'*64)
        good=READY+json.dumps(receipt)+'\n'+PREFIX+json.dumps(cached)+'\n'+READY+json.dumps(receipt)
        azure.command.return_value=good
        self.assertEqual(guest(intent,warm_fixture.SLOT,challenge),receipt|dict(manifestSha256=self.f.pointer['manifestSha256']))
        self.assertEqual(azure.command.call_count,1)
        azure.command.return_value=READY+json.dumps(receipt)+'\n'+PREFIX+json.dumps(cached)
        self.assertIsNone(guest(intent,warm_fixture.SLOT,challenge))
        azure.command.side_effect=TimeoutError()
        self.assertIsNone(guest(intent,warm_fixture.SLOT,challenge))

    def test_browser_install_and_verify_each_recheck_anonymous_identity(self):
        receipt=dict(schemaVersion=1,state='browser-activity-ready',receiptSha256='b'*64)
        events=[]
        def run(args,**kwargs):
            events.append(args[-2])
            return SimpleNamespace(stdout=json.dumps(receipt).encode())
        with patch('workspace_warm_pool_cache_guest.subprocess.run',side_effect=run):
            self.assertEqual(prepare_browser(lambda:events.append('identity')),receipt)
        self.assertEqual(events,['identity','--install','identity','--verify','identity'])

    def test_browser_failure_or_owner_appearance_cannot_emit_ready(self):
        with patch('workspace_warm_pool_cache_guest.subprocess.run',side_effect=RuntimeError('patch failed')):
            with self.assertRaises(RuntimeError):prepare_browser(Mock())
        identity=Mock(side_effect=[None,ValueError('owner appeared')])
        with patch('workspace_warm_pool_cache_guest.subprocess.run') as run:
            with self.assertRaises(ValueError):prepare_browser(identity)
            self.assertEqual(run.call_count,1)


if __name__=='__main__':unittest.main()
