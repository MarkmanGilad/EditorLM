"""Real meter and durable writer; synthetic Azure carries the actual root grant."""
import ast
import base64
from copy import deepcopy
import json
from pathlib import Path
import re
import stat
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import test_workspace_billing as metering
from test_workspace_billing import USER, WORKSPACE, INSTANCE, CONTROLLER, HOUR_US, GRACE_US
from test_workspace_billing_identity import configuration
from workspace_billing_funding import publish, decision, grant, protected
from workspace_billing_funding_control import FundingDelivery, delivery_script


class FundingTests(unittest.TestCase):
    def test_denied_prepared_activation_without_start_permit_can_be_checked_but_other_missing_permits_cannot(self):
        import workspace_billing_funding as funding
        self.delivery.sync(USER)
        value=dict(deepcopy(self.published),drain=True,reason='funding_denied')
        journal={'phase':'prepared','claim':deepcopy(self.permit)}
        bridge={'userId':USER,'deploymentId':value['binding']['deploymentId']}
        def read(path):
            name=str(path).replace('\\','/')
            if name.endswith('/permit'): raise FileNotFoundError('synthetic missing permit')
            if '.editorlm-billing-activation/' in name: return journal
            return value if name.endswith('/state.json') else bridge
        with patch.object(funding,'os',SimpleNamespace(name='posix',geteuid=lambda:0)), \
                patch.object(funding,'read_json',side_effect=read), \
                patch.object(Path,'read_text',return_value=USER), \
                patch.object(funding.time,'time_ns',return_value=self.f.now*1000):
            self.assertEqual(funding.guest_state(bridge['deploymentId']),'draining')
            journal['phase']='editor'
            with self.assertRaises(ValueError): funding.guest_state(bridge['deploymentId'])
            journal['phase']='prepared';journal['claim']['binding']['instanceId']=USER
            with self.assertRaises(ValueError): funding.guest_state(bridge['deploymentId'])
            journal['claim']=deepcopy(self.permit);value.update(drain=False,reason=None)
            with self.assertRaises(ValueError): funding.guest_state(bridge['deploymentId'])

    def test_guest_decision_requires_current_boot_owner_permit_and_deployment(self):
        import workspace_billing_funding as funding
        self.delivery.sync(USER)
        value=deepcopy(self.published); permit=deepcopy(self.permit)
        bridge={'userId':USER,'deploymentId':value['binding']['deploymentId']}
        def read(path):
            name=str(path).replace('\\','/')
            return value if name.endswith('/state.json') else permit if name.endswith('/permit') else bridge
        with patch.object(funding,'os',SimpleNamespace(name='posix',geteuid=lambda:0)), \
                patch.object(funding,'read_json',side_effect=read), \
                patch.object(Path,'read_text',return_value=USER), \
                patch.object(funding.time,'time_ns',return_value=value['graceUntilUs']*1000):
            self.assertEqual(funding.guest_state(bridge['deploymentId']),'draining')
            with self.assertRaises(ValueError): funding.guest_state('wrong-deployment')
            for field in ('bootId','cycleId','activationId'):
                previous=permit[field]; permit[field]=INSTANCE
                with self.subTest(field=field),self.assertRaises(ValueError): funding.guest_state(bridge['deploymentId'])
                permit[field]=previous
            permit['binding']['instanceId']=USER
            with self.assertRaises(ValueError): funding.guest_state(bridge['deploymentId'])

    def setUp(self):
        self.f=metering.MachineBillingTests(); self.f.setUp(); self.addCleanup(self.f.doCleanups)
        self.f.start(); self.store=self.f.store
        self.store.configuration.update(configuration() | {'billingControllerId':CONTROLLER})
        record=self.store.read(USER)
        binding={'userId':USER,'workspaceId':WORKSPACE,'instanceId':INSTANCE,'generation':1}
        self.permit={'binding':binding,'cycleId':record['billing']['cycle_id'],'bootId':USER,'activationId':CONTROLLER}
        record.update(bootstrapped=True,lifecycle='active',generation=1,vmName='synthetic-vm',billingDiskInstance=INSTANCE,
            diskId='synthetic-disk',diskUniqueId=INSTANCE,filesystemUuid=WORKSPACE,diskContract='synthetic-contract',
            billingCompute={'instanceId':INSTANCE},billingActivation={'binding':binding,
                'activationId':CONTROLLER,'cycleId':record['billing']['cycle_id'],'evidence':{'bootId':USER}})
        self.store._write_record(record)
        self.power=SimpleNamespace(c=self.store,meter=self.f.meter,observer=lambda _: {'power':'running','infrastructure_terminal':True})
        self.delivery=FundingDelivery(self.store,self.power)
        self.published=None; self.sent=[]; self.lost=False; self.before_publish=lambda _:None
        self.store.azure=SimpleNamespace(command=Mock(side_effect=self.command))

    def save(self,value): self.published=deepcopy(value)

    def command(self,name,script):
        self.assertEqual(name,'synthetic-vm')
        code=script.split("<<'EDITORLM_FUNDING'\n",1)[1].rsplit('\nEDITORLM_FUNDING',1)[0]
        ast.parse(code)
        value=json.loads(base64.b64decode(re.search(r"base64.b64decode\('([^']+)'\)",code).group(1)))
        # The durable intent must precede its first delivery.
        self.assertEqual(self.store.read(USER)['billingFunding']['grant'],value)
        self.sent.append(deepcopy(value)); self.before_publish(value)
        result=publish(value,permit=self.permit,deployment_id=self.delivery.deployment_id,boot_id=USER,
            previous=self.published,now_us=self.f.now,save=self.save)
        if self.lost: self.lost=False; raise TimeoutError('synthetic lost guest reply')
        return 'EDITORLM_FUNDING='+json.dumps(result)

    def test_paid_grant_has_fixed_grace_boundary_and_no_renewal_from_polling(self):
        self.assertEqual(self.delivery.sync(USER),{'action':'delivered','state':'funded'})
        first=deepcopy(self.published)
        self.assertEqual(first['coveredUntilUs'],self.f.now+HOUR_US)
        self.assertEqual(first['graceUntilUs'],self.f.now+HOUR_US+GRACE_US)
        for advance in (1,30_000_000,HOUR_US-30_000_001):
            self.f.now+=advance
            self.delivery.sync(USER)
        self.assertEqual(self.published,first); self.assertEqual(len(self.sent),1)
        self.assertEqual(decision(first,first['coveredUntilUs']),'grace')
        self.assertEqual(decision(first,first['graceUntilUs']),'draining')
        self.assertEqual(decision(first,first['observedAtUs']-1),'unknown')
        self.assertEqual(self.f.accounts.finish_calls,[],'Publication does not settle or stop a running machine')

    def test_committed_lost_reply_replays_exact_intent_after_controller_restart(self):
        self.lost=True
        with self.assertRaises(TimeoutError): self.delivery.sync(USER)
        first=deepcopy(self.published); self.assertFalse(self.store.read(USER)['billingFunding']['delivered'])
        self.f.now+=10_000_000
        self.delivery=FundingDelivery(self.store,self.power)
        self.delivery.sync(USER)
        self.assertEqual(self.sent,[first,first]); self.assertEqual(self.published,first)
        self.assertTrue(self.store.read(USER)['billingFunding']['delivered'])

    def test_outage_uses_original_deadline_and_verified_denial_overrides_paid_coverage(self):
        self.delivery.sync(USER); first=deepcopy(self.published)
        self.f.accounts.unavailable=True; self.f.now=first['coveredUntilUs']+1
        self.assertTrue(self.f.meter.tick(USER)['allow_new_work'])
        self.delivery.sync(USER)
        self.assertEqual(self.published['graceUntilUs'],first['graceUntilUs'])
        self.f.now=first['graceUntilUs']; self.f.meter.tick(USER)
        self.assertEqual(self.delivery.sync(USER)['state'],'draining')
        self.assertTrue(self.published['drain']); self.assertEqual(self.published['sequence'],2)
        self.assertEqual(self.published['reason'],'account_service_unavailable')

    def test_confirmation_blocks_without_waiting_for_paid_boundary_and_old_reply_cannot_reopen(self):
        self.delivery.sync(USER); first=deepcopy(self.published)
        stale=self.store.read(USER)
        self.f.meter.block_new_work(USER)
        self.assertEqual(self.delivery.sync(USER)['state'],'draining')
        second=deepcopy(self.published)
        self.assertEqual(second['reason'],'funding_denied')
        self.assertLess(self.f.now,first['coveredUntilUs'])
        stale['billingFunding']={'grant':first,'delivered':True}; self.store.save(stale)
        self.assertEqual(self.store.read(USER)['billingFunding']['grant'],second)
        for value in (first,dict(second,drain=False),dict(second,sequence=3,drain=False)):
            with self.assertRaises(ValueError): publish(value,permit=self.permit,deployment_id=self.delivery.deployment_id,
                boot_id=USER,previous=second,now_us=self.f.now,save=self.save)
        self.assertEqual(self.published,second)

    def test_new_verified_reservation_extends_coverage_once_with_new_sequence(self):
        self.delivery.sync(USER); first=deepcopy(self.published)
        self.f.now=first['coveredUntilUs']; self.f.meter.tick(USER)
        self.assertEqual(self.delivery.sync(USER)['state'],'funded')
        self.assertEqual(self.published['sequence'],2)
        self.assertEqual(self.published['coveredUntilUs'],first['coveredUntilUs']+HOUR_US)
        self.assertEqual(len(self.f.accounts.rows),2)

    def test_foreign_boot_owner_activation_or_cycle_never_publishes(self):
        self.delivery.sync(USER); first=deepcopy(self.published)
        for key in ('userId','workspaceId','instanceId','bootId','cycleId','activationId','deploymentId','generation'):
            value=deepcopy(first)
            value['binding'][key]=2 if key=='generation' else 'credits-new-azure:other' if key=='deploymentId' else 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
            with self.subTest(key=key),self.assertRaises(ValueError):
                publish(value,permit=self.permit,deployment_id=self.delivery.deployment_id,boot_id=USER,
                    previous=None,now_us=self.f.now,save=self.save)
        self.assertEqual(self.published,first)

    def test_malformed_grants_and_reply_cannot_be_marked_delivered(self):
        self.lost=True
        with self.assertRaises(TimeoutError): self.delivery.sync(USER)
        first=deepcopy(self.published)
        for change in ({'sequence':True},{'observedAtUs':True},{'drain':'false'},{'coveredUntilUs':0},
                {'schemaVersion':True},{'private':'unexpected'},{'graceUntilUs':-1}):
            with self.subTest(change=change),self.assertRaises(ValueError): grant(first|change)
        self.store.azure.command=Mock(return_value='EDITORLM_FUNDING='+json.dumps(
            {'schemaVersion':1,'sequence':first['sequence'],'grantHash':'0'*64,'bootId':USER,'state':'funded'}))
        with self.assertRaises(ValueError):self.delivery.sync(USER)
        self.assertFalse(self.store.read(USER)['billingFunding']['delivered'])

        script=delivery_script(first)
        self.assertNotIn('systemctl',script); self.assertNotIn('kill',script)

    def test_late_delivery_after_denial_cannot_overwrite_the_newer_root_grant(self):
        self.delivery.sync(USER)
        self.f.now+=HOUR_US; self.f.meter.tick(USER)
        def concurrent_denial(older):
            self.before_publish=lambda _:None
            self.f.meter.block_new_work(USER)
            self.assertEqual(self.delivery.sync(USER)['state'],'draining')
            self.assertGreater(self.published['sequence'],older['sequence'])
        self.before_publish=concurrent_denial
        with self.assertRaises(ValueError): self.delivery.sync(USER)
        self.assertTrue(self.published['drain'])
        self.assertEqual(self.store.read(USER)['billingFunding']['grant'],self.published)

    def test_scoped_writer_refuses_changed_identity_or_money_and_ordinary_writer_cannot_invent_grant(self):
        original=self.store.read(USER)
        original['billingFunding']={'grant':'untrusted','delivered':True};self.store.save(original)
        self.assertNotIn('billingFunding',self.store.read(USER))
        self.lost=True
        with self.assertRaises(TimeoutError):self.delivery.sync(USER)
        current=self.store.read(USER); expected=deepcopy(current['billingFunding'])
        current['billingFunding']['delivered']=True
        for key in ('billingCompute','billingActivation','billing','workspaceId','generation'):
            mutated=deepcopy(current);mutated[key]=None
            with self.subTest(key=key),self.assertRaises(Exception):self.store.save_billing_funding(mutated,expected)
        self.assertFalse(self.store.read(USER)['billingFunding']['delivered'])


