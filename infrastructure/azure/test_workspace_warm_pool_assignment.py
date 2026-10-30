from copy import deepcopy
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import test_workspace_billing_observer as physical
from test_workspace_billing import USER, WORKSPACE
from test_workspace_warm_pool_binding import claim_fixture
from workspace_billing import BillingStateError, BillingUnavailable
from workspace_control import Fault
from workspace_warm_pool_catalog import WarmCatalog
from workspace_warm_pool_contract import claim_request
from workspace_warm_pool_assignment import prepare, save, checked, disk_request, save_retry


class AssignmentTests(unittest.TestCase):
    def test_retry_cannot_be_injected_at_claim_or_changed_during_ordinary_progress(self):
        from workspace_warm_pool_contract import HANDOFF_TIMEOUT_US
        retry=self.slot['claim']['claimedAtUs']+HANDOFF_TIMEOUT_US+1
        with self.assertRaises(BillingStateError):self.write(dict(self.value,retryAtUs=retry))
        self.write(self.value);self.advance('disk-submitted');self.advance('disk-ready',diskUniqueId=USER)
        before=self.c.read(USER);previous=before['operation']
        proposed=deepcopy(before);proposed['operation']=dict(previous,retryAtUs=retry)
        self.c._started=False;self.c.jobs={}
        with self.assertRaises(BillingStateError):save_retry(self.c,dict(proposed,generation=999),previous)
        self.assertEqual(self.c.read(USER),before)
        save_retry(self.c,proposed,previous)
        request=claim_request(self.c.configuration,self.slot['intent'],self.slot['observation'],
            {k:self.slot['claim'][k] for k in ('userId','workspaceId','instanceId','cycleId')},now_us=102)
        with self.assertRaises(BillingStateError):self.advance('attach-submitted',attachRequest=request,retryAtUs=retry+1)
        retried=self.c.read(USER)
        with self.assertRaises(BillingStateError):save_retry(self.c,retried,retried['operation'])
        self.assertEqual(self.c.read(USER),retried)

    def setUp(self):
        self.f=physical.ObservationTests(methodName='runTest')
        self.f.setUp();self.addCleanup(self.f.doCleanups);self.f.reserve()
        self.c=self.f.store; fixture=claim_fixture(self.f)
        self.catalog=WarmCatalog(self.c.root/'warm-pool',self.c.configuration,self.c.lock)
        self.c.warm_pool=SimpleNamespace(pool=SimpleNamespace(catalog=self.catalog))
        for phase in ('planned','creating','ready'):
            previous=self.catalog.read();value=deepcopy(previous);value['revision']+=1
            value['slots']=[dict(intent=fixture['intent'],phase=phase,claim=None,
                                observation=fixture['observation'] if phase=='ready' else None)]
            self.catalog.save(previous,value)
        record=self.c.read(USER)
        self.slot=self.catalog.claim(USER,WORKSPACE,record['billingCompute']['instanceId'],record['billing']['cycle_id'],102)
        self.original=deepcopy(record)
        self.value=prepare(self.c.configuration,record,self.slot)

    def write(self,value,previous=None):
        record=self.c.read(USER);record['operation']=deepcopy(value)
        self.c.save_billing_warm(record,previous)

    def advance(self,phase,**extra):
        previous=self.c.read(USER)['operation']
        value=dict(previous,phase=phase,**extra)
        self.write(value,previous)
        return value

    def until_attached(self):
        self.write(self.value)
        self.advance('disk-submitted')
        self.advance('disk-ready',diskUniqueId=USER)
        request=claim_request(self.c.configuration,self.slot['intent'],self.slot['observation'],
            {k:self.slot['claim'][k] for k in ('userId','workspaceId','instanceId','cycleId')},now_us=102)
        self.advance('attach-submitted',attachRequest=request)
        return self.advance('attached')

    def test_restart_retains_original_compute_until_final_atomic_handoff(self):
        operation=self.until_attached()
        self.assertEqual(self.c.read(USER)['billingCompute'],self.original['billingCompute'])
        receipt=dict(schemaVersion=1,assignmentId=operation['id'],slotId=operation['binding']['slotId'],
            azureVmId=operation['binding']['azureVmId'],diskUniqueId=USER,state='fenced-home-ready')
        operation=self.advance('guest-ready',guestReceipt=receipt)
        supplied=self.c.read(USER);supplied['operation']=None
        save(self.c,supplied,operation,complete=True)
        after=self.c.read(USER)
        self.assertIsNone(after['operation'])
        self.assertEqual(after['billingCompute']['vmName'],operation['binding']['vmName'])
        self.assertEqual(after['billingCompute']['azureDiskUniqueId'],USER)
        self.assertEqual(after['billing'],self.original['billing'])
        self.assertEqual(after['billingRegistration'],self.original['billingRegistration'])
        self.assertEqual(after['billingCompute']['instanceId'],self.original['billingCompute']['instanceId'])
        self.c.save(self.original)
        self.assertEqual(self.c.read(USER)['vmName'],after['vmName'])
        self.assertEqual(self.c.read(USER)['billingCompute'],after['billingCompute'])
        with self.assertRaises(BillingStateError):save(self.c,supplied,operation,complete=True)

    def test_stale_ordinary_and_financial_writers_cannot_erase_assignment(self):
        self.write(self.value)
        before=self.c.read(USER)
        self.c.save(self.original)
        self.assertEqual(self.c.read(USER),before)
        stale=deepcopy(before);stale['billing']['phase']='closed'
        with self.assertRaises(Fault):self.c.save_billing_fields(stale,{'billing','billingHistory'})
        stale=deepcopy(before);stale['billingCompute']['vmName']='editorlm-ws-ffffffff'
        with self.assertRaises(Fault):self.c.save_billing_fields(stale,{'billingCompute'})
        self.assertEqual(self.c.read(USER),before)

    def test_claim_without_durable_catalog_evidence_is_rejected(self):
        other=deepcopy(self.value);other['slot']['observation']['etag']='"forged"'
        from workspace_warm_pool_binding import from_claim
        other['binding']=from_claim(self.c.configuration,other['slot'],self.original)
        with self.assertRaises(BillingStateError):self.write(other)
        self.assertEqual(self.c.read(USER),self.original)

    def test_crash_before_record_write_recovers_same_claim_not_another_slot(self):
        with patch.object(self.c,'_write_record',side_effect=OSError('simulated crash')):
            with self.assertRaises(OSError):self.write(self.value)
        record=self.c.read(USER)
        reclaimed=self.catalog.claim(USER,WORKSPACE,record['billingCompute']['instanceId'],record['billing']['cycle_id'],103)
        self.assertEqual(reclaimed,self.slot)
        self.write(prepare(self.c.configuration,record,reclaimed))
        self.assertEqual(self.c.read(USER)['operation']['binding'],self.value['binding'])

    def test_conflicting_operation_or_changed_funding_blocks_stale_assignment(self):
        for field,changed in [('operation',{'kind':'billing-archive'}),('billing',dict(self.original['billing'],drain=True,drain_reason='funding_denied')),
                              ('workspaceId',USER),('generation',99)]:
            with self.subTest(field=field):
                self.c._write_record(self.original)
                supplied=deepcopy(self.original);supplied['operation']=self.value
                current=deepcopy(self.original);current[field]=changed;self.c._write_record(current)
                with self.assertRaises(BillingStateError):save(self.c,supplied,None)
                self.assertEqual(self.c.read(USER),current)

    def test_reserved_admission_never_accepts_running_closed_or_wrong_owner_hold(self):
        for change in ('running','drain','no-hold','wrong-owner','second-hour','started','unreserved'):
            record=deepcopy(self.original)
            if change=='running':record['billing']['phase']='running'
            elif change=='drain':record['billing']['drain']=True
            elif change=='no-hold':record['billing']['current']=None
            elif change=='wrong-owner':record['billing']['current']['intent']['account_id']=WORKSPACE
            elif change=='second-hour':record['billing']['current']['intent']['hour_number']=1
            elif change=='started':record['billing']['current']['start']=100
            else:record['billing']['current']['receipt']['state']='released'
            with self.subTest(change=change),self.assertRaises((BillingStateError,BillingUnavailable)):prepare(self.c.configuration,record,self.slot)

    def test_submitted_dispatch_cannot_be_reset_or_funding_mutated(self):
        self.write(self.value);submitted=self.advance('disk-submitted')
        with self.assertRaises(BillingStateError):self.write(self.value,submitted)
        changed=deepcopy(submitted);changed.update(phase='disk-ready',diskUniqueId=USER)
        changed['originalCompute']['diskGiB']=512
        with self.assertRaises(BillingStateError):self.write(changed,submitted)
        self.assertEqual(self.c.read(USER)['operation'],submitted)

    def test_guest_result_cannot_bypass_attachment_or_name_another_disk(self):
        attached=self.until_attached()
        supplied=self.c.read(USER);supplied['operation']=None
        with self.assertRaises(BillingStateError):save(self.c,supplied,attached,complete=True)
        invalid=dict(schemaVersion=1,assignmentId=attached['id'],slotId=attached['binding']['slotId'],
            azureVmId=attached['binding']['azureVmId'],diskUniqueId=WORKSPACE,state='fenced-home-ready')
        with self.assertRaises(BillingStateError):self.advance('guest-ready',guestReceipt=invalid)
        self.assertEqual(self.c.read(USER)['operation'],attached)

    def test_disk_only_deployment_uses_personal_name_and_never_redeclares_retained_disk(self):
        request=disk_request(self.c.configuration,self.original)
        rendered=request['body']['properties']['template']
        self.assertEqual([r['type'] for r in rendered['resources']],['Microsoft.Compute/disks'])
        self.assertEqual(set(rendered['parameters']),{'workspaceName','ownerId','workspaceId'})
        self.assertEqual(request['body']['properties']['parameters']['workspaceName']['value'],'editorlm-ws-'+WORKSPACE[:8])
        record=dict(self.original,diskId=self.f.disk_id,diskUniqueId=USER,filesystemUuid=WORKSPACE,diskContract=1,lifecycle='restoring')
        restored=disk_request(self.c.configuration,record)
        self.assertEqual(restored['body']['properties']['template']['resources'],[])
        self.assertEqual(restored['path'],request['path'])


if __name__=='__main__':unittest.main()
