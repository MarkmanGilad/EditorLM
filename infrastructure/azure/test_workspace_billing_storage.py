from copy import deepcopy
from datetime import datetime, timezone
import unittest
from types import SimpleNamespace

from workspace_billing_storage import publication, MAX_POLICY_AGE_US, request, usage_receipt
import test_workspace_billing_funding as funding_tests
from test_workspace_billing import USER,WORKSPACE,INSTANCE,CONTROLLER


class StoragePublicationTests(unittest.TestCase):
    def setUp(self):
        self.f=funding_tests.FundingTests();self.f.setUp();self.addCleanup(self.f.doCleanups)
        self.f.delivery.sync(USER)
        self.funding=deepcopy(self.f.published)
        at=datetime.fromtimestamp(self.f.f.now//1000000,timezone.utc).isoformat()
        self.disk=dict(userId=USER,workspaceId=WORKSPACE,diskId='/subscriptions/synthetic/disk',
            diskUniqueId=INSTANCE,filesystemUuid=WORKSPACE)
        self.value=dict(schemaVersion=1,sequence=1,binding=deepcopy(self.funding['binding']),diskBinding=self.disk,
            policy=dict(controller_id=CONTROLLER,account_id=USER,workspace_id=WORKSPACE,instance_id=INSTANCE,
                binding_revision=1,assignment_id=USER,plan_id=USER,plan_revision=1,quota_gib=16,
                registered_disk_gib=48,observed_at=at,warnings=dict(revision=1,first_percent=80,final_percent=95)))
        self.saved=None

    def publish(self,**changes):
        args=dict(permit=self.f.permit,funding=self.funding,disk_binding=self.disk,device=123,boot_id=USER,
            now_us=self.f.f.now,previous=self.saved,save=lambda v:setattr(self,'saved',deepcopy(v)))
        args.update(changes)
        return publication(self.value,**args)

    def test_admin_threshold_change_requires_new_observation_sequence(self):
        self.publish(); original=deepcopy(self.saved)
        self.value['policy']['warnings']=dict(revision=2,first_percent=63,final_percent=87)
        with self.assertRaises(ValueError):self.publish()
        self.assertEqual(self.saved,original)
        self.value['sequence']+=1
        self.publish()
        self.assertEqual(self.saved['request']['policy']['warnings']['first_percent'],63)
        self.assertEqual(self.saved['quotaBytes'],original['quotaBytes'])

    def test_exact_retry_preserves_expiry_and_logical_quota_not_capacity(self):
        first=self.publish();saved=deepcopy(self.saved)
        self.assertEqual(self.publish(now_us=self.f.f.now+1000000),first)
        self.assertEqual(self.saved,saved)
        self.assertEqual(saved['quotaBytes'],str(16*1073741824))
        self.assertEqual(saved['expiresAtUs'],self.funding['graceUntilUs'])
        self.funding['graceUntilUs']+=1000000
        self.assertEqual(self.publish(now_us=self.f.f.now+2000000),first)
        self.assertEqual(self.saved,saved)

    def test_expired_or_future_policy_never_writes(self):
        for now in (self.f.f.now-1000000,self.f.f.now+MAX_POLICY_AGE_US):
            with self.assertRaises(ValueError):self.publish(now_us=now)
            self.assertIsNone(self.saved)

    def test_boot_permit_funding_or_physical_disk_mismatch_never_writes(self):
        for changes in (dict(boot_id=INSTANCE),dict(device=True),dict(disk_binding=self.disk|{'filesystemUuid':INSTANCE}),
                dict(permit=self.f.permit|{'cycleId':INSTANCE}),
                dict(funding=self.funding|{'binding':self.funding['binding']|{'instanceId':USER}})):
            with self.subTest(changes=changes),self.assertRaises(ValueError):self.publish(**changes)
            self.assertIsNone(self.saved)

    def test_same_sequence_cannot_increase_quota_or_replace_disk(self):
        self.publish();before=deepcopy(self.saved)
        self.value['policy']['quota_gib']=32
        with self.assertRaises(ValueError):self.publish()
        self.assertEqual(before,self.saved)
        self.value['sequence']=2
        self.publish()
        self.assertEqual(self.saved['quotaBytes'],str(32*1073741824))
        self.value['diskBinding']=self.disk|{'filesystemUuid':INSTANCE}
        with self.assertRaises(ValueError):self.publish(disk_binding=self.value['diskBinding'])

    def test_noninteger_quota_and_foreign_identity_are_rejected(self):
        original=deepcopy(self.value)
        for key,value in (('quota_gib',True),('quota_gib',1.5),('quota_gib',0),('quota_gib',2147483648),
                ('account_id',CONTROLLER),('instance_id',USER),('observed_at','2026-10-11T12:00:00')):
            self.value=deepcopy(original);self.value['policy'][key]=value
            with self.subTest(key=key,value=value),self.assertRaises(ValueError):request(self.value)

    def test_largest_quota_remains_exact_above_javascript_safe_integer(self):
        self.value['policy']['quota_gib']=2147483647
        self.publish()
        self.assertEqual(self.saved['quotaBytes'],'2305843008139952128')

    def test_filesystem_measurement_uses_allocated_blocks_and_rejects_foreign_mount_or_boot(self):
        self.publish()
        args=dict(state=self.saved,device=123,disk=self.disk,boot=USER,
                  geometry=SimpleNamespace(f_blocks=4_000_000,f_bfree=3_000_000,f_frsize=4096),now_us=self.f.f.now)
        result=usage_receipt(self.value,**args)
        self.assertEqual((result['usedBytes'],result['filesystemBytes']),('4096000000','16384000000'))
        for changes in ({'device':124},{'boot':INSTANCE},{'disk':self.disk|{'diskUniqueId':USER}},
                        {'geometry':SimpleNamespace(f_blocks=4,f_bfree=5,f_frsize=4096)},
                        {'geometry':SimpleNamespace(f_blocks=4_000_000_000,f_bfree=0,f_frsize=4096)}):
            with self.subTest(changes=changes),self.assertRaises(ValueError):usage_receipt(self.value,**(args|changes))
