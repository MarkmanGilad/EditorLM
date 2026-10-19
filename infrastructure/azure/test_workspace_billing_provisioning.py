from copy import deepcopy
from concurrent.futures import ThreadPoolExecutor
import json
import unittest
from unittest.mock import Mock

import test_workspace_billing_power as power_tests
import test_workspace_billing_observer as observation_tests
from test_workspace_billing import USER, WORKSPACE, INSTANCE, CONTROLLER, HOUR_US
from test_workspace_registration import OWNER
from workspace_billing import BillingStateError, BillingUnavailable
from workspace_billing_provisioning import BillingProvisioner
from workspace_billing_identity import identity_target
from workspace_control import Coder, Control, Fault
from workspace_billing_observer import VM_API, DEPLOYMENT_API

EMAIL='owner@example.com'
AGENT='agent_private_'+'c'*40


class ProvisioningTests(unittest.TestCase):
    record_compute=observation_tests.ObservationTests.record_compute
    publish_vm=observation_tests.ObservationTests.publish_vm
    restart=power_tests.PowerTests.restart

    def setUp(self):
        power_tests.PowerTests.setUp(self)
        self.store._write_record({'userId':USER,'email':EMAIL,'status':'pending'})
        self.store.configuration.update(publishableKey='sb_publishable_fixture',accountDeployment={
            'name':'credits-new-azure','projectRef':'a'*20,'origin':'https://test-account.editorlm.com','ledgerUnit':'microcredits'})
        self.accounts.origin='https://test-account.editorlm.com'
        self.store.verify=Mock(); self.store.verify.identity.return_value=(USER,EMAIL)
        self.store.verify.credit_target=identity_target(self.store.configuration)
        self.owner={'id':CONTROLLER,'email':EMAIL,'username':'fixture-owner','status':'active','login_type':'oidc','roles':[]}
        self.workspace['latest_build']['status']='running'
        self.metadata=[]; self.coder_writes=[]; self.lost_coder=False
        coder=object.__new__(Coder); coder.workspace_name='integration-workspace'; coder.token='unused'
        def call(method,path,body=None):
            if method=='POST':
                # No Azure or credit mutation can precede the durable metadata
                # intent, including an unknown Coder response.
                self.assertEqual(self.store.read(USER)['operation']['kind'],'billing-identity')
                self.assertEqual(path,'/users/'+CONTROLLER+'/workspaces')
                self.assertEqual(body['name'],'integration-workspace')
                self.assertEqual(body['template_id'],WORKSPACE)
                self.metadata.append(deepcopy(self.workspace)); self.coder_writes.append(body)
                if self.lost_coder:
                    self.lost_coder=False
                    raise Fault('provider_unavailable')
                return deepcopy(self.workspace)
            if path=='/users/me/organizations': return [{'id':CONTROLLER}]
            if path=='/users?limit=100&offset=0': return {'count':1,'users':[deepcopy(self.owner)]}
            if path=='/users/'+CONTROLLER: return deepcopy(self.owner)
            if path=='/workspaces?limit=100&offset=0': return {'count':len(self.metadata),'workspaces':deepcopy(self.metadata)}
            if path=='/workspaces/'+WORKSPACE: return deepcopy(self.workspace)
            if path=='/workspacebuilds/'+INSTANCE+'/state':
                return {'resources':[{'type':'coder_agent','name':'main','instances':[{'attributes':{'token':AGENT}}]}]}
            raise AssertionError((method,path,body))
        coder.call=Mock(side_effect=call); self.store.coder=coder
        def creating():
            self.compute=self.store.read(USER)['billingCompute']
            self.vm['tags']['billingInstanceId']=self.compute['instanceId']
            self.disk['tags']['billingInstanceId']=self.compute['instanceId']
            self.deployment_id=self.root+'Microsoft.Resources/deployments/'+self.compute['deploymentName']
            self.deployment={'id':self.deployment_id,'properties':{'provisioningState':'Succeeded'}}
        self.before_send=creating
        self.disk_commands=[]
        def disk_command(name,script):
            record=self.store.read(USER)
            self.assertEqual(record['operation']['kind'],'billing-disk')
            self.disk_commands.append(script)
            return 'EDITORLM_DISK_BINDING='+json.dumps({**record['operation']['binding'],'filesystemUuid':INSTANCE})
        self.store.azure.command=Mock(side_effect=disk_command)
        self.provisioner=self.service()

    def service(self):
        return BillingProvisioner(self.store,self.accounts,clock=lambda:self.now)

    def launch(self):
        return self.provisioner.launch(USER,EMAIL,OWNER)

    def test_coder_identity_then_signed_registration_hold_and_one_create(self):
        result=self.launch()
        self.assertEqual(result.decision['action'],'bootstrap')
        self.assertEqual(result.agent_token,AGENT)
        self.assertNotIn(AGENT,repr(result))
        record=self.store.read(USER)
        self.assertEqual(record['coderOwnerId'],CONTROLLER)
        self.assertEqual(record['workspaceId'],WORKSPACE)
        self.assertEqual(record['url'],'https://editorlm--integration-workspace--fixture-owner.test-workspaces.editorlm.com/')
        self.assertEqual(record['billingIdentity']['workspaceId'],WORKSPACE)
        self.assertEqual(record['billing']['phase'],'running')
        self.assertEqual(record['status'],'pending')
        self.assertIsNot(record.get('bootstrapped'),True)
        self.assertEqual(len(self.calls),1)
        self.assertEqual(len(self.accounts.reserve_calls),1)
        self.assertNotIn(OWNER,(self.store.root/(USER+'.json')).read_text())
        self.assertNotIn(AGENT,(self.store.root/(USER+'.json')).read_text())
        self.now+=HOUR_US//4
        self.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/deallocated'}]
        self.assertEqual(self.provisioner.power.tick(USER)['action'],'closed')
        self.assertEqual(next(iter(self.accounts.rows.values()))['charged_credit_units'],'10000000')

    def test_failed_azure_create_retries_through_provisioning_without_recreating_coder(self):
        self.lost=True; self.materialize=False
        self.assertEqual(self.launch().decision,{'action':'reconcile'})
        old=deepcopy(self.store.read(USER)['billingCompute'])
        failure=deepcopy(self.deployment); failure['properties']['provisioningState']='Failed'
        self.store.azure.responses[self.deployment_id+DEPLOYMENT_API]=(200,failure)
        self.provisioner=self.service()
        self.assertEqual(self.launch().decision,{'action':'closed'})
        self.assertEqual(self.accounts.finish_calls[-1][2:],(0,True))
        self.lost=False; self.materialize=True
        result=self.launch()
        self.assertEqual(result.decision,{'action':'bootstrap'})
        self.assertEqual(result.agent_token,AGENT)
        current=self.store.read(USER)
        self.assertNotEqual(current['billingCompute']['instanceId'],old['instanceId'])
        self.assertEqual(current['billingDiskInstance'],current['billingCompute']['instanceId'])
        self.assertEqual(current['billing']['phase'],'running')
        self.assertEqual(len(self.coder_writes),1)
        self.assertEqual(len(self.calls),2)
        self.assertEqual(len(self.accounts.reserve_calls),2)

    def test_lost_coder_creation_reply_reuses_named_workspace_before_any_reservation(self):
        self.lost_coder=True
        with self.assertRaises(Fault): self.launch()
        intent=deepcopy(self.store.read(USER)['operation'])
        self.assertEqual(self.calls,[]); self.assertEqual(self.accounts.reserve_calls,[])
        self.provisioner=self.service()
        self.assertEqual(self.launch().decision['action'],'bootstrap')
        self.assertEqual(len(self.coder_writes),1)
        self.assertEqual(self.store.read(USER)['billingIdentity']['operationId'],intent['id'])

    def test_crash_after_identity_pin_does_not_create_or_reserve_twice(self):
        save=self.store.save_billing_identity
        def crash(record,expected,**kwargs):
            save(record,expected,**kwargs)
            if kwargs.get('binding'): raise RuntimeError('synthetic crash after pin')
        self.store.save_billing_identity=crash
        with self.assertRaises(RuntimeError): self.launch()
        self.assertEqual(self.accounts.reserve_calls,[]); self.assertEqual(self.calls,[])
        self.store.save_billing_identity=save; self.provisioner=self.service()
        self.assertEqual(self.launch().decision['action'],'bootstrap')
        self.assertEqual(len(self.coder_writes),1)
        self.assertEqual(len(self.accounts.reserve_calls),1)

    def test_wrong_authenticated_owner_is_rejected_before_metadata_or_credit(self):
        self.store.verify.identity.return_value=(CONTROLLER,EMAIL)
        with self.assertRaises(BillingStateError): self.launch()
        self.store.coder.call.assert_not_called()
        self.assertEqual(self.registry.offers,0); self.assertEqual(self.calls,[])

    def test_account_is_reverified_after_coder_build_before_azure(self):
        self.store.verify.identity.side_effect=[(USER,EMAIL),Fault('cloud_access_unavailable',403)]
        with self.assertRaises(Fault): self.launch()
        self.assertIsNotNone(self.store.read(USER).get('billingIdentity'))
        self.assertEqual(self.accounts.reserve_calls,[]); self.assertEqual(self.calls,[])

    def test_denied_or_unavailable_offer_cannot_create_coder_or_machine(self):
        self.registry.deny=True
        self.assertEqual(self.launch().decision,{'action':'denied'})
        self.accounts.provisioning_offer=Mock(side_effect=BillingUnavailable())
        self.assertEqual(self.launch().decision,{'action':'wait'})
        self.store.coder.call.assert_not_called()
        self.assertIsNone(self.store.read(USER).get('operation'))

    def test_mismatched_offer_fails_before_coder(self):
        for key,value in [('account_id',CONTROLLER),('resource','unknown'),('disk_gib',0),('assignment_id',None)]:
            original=self.registry.offer[key]; self.registry.offer[key]=value
            with self.subTest(key=key), self.assertRaises(BillingStateError): self.launch()
            self.registry.offer[key]=original
        self.store.coder.call.assert_not_called()
        self.assertEqual(self.calls,[])

    def test_template_or_deleted_workspace_cannot_be_started_or_billed(self):
        for field,value in [('template_id',USER),('deleted',True)]:
            bad=deepcopy(self.workspace); bad[field]=value; self.metadata=[bad]
            with self.subTest(field=field), self.assertRaises(Fault): self.launch()
            self.assertEqual(self.coder_writes,[])
            self.assertEqual(self.accounts.reserve_calls,[])
        self.assertEqual(self.calls,[])

    def test_pinned_owner_or_workspace_cannot_be_replaced_by_email_or_name(self):
        self.launch(); self.calls.clear(); self.coder_writes.clear()
        self.owner['id']=INSTANCE
        with self.assertRaises(Fault): self.launch()
        self.owner['id']=CONTROLLER
        self.metadata[0]['id']=USER
        with self.assertRaises(Fault): self.launch()
        self.assertEqual(self.calls,[]); self.assertEqual(self.coder_writes,[])

    def test_shared_operation_prevents_maintenance_race_and_stale_clear(self):
        stale=self.store.read(USER)
        self.lost_coder=True
        with self.assertRaises(Fault): self.launch()
        intent=deepcopy(self.store.read(USER)['operation'])
        self.store.save(stale)
        self.assertEqual(self.store.read(USER)['operation'],intent)
        current=self.store.read(USER); current['operation']=None
        with self.assertRaises(Fault): self.store.save_billing_identity(current,None)
        self.assertEqual(self.calls,[])

    def test_old_snapshot_preserves_pinned_metadata_before_compute_creation(self):
        stale=self.store.read(USER)
        save=self.store.save_billing_identity
        def concurrent(record,expected,**kwargs):
            save(record,expected,**kwargs)
            if kwargs.get('binding'): self.store.save(stale)
        self.store.save_billing_identity=concurrent
        self.assertEqual(self.launch().decision['action'],'bootstrap')
        self.assertEqual(self.store.read(USER)['workspaceId'],WORKSPACE)

    def test_other_maintenance_blocks_preparation_and_credential_origin_cannot_diverge(self):
        record=self.store.read(USER); record['operation']={'kind':'maintenance'}; self.store.save(record)
        self.assertEqual(self.launch().decision,{'action':'wait'})
        self.store.coder.call.assert_not_called()
        self.accounts.origin='https://other-account.editorlm.com'
        with self.assertRaises(BillingStateError): self.service()
        self.accounts.origin='https://test-account.editorlm.com'
        self.store.verify.credit_target=None
        with self.assertRaises(BillingStateError): self.service()

    def test_lost_azure_acknowledgement_does_not_repeat_coder_or_power_write(self):
        self.lost=True
        self.assertEqual(self.launch().decision,{'action':'reconcile'})
        self.provisioner=self.service()
        result=self.launch()
        self.assertEqual(result.decision['action'],'continue')
        self.assertIsNone(result.agent_token)
        self.assertEqual(len(self.coder_writes),1); self.assertEqual(len(self.calls),1)

    def test_slow_coder_work_does_not_hold_the_global_lock_or_interrupt_hour_renewal(self):
        self.launch()
        self.now+=HOUR_US
        original=self.store.coder.call.side_effect
        checked=[]
        def during(method,path,body=None):
            if path=='/users/me/organizations':
                def independent_worker():
                    acquired=self.store.lock.acquire(blocking=False)
                    if acquired: self.store.lock.release()
                    return acquired
                with ThreadPoolExecutor(max_workers=1) as workers:
                    self.assertTrue(workers.submit(independent_worker).result(timeout=5))
                self.assertEqual(self.provisioner.power.tick(USER)['action'],'continue')
                checked.append(True)
            return original(method,path,body)
        self.store.coder.call.side_effect=during
        self.assertEqual(self.launch().decision['action'],'bootstrap')
        self.assertEqual(checked,[True])
        self.assertEqual(len(self.accounts.reserve_calls),2)
        self.assertEqual(len(self.calls),1)

    def test_authenticated_resume_reactivates_only_same_dormant_member(self):
        self.launch()
        self.owner['status']='dormant'
        original=self.store.coder.call.side_effect
        writes=[]
        def activate(method,path,body=None):
            if method=='PUT':
                self.assertEqual(path,'/users/'+CONTROLLER+'/status/activate')
                self.assertIsNone(body)
                self.owner['status']='active';writes.append(path)
                return deepcopy(self.owner)
            return original(method,path,body)
        self.store.coder.call.side_effect=activate
        result=self.provisioner.credentials(USER,EMAIL,OWNER)
        self.assertEqual(result.agent_token,AGENT)
        self.assertEqual(len(writes),1)
        self.assertEqual(len(self.coder_writes),1)
        self.assertEqual(len(self.calls),1)

    def test_authenticated_resume_accepts_omitted_deleted_flag_on_running_workspace(self):
        self.launch()
        self.workspace.pop('deleted')
        self.assertEqual(self.provisioner.credentials(USER,EMAIL,OWNER).agent_token,AGENT)
        self.workspace['deleted']=True
        with self.assertRaises(BillingStateError):
            self.provisioner.credentials(USER,EMAIL,OWNER)

    def test_resume_rejects_suspended_foreign_or_privileged_member_before_activation(self):
        self.launch()
        original=deepcopy(self.owner)
        cases=[('status','suspended'),('email','other@example.com'),('login_type','password'),
               ('roles',[{'name':'owner'}]),('id',USER)]
        for key,value in cases:
            self.owner=deepcopy(original);self.owner['status']='dormant';self.owner[key]=value
            self.store.coder.call.reset_mock()
            with self.subTest(key=key),self.assertRaises(BillingStateError):
                self.provisioner.credentials(USER,EMAIL,OWNER)
            self.assertFalse(any(c.args[0]!='GET' or c.args[1].endswith('/state')
                                 for c in self.store.coder.call.call_args_list))

    def test_resume_rechecks_identity_and_activation_before_reading_secret(self):
        self.launch();self.owner['status']='dormant'
        original=self.store.coder.call.side_effect
        def unchanged(method,path,body=None):
            if method=='PUT':return deepcopy(self.owner)
            return original(method,path,body)
        self.store.coder.call.side_effect=unchanged
        self.store.coder.call.reset_mock()
        with self.assertRaises(BillingStateError):self.provisioner.credentials(USER,EMAIL,OWNER)
        self.assertFalse(any(c.args[1].endswith('/state') for c in self.store.coder.call.call_args_list))
        self.store.coder.call.reset_mock()
        self.store.verify.identity.side_effect=[(USER,EMAIL),(CONTROLLER,EMAIL)]
        with self.assertRaises(BillingStateError):self.provisioner.credentials(USER,EMAIL,OWNER)
        self.assertFalse(any(c.args[0]!='GET' for c in self.store.coder.call.call_args_list))

    def test_dormant_resume_rejects_foreign_build_before_any_write(self):
        self.launch();self.owner['status']='dormant'
        self.workspace['latest_build']['workspace_id']=USER
        self.store.coder.call.reset_mock()
        with self.assertRaises(BillingStateError):self.provisioner.credentials(USER,EMAIL,OWNER)
        self.assertFalse(any(c.args[0]!='GET' or c.args[1].endswith('/state')
                             for c in self.store.coder.call.call_args_list))

    def test_changed_member_after_activation_cannot_reveal_agent_secret(self):
        self.launch();self.owner['status']='dormant'
        original=self.store.coder.call.side_effect
        def changed(method,path,body=None):
            if method=='PUT':
                self.owner.update(status='active',roles=[{'name':'owner'}])
                return deepcopy(self.owner)
            return original(method,path,body)
        self.store.coder.call.side_effect=changed;self.store.coder.call.reset_mock()
        with self.assertRaises(BillingStateError):self.provisioner.credentials(USER,EMAIL,OWNER)
        self.assertFalse(any(c.args[1].endswith('/state') for c in self.store.coder.call.call_args_list))

    def test_foreign_build_cannot_expose_agent_credentials_or_start_machine(self):
        self.workspace['latest_build']['workspace_id']=USER
        self.metadata=[deepcopy(self.workspace)]
        with self.assertRaises(Fault): self.launch()
        self.assertFalse(any('/state' in call.args[1] for call in self.store.coder.call.call_args_list))
        self.assertEqual(self.accounts.reserve_calls,[]); self.assertEqual(self.calls,[])

    def test_ordinary_writes_cannot_replace_the_pinned_coder_identity(self):
        self.launch()
        saved=self.store.read(USER)
        for key,value in [('workspaceId',USER),('coderOwnerId',INSTANCE),('url','https://other.test-workspaces.editorlm.com/')]:
            changed=deepcopy(saved); changed[key]=value
            with self.subTest(key=key), self.assertRaises(Fault): self.store.save(changed)
        self.assertEqual(self.store.read(USER)['billingIdentity'],saved['billingIdentity'])

    def test_lost_disk_reply_reuses_intent_and_does_not_repeat_coder_or_reservation(self):
        command=self.store.azure.command.side_effect
        first=True
        def lose(name,script):
            nonlocal first
            output=command(name,script)
            if first:
                first=False
                raise Fault('provider_unavailable')
            return output
        self.store.azure.command.side_effect=lose
        with self.assertRaises(Fault): self.launch()
        pending=deepcopy(self.store.read(USER)['operation'])
        self.assertEqual(pending['kind'],'billing-disk')
        self.assertIsNone(self.store.read(USER).get('billingDiskInstance'))
        self.provisioner=self.service()
        self.assertEqual(self.launch().decision,{'action':'bootstrap'})
        record=self.store.read(USER)
        self.assertEqual(record['billingDiskInstance'],pending['instanceId'])
        self.assertEqual(record['filesystemUuid'],INSTANCE)
        self.assertEqual(record['generation'],1)
        self.assertEqual(len(self.coder_writes),1); self.assertEqual(len(self.accounts.reserve_calls),1)
        self.assertEqual(len(self.calls),1); self.assertEqual(self.disk_commands[0],self.disk_commands[1])

    def test_foreign_disk_receipt_keeps_operation_pending_and_never_marks_bootstrap(self):
        self.store.azure.command.side_effect=lambda name,script:'EDITORLM_DISK_BINDING='+json.dumps({
            **self.store.read(USER)['operation']['binding'],'diskUniqueId':CONTROLLER,'filesystemUuid':INSTANCE})
        with self.assertRaises(ValueError): self.launch()
        record=self.store.read(USER)
        self.assertEqual(record['operation']['kind'],'billing-disk')
        self.assertIsNone(record.get('diskContract'))
        self.assertIsNot(record.get('bootstrapped'),True)

    def test_disk_retry_releases_global_lock_and_does_not_block_renewal(self):
        command=self.store.azure.command.side_effect
        self.store.azure.command.side_effect=Fault('provider_unavailable')
        with self.assertRaises(Fault): self.launch()
        self.now+=HOUR_US
        def retry(name,script):
            def worker():
                acquired=self.store.lock.acquire(blocking=False)
                if acquired: self.store.lock.release()
                return acquired
            with ThreadPoolExecutor(max_workers=1) as workers:
                self.assertTrue(workers.submit(worker).result(timeout=5))
            return command(name,script)
        self.store.azure.command.side_effect=retry
        self.assertEqual(self.launch().decision,{'action':'bootstrap'})
        self.assertEqual(len(self.accounts.reserve_calls),2)

    def test_ordinary_writer_cannot_replace_the_required_activation_gate(self):
        self.launch()
        record=self.store.read(USER); record.update(bootstrapped=True,lifecycle='active')
        self.store.save(record)
        self.assertFalse(self.store.read(USER)['bootstrapped'])
        self.assertEqual(self.launch().decision['action'],'bootstrap')
        self.assertEqual(len(self.disk_commands),1)

    def test_ordinary_writer_cannot_change_verified_disk_contract(self):
        self.launch(); record=self.store.read(USER)
        for key,value in [('filesystemUuid',CONTROLLER),('diskUniqueId',CONTROLLER),('diskContract',2),('diskId','other')]:
            changed=deepcopy(record); changed[key]=value
            with self.subTest(key=key),self.assertRaises(Fault): self.store.save(changed)
        self.assertEqual(self.store.read(USER)['filesystemUuid'],INSTANCE)

    def test_restored_instance_rechecks_existing_filesystem_instead_of_requiring_empty_documents(self):
        self.launch(); self.now+=HOUR_US//4
        self.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/deallocated'}]
        self.assertEqual(self.provisioner.power.tick(USER)['action'],'closed')
        record=self.store.read(USER)
        record.update(lifecycle='archived',bootstrapped=False,vmName=None)
        previous_instance=record['billingDiskInstance']; self.store.save(record)
        self.store.azure.responses[self.vm_id+VM_API]=(404,None)
        self.disk['managedBy']=None; self.disk['properties']['diskState']='Unattached'
        create=self.before_send
        def restoring():
            create(); self.vm['properties']['vmId']=CONTROLLER
            self.disk['managedBy']=self.vm_id; self.disk['properties']['diskState']='Attached'
        self.before_send=restoring
        self.assertEqual(self.launch().decision,{'action':'bootstrap'})
        restored=self.store.read(USER)
        self.assertEqual(restored['generation'],2)
        self.assertNotEqual(restored['billingDiskInstance'],previous_instance)
        self.assertEqual(restored['filesystemUuid'],INSTANCE)
        self.assertEqual(restored['lifecycle'],'restoring')
        self.assertIs(restored['bootstrapped'],False)
        self.assertIn('if True:',self.disk_commands[-1])

    def test_readiness_requires_disk_verification_for_the_current_incarnation(self):
        self.launch(); record=self.store.read(USER)
        record.update(bootstrapped=True,lifecycle='active',status='ready',billingDiskInstance=USER)
        self.assertFalse(Control.ready(self.store,record))


if __name__=='__main__': unittest.main()
