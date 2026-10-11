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
        self.update=BillingPreparedUpdate(self.c,self.s.provisioner,self.releases)
        self.health=Mock(return_value=True);self.commands=[];self.after_preflight=lambda:None
        self.lose_install=False;self.lose_recovery=False
        activation_command=self.c.azure.command.side_effect
        def command(name,script):
            if "<<'EDITORLM_ACTIVATION'" in script:
                encoded=re.findall(r"base64.b64decode\('([^']+)'\)",script)[0]
                expected=json.loads(base64.b64decode(encoded))['expected']
                manifest=self.signed_for(expected)
                with patch.object(self.f,'manifest',manifest):return activation_command(name,script)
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
                result=guest.recover_stopped_release(expected,**paths,health=lambda _:True)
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

    def test_normal_entry_runs_prepared_update_and_only_then_marks_ready(self):
        from workspace_billing_entry import BillingEntry
        self.wake();record=self.c.read(USER);record.update(computeReserved=True,bootstrapped=False)
        self.c._write_record(record);self.c.active_limit=1
        self.c.verify.identity=Mock(return_value=(USER,EMAIL))
        entry=BillingEntry(self.c,self.s.provisioner,self.releases)
        with patch.object(self.s.provisioner,'launch',return_value=SimpleNamespace(decision={'action':'verify-software'},agent_token=AGENT)):
            self.assertEqual(entry.advance(USER,EMAIL,'fixture-owner-token'),{'action':'ready'})
        self.assertEqual(self.c.read(USER)['billingPreparedUpdate']['outcome'],'complete')
        self.assertTrue(all(self.a.services.values()))

    def test_activation_after_another_reboot_can_finish_from_fresh_admission(self):
        self.wake();_,selected=self.advance();self.a.boot=str(uuid4())
        self.admit(selected)



if __name__=='__main__':unittest.main()