class RootMetadataTests(unittest.TestCase):
    def test_root_metadata_rejects_links_write_permissions_and_foreign_owner(self):
        target=Path('/synthetic/funding/state.json')
        def valid(path):
            return SimpleNamespace(st_mode=(stat.S_IFREG|0o644) if path==target else (stat.S_IFDIR|0o755),st_uid=0,st_nlink=1)
        with patch.object(Path,'lstat',autospec=True,side_effect=valid),patch.object(Path,'stat',autospec=True,side_effect=valid):
            self.assertEqual(protected(target),target)
        for at,key,value in ((target,'st_uid',1000),(target.parent,'st_uid',1000),
                (target,'st_mode',stat.S_IFLNK|0o777),(target.parent,'st_mode',stat.S_IFLNK|0o755),
                (target,'st_mode',stat.S_IFREG|0o666),(target.parent,'st_mode',stat.S_IFDIR|0o777),(target,'st_nlink',2)):
            def changed(path):
                info=valid(path)
                if path==at:setattr(info,key,value)
                return info
            with self.subTest(at=at,key=key),patch.object(Path,'lstat',autospec=True,side_effect=changed),\
                    patch.object(Path,'stat',autospec=True,side_effect=changed),self.assertRaises(ValueError):protected(target)


if __name__=='__main__':unittest.main()
