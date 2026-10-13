"""Signed retention composed with synthetic admission/identity boundaries."""
import base64
from copy import deepcopy
import json
from pathlib import Path
import re
import tempfile
import unittest
from unittest.mock import Mock,patch

from cloud_release_contract import ReleaseError
from cloud_release_installer import locked,save_json
from cloud_release_retention import expected_installation
import test_cloud_retention as fixtures
import test_cloud_release as signed
import workspace_billing_cleanup as guest
from workspace_billing_software import installation_script

BOOT='01234567-89ab-cdef-0123-456789abcdef'
NEW_BOOT='11234567-89ab-cdef-0123-456789abcdef'
USER='22234567-89ab-cdef-0123-456789abcdef'
WORKSPACE='33234567-89ab-cdef-0123-456789abcdef'


class GuestCleanupTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):fixtures.RetentionTests.setUpClass()

    def setUp(self):
        self.r=fixtures.RetentionTests();self.r.setUp();self.addCleanup(self.r.doCleanups)
        self.f=self.r.f;selected=self.r.inspect()
        self.expected=expected_installation(self.r.manifests[-1],selected['current']['trust'],1)
        self.expected.update(nonce='a'*64,vmId=USER,diskBinding={'userId':USER,'workspaceId':WORKSPACE})
        self.configuration={'trustAnchor':self.f.anchor['public'],'node':signed.NODE,'base':signed.BASE}
        self.activation=self.f.base/'activation';self.runtime=self.f.base/'runtime';self.permit=self.f.base/'run/permit'
        self.activation.mkdir(mode=0o700);self.permit.parent.mkdir(mode=0o700)
        self.boot=BOOT;self.now=100;self.quiet=Mock(return_value=True);self.identity=Mock();self.health=Mock(return_value=True)
        self.claim={'releaseId':self.expected['releaseId'],'trust':self.expected['trust'],'bootId':BOOT,
            'binding':{'generation':1,'userId':USER,'workspaceId':WORKSPACE}}
        save_json(self.permit,self.claim);save_json(self.activation/'state.json',{'phase':'active','claim':self.claim})
        self.args=dict(root=self.f.root,home=self.f.home,state=self.f.state,runtime=self.runtime,activation=self.activation,
            identity=self.identity,boot=lambda:self.boot)
        self.personal={str(p):p.read_bytes() for p in self.f.home.rglob('*') if p.is_file() and not p.is_symlink()}

    def observe(self):
        with patch('cloud_release_retention.observation_clock',return_value=(self.boot,self.now*1000000000)):
            return guest.observe_running(self.expected,self.configuration,60,permit=self.permit,health=self.health,**self.args)

    def closed(self):
        if self.permit.exists():raise ReleaseError('bootstrap_admission_open')
        return False

    def maintain(self,recover=False):
        with patch('cloud_release_cleanup.observation_clock',return_value=(self.boot,self.now*1000000000)),patch(
                'cloud_release_cleanup.inspect_references',return_value={'status':'clear'}):
            return guest.maintain_stopped(self.expected,self.configuration,60,closed=self.closed,quiet=self.quiet,
                health=self.health,recover=recover,**self.args)

    def observed(self):
        self.observe();self.now=160;self.observe()

    def test_signed_installation_pins_extensions_inside_rollback_metadata(self):
        import hashlib
        registry=self.f.home/'.local/share/code-server/extensions/extensions.json'
        rows=json.loads(registry.read_bytes())
        selected={c['extensionId'] for c in self.expected['components'] if 'extensionId' in c}
        for row in rows:
            if row.get('identifier',{}).get('id','').lower() in selected:
                self.assertIs(row.get('metadata',{}).get('pinned'),True)
        journal=json.loads(self.r.journal().read_bytes())
        self.assertEqual(journal['afterMetadata'][str(registry)],hashlib.sha256(registry.read_bytes()).hexdigest())
        self.observed();self.permit.unlink();self.boot=NEW_BOOT;self.now=1
        self.assertEqual(self.maintain()['phase'],'complete')
        self.assertEqual(self.r.inspect()['candidateDirectories'],[])

    def test_running_observation_never_closes_admission_or_changes_user_files(self):
        before=self.permit.read_bytes();result=self.observe()
        self.assertEqual(result['observation']['reason'],'observation_window_pending')
        import hashlib
        self.assertEqual(result['observationRecordSha256'],hashlib.sha256(self.r.observation_path().read_bytes()).hexdigest())
        selection={k:v for k,v in result.items() if k not in ('observation','references','bootId','selectionSha256','observationRecordSha256')}
        self.assertEqual(result['selectionSha256'],hashlib.sha256(json.dumps(selection,sort_keys=True,separators=(',',':')).encode()).hexdigest())
        self.assertEqual(self.permit.read_bytes(),before)
        self.quiet.assert_not_called()
        for name,data in self.personal.items():self.assertEqual(Path(name).read_bytes(),data)

    def test_wrong_account_or_activation_phase_cannot_record_observation(self):
        self.expected['diskBinding']['userId']=NEW_BOOT
        with self.assertRaisesRegex(ReleaseError,'activation_changed'):self.observe()
        self.expected['diskBinding']['userId']=USER
        save_json(self.activation/'state.json',{'phase':'prepared','claim':self.claim})
        with self.assertRaisesRegex(ReleaseError,'activation_changed'):self.observe()
        self.assertFalse(self.r.observation_path().exists());self.health.assert_not_called()

    def test_health_failure_clears_completed_evidence_without_touching_permit(self):
        self.observed();self.health.return_value=False
        self.assertEqual(self.observe()['observation']['reason'],'health_unverified')
        self.assertTrue(self.permit.exists())

    def test_cleanup_refuses_open_permit_unknown_user_work_and_wrong_identity(self):
        self.observed()
        with self.assertRaisesRegex(ReleaseError,'admission_open'):self.maintain()
        self.permit.unlink();self.quiet.return_value=None
        with self.assertRaisesRegex(ReleaseError,'user_work_present'):self.maintain()
        self.quiet.return_value=True;self.identity.side_effect=ValueError('wrong VM')
        with self.assertRaisesRegex(ValueError,'wrong VM'):self.maintain()
        self.assertFalse((self.r.journal().parent/'cleanup-current.json').exists())

    def test_completed_observation_cleans_at_normal_wake_under_both_runtime_locks(self):
        self.observed();self.permit.unlink();self.boot=NEW_BOOT;self.now=1
        def health():
            for root in (self.activation,self.runtime):
                with self.assertRaisesRegex(ReleaseError,'update_locked'):
                    with locked(root):pass
            return True
        self.health.side_effect=health
        self.assertEqual(self.maintain()['phase'],'complete')
        self.assertFalse(self.permit.exists());self.assertEqual(self.r.inspect()['candidateDirectories'],[])
        for name,data in self.personal.items():self.assertEqual(Path(name).read_bytes(),data)

    def test_boot_change_or_new_process_revokes_barrier(self):
        self.permit.unlink()
        with guest.stopped_barrier(self.expected,runtime=self.runtime,activation=self.activation,
                identity=self.identity,closed=self.closed,quiet=self.quiet,boot=lambda:self.boot) as guard:
            self.assertTrue(guard());self.boot=NEW_BOOT
            with self.assertRaisesRegex(ReleaseError,'boot_changed'):guard()
            self.boot=BOOT;self.quiet.return_value=False
            with self.assertRaisesRegex(ReleaseError,'user_work_present'):guard()

    def test_pending_cleanup_cannot_be_observed_as_healthy_active_release(self):
        save_json(self.r.journal().parent/'cleanup-current.json',{'schemaVersion':1,'kind':'signed-software-cleanup','phase':'prepared'})
        with self.assertRaisesRegex(ReleaseError,'cleanup_recovery_required'):self.observe()
        self.health.assert_not_called()

    def cycle_request(self):
        self.observe();self.now=160;value=self.observe()
        return {'operationId':'1'*32,'observation':{k:value[k] for k in ('selectionSha256','observationRecordSha256','bootId')}}

    def cycle(self,request):
        with patch('cloud_release_cleanup.observation_clock',return_value=(self.boot,self.now*1000000000)),patch(
                'cloud_release_cleanup.inspect_references',return_value={'status':'clear'}):
            return guest.cleanup_cycle(self.expected,self.configuration,60,request,closed=self.closed,
                quiet=self.quiet,health=self.health,**self.args)

    def test_cycle_recovers_lost_success_with_same_durable_receipt(self):
        request=self.cycle_request();self.permit.unlink();self.boot=NEW_BOOT;self.now=1
        first=self.cycle(request);second=self.cycle(request)
        self.assertEqual(first['phase'],'complete');self.assertEqual(first['directoriesRemoved'],1)
        self.assertEqual(first['receipt'],second['receipt']);self.assertEqual(second['directoriesRemoved'],1)
        self.assertEqual(second['operationId'],request['operationId'])
        self.assertFalse(self.permit.exists())
        for name,data in self.personal.items():self.assertEqual(Path(name).read_bytes(),data)

    def test_cycle_rejects_changed_exported_evidence_and_same_boot_before_cleanup(self):
        request=self.cycle_request();self.permit.unlink()
        with self.assertRaisesRegex(ReleaseError,'requires_new_boot'):self.cycle(request)
        self.boot=NEW_BOOT;self.now=1
        for field in ('selectionSha256','observationRecordSha256'):
            invalid=deepcopy(request);invalid['observation'][field]='0'*64
            with self.assertRaisesRegex(ReleaseError,'evidence_changed'):self.cycle(invalid)
        self.assertFalse((self.r.journal().parent/'cleanup-current.json').exists())
        self.assertEqual(len(self.r.inspect()['candidateDirectories']),1)

    def test_cycle_crash_after_commit_recovers_exact_operation(self):
        request=self.cycle_request();self.permit.unlink();self.boot=NEW_BOOT;self.now=1
        with patch('cloud_release_cleanup.forward',side_effect=KeyboardInterrupt):
            with self.assertRaises(KeyboardInterrupt):self.cycle(request)
        other=deepcopy(request);other['operationId']='2'*32
        with self.assertRaisesRegex(ReleaseError,'recovery_required'):self.cycle(other)
        self.assertEqual(self.cycle(request)['phase'],'complete')
        self.assertEqual(self.r.inspect()['candidateDirectories'],[])

    def test_completed_cycle_receipt_corruption_is_not_silently_recreated(self):
        request=self.cycle_request();self.permit.unlink();self.boot=NEW_BOOT;self.now=1
        result=self.cycle(request)
        receipt=self.r.journal().parent/'cleanup-history'/result['receipt'];receipt.write_bytes(b'{}')
        with self.assertRaisesRegex(ReleaseError,'history_conflict'):self.cycle(request)
        self.assertEqual(receipt.read_bytes(),b'{}')

    def attempt(self,request):
        return guest.cleanup_cycle_attempt(self.expected,self.configuration,60,request,closed=self.closed,
            quiet=self.quiet,health=self.health,**self.args)

    def test_user_activity_defers_only_before_this_operation_mutates_software(self):
        request=self.cycle_request();self.permit.unlink();self.boot=NEW_BOOT;self.now=1
        self.quiet.return_value=False
        result=self.attempt(request);self.assertEqual(result['phase'],'deferred')
        self.assertEqual(result['reason'],'retention_guest_user_work_present')
        self.assertFalse((self.r.journal().parent/'cleanup-current.json').exists())
        self.quiet.return_value=True
        with patch('cloud_release_cleanup.forward',side_effect=KeyboardInterrupt):
            with self.assertRaises(KeyboardInterrupt):self.cycle(request)
        self.quiet.return_value=False
        with self.assertRaisesRegex(ReleaseError,'cleanup_recovery_required'):self.attempt(request)

    def test_recovery_keeps_admission_closed_and_returns_verified_state(self):
        self.observed();self.permit.unlink()
        with patch('cloud_release_cleanup.forward',side_effect=KeyboardInterrupt):
            with self.assertRaises(KeyboardInterrupt):self.maintain()
        self.assertEqual(self.maintain(recover=True)['phase'],'complete')
        self.assertFalse(self.permit.exists())


class QuietProcessTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.proc=Path(self.temp.name)
        (self.proc/'1').mkdir();(self.proc/'1/status').write_text('Name: fixture\nUid:\t0\t0\t0\t0\n')

    def test_only_verified_system_uids_are_quiet(self):
        self.assertTrue(guest.quiet_user_processes(proc=self.proc))
        for uid in (1000,65534):
            (self.proc/'1/status').write_text('Uid: 0 '+str(uid)+' 0 0\n')
            self.assertFalse(guest.quiet_user_processes(proc=self.proc))

    def test_missing_invalid_or_oversized_metadata_is_unknown(self):
        for text in ('Name: no uid','Uid: 0 0 x 0','Uid: 0 0 0 0\nUid: 0 0 0 0','x'*65537):
            (self.proc/'1/status').write_text(text)
            self.assertFalse(guest.quiet_user_processes(proc=self.proc))
        (self.proc/'1/status').unlink();self.assertFalse(guest.quiet_user_processes(proc=self.proc))


class CleanupTransportTests(unittest.TestCase):
    def test_transport_hashes_every_new_module_and_never_embeds_download_credentials(self):
        expected={'generation':1,'releaseId':'fixture'};configuration={'trustAnchor':'public','base':{}}
        for action in ('observe','cleanup','cleanup_recover','cleanup_cycle'):
            script=installation_script(expected,configuration,{},action=action,observation_seconds=60,
                cleanup_request={'operationId':'a'*32,'observation':{}} if action=='cleanup_cycle' else None)
            body=script.split("<<'EDITORLM_SIGNED_INSTALL'\n",1)[1].rsplit('\nEDITORLM_SIGNED_INSTALL',1)[0]
            compile(body,'<retention-guest>','exec')
            payload=json.loads(base64.b64decode(re.findall(r"base64.b64decode\('([^']+)'\)",script)[0]))
            self.assertEqual(payload['delivery'],{});self.assertEqual(payload['observationSeconds'],60)
            self.assertTrue({'cloud_release_retention.py','cloud_release_references.py','cloud_release_cleanup.py',
                'workspace_billing_cleanup.py','workspace_billing_activation_guest.py'}<=set(payload['hashes']))
            self.assertIn('from workspace_billing_cleanup import '+action+'_guest',script)

    def test_invalid_modes_or_missing_policy_cannot_generate_transport(self):
        for options in ({'action':'cleanup'},{'action':'cleanup','observation_seconds':False},
                        {'action':'cleanup','observation_seconds':60,'prepared':True},
                        {'action':'install','observation_seconds':60}):
            with self.assertRaisesRegex(ReleaseError,'retention_guest_policy_invalid'):
                installation_script({}, {'trustAnchor':'public','base':{}},{},**options)
        with self.assertRaisesRegex(ReleaseError,'retention_guest_policy_invalid'):
            installation_script({}, {'trustAnchor':'public','base':{}},{'secret':'unnecessary'},action='cleanup',observation_seconds=60)


if __name__=='__main__':unittest.main()
