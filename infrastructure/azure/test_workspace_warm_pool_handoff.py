from copy import deepcopy
import json
import threading
import unittest

import test_workspace_warm_pool_assignment as journal
import test_workspace_warm_pool_contract as anonymous
from test_workspace_billing import USER, WORKSPACE, INSTANCE
from workspace_billing_power import BillingPower
from workspace_billing import BillingStateError, BillingDenied
from workspace_billing_observer import VM_API, DISK_API
from workspace_warm_pool_contract import slot_tags,claim_request
from workspace_warm_pool_guest_assignment import expected_receipt,PREFIX
from workspace_warm_pool_handoff import WarmHandoff,TIMEOUT_US


class HandoffTests(unittest.TestCase):
    def setUp(self):
        self.f=journal.AssignmentTests('runTest');self.f.setUp();self.addCleanup(self.f.doCleanups)
        self.c=self.f.c;self.f.write(self.f.value)
        self.c.warm_pool.assignment_lock=threading.Lock()
        self.now=1_000_000;self.power=BillingPower(self.c,self.f.f.accounts,clock=lambda:self.now)
        self.handoff=WarmHandoff(self.power)
        fixture=anonymous.WarmContractTests('runTest');fixture.setUp()
        self.vm=deepcopy(fixture.vm);intent=self.f.slot['intent']
        self.vm['tags']=slot_tags(intent);self.vm['properties']['vmId']=INSTANCE
        self.vm['properties']['storageProfile']['imageReference']['id']=intent['imageVersionId']
        self.vm_id=self.vm['id']
        self.c.azure.responses[self.vm_id+VM_API]=(200,self.vm)
        self.disk=deepcopy(self.f.f.disk)
        self.disk['managedBy']=None;self.disk['properties']['diskState']='Unattached'
        self.calls=[];self.publish_disk=True;self.attach=True;self.lose=False;self.lose_guest=False;self.guest_calls=0
        read=self.c.azure.call
        def call(method,path,body=None):
            self.assertFalse(self.c.lock._is_owned())
            if method=='GET':return read(method,path)
            self.assertEqual(method,'PUT');self.assertEqual(self.c.read(USER)['operation']['phase'],'disk-submitted')
            self.calls.append((method,path))
            if self.publish_disk:
                self.c.azure.responses[self.f.f.disk_id+DISK_API]=(200,self.disk)
                self.c.azure.responses[path]=(200,self.f.f.deployment)
            if self.lose:raise TimeoutError('synthetic lost PUT response')
            return 202,{},None
        self.c.azure.call=call
        def attach(configuration,intent,observation,binding,*,now_us,request_id,claim=None,retry_at_us=None):
            self.assertFalse(self.c.lock._is_owned())
            operation=self.c.read(USER)['operation'];self.assertEqual(operation['phase'],'attach-submitted')
            self.assertEqual(claim,operation['slot']['claim'])
            self.assertEqual(retry_at_us,operation.get('retryAtUs'))
            request=claim_request(configuration,intent,observation,binding,now_us=now_us,claim=claim,retry_at_us=retry_at_us)
            self.assertEqual(request,operation['attachRequest']);self.assertEqual(request_id,operation['id'])
            self.calls.append(('PATCH',request['path']))
            if self.attach:
                self.vm['tags']=request['body']['tags']
                self.vm['properties']['storageProfile']['dataDisks']=request['body']['properties']['storageProfile']['dataDisks']
                self.disk['managedBy']=self.vm_id;self.disk['properties']['diskState']='Attached'
            if self.lose:raise TimeoutError('synthetic lost PATCH response')
            return 202,{},None
        self.c.azure.attach_warm_disk=attach
        def command(name,script):
            self.assertFalse(self.c.lock._is_owned())
            self.assertEqual(name,intent['vmName']);self.assertIn('EDITORLM_WARM_HOME_SCRIPT',script)
            self.guest_calls+=1
            if self.lose_guest:raise TimeoutError('synthetic lost guest response')
            return PREFIX+json.dumps(expected_receipt(self.c.read(USER)['operation']))
        self.c.azure.command=command

    def step(self):return self.handoff.advance(USER)

    def test_updating_standby_waits_then_resumes_the_same_claim(self):
        initial = self.c.read(USER)['operation']
        self.vm['properties']['provisioningState'] = 'Updating'
        self.assertEqual(self.handoff.advance_ready(USER), {'action': 'wait'})
        self.assertEqual(self.c.read(USER)['operation'], initial)
        self.assertEqual(self.calls, [])

        self.vm['properties']['provisioningState'] = 'Succeeded'
        self.step()
        self.step()
        self.vm['properties']['provisioningState'] = 'Updating'
        self.assertEqual(self.handoff.advance_ready(USER), {'action': 'wait'})
        self.assertEqual(self.c.read(USER)['operation']['phase'], 'disk-ready')
        self.assertEqual([method for method, _ in self.calls], ['PUT'])

        self.vm['properties']['provisioningState'] = 'Succeeded'
        self.step()
        operation = self.c.read(USER)['operation']
        self.assertEqual(operation['phase'], 'attach-submitted')
        self.assertEqual(operation['id'], initial['id'])
        self.assertEqual([method for method, _ in self.calls], ['PUT', 'PATCH'])

    def test_updating_standby_with_foreign_tags_still_fails(self):
        self.vm['properties']['provisioningState'] = 'Updating'
        self.vm['tags']['ownerId'] = USER
        self.assertEqual(self.handoff.advance_ready(USER),
                         {'action': 'failed', 'reason': 'warm-assignment-unconfirmed'})
        self.assertEqual(self.calls, [])

    def test_operator_retry_preserves_claim_and_resumes_only_one_unsubmitted_attachment(self):
        self.step();self.step();before=self.c.read(USER)['operation']
        self.c._started=False;self.c.jobs={}
        self.now=before['slot']['claim']['claimedAtUs']+TIMEOUT_US+1
        result=self.handoff.retry_unattached(USER,before['id'])
        self.assertEqual(result,{'action':'retry-prepared','retryAtUs':self.now})
        self.assertEqual(self.c.read(USER)['operation'],dict(before,retryAtUs=self.now))
        self.assertEqual([call[0] for call in self.calls],['PUT'])
        with self.assertRaises(BillingStateError):self.handoff.retry_unattached(USER,before['id'])
        self.assertEqual(self.step(),{'action':'wait'})
        self.assertEqual(self.c.read(USER)['operation']['phase'],'attach-submitted')
        self.assertEqual([call[0] for call in self.calls],['PUT','PATCH'])
        self.now+=TIMEOUT_US+1
        self.assertEqual(self.step()['action'],'failed')
        self.assertEqual([call[0] for call in self.calls],['PUT','PATCH'])

    def test_operator_retry_refuses_running_controller_foreign_operation_and_changed_disk(self):
        self.step();self.step();before=self.c.read(USER)
        self.now=before['operation']['slot']['claim']['claimedAtUs']+TIMEOUT_US+1
        self.c._started=True;self.c.jobs={}
        with self.assertRaises(BillingStateError):self.handoff.retry_unattached(USER,before['operation']['id'])
        self.c._started=False
        with self.assertRaises(BillingStateError):self.handoff.retry_unattached(USER,WORKSPACE)
        self.disk['managedBy']=self.vm_id
        self.c.azure.responses[self.f.f.disk_id+DISK_API]=(200,self.disk)
        with self.assertRaises(BillingStateError):self.handoff.retry_unattached(USER,before['operation']['id'])
        self.assertEqual(self.c.read(USER),before)
        self.assertEqual([call[0] for call in self.calls],['PUT'])

    def test_operator_retry_requires_funding_and_never_reopens_a_submitted_attachment(self):
        self.step();self.step();before=self.c.read(USER)['operation']
        self.c._started=False;self.c.jobs={}
        self.now=before['slot']['claim']['claimedAtUs']+TIMEOUT_US+1
        self.f.f.accounts.admission_denied=True
        with self.assertRaises(BillingDenied):self.handoff.retry_unattached(USER,before['id'])
        self.assertEqual(self.c.read(USER)['operation'],before)
        self.assertEqual([call[0] for call in self.calls],['PUT'])
        self.f.f.accounts.admission_denied=False
        self.handoff.retry_unattached(USER,before['id']);self.step()
        submitted=self.c.read(USER)['operation'];self.assertEqual(submitted['phase'],'attach-submitted')
        self.now+=TIMEOUT_US+1
        with self.assertRaises(BillingStateError):self.handoff.retry_unattached(USER,before['id'])
        self.assertEqual(self.c.read(USER)['operation'],submitted)
        self.assertEqual([call[0] for call in self.calls],['PUT','PATCH'])

    def test_claimed_slot_can_attach_after_pool_expiry_with_fresh_identity_and_same_deadline(self):
        self.step();self.step()
        self.assertEqual(self.c.read(USER)['operation']['phase'],'disk-ready')
        self.now=self.f.slot['intent']['expiresAtUs']+1
        # Disabling anonymous selection does not erase a durable owner claim.
        self.c.configuration['warmPool']['enabled']=False
        self.assertEqual(self.step(),{'action':'wait'})
        self.assertEqual(self.c.read(USER)['operation']['phase'],'attach-submitted')
        self.assertEqual([call[0] for call in self.calls],['PUT','PATCH'])
        self.assertEqual(self.c.read(USER)['operation']['slot'],self.f.slot)
        self.now=self.f.slot['claim']['claimedAtUs']+TIMEOUT_US+1
        self.assertEqual(self.step(),{'action':'failed','reason':'warm-assignment-unconfirmed'})
        self.assertEqual([call[0] for call in self.calls],['PUT','PATCH'])

    def test_normal_power_entry_chooses_claim_without_cold_deployment(self):
        from test_workspace_registration import OWNER
        self.c._write_record(self.f.original)
        self.f.f.accounts.provisioning_offer=self.f.f.registry.provisioning_offer
        self.f.f.accounts.bind_workspace=self.f.f.registry.bind_workspace
        requests=[]
        def reads(method,path,body=None):
            requests.append(method);self.assertEqual(method,'GET')
            status,value=self.c.azure.responses.get(path,(404,None))
            return status,{},deepcopy(value)
        self.c.azure.call=reads
        self.assertEqual(self.power.launch(USER,OWNER),{'action':'wait'})
        self.assertEqual(self.c.read(USER)['operation']['kind'],'billing-warm')
        self.assertEqual(self.c.read(USER)['operation']['slot'],self.f.slot)
        self.assertEqual(self.calls,[])
        self.assertEqual(len(self.f.f.accounts.reserve_calls),1)
        self.assertEqual(self.power.tick(USER),{'action':'wait'})

    def test_lost_guest_reply_retries_fenced_preparation_without_repeating_attachment(self):
        for _ in range(4):self.step()
        self.lose_guest=True
        with self.assertRaises(TimeoutError):self.step()
        self.assertEqual(self.c.read(USER)['operation']['phase'],'attached')
        self.lose_guest=False
        self.assertEqual(self.step(),{'action':'wait'})
        self.assertEqual(self.c.read(USER)['operation']['phase'],'guest-ready')
        self.assertEqual([x[0] for x in self.calls],['PUT','PATCH'])
        self.assertEqual(self.guest_calls,2)

    def test_lost_provider_replies_resume_observation_then_atomic_metered_handoff(self):
        self.lose=True
        phases=['disk-submitted','disk-ready','attach-submitted','attached','guest-ready']
        for phase in phases:
            self.assertEqual(self.step(),{'action':'wait'})
            self.assertEqual(self.c.read(USER)['operation']['phase'],phase)
            self.handoff=WarmHandoff(self.power)
        # The final ordinary meter intentionally owns its normal financial lock.
        # Drop only the test's out-of-lock assertion for ordinary metering.
        def reads(method,path,body=None):
            self.assertEqual(method,'GET')
            status,value=self.c.azure.responses.get(path,(404,None))
            return status,{},deepcopy(value)
        self.c.azure.call=reads
        result=self.step();record=self.c.read(USER)
        self.assertEqual(result['action'],'continue')
        self.assertTrue(result['allow_new_work'])
        self.assertIsNone(record['operation'])
        self.assertEqual(record['billingCompute']['vmName'],self.f.slot['intent']['vmName'])
        self.assertEqual(record['billingCompute']['azureVmId'],INSTANCE)
        self.assertEqual(record['billingCompute']['azureDiskUniqueId'],USER)
        self.assertEqual([call[0] for call in self.calls],['PUT','PATCH'])
        self.assertEqual(self.guest_calls,1)
        self.assertEqual(len(self.f.f.accounts.reserve_calls),1)

    def test_unknown_disk_submission_is_not_repeated_and_deadline_is_explicit_failure(self):
        self.publish_disk=False;self.lose=True
        self.assertEqual(self.step()['action'],'wait')
        for _ in range(3):self.assertEqual(self.step()['action'],'wait')
        self.assertEqual([x[0] for x in self.calls],['PUT'])
        self.now=self.f.slot['claim']['claimedAtUs']+TIMEOUT_US+1
        self.assertEqual(self.step(),{'action':'failed','reason':'warm-assignment-unconfirmed'})
        self.assertEqual(self.c.read(USER)['operation']['phase'],'disk-submitted')
        self.assertEqual(self.c.read(USER)['billing']['current']['start'],None)

    def test_unknown_attachment_does_not_repeat_patch_or_prepare_guest(self):
        self.attach=False;self.lose=True
        for _ in range(7):self.assertEqual(self.step()['action'],'wait')
        self.assertEqual([x[0] for x in self.calls],['PUT','PATCH'])
        self.assertEqual(self.guest_calls,0)
        self.assertEqual(self.c.read(USER)['operation']['phase'],'attach-submitted')

    def test_foreign_running_canonical_vm_blocks_every_mutation(self):
        self.c.azure.responses[self.f.f.vm_id+VM_API]=(200,self.f.f.vm)
        self.assertEqual(self.step()['action'],'failed')
        self.assertEqual(self.calls,[]);self.assertEqual(self.guest_calls,0)

    def test_changed_disk_identity_after_submission_blocks_attachment(self):
        self.step();self.step();self.disk['properties']['uniqueId']=WORKSPACE
        self.assertEqual(self.step()['action'],'failed')
        self.assertEqual([x[0] for x in self.calls],['PUT'])

    def test_funding_denied_before_disk_or_guest_never_advances_mutation(self):
        self.f.f.accounts.admission_denied=True
        self.assertEqual(self.step()['action'],'denied');self.assertEqual(self.calls,[])
        self.f.f.accounts.admission_denied=False
        for _ in range(4):self.step()
        self.f.f.accounts.admission_denied=True
        self.assertEqual(self.step()['action'],'denied');self.assertEqual(self.guest_calls,0)
        self.assertEqual(self.c.read(USER)['operation']['phase'],'attached')

    def test_replaced_anonymous_physical_machine_is_never_claimed(self):
        self.vm['properties']['vmId']=USER
        self.assertEqual(self.step()['action'],'failed');self.assertEqual(self.calls,[])

    def test_concurrent_handoff_worker_returns_without_provider_calls(self):
        with self.c.warm_pool.assignment_lock:self.assertEqual(self.step(),{'action':'wait'})
        self.assertEqual(self.calls,[])

    def test_ready_phases_complete_in_one_worker_without_duplicate_mutations(self):
        # The final financial observation legitimately owns the meter lock;
        # preserve the mutation assertions while allowing that read.
        original=self.c.azure.call
        def call(method,path,body=None):
            if method=='GET' and self.c.read(USER).get('operation') is None:
                status,value=self.c.azure.responses.get(path,(404,None))
                return status,{},deepcopy(value)
            return original(method,path,body)
        self.c.azure.call=call
        result=self.handoff.advance_ready(USER)
        self.assertEqual(result['action'],'continue')
        self.assertIsNone(self.c.read(USER)['operation'])
        self.assertEqual([x[0] for x in self.calls],['PUT','PATCH'])
        self.assertEqual(self.guest_calls,1)
        self.assertEqual(len(self.f.f.accounts.reserve_calls),1)

    def test_ready_batch_yields_on_pending_disk_or_attachment_without_polling(self):
        self.publish_disk=False
        self.assertEqual(self.handoff.advance_ready(USER),{'action':'wait'})
        self.assertEqual(self.c.read(USER)['operation']['phase'],'disk-submitted')
        self.assertEqual([x[0] for x in self.calls],['PUT'])
        self.c.azure.responses[self.f.f.disk_id+DISK_API]=(200,self.disk)
        self.c.azure.responses[self.calls[0][1]]=(200,self.f.f.deployment)
        self.attach=False
        self.assertEqual(self.handoff.advance_ready(USER),{'action':'wait'})
        self.assertEqual(self.c.read(USER)['operation']['phase'],'attach-submitted')
        self.assertEqual([x[0] for x in self.calls],['PUT','PATCH'])
        self.assertEqual(self.guest_calls,0)

    def test_ready_batch_rechecks_funding_between_mutations(self):
        original=self.c.azure.call
        def call(method,path,body=None):
            result=original(method,path,body)
            if method=='PUT':self.f.f.accounts.admission_denied=True
            return result
        self.c.azure.call=call
        self.assertEqual(self.handoff.advance_ready(USER),{'action':'denied'})
        self.assertEqual([x[0] for x in self.calls],['PUT'])
        self.assertEqual(self.guest_calls,0)

    def test_ready_batch_lost_reply_observes_before_proceeding(self):
        self.publish_disk=False;self.lose=True
        self.assertEqual(self.handoff.advance_ready(USER),{'action':'wait'})
        self.assertEqual(self.handoff.advance_ready(USER),{'action':'wait'})
        self.assertEqual([x[0] for x in self.calls],['PUT'])
        self.assertEqual(self.guest_calls,0)

    def test_ready_batch_rechecks_deadline_after_each_completed_submission(self):
        original=self.c.azure.call
        def call(method,path,body=None):
            result=original(method,path,body)
            if method=='PUT':self.now=self.f.slot['claim']['claimedAtUs']+TIMEOUT_US+1
            return result
        self.c.azure.call=call
        self.assertEqual(self.handoff.advance_ready(USER),{'action':'failed','reason':'warm-assignment-unconfirmed'})
        self.assertEqual([x[0] for x in self.calls],['PUT'])
        self.assertEqual(self.guest_calls,0)


if __name__=='__main__':unittest.main()
