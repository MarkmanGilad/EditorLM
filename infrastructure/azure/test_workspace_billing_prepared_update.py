"""Prepared update through real lease, signed filesystem, controller and admission."""
import base64
from copy import deepcopy
import json
import os
from pathlib import Path
import re
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from urllib.parse import urlsplit
from uuid import uuid4

import test_workspace_billing_updates as preparation
from test_workspace_billing_bootstrap import USER, EMAIL, AGENT
from cloud_release_contract import ReleaseError
from cloud_release_download import download_release
from cloud_release_inspection import inspect_installation, inventory_fingerprint
from cloud_release_installer import archive_files, directory
from workspace_billing import admission_current
from workspace_billing_prepared_update import BillingPreparedUpdate
from workspace_billing_release import BillingRelease
import workspace_billing_install as guest


class PreparedUpdateTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):preparation.PreparationTests.setUpClass()

    def setUp(self):
        self.p=preparation.PreparationTests();self.addCleanup(self.p.doCleanups);self.p.setUp()
        self.a=self.p.a;self.s=self.p.s;self.c=self.p.c;self.f=self.p.f
        self.original_manifest=deepcopy(self.f.manifest);self.original_record=self.c.read(USER)
        files={name:data for name,(data,_) in archive_files(self.s.core,self.f.base/'editorlm-core.archive').items()}
        files['package.json']=b'{"publisher":"editorlm","name":"editorlm","version":"2.6.49"}'
        files['out/src/gateway/serviceDeployment.js']=b'synthetic new release implementation'
        core=self.f.component('editorlm-core','2.6.49',files,'tar');core['buildId']='prepared-controller-fixture'
        self.manifest=deepcopy(self.f.manifest);self.manifest.update(sequence=2,releaseId='prepared-controller-update')
        self.manifest['components']=[core if c['id']=='editorlm-core' else c for c in self.manifest['components']]
        self.manifest['failureRecovery']={'mode':'restore-verified-previous','previousReleases':[{
            'releaseId':self.original_manifest['releaseId'],'sequence':1,
            'manifestSha256':self.original_record['releaseTrust']['manifestSha256']}]}
        self.pointer=self.p.publish(self.manifest);reply=self.p.broker.poll(self.p.identity,{})
        self.ticket=reply['ticket'];delivery=self.p.broker.delivery(self.ticket)
        for component in self.manifest['components']:
            self.p.objects['artifacts/'+component['artifact']['sha256']]=(self.f.base/(component['id']+'.archive')).read_bytes()
        self.http=Mock()
        def get(url,**kwargs):
            value=self.p.objects[urlsplit(url).path.removeprefix('/releases/')]
            response=Mock(status_code=200,headers={});response.iter_content.return_value=[value]
            context=Mock();context.__enter__=Mock(return_value=response);context.__exit__=Mock(return_value=False)
            return context
        self.http.get.side_effect=get
        self.config=dict(self.s.release_configuration,channel='sandbox')
        download_release(delivery,self.config,self.f.root/'.release-cache',generation=1,software_root=self.f.root,
            state=self.original_record['releaseTrust'],session=self.http)
        self.http.reset_mock()
        for number,phase in enumerate(('downloading','prepared'),1):
            self.p.updates.report(self.ticket,{'reportNumber':number,'phase':phase,'manifestSha256':reply['manifestSha256']})
        self.c.configuration['updateActivationTestUsers']=[USER]
        self.releases=BillingRelease(self.c,self.s.release_configuration,storage=self.p.storage)
        from workspace_release_check import check
        metadata=patch('workspace_release_check.bounded_check', side_effect=lambda request:check(request,storage=self.p.storage))
        self.metadata=metadata.start();self.addCleanup(metadata.stop)
        self.update=BillingPreparedUpdate(self.c,self.s.provisioner,self.releases)
        self.health=Mock(return_value=True);self.commands=[];self.after_preflight=lambda:None
        self.lose_install=False;self.lose_recovery=False
        self.fail_editor_health=False;self.fail_editor_stop=False;self.stops=[];self.lose_abort=False;self.tamper_aborted_journal=False
        activation_command=self.c.azure.command.side_effect
        def command(name,script):
            installation,separator,inspection=script.partition('\nEDITORLM_SIGNED_INSTALL\n')
            if separator and inspection.strip():
                # The cached install and independent inspector share an ARM
                # dispatch, while retaining ordered execution and failures.
                return command(name,installation+separator)+'\n'+command(name,inspection)
            if "<<'EDITORLM_ACTIVATION'" in script:
                encoded=re.findall(r"base64.b64decode\('([^']+)'\)",script)[0]
                expected=json.loads(base64.b64decode(encoded))['expected']
                manifest=self.signed_for(expected)
                if 'import abort_guest' in script:
                    from workspace_billing_activation_guest import abort_before_admission
                    payload=json.loads(base64.b64decode(encoded))
                    def stop(name):
                        self.stops.append(name)
                        if self.fail_editor_stop:raise TimeoutError('editor stop uncertain')
                        self.a.services[name]=False
                    result=abort_before_admission(payload['expected'],payload['grant'],payload['recoveryProof'],
                        runtime=self.a.runtime,permit=self.a.permit,identity=self.a.identity,configuration=self.a.configuration,
                        boot=lambda:self.a.boot,state=lambda name:'active' if self.a.services[name] else 'inactive',
                        stop=stop,closed=self.a.closed)
                    if self.tamper_aborted_journal:
                        journal=self.a.runtime/'state.json';value=json.loads(journal.read_bytes())
                        value['abortReceipt']['nonce']='0'*64;journal.write_text(json.dumps(value))
                    if self.lose_abort:self.lose_abort=False;raise TimeoutError('lost abort reply')
                    return 'EDITORLM_RELEASE_ABORT='+json.dumps(result)
                healthy=not(self.fail_editor_health and expected['releaseId']==self.manifest['releaseId'])
                with patch.object(self.f,'manifest',manifest),patch.object(self.a,'healthy',healthy):
                    return activation_command(name,script)
            encoded=re.findall(r"base64.b64decode\('([^']+)'\)",script)[0]
            payload=json.loads(base64.b64decode(encoded))
            if 'require_running=False' in script:
                expected=self.fix(payload);self.commands.append('inspect')
                result=inspect_installation(expected,root=self.f.root,home=self.f.home,state=self.f.state,
                    recovery=expected.get('recovery'))
                result.update({k:expected[k] for k in ('nonce','generation','vmId','releaseId')})
                result.update(manifestSha256=expected['trust']['manifestSha256'],activationState='stopped')
                return 'EDITORLM_RELEASE_INSPECTION='+json.dumps(result)
            expected=self.fix(payload['expected'])
            paths=dict(root=self.f.root,home=self.f.home,state=self.f.state,runtime=self.f.base/'prepared-update-runtime',
                       activity=self.a.closed,identity=self.a.identity)
            if 'import preflight_guest' in script:
                self.commands.append('preflight')
                result=guest.preflight_prepared_release(payload['delivery'],self.config,expected,self.fix(payload['previous']),
                    payload['previousBootId'],**paths,boot=lambda:self.a.boot,free_space=lambda _:SimpleNamespace(free=10**12))
                self.after_preflight();return 'EDITORLM_RELEASE_PREFLIGHT='+json.dumps(result)
            if 'import recover_guest' in script:
                self.commands.append('recover')
                if 'activationAbort' in expected:
                    from workspace_billing_activation_guest import aborted_recovery_authority
                    from cloud_release_installer import locked
                    with locked(self.a.runtime):
                        authority=aborted_recovery_authority(expected,runtime=self.a.runtime,
                            identity=self.a.identity,closed=self.a.closed)
                        result=guest.recover_stopped_release(expected,**paths,health=lambda _:True,
                            completed_authority=lambda journal,watermark:authority['releaseId']==journal['releaseId']
                                and all(watermark.get(k)==v for k,v in authority['trust'].items()))
                else:result=guest.recover_stopped_release(expected,**paths,health=lambda _:True)
                if self.lose_recovery:self.lose_recovery=False;raise TimeoutError('lost recovery response')
                return 'EDITORLM_RELEASE_RECOVER='+json.dumps(result)
            self.assertIn('import install_guest',script);self.assertIs(payload['prepared'],True)
            self.commands.append('install')
            guest.install_stopped_release(payload['delivery'],self.config,expected,**paths,prepared=True,
                health=self.health,initialize=lambda:None)
            if self.lose_install:self.lose_install=False;raise TimeoutError('lost install response')
            return 'EDITORLM_RELEASE_INSTALLED='+expected['nonce']
        self.c.azure.command=Mock(side_effect=command)
        self.personal=self.f.home/'added-after-original-session.txt';self.personal.write_bytes(b'current work')

    def signed_for(self,expected):
        return self.manifest if expected['releaseId']==self.manifest['releaseId'] else self.original_manifest

    def fix(self,expected):
        result=deepcopy(expected)
        if os.name=='nt':
            for item,component in zip(result['components'],self.signed_for(result)['components']):
                item['inventory']=inventory_fingerprint(component['files'],posix=False)
        return result

    def wake(self):
        self.a.permit.unlink();self.a.services={name:False for name in self.a.services};self.a.boot=str(uuid4())
        self.a.funding_path.unlink()

    def advance(self):return self.update.advance(USER,AGENT)

    def admit(self,selected):
        self.assertEqual(self.s.provisioner.activate(USER,EMAIL,AGENT,selected['configuration'],
            selected['manifest'],selected['keyring']),{'action':'ready'})
        self.assertTrue(self.update.finish(USER))
        self.assertTrue(admission_current(self.c.read(USER),self.s.now))
        self.assertTrue(all(self.a.services.values()));self.assertEqual(self.personal.read_bytes(),b'current work')

    def test_signed_metadata_worker_roundtrip_in_a_real_child_process(self):
        import sys
        from workspace_release_check import _run, _decode
        self.releases.prepared(self.c.read(USER),self.pointer)
        request=self.metadata.call_args.args[0]
        payload={'request':request,'objects':{name:base64.b64encode(value).decode()
            for name,value in self.p.objects.items() if name.startswith(('manifests/','keyrings/'))}}
        source=("import sys,json,base64; sys.path.insert(0,"+repr(str(Path(__file__).resolve().parent))+"); "
            "from workspace_release_check import check,_encode; "
            "from types import SimpleNamespace; value=json.load(sys.stdin); "
            "storage=SimpleNamespace(read=lambda name:base64.b64decode(value['objects'][name])); "
            "sys.stdout.buffer.write(_encode(check(value['request'],storage=storage)))")
        previous,selected,proof=_decode(_run([sys.executable,'-E','-s','-c',source],json.dumps(payload).encode(),15))
        self.assertEqual(selected['trust'],self.c.read(USER)['billingMaintenance']['operation']['releaseTrust'])
        self.assertEqual(previous['trust'],self.original_record['releaseTrust'])
        self.assertEqual(proof['failed'],{'releaseId':selected['checked']['releaseId'],'trust':selected['trust']})
        self.assertEqual(self.c.read(USER)['billingRelease'],self.original_record['billingRelease'])

    def test_tampered_candidate_metadata_defers_without_any_guest_or_assignment_change(self):
        self.wake();before=self.c.read(USER)
        name=self.pointer['manifestBlob'];self.p.objects[name]+=b' '
        self.assertIsNone(self.advance())
        self.assertEqual(self.c.read(USER),before);self.assertEqual(self.commands,[])

    def test_metadata_timeout_preserves_assignment_floor_personal_files_and_ordinary_admission(self):
        self.wake();before=self.c.read(USER)
        self.metadata.side_effect=TimeoutError('update_metadata_timeout')
        self.assertIsNone(self.advance())
        self.assertEqual(self.c.read(USER),before);self.assertEqual(self.commands,[])
        self.assertEqual(self.personal.read_bytes(),b'current work')
        previous=self.releases.select(USER)
        self.assertEqual(self.s.provisioner.activate(USER,EMAIL,AGENT,previous['configuration'],
            previous['manifest'],previous['keyring']),{'action':'ready'})
        self.assertTrue(admission_current(self.c.read(USER),self.s.now))

    def test_prepared_new_release_is_installed_then_independently_admitted_and_acknowledged(self):
        self.wake();decision,selected=self.advance();self.assertEqual(decision,{'action':'activate'})
        record=self.c.read(USER);self.assertEqual(record['billingPreparedUpdate']['phase'],'installed')
        self.assertIsNotNone(record['billingMaintenance']['operation']);self.assertFalse(self.a.permit.exists())
        self.assertEqual(record['releaseTrust']['highestSequence'],2)
        with self.assertRaisesRegex(ReleaseError,'admission_pending'):self.update.finish(USER)
        self.admit(selected);record=self.c.read(USER)
        self.assertEqual(record['billingPreparedUpdate']['outcome'],'complete')
        self.assertEqual(record['billingMaintenance']['lastUpdate']['phase'],'complete')
        self.assertIsNone(record['billingMaintenance']['operation'])
        reply=self.p.broker.poll(self.p.identity,{'ticket':self.ticket});self.assertEqual(reply['status'],'reconciled')
        self.http.get.assert_not_called()

    def test_failed_health_restores_old_release_and_admits_with_higher_floor(self):
        self.wake();self.health.return_value=False
        decision,selected=self.advance();self.assertEqual(decision,{'action':'activate'})
        self.assertEqual(selected['trust'],self.original_record['releaseTrust'])
        self.assertEqual(self.c.read(USER)['releaseTrust']['highestSequence'],2)
        self.assertEqual(self.c.read(USER)['billingPreparedUpdate']['phase'],'recovered')
        self.admit(selected)
        self.assertEqual(self.c.read(USER)['billingMaintenance']['lastUpdate']['phase'],'rolled_back')
        self.assertEqual(self.p.broker.poll(self.p.identity,{'ticket':self.ticket})['status'],'reconciled')
        self.http.get.assert_not_called()

    def test_active_editor_or_missing_cache_keeps_original_assignment(self):
        before=self.c.read(USER)
        self.assertIsNone(self.advance());self.assertTrue(self.a.permit.exists())
        self.assertNotIn('billingPreparedUpdate',self.c.read(USER))
        self.wake()
        # Cache paths are content addressed; locate the exact prepared object.
        from cloud_release_download import cached_release
        _,_,paths,_=cached_release(self.pointer,self.config,self.f.root/'.release-cache',software_root=self.f.root,
                                  state=before['releaseTrust'])
        paths['editorlm-core'].unlink();self.assertIsNone(self.advance())
        after=self.c.read(USER)
        for key in ('releaseTrust','billingRelease','billingSoftware','billingActivation'):
            self.assertEqual(after[key],before[key])
        self.assertNotIn('billingPreparedUpdate',after)
        self.assertNotIn('install',self.commands)

    def test_lost_install_reply_uses_independent_inspection_without_reinstall(self):
        self.wake();self.lose_install=True
        decision,selected=self.advance();self.assertEqual(decision,{'action':'activate'})
        self.assertEqual(self.commands.count('install'),1);self.assertNotIn('recover',self.commands)
        self.health.assert_called_once();self.admit(selected)

    def test_lost_recovery_reply_resumes_recovery_without_retrying_failed_install(self):
        self.wake();self.health.return_value=False;self.lose_recovery=True
        with self.assertRaises(TimeoutError):self.advance()
        self.assertEqual(self.c.read(USER)['billingPreparedUpdate']['phase'],'recovering')
        decision,selected=self.advance();self.assertEqual(decision,{'action':'activate'})
        self.assertEqual(self.commands.count('install'),1);self.assertEqual(self.commands.count('recover'),2)
        self.admit(selected)

    def test_activation_allowlist_defaults_off_and_preparation_is_frozen_during_application(self):
        self.wake();self.c.configuration.pop('updateActivationTestUsers')
        self.assertIsNone(self.advance());self.assertEqual(self.commands,[])
        self.c.configuration['updateActivationTestUsers']=[USER]
        _,selected=self.advance()
        from workspace_http import Fault
        with self.assertRaises(Fault):self.p.broker.poll(self.p.identity,{'ticket':self.ticket})
        self.admit(selected)
        self.assertEqual(self.p.broker.poll(self.p.identity,{'ticket':self.ticket})['status'],'reconciled')

    def test_stale_ordinary_save_preserves_update_and_recovery_receipts(self):
        stale=self.c.read(USER);self.wake();self.health.return_value=False
        _,selected=self.advance();current=self.c.read(USER);self.c.save(stale)
        after=self.c.read(USER)
        for key in ('billingPreparedUpdate','billingRecovery','releaseTrust','billingRelease'):
            self.assertEqual(after[key],current[key])
        self.admit(selected)

    def test_normal_entry_keeps_installed_release_instead_of_starting_prepared_update(self):
        from workspace_billing_entry import BillingEntry
        self.wake();record=self.c.read(USER);record.update(computeReserved=True,bootstrapped=False)
        self.c._write_record(record);self.c.active_limit=1
        self.c.verify.identity=Mock(return_value=(USER,EMAIL))
        entry=BillingEntry(self.c,self.s.provisioner,self.releases)
        with patch.object(self.s.provisioner,'launch',return_value=SimpleNamespace(decision={'action':'verify-software'},agent_token=AGENT)):
            self.assertEqual(entry.advance(USER,EMAIL,'fixture-owner-token'),{'action':'ready'})
        self.assertNotIn('billingPreparedUpdate', self.c.read(USER))
        self.assertEqual(self.c.read(USER)['releaseTrust'], self.original_record['releaseTrust'])
        self.assertNotIn('install', self.commands)
        self.assertTrue(all(self.a.services.values()))

    def test_activation_after_another_reboot_can_finish_from_fresh_admission(self):
        self.wake();_,selected=self.advance();self.a.boot=str(uuid4())
        self.admit(selected)


    def activate_selected(self,selected):
        return self.s.provisioner.activate(USER,EMAIL,AGENT,selected['configuration'],selected['manifest'],selected['keyring'])

    def test_new_editor_health_failure_before_tunnel_restores_and_admits_previous_release(self):
        self.wake();_,selected=self.advance();self.fail_editor_health=True
        with self.assertRaisesRegex(ReleaseError,'activation_health_pending'):self.activate_selected(selected)
        self.assertTrue(self.a.services['editorlm-editor']);self.assertFalse(self.a.services['editorlm-agent'])
        decision,restored=self.update.activation_failure(USER)
        self.assertEqual(decision,{'action':'activate'})
        self.assertEqual(restored['trust'],self.original_record['releaseTrust'])
        self.assertEqual(self.stops,['editorlm-editor']);self.assertFalse(self.a.permit.exists())
        self.assertEqual(json.loads((self.a.runtime/'state.json').read_bytes())['phase'],'aborted')
        self.admit(restored)
        self.assertEqual(self.c.read(USER)['releaseTrust']['highestSequence'],2)
        self.assertEqual(self.c.read(USER)['billingPreparedUpdate']['outcome'],'rolled_back')

    def test_uncertain_or_active_tunnel_is_never_stopped_or_rolled_back(self):
        self.wake();_,selected=self.advance();self.a.lost=True
        with self.assertRaises(TimeoutError):self.activate_selected(selected)
        self.assertTrue(all(self.a.services.values()))
        self.assertEqual(self.update.activation_failure(USER),({'action':'wait'},None))
        self.assertEqual(self.stops,[]);self.assertTrue(self.a.permit.exists())
        self.assertNotIn('recover',self.commands)
        self.assertEqual(self.activate_selected(selected),{'action':'ready'})
        self.assertTrue(self.update.finish(USER))
        self.assertEqual(self.c.read(USER)['billingPreparedUpdate']['outcome'],'complete')

    def test_failed_editor_stop_never_authorizes_software_rollback(self):
        self.wake();_,selected=self.advance();self.fail_editor_health=True
        with self.assertRaises(ReleaseError):self.activate_selected(selected)
        self.fail_editor_stop=True
        self.assertEqual(self.update.activation_failure(USER),({'action':'wait'},None))
        self.assertEqual(json.loads((self.a.runtime/'state.json').read_bytes())['phase'],'aborting')
        self.assertNotIn('recover',self.commands);self.assertTrue(self.a.services['editorlm-editor'])
        self.fail_editor_stop=False
        decision,restored=self.update.activation_failure(USER)
        self.assertEqual(decision,{'action':'activate'});self.admit(restored)

    def test_lost_abort_reply_reuses_exact_abort_authority_before_restoration(self):
        self.wake();_,selected=self.advance();self.fail_editor_health=True
        with self.assertRaises(ReleaseError):self.activate_selected(selected)
        self.lose_abort=True
        self.assertEqual(self.update.activation_failure(USER),({'action':'wait'},None))
        self.assertEqual(json.loads((self.a.runtime/'state.json').read_bytes())['phase'],'aborted')
        self.assertNotIn('recover',self.commands)
        _,restored=self.update.activation_failure(USER);self.admit(restored)


    def test_admitting_phase_is_uncertain_even_when_agent_currently_looks_inactive(self):
        self.wake();_,selected=self.advance();start=self.a.start
        def uncertain(name):
            if name=='editorlm-agent':raise TimeoutError('unknown tunnel startup')
            return start(name)
        with patch.object(self.a,'start',side_effect=uncertain),self.assertRaises(TimeoutError):self.activate_selected(selected)
        self.assertEqual(json.loads((self.a.runtime/'state.json').read_bytes())['phase'],'admitting')
        self.assertFalse(self.a.services['editorlm-agent'])
        self.assertEqual(self.update.activation_failure(USER),({'action':'wait'},None))
        self.assertEqual(self.stops,[]);self.assertTrue(self.a.permit.exists())
        self.assertEqual(self.activate_selected(selected),{'action':'ready'});self.assertTrue(self.update.finish(USER))

    def test_changed_abort_journal_cannot_authorize_completed_software_restoration(self):
        self.wake();_,selected=self.advance();self.fail_editor_health=True
        with self.assertRaises(ReleaseError):self.activate_selected(selected)
        self.tamper_aborted_journal=True
        with self.assertRaisesRegex(ReleaseError,'activation_abort_unverified'):self.update.activation_failure(USER)
        self.assertEqual(json.loads((self.f.state/'generations/1/transaction.json').read_bytes())['phase'],'complete')
        self.assertNotIn('billingRecovery',self.c.read(USER))
        self.assertFalse(any(self.a.services.values()));self.assertFalse(self.a.permit.exists())

    def test_old_candidate_health_failure_does_not_affect_installed_entry(self):
        from workspace_billing_entry import BillingEntry
        self.wake();self.fail_editor_health=True
        record=self.c.read(USER);record.update(computeReserved=True,bootstrapped=False)
        self.c._write_record(record);self.c.active_limit=1;self.c.verify.identity=Mock(return_value=(USER,EMAIL))
        entry=BillingEntry(self.c,self.s.provisioner,self.releases)
        new_work=self.f.home/'created-after-install-before-failure.txt';new_work.write_bytes(b'new personal bytes')
        with patch.object(self.s.provisioner,'launch',return_value=SimpleNamespace(decision={'action':'verify-software'},agent_token=AGENT)):
            self.assertEqual(entry.advance(USER,EMAIL,'fixture-owner-token'),{'action':'ready'})
        self.assertNotIn('billingPreparedUpdate', self.c.read(USER))
        self.assertEqual(self.c.read(USER)['releaseTrust'], self.original_record['releaseTrust'])
        self.assertNotIn('install', self.commands)
        self.assertNotIn('recover', self.commands)
        self.assertEqual(new_work.read_bytes(),b'new personal bytes');self.assertTrue(all(self.a.services.values()))



if __name__=='__main__':unittest.main()
