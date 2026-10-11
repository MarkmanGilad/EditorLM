"""Real activation/store and guest journal; Azure, devices and commands are synthetic."""
import base64
from copy import deepcopy
import json
import re
import unittest
from uuid import uuid4

import test_workspace_billing_activation as activation
from test_workspace_billing import USER
from workspace_billing import admission_current, BillingStateError
from workspace_control import Control, Fault
from workspace_filesystem_growth import GIB, grow
from workspace_filesystem_growth_control import growth_complete, growth_request, pending_growth


class GrowthActivationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):activation.ActivationTests.setUpClass()

    def setUp(self):
        self.a=activation.ActivationTests();self.addCleanup(self.a.doCleanups);self.a.setUp()
        self.s=self.a.s;self.store=self.s.store
        record=self.store.read(USER)
        record['billingDiskGrowth']=pending_growth(record,str(uuid4()))
        self.store._write_record(record)
        self.geometry=dict(filesystemUuid=record['filesystemUuid'],deviceBytes=record['billingCompute']['diskGiB']*GIB,
            blockSize=4096,blockCount=record['billingCompute']['diskGiB']*GIB//8192,deviceNumber=1)
        self.journal=None;self.resize_calls=[];self.requests=[]
        self.lost=False;self.unresolved=False;self.bad=False;self.elapsed=0;self.after=lambda:None
        original=self.store.azure.command.side_effect
        def command(name,script):
            if "<<'EDITORLM_FILESYSTEM_GROWTH'" not in script:return original(name,script)
            self.assertFalse(self.a.permit.exists());self.assertFalse(any(self.a.services.values()))
            saved=self.store.read(USER)
            self.assertEqual(saved['operation']['kind'],'billing-activation')
            value=json.loads(base64.b64decode(re.findall(r"base64.b64decode\('([^']+)'\)",script)[0]))['request']
            self.assertEqual(saved['billingDiskGrowth']['request'],value)
            self.requests.append(deepcopy(value))
            def save(item):self.journal=deepcopy(item)
            def resize(blocks):
                self.assertEqual(self.journal['state'],'submitted');self.resize_calls.append(blocks)
                if self.unresolved:raise TimeoutError('synthetic unresolved resize')
                self.geometry['blockCount']=blocks
            result=grow(value,previous=self.journal,inspect=lambda:dict(self.geometry),resize=resize,save=save)
            self.s.now+=self.elapsed;self.after()
            if self.lost:self.lost=False;raise TimeoutError('synthetic lost growth reply')
            if self.bad:result['requestHash']='0'*64
            return 'EDITORLM_FILESYSTEM_GROWTH='+json.dumps(result)
        self.store.azure.command.side_effect=command

    def test_filesystem_is_completed_before_a_fresh_activation_grant_opens_editor(self):
        self.elapsed=120_000_000
        self.assertEqual(self.a.advance(),{'action':'wait'})
        self.assertTrue(growth_complete(self.store.read(USER)))
        self.assertFalse(self.a.permit.exists());self.assertEqual(self.a.starts,[])
        self.assertEqual(self.a.advance(),{'action':'ready'})
        self.assertEqual(len(self.resize_calls),1);self.assertEqual(len(self.requests),1)
        self.assertGreater(self.a.requests[0]['grant']['expiresAt'],self.s.now/1_000_000)
        self.assertTrue(Control.ready(self.store,self.store.read(USER)))

    def test_lost_guest_reply_restarts_with_identical_request_and_no_second_resize(self):
        self.lost=True
        with self.assertRaises(TimeoutError):self.a.advance()
        self.assertFalse(growth_complete(self.store.read(USER)))
        self.s.provisioner=self.s.service()
        self.assertEqual(self.a.advance(),{'action':'wait'})
        self.assertEqual(self.requests[0],self.requests[1]);self.assertEqual(len(self.resize_calls),1)
        self.assertEqual(self.a.advance(),{'action':'ready'})

    def test_unresolved_dispatch_never_resizes_twice_or_opens_editor(self):
        self.unresolved=True
        with self.assertRaises(TimeoutError):self.a.advance()
        self.unresolved=False
        with self.assertRaisesRegex(ValueError,'reconciliation_required'):self.a.advance()
        self.assertEqual(len(self.resize_calls),1);self.assertFalse(self.a.permit.exists())
        self.assertFalse(Control.ready(self.store,self.store.read(USER)))

    def test_durable_request_failure_prevents_guest_command(self):
        original=self.store.save_billing_growth_guest
        def fail(*args):raise OSError('synthetic fsync failure')
        self.store.save_billing_growth_guest=fail
        with self.assertRaises(OSError):self.a.advance()
        self.assertEqual(self.requests,[]);self.assertFalse(self.a.permit.exists())
        self.store.save_billing_growth_guest=original
        self.assertEqual(self.a.advance(),{'action':'wait'})

    def test_lost_controller_receipt_save_recovers_completed_guest_journal(self):
        original=self.store.save_billing_growth_guest
        def fail(record,expected):
            if record['billingDiskGrowth']['receipt'] is not None:raise OSError('synthetic fsync failure')
            return original(record,expected)
        self.store.save_billing_growth_guest=fail
        with self.assertRaises(OSError):self.a.advance()
        self.store.save_billing_growth_guest=original
        self.assertEqual(self.a.advance(),{'action':'wait'})
        self.assertEqual(len(self.resize_calls),1);self.assertEqual(self.requests[0],self.requests[1])

    def test_receipt_and_current_physical_identity_are_both_required(self):
        self.bad=True
        with self.assertRaises(ValueError):self.a.advance()
        self.assertFalse(growth_complete(self.store.read(USER)));self.assertFalse(self.a.permit.exists())
        self.bad=False
        self.after=lambda:self.s.disk['properties'].update(uniqueId=str(uuid4()))
        with self.assertRaises(BillingStateError):self.a.advance()
        self.assertFalse(growth_complete(self.store.read(USER)));self.assertFalse(self.a.permit.exists())

    def test_retained_disk_reuses_request_from_an_earlier_vm_incarnation(self):
        record=self.store.read(USER);state=record['billingDiskGrowth']
        old=growth_request(record,state['operationId']);old['instanceId']=str(uuid4())
        state['request']=old;self.store._write_record(record)
        self.assertEqual(self.a.advance(),{'action':'wait'})
        self.assertEqual(self.requests,[old])
        self.assertNotEqual(old['instanceId'],self.store.read(USER)['billingCompute']['instanceId'])

    def test_initial_request_writer_requires_current_incarnation_and_activation_fence(self):
        record=self.store.read(USER);state=deepcopy(record['billingDiskGrowth'])
        record['billingDiskGrowth']['request']=growth_request(record,state['operationId'])
        with self.assertRaises(Fault):self.store.save_billing_growth_guest(record,state)
        original=self.store.save_billing_growth_guest
        def wrong_instance(record,expected):
            record['billingDiskGrowth']['request']['instanceId']=str(uuid4())
            return original(record,expected)
        self.store.save_billing_growth_guest=wrong_instance
        with self.assertRaises(Fault):self.a.advance()
        self.assertEqual(self.requests,[]);self.assertFalse(self.a.permit.exists())

    def test_stale_ordinary_save_and_guest_writer_cannot_remove_or_roll_back_gate(self):
        stale=self.store.read(USER)
        self.assertEqual(self.a.advance(),{'action':'wait'})
        completed=self.store.read(USER)['billingDiskGrowth']
        stale.pop('billingDiskGrowth');self.store.save(stale)
        self.assertEqual(self.store.read(USER)['billingDiskGrowth'],completed)
        current=self.store.read(USER);current['billingDiskGrowth']['receipt']=None
        with self.assertRaises(Fault):self.store.save_billing_growth_guest(current,completed)

    def test_pending_growth_invalidates_existing_proxy_lease_and_readiness(self):
        self.a.advance();self.assertEqual(self.a.advance(),{'action':'ready'})
        record=self.store.read(USER)
        self.assertTrue(admission_current(record,self.s.now))
        record['billingDiskGrowth']['receipt']=None;self.store._write_record(record)
        self.assertFalse(admission_current(record,self.s.now))
        self.assertFalse(Control.ready(self.store,record))
