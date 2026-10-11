import ast
import base64
from copy import deepcopy
from datetime import datetime,timezone
import json
import re
from types import SimpleNamespace
import unittest
from unittest.mock import Mock

import test_workspace_billing_storage as publication_tests
from test_workspace_billing import USER,WORKSPACE,INSTANCE,CONTROLLER
from workspace_billing_storage import publication,MAX_POLICY_AGE_US,usage_receipt
from workspace_disk_usage import current as current_usage, MAX_AGE_US
from workspace_billing_storage_control import StorageDelivery,REFRESH_US
from workspace_target import TARGETS
from workspace_control import Fault


class StorageDeliveryTests(unittest.TestCase):
    def setUp(self):
        self.f=publication_tests.StoragePublicationTests();self.f.setUp();self.addCleanup(self.f.doCleanups)
        self.store=self.f.f.store;self.power=self.f.f.power;self.policy=deepcopy(self.f.value['policy'])
        record=self.store.read(USER)
        record.update(diskContract=1,diskId=TARGETS['dedicated-test'].scope+
            '/providers/Microsoft.Compute/disks/editorlm-ws-'+WORKSPACE[:8]+'-data',diskUniqueId=INSTANCE,filesystemUuid=WORKSPACE,
            billingRegistration={'pending':None,'current':dict(account_id=USER,workspace_id=WORKSPACE,instance_id=INSTANCE,
                controller_id=CONTROLLER,revision=1,disk_gib=48)})
        self.store._write_record(record)
        self.disk={k:record[k] for k in ('userId','workspaceId','diskId','diskUniqueId','filesystemUuid')}
        self.calls=[];self.saved=None;self.lost=False;self.before=lambda:None;self.change_usage=lambda v:v
        self.power.client=SimpleNamespace(storage_policy=Mock(side_effect=self.fetch))
        self.store.azure.command=Mock(side_effect=self.command)
        self.delivery=StorageDelivery(self.store,self.power)

    def fetch(self,*args):
        self.assertEqual(args,(CONTROLLER,USER,WORKSPACE,INSTANCE,1))
        return self.policy|{'observed_at':datetime.fromtimestamp(self.f.f.f.now//1000000,timezone.utc).isoformat()}

    def command(self,name,script):
        self.assertEqual(name,'synthetic-vm')
        code=script.split("<<'EDITORLM_STORAGE'\n",1)[1].rsplit('\nEDITORLM_STORAGE',1)[0]
        ast.parse(code)
        payload=json.loads(base64.b64decode(re.search(r"base64.b64decode\('([^']+)'\)",code).group(1)))
        value=payload['request'];self.calls.append(deepcopy(value))
        self.assertEqual(self.store.read(USER)['billingStorage'],{'request':value,'delivered':False})
        self.before()
        reply=publication(value,permit=self.f.f.permit,funding=self.f.funding,disk_binding=self.disk,device=123,
            boot_id=USER,now_us=self.f.f.f.now,previous=self.saved,save=lambda v:setattr(self,'saved',deepcopy(v)))
        reply['usage']=self.change_usage(usage_receipt(value,state=self.saved,device=123,disk=self.disk,boot=USER,
            geometry=SimpleNamespace(f_blocks=4_000_000,f_bfree=3_000_000,f_frsize=4096),now_us=self.f.f.f.now))
        if self.lost:self.lost=False;raise TimeoutError('synthetic lost quota acknowledgement')
        return 'EDITORLM_STORAGE='+json.dumps(reply)

    def test_durable_delivery_refreshes_quota_without_changing_disk_or_grant(self):
        before=self.store.read(USER)
        self.assertEqual(self.delivery.sync(USER),{'action':'delivered'})
        self.assertEqual(self.delivery.sync(USER),{'action':'current'})
        self.assertEqual(len(self.calls),1)
        self.f.f.f.now+=REFRESH_US;self.policy['quota_gib']=8
        self.assertEqual(self.delivery.sync(USER),{'action':'delivered'})
        self.assertEqual(self.saved['quotaBytes'],str(8*1073741824))
        after=self.store.read(USER)
        for key in ('billing','billingCompute','billingRegistration','billingFunding','diskId','filesystemUuid'):
            self.assertEqual(after[key],before[key])

    def test_lost_reply_replays_exact_intent_without_extending_expiry(self):
        self.lost=True
        with self.assertRaises(TimeoutError):self.delivery.sync(USER)
        first=deepcopy(self.saved);self.f.f.f.now+=1000000
        self.delivery=StorageDelivery(self.store,self.power)
        self.assertEqual(self.delivery.sync(USER),{'action':'delivered'})
        self.assertEqual(self.saved,first);self.assertEqual(self.calls[0],self.calls[1])
        self.assertEqual(self.power.client.storage_policy.call_count,1)

    def test_expired_pending_intent_requires_new_policy_and_sequence(self):
        self.lost=True
        with self.assertRaises(TimeoutError):self.delivery.sync(USER)
        self.f.f.f.now+=MAX_POLICY_AGE_US
        self.assertEqual(self.delivery.sync(USER),{'action':'delivered'})
        self.assertEqual(self.calls[-1]['sequence'],2)
        self.assertEqual(self.power.client.storage_policy.call_count,2)

    def test_missing_policy_or_nonrunning_machine_never_delivers(self):
        self.power.client.storage_policy.side_effect=TimeoutError('synthetic unavailable')
        with self.assertRaises(TimeoutError):self.delivery.sync(USER)
        self.assertEqual(self.calls,[]);self.assertNotIn('billingStorage',self.store.read(USER))
        self.power.client.storage_policy.side_effect=self.fetch
        self.power.observer=lambda _:{'power':'unknown','infrastructure_terminal':False}
        with self.assertRaises(ValueError):self.delivery.sync(USER)
        self.assertEqual(self.calls,[])

    def test_changed_binding_during_fetch_cannot_publish(self):
        def changed(*args):
            result=self.fetch(*args)
            record=self.store.read(USER);record['operation']={'kind':'billing-idle'};self.store._write_record(record)
            return result
        self.power.client.storage_policy.side_effect=changed
        with self.assertRaises(ValueError):self.delivery.sync(USER)
        self.assertEqual(self.calls,[])

    def test_stale_save_cannot_erase_policy_and_ack_failure_keeps_recoverable_intent(self):
        stale=self.store.read(USER);write=self.store.save_billing_storage
        def failed(record,expected):
            if record['billingStorage']['delivered']:raise OSError('synthetic acknowledgement storage failure')
            return write(record,expected)
        self.store.save_billing_storage=failed
        with self.assertRaises(OSError):self.delivery.sync(USER)
        self.store.save(stale)
        self.assertFalse(self.store.read(USER)['billingStorage']['delivered'])
        self.store.save_billing_storage=write
        self.assertEqual(self.delivery.sync(USER),{'action':'delivered'})
        with self.assertRaises(Fault):write(self.store.read(USER),None)

    def test_usage_is_persisted_with_policy_and_rejects_another_disk_boot_or_stale_sample(self):
        stale=self.store.read(USER)
        self.delivery.sync(USER)
        record=self.store.read(USER)
        resource={'physical_id':INSTANCE,'capacity_gib':48}
        self.assertEqual(current_usage(record,resource,self.f.f.f.now),'4096000000')
        self.store.save(stale)
        self.assertEqual(self.store.read(USER)['billingDiskUsage'],record['billingDiskUsage'])
        self.assertIsNone(current_usage(record,resource,self.f.f.f.now+MAX_AGE_US))
        self.assertIsNone(current_usage(record,resource,self.f.f.f.now-1))
        self.assertIsNone(current_usage(record,resource|{'physical_id':USER},self.f.f.f.now))
        changed=deepcopy(record);changed['billingActivation']['evidence']['bootId']=INSTANCE
        self.assertIsNone(current_usage(changed,resource,self.f.f.f.now))

    def test_unavailable_or_corrupt_usage_does_not_prevent_policy_delivery_or_invent_zero(self):
        for change in (lambda v:None,lambda v:v|{'usedBytes':'-1'},lambda v:v|{'observedAtUs':self.f.f.f.now+1},
                       lambda v:v|{'requestHash':'0'*64},lambda v:v|{'filename':'private.pdf'}):
            self.change_usage=change
            self.f.f.f.now+=REFRESH_US
            self.assertEqual(self.delivery.sync(USER),{'action':'delivered'})
            self.assertIsNone(self.store.read(USER)['billingDiskUsage'])
