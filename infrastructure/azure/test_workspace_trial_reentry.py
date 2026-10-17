"""Fresh owner entry after real local removal with synthetic provider state."""
from copy import deepcopy
from concurrent.futures import Future
import hashlib
import json
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

import test_workspace_trial_resource_runner as removal
from test_workspace_billing import USER, CONTROLLER, HOUR_US
from test_workspace_registration import OWNER
from workspace_billing import BillingDenied, BillingUnavailable, BillingStateError
from workspace_billing_entry import BillingEntry
from workspace_billing_provisioning import BillingProvisioner
from workspace_registration import MachineRegistration, registration_state
from workspace_trial_reentry import context
from workspace_billing_identity import identity_target
from workspace_billing_observer import VM_API, DISK_API
from workspace_control import Coder, Fault


class TrialReentryTests(unittest.TestCase):
    def setUp(self):
        self.t = removal.TrialRunnerTests(); self.t.setUp(); self.addCleanup(self.t.doCleanups)
        self.c, self.f = self.t.c, self.t.f
        record = self.c.read(USER)
        record.update(email='return@example.invalid', key='k'*43,
            bridgeKeyHash=hashlib.sha256(('k'*43).encode()).hexdigest(), requestedAt=1)
        self.c._write_record(record)
        self.c.verify = Mock(); self.c.verify.identity.return_value = (USER,record['email'])
        self.t.fixture.power.client.provisioning_offer = self.f.registry.provisioning_offer
        self.t.complete(); self.old = self.c.read(USER)

    def reenter(self): return self.t.runner.reenter(USER,OWNER)

    def test_verified_removal_retains_history_but_no_live_disk_or_workspace_pointer(self):
        self.assertEqual(self.reenter(), {'action':'fresh-environment'})
        fresh = self.c.read(USER)
        for key in ('workspaceId','vmName','diskId','diskUniqueId','filesystemUuid','billingCompute',
                    'billingRegistration','billingAdmission','billingSoftware','billingActivation','billing'):
            self.assertNotIn(key, fresh)
        for key in ('userId','email','key','bridgeKeyHash','coderOwnerId'):
            self.assertEqual(fresh[key], self.old[key])
        self.assertEqual(fresh['billingHistory'][-1], self.old['billing'])
        self.assertEqual(fresh['billingEnvironmentHistory'][-1]['billingCompute'], self.old['billingCompute'])
        self.assertEqual(context(fresh,CONTROLLER)['actionId'], self.old['billingTrialRemoval']['id'])
        self.c.save(self.old)
        self.assertEqual(self.c.read(USER), fresh)
        self.assertEqual(self.reenter(), {'action':'wait'})

    def test_denied_owner_or_absent_entitlement_never_releases_completed_fence(self):
        self.c.verify.identity.return_value = (str(uuid4()),self.old['email'])
        with self.assertRaises(BillingStateError): self.reenter()
        self.c.verify.identity.return_value = (USER,self.old['email'])
        self.f.registry.deny = True
        with self.assertRaises(BillingDenied): self.reenter()
        self.assertEqual(self.c.read(USER), self.old)

    def test_fresh_environment_preserves_and_delivers_pending_account_cost_chain(self):
        from workspace_resource_cost_delivery import ResourceCostDelivery, FIELD
        from workspace_resource_cost_observer import empty, ROLES
        record=self.c.read(USER);binding=record['billingRegistration']['current']
        observed={key:binding[key] for key in ('account_id','workspace_id','instance_id')}
        observed.update(binding_revision=binding['revision'],resources=[empty(role,'absent') for role in ROLES])
        client=Mock();client.observe_resources.side_effect=TimeoutError('lost receipt')
        clock=lambda:1_800_000_000_000_000
        delivery=ResourceCostDelivery(self.c,client,clock=clock,observer=Mock(collect=Mock(return_value=observed)))
        with self.assertRaises(TimeoutError):delivery.step(USER)
        journal=self.c.read(USER)[FIELD]
        self.reenter()
        fresh=self.c.read(USER)
        self.assertEqual(fresh[FIELD],journal)
        self.assertNotIn(FIELD,fresh['billingEnvironmentHistory'][-1])
        self.assertNotIn('billingCompute',fresh)
        pending=journal['queue'][0]
        client.observe_resources.side_effect=None
        client.observe_resources.return_value={k:pending[k] for k in ('id','account_id','sampled_at')}|dict(
            controller_id=CONTROLLER,recorded_at=pending['sampled_at'])
        delivery.observer.collect.reset_mock()
        self.assertEqual(delivery.step(USER)['sent'],1)
        delivery.observer.collect.assert_not_called()
        self.assertEqual(self.c.read(USER)[FIELD]['last_id'],pending['id'])

    def test_resource_reappearing_under_old_identity_prevents_reset(self):
        self.c.azure.responses[self.f.vm_id+removal.VM_API] = (200,self.f.vm)
        self.t.inventory.refresh_collection()
        with self.assertRaises(BillingStateError): self.reenter()
        self.assertEqual(self.c.read(USER), self.old)

    def test_replacement_binding_resumes_one_intent_at_previous_revision(self):
        self.reenter(); fresh = self.c.read(USER)
        provisioner = object.__new__(BillingProvisioner)
        provisioner.c = self.c; provisioner.template_id = self.c.configuration['templateId']
        intent = provisioner._intent(fresh)
        self.assertEqual(intent['ownerId'], self.old['coderOwnerId'])
        self.assertIsNone(intent['workspaceId'])
        new_workspace, new_instance = str(uuid4()), str(uuid4())
        fresh = self.c.read(USER); fresh['operation'] = None
        self.c.save_billing_identity(fresh,intent,binding=dict(workspaceId=new_workspace,
            coderOwnerId=self.old['coderOwnerId'],url='https://new.test-workspaces.editorlm.com/'))
        proof = dict(target='dedicated-test',account_id=USER,workspace_id=new_workspace,instance_id=new_instance,
            resource='standard',disk_gib=16,power='absent',operation_terminal=True)
        registry = self.f.registry
        registrar = MachineRegistration(self.c,registry,lambda _:deepcopy(proof))
        registry.lose = True
        self.assertEqual(registrar.register(USER,OWNER), {'action':'wait'})
        pending = self.c.read(USER)['billingRegistration']['pending']
        self.assertEqual(pending['expected_revision'], self.old['billingRegistration']['current']['revision'])
        self.assertEqual(pending['replaces_trial_removal'], self.old['billingTrialRemoval']['id'])
        result = MachineRegistration(self.c,registry,lambda _:deepcopy(proof)).register(USER,OWNER)
        self.assertEqual(result['action'], 'bound')
        self.assertEqual(result['binding']['operation_id'], pending['operation_id'])
        self.assertEqual(result['binding']['revision'], pending['expected_revision']+1)
        registration_state(self.c.read(USER),CONTROLLER)
        self.assertEqual(self.old['billing'], self.c.read(USER)['billingHistory'][-1])

    def test_owner_prepare_uses_return_route_before_reserving_new_environment(self):
        self.c.active_limit = 2; self.c.executor = Mock()
        self.c.executor.submit.return_value = Future()
        entry = object.__new__(BillingEntry); entry.c = self.c
        entry.releases = None
        entry.p = Mock(power=self.t.fixture.power)
        with patch('workspace_trial_resource_runner.TrialResourceRunner',return_value=self.t.runner):
            result = entry.prepare(OWNER)
        self.assertEqual(result['status'], 'pending')
        self.c.executor.submit.assert_called_once_with(entry.run,USER,self.old['email'],OWNER)
        self.assertTrue(self.c.read(USER)['computeReserved'])
        self.assertNotIn('workspaceId', self.c.read(USER))
        self.assertEqual(self.c.read(USER)['billingTrialReturn']['actionId'], self.old['billingTrialRemoval']['id'])

    def provision_return(self, *, lose_coder=False, old_workspace_reappears=False):
        """Exercise production Coder, provisioning, registration and metering.

        Only provider transports and the account service are synthetic; the
        prior removal and local atomic reset use the real controller paths.
        Signed replacement authorization is also tested against isolated SQL.
        """
        self.reenter()
        c, accounts, registry = self.c, self.f.accounts, self.f.registry
        email = self.old['email']; workspace_id, build_id = str(uuid4()), str(uuid4())
        if old_workspace_reappears: workspace_id = self.old['workspaceId']
        vm_id, disk_id, filesystem = str(uuid4()), str(uuid4()), str(uuid4())
        name = 'editorlm-ws-' + workspace_id[:8]; root = self.f.root
        vm_path = root + 'Microsoft.Compute/virtualMachines/' + name
        disk_path = root + 'Microsoft.Compute/disks/' + name + '-data'
        c.configuration.update(
            imageVersionId=root+'Microsoft.Compute/galleries/editorlmTestGallery/images/editorlmWorkspace/versions/2.6.48',
            sshPublicKey='ssh-ed25519 '+'a'*44, publishableKey='sb_publishable_fixture',
            accountDeployment={'name':'credits-new-azure','projectRef':'a'*20,
                'origin':'https://test-account.editorlm.com','ledgerUnit':'microcredits'})
        accounts.origin='https://test-account.editorlm.com'
        accounts.bind_workspace=registry.bind_workspace
        c.verify.credit_target=identity_target(c.configuration)
        owner={'id':self.old['coderOwnerId'],'email':email,'username':'return-owner',
               'status':'active','login_type':'oidc','roles':[]}
        workspace={'id':workspace_id,'owner_id':owner['id'],'template_id':c.configuration['templateId'],
            'name':'integration-workspace','deleted':False,'latest_build':{'id':build_id,
                'workspace_id':workspace_id,'status':'running','job':{'status':'succeeded'}}}
        metadata=[]; sends=[]; agent='return_agent_'+'x'*40
        def coder_call(method,path,body=None):
            nonlocal lose_coder
            if method=='POST':
                self.assertEqual(path,'/users/'+owner['id']+'/workspaces')
                self.assertEqual(c.read(USER)['operation']['kind'],'billing-identity')
                self.assertEqual(body['template_id'],workspace['template_id'])
                metadata.append(deepcopy(workspace))
                if lose_coder:
                    lose_coder=False
                    raise Fault('provider_unavailable')
                return deepcopy(workspace)
            if path=='/users/me/organizations': return [{'id':CONTROLLER}]
            if path=='/users?limit=100&offset=0': return {'count':1,'users':[deepcopy(owner)]}
            if path=='/users/'+owner['id']: return deepcopy(owner)
            if path=='/workspaces?limit=100&offset=0': return {'count':len(metadata),'workspaces':deepcopy(metadata)}
            if path=='/workspaces/'+workspace_id: return deepcopy(workspace)
            if path=='/workspacebuilds/'+build_id+'/state':
                return {'resources':[{'type':'coder_agent','name':'main','instances':[{'attributes':{'token':agent}}]}]}
            raise AssertionError((method,path,body))
        coder=object.__new__(Coder); coder.workspace_name='integration-workspace'; coder.token='unused'
        coder.call=Mock(side_effect=coder_call); c.coder=coder
        read=c.azure.call
        def azure_call(method,path,body=None):
            if method=='GET': return read(method,path)
            record=c.read(USER); compute=record['billingCompute']
            self.assertEqual((method,record['operation']['phase']),('PUT','submitted'))
            self.assertEqual(record['billing']['current']['receipt']['state'],'reserved')
            self.assertEqual(record['billingRegistration']['current']['replaces_trial_removal'],
                             self.old['billingTrialRemoval']['id'])
            self.assertEqual(record['workspaceId'],workspace_id)
            self.assertNotIn('diskId',record)
            tags={'product':'EditorLM','ownerId':USER,'workspaceId':workspace_id,'billingInstanceId':compute['instanceId']}
            vm={'id':vm_path,'location':'israelcentral','tags':tags,'properties':{'vmId':vm_id,
                'provisioningState':'Succeeded','hardwareProfile':{'vmSize':compute['vmSize']},
                'storageProfile':{'dataDisks':[{'lun':0,'deleteOption':'Detach','managedDisk':{'id':disk_path}}]},
                'instanceView':{'statuses':[{'code':'PowerState/running'}]}}}
            disk={'id':disk_path,'location':'israelcentral','tags':deepcopy(tags),'managedBy':vm_path,
                  'properties':{'diskSizeGB':compute['diskGiB'],'uniqueId':disk_id,'provisioningState':'Succeeded'}}
            c.azure.responses[vm_path+VM_API]=(200,vm)
            c.azure.responses[disk_path+DISK_API]=(200,disk)
            c.azure.responses[path]=(200,{'id':path.split('?')[0],'properties':{'provisioningState':'Succeeded'}})
            sends.append((method,path,deepcopy(body)))
            return 202,{},{}
        c.azure.call=azure_call
        def disk_command(name,script):
            record=c.read(USER)
            self.assertFalse(record['operation']['restore'])
            return 'EDITORLM_DISK_BINDING='+json.dumps(record['operation']['binding']|{'filesystemUuid':filesystem})
        c.azure.command=Mock(side_effect=disk_command)
        original_rows=deepcopy(accounts.rows); reserves=len(accounts.reserve_calls)
        service=BillingProvisioner(c,accounts,clock=lambda:self.f.now)
        if old_workspace_reappears:
            metadata.append(deepcopy(workspace))
            with self.assertRaises(Fault): service.launch(USER,email,OWNER)
            self.assertEqual(sends,[])
            self.assertEqual(len(accounts.reserve_calls),reserves)
            self.assertNotIn('billingIdentity',c.read(USER))
            self.assertFalse(any(call.args[0]=='POST' for call in coder.call.call_args_list))
            return
        if lose_coder:
            with self.assertRaises(Fault): service.launch(USER,email,OWNER)
            self.assertEqual(sends,[])
            self.assertEqual(len(accounts.reserve_calls),reserves)
            service=BillingProvisioner(c,accounts,clock=lambda:self.f.now)
        result=service.launch(USER,email,OWNER)
        self.assertEqual(result.decision,{'action':'bootstrap'})
        self.assertEqual(result.agent_token,agent)
        fresh=c.read(USER)
        self.assertEqual((fresh['workspaceId'],fresh['diskId'],fresh['diskUniqueId'],fresh['filesystemUuid']),
                         (workspace_id,disk_path,disk_id,filesystem))
        self.assertNotEqual(fresh['billingCompute']['instanceId'],self.old['billingCompute']['instanceId'])
        self.assertEqual(fresh['billingHistory'][-1],self.old['billing'])
        self.assertEqual(fresh['billingRegistration']['current']['revision'],
                         self.old['billingRegistration']['current']['revision']+1)
        self.assertEqual((len(metadata),len(sends),len(accounts.reserve_calls)-reserves),(1,1,1))
        self.assertEqual({key:accounts.rows[key] for key in original_rows},original_rows)
        self.f.now+=HOUR_US//4
        c.azure.responses[vm_path+VM_API][1]['properties']['instanceView']['statuses']=[{'code':'PowerState/deallocated'}]
        self.assertEqual(service.power.tick(USER)['action'],'closed')
        new_rows=[row for key,row in accounts.rows.items() if key not in original_rows]
        self.assertEqual(len(new_rows),1)
        self.assertEqual(new_rows[0]['charged_credit_units'],'10000000')
        self.assertEqual({key:accounts.rows[key] for key in original_rows},original_rows)

    def test_complete_return_creates_fresh_disk_and_bills_only_new_cycle(self):
        self.provision_return()

    def test_return_recovers_lost_coder_create_before_reserving_one_new_cycle(self):
        self.provision_return(lose_coder=True)

    def test_old_workspace_reappearing_after_reset_is_not_restarted_or_billed(self):
        self.provision_return(old_workspace_reappears=True)

    def test_unpaired_owner_requires_explicit_retired_workspace_on_dedicated_target(self):
        coder=object.__new__(Coder); coder.workspace_name='integration-workspace'; coder.call=Mock()
        with self.assertRaises(Fault):
            coder.workspace(USER,self.old['email'],self.c.configuration['templateId'],expected_owner=CONTROLLER)
        coder.workspace_name='my-workspace'
        with self.assertRaises(Fault):
            coder.workspace(USER,self.old['email'],self.c.configuration['templateId'],expected_owner=CONTROLLER,
                            retired_workspace=self.old['workspaceId'])
        coder.call.assert_not_called()

    def test_lost_local_reset_acknowledgement_does_not_retire_history_twice(self):
        write = self.c._write_record
        def lose(record):
            write(record)
            if record.get('billingTrialReturn') is not None: raise OSError('synthetic lost reset acknowledgement')
        with patch.object(self.c,'_write_record',side_effect=lose):
            with self.assertRaises(OSError): self.reenter()
        fresh = self.c.read(USER)
        self.assertEqual(self.reenter(), {'action':'wait'})
        self.assertEqual(self.c.read(USER), fresh)
        self.assertEqual(len(fresh['billingEnvironmentHistory']), 1)

    def test_return_marker_must_match_a_completed_uncancelled_removal(self):
        self.reenter(); fresh = self.c.read(USER)
        for field,value in (('recorded',False),('aborted',True)):
            changed = deepcopy(fresh); changed['billingTrialRemovalHistory'][-1][field] = value
            with self.assertRaises(BillingStateError): context(changed,CONTROLLER)
        changed = deepcopy(fresh); changed['workspaceId'] = self.old['workspaceId']
        with self.assertRaises(BillingStateError): context(changed,CONTROLLER)
