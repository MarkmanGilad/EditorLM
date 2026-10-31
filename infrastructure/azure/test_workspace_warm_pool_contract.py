"""Warm slots cannot adopt a personal VM or activate user work before admission."""
import base64
from copy import deepcopy
import json
import unittest

from workspace_target import target
from workspace_warm_pool_contract import policy, slot_intent, standby_template, observe_standby, slot_tags, creation_request, claim_request

USER = '53000000-0000-4000-8000-000000000001'
SLOT = 'ce000000-0000-4000-8000-000000000002'


class WarmContractTests(unittest.TestCase):
    def test_restarted_vm_accepts_arm_resource_casing_without_accepting_other_resources(self):
        vm=deepcopy(self.vm)
        storage=vm['properties']['storageProfile']
        references=[vm,storage['imageReference'],storage['osDisk']['managedDisk'],
                    vm['properties']['networkProfile']['networkInterfaces'][0]]
        for reference in references:reference['id']=reference['id'].upper()
        proof=observe_standby(self.config,self.intent,vm,now_us=101)
        self.assertEqual(proof['azureVmId'],SLOT)
        for reference in references:
            original=reference['id']
            for invalid in (original+'-OTHER',original+'/',original.replace('RG-EDITORLM-TEST-ILC','RG-FOREIGN'),None):
                with self.subTest(resource=original,invalid=invalid),self.assertRaises(ValueError):
                    reference['id']=invalid
                    observe_standby(self.config,self.intent,vm,now_us=101)
            reference['id']=original

    def test_reviewed_retry_has_a_separate_bounded_deadline_and_cannot_extend_new_selection(self):
        binding=dict(userId=USER,workspaceId=USER,instanceId=SLOT,cycleId=USER)
        claim=binding|dict(claimedAtUs=102)
        retry=claim['claimedAtUs']+600_000_001;now=retry+10
        proof=observe_standby(self.config,self.intent,self.vm,now_us=now,claim=claim,retry_at_us=retry)
        request=claim_request(self.config,self.intent,proof,binding,now_us=now,claim=claim,retry_at_us=retry)
        self.assertEqual(request['method'],'PATCH')
        for invalid in (True,claim['claimedAtUs']+600_000_000,now+1):
            with self.subTest(retry=invalid),self.assertRaises(ValueError):
                observe_standby(self.config,self.intent,self.vm,now_us=now,claim=claim,retry_at_us=invalid)
        with self.assertRaises(ValueError):observe_standby(self.config,self.intent,self.vm,now_us=now,retry_at_us=retry)
        with self.assertRaises(ValueError):observe_standby(self.config,self.intent,self.vm,now_us=retry+600_000_001,claim=claim,retry_at_us=retry)
        with self.assertRaises(ValueError):creation_request(self.config,self.intent,now_us=now)

    def test_expired_slot_requires_timely_matching_claim_and_current_physical_proof(self):
        end=self.intent['expiresAtUs'];now=end+10
        binding=dict(userId=USER,workspaceId=USER,instanceId=SLOT,cycleId=USER)
        claim=binding|dict(claimedAtUs=end-10)
        with self.assertRaises(ValueError):observe_standby(self.config,self.intent,self.vm,now_us=now)
        proof=observe_standby(self.config,self.intent,self.vm,now_us=now,claim=claim)
        self.assertEqual(proof['observedAtUs'],now)
        with self.assertRaises(ValueError):claim_request(self.config,self.intent,proof,binding,now_us=now)
        request=claim_request(self.config,self.intent,proof,binding,now_us=now,claim=claim)
        self.assertEqual(request['headers'],{'If-Match':self.vm['etag']})
        for invalid in (claim|dict(claimedAtUs=end),claim|dict(claimedAtUs=True),claim|dict(claimedAtUs=now+1),claim|dict(extra=1)):
            with self.subTest(invalid=invalid),self.assertRaises(ValueError):
                observe_standby(self.config,self.intent,self.vm,now_us=now,claim=invalid)
        with self.assertRaises(ValueError):claim_request(self.config,self.intent,proof,binding,now_us=now,claim=claim|dict(cycleId=SLOT))
        with self.assertRaises(ValueError):claim_request(self.config,self.intent,proof,binding,now_us=now+30_000_001,claim=claim)
        with self.assertRaises(ValueError):observe_standby(self.config,self.intent,self.vm,now_us=claim['claimedAtUs']+600_000_001,claim=claim)
        changed=deepcopy(self.vm);changed['properties']['storageProfile']['dataDisks']=[{}]
        with self.assertRaises(ValueError):observe_standby(self.config,self.intent,changed,now_us=now,claim=claim)

    def setUp(self):
        self.config = dict(deploymentTarget='dedicated-test', billingControllerId=USER,sshPublicKey='ssh-ed25519 '+('a'*44),
            billingMachineSizes={'small':'Standard_D2as_v5'}, warmPool=dict(enabled=True,poolId=USER,
                targetReady=1,maximumUnclaimed=1,slotTtlSeconds=600,expiresAtUs=2_000_000_000,
                resource='small',allowedUsers=[USER]))
        selected = target(self.config)
        self.config['imageVersionId'] = selected.scope + '/providers/Microsoft.Compute/galleries/' + selected.gallery + '/images/editorlmWorkspace/versions/1.0.0'
        self.intent = slot_intent(self.config,SLOT,100)
        root = selected.scope + '/providers/'
        name = self.intent['vmName']
        self.vm = dict(id=root+'Microsoft.Compute/virtualMachines/'+name,location=selected.location,
            tags=slot_tags(self.intent),etag='"opaque-v1"',properties=dict(vmId=SLOT,provisioningState='Succeeded',
            hardwareProfile=dict(vmSize='Standard_D2as_v5'),storageProfile=dict(dataDisks=[],
                imageReference=dict(id=self.intent['imageVersionId']),osDisk=dict(deleteOption='Delete',
                managedDisk=dict(id=root+'Microsoft.Compute/disks/'+name+'-os'))),
            networkProfile=dict(networkInterfaces=[dict(id=root+'Microsoft.Network/networkInterfaces/'+name+'-nic')]),
            instanceView=dict(statuses=[dict(code='PowerState/running')])) )

    def test_absent_policy_is_inert_and_old_environment_is_rejected(self):
        self.assertIsNone(policy({}))
        with self.assertRaises(ValueError): policy(self.config|{'deploymentTarget':'production'})
        with self.assertRaises(ValueError): slot_intent(self.config,SLOT,2_000_000_000)
        for key,value in [('maximumUnclaimed',2),('targetReady',True),('slotTtlSeconds',7201),('allowedUsers',[]),('resource','other')]:
            config=deepcopy(self.config);config['warmPool'][key]=value
            with self.assertRaises((ValueError,TypeError)):policy(config)

    def test_optional_total_slot_budget_is_bounded_and_preserves_the_existing_policy(self):
        self.assertEqual(policy(self.config),self.config['warmPool'])
        for limit in (1,17,256):
            config=deepcopy(self.config);config['warmPool']['maximumSlots']=limit
            self.assertEqual(policy(config)['maximumSlots'],limit)
            self.assertEqual(slot_intent(config,SLOT,100),self.intent)
        for invalid in (0,-1,257,True,1.5,'1',None):
            config=deepcopy(self.config);config['warmPool']['maximumSlots']=invalid
            with self.subTest(invalid=invalid),self.assertRaises(ValueError):policy(config)

    def test_template_has_no_personal_disk_owner_or_credentials_and_preserves_funding_fence(self):
        rendered=standby_template(self.config,self.intent)
        self.assertEqual(len(rendered['resources']),2)
        self.assertNotIn('ownerId',json.dumps(rendered));self.assertNotIn('workspaceId',json.dumps(rendered))
        vm=next(r for r in rendered['resources'] if r['type']=='Microsoft.Compute/virtualMachines')
        self.assertEqual(vm['properties']['storageProfile']['dataDisks'],[])
        self.assertNotIn('identity',vm)
        body=base64.b64decode(vm['properties']['osProfile']['customData']).decode()
        self.assertIn('ConditionPathExists=/run/editorlm-admission/permit',body)
        self.assertIn('systemctl stop editorlm-editor editorlm-agent',body)
        self.assertNotIn('home.sh',body);self.assertNotIn('mkfs',body)
        nic=next(r for r in rendered['resources'] if r['type']=='Microsoft.Network/networkInterfaces')
        self.assertNotIn('publicIPAddress',json.dumps(nic))
        self.assertEqual(len(vm['dependsOn']),1)

    def test_create_is_pinned_and_has_no_owner_or_personal_disk_parameters(self):
        request=creation_request(self.config,self.intent,now_us=101)
        self.assertEqual(set(request['body']['properties']['parameters']),{'workspaceName','imageVersionId','sshPublicKey'})
        self.assertIn('/deployments/editorlm-warm-'+SLOT.replace('-',''),request['path'])
        rotated=deepcopy(self.config);rotated['sshPublicKey']='ssh-ed25519 '+('b'*44)
        with self.assertRaises(ValueError):creation_request(rotated,self.intent,now_us=101)
        with self.assertRaises(ValueError):creation_request(self.config,self.intent,now_us=self.intent['expiresAtUs'])

    def test_claim_attaches_workspace_disk_using_a_conditional_update(self):
        proof=observe_standby(self.config,self.intent,self.vm,now_us=101)
        binding=dict(userId=USER,workspaceId=USER,instanceId=USER,cycleId=USER)
        request=claim_request(self.config,self.intent,proof,binding,now_us=102)
        self.assertEqual(request['headers'],{'If-Match':'"opaque-v1"'})
        disk=request['body']['properties']['storageProfile']['dataDisks'][0]
        self.assertTrue(disk['managedDisk']['id'].endswith('/editorlm-ws-'+USER[:8]+'-data'))
        self.assertNotIn(SLOT[:8],disk['managedDisk']['id'])
        self.assertEqual(disk['createOption'],'Attach');self.assertEqual(disk['deleteOption'],'Detach')
        self.assertNotIn('osProfile',request['body']['properties'])
        with self.assertRaises(ValueError):claim_request(self.config,self.intent,proof,binding,now_us=31_000_102)

    def test_valid_physical_proof_is_not_a_claim_or_guest_readiness_receipt(self):
        proof=observe_standby(self.config,self.intent,self.vm,now_us=101)
        self.assertEqual(proof,dict(slotId=SLOT,azureVmId=SLOT,etag='"opaque-v1"',observedAtUs=101))
        self.assertNotIn('ready',proof);self.assertNotIn('ownerId',proof)

    def test_owned_attached_foreign_expired_or_ambiguous_machine_is_rejected(self):
        for change in [lambda v:v['tags'].update(ownerId=USER),lambda v:v.update(identity={'type':'SystemAssigned'}),
                       lambda v:v['properties']['storageProfile'].update(dataDisks=[{'lun':0}]),
                       lambda v:v['properties']['storageProfile']['imageReference'].update(id='foreign'),
                       lambda v:v.update(etag='bad\nheader'),lambda v:v['properties']['instanceView']['statuses'].append({'code':'PowerState/deallocated'}),
                       lambda v:v['properties']['networkProfile']['networkInterfaces'].append({'id':'foreign'})]:
            vm=deepcopy(self.vm);change(vm)
            with self.assertRaises(ValueError):observe_standby(self.config,self.intent,vm,now_us=101)
        for now in (99,self.intent['expiresAtUs']):
            with self.assertRaises(ValueError):observe_standby(self.config,self.intent,self.vm,now_us=now)


if __name__=='__main__':unittest.main()
