from copy import deepcopy
import unittest

from workspace_owner_stop import checked, permit, publish, reader, ROOT, FUNDING

ID='11111111-1111-4111-8111-111111111111'
OTHER='22222222-2222-4222-8222-222222222222'
DEPLOYMENT='credits-new-azure:'+'a'*20+':https://new-account.editorlm.com'


class OwnerStopTests(unittest.TestCase):
    def setUp(self):
        self.binding=dict(deploymentId=DEPLOYMENT,userId=ID,workspaceId=ID,instanceId=ID,
                          activationId=ID,cycleId=ID,bootId=ID,generation=1)
        self.value=dict(schemaVersion=1,requestId='a'*64,binding=deepcopy(self.binding),issuedAtUs=1_000_000,expiresAtUs=301_000_000)
        self.funding=dict(schemaVersion=1,sequence=1,binding=deepcopy(self.binding),observedAtUs=1_000_000,
                          coveredUntilUs=3_601_000_000,graceUntilUs=10_801_000_000,drain=False,reason=None)
        self.saved=[]

    def publish(self,value=None,previous=None,now=1_000_000):
        return publish(value or self.value,funding=self.funding,deployment=DEPLOYMENT,boot=ID,now_us=now,
                       previous=previous,save=lambda v:self.saved.append(deepcopy(v)))

    def test_publish_and_replay_cannot_extend_or_replace_live_consent(self):
        original=deepcopy(self.funding)
        self.publish(); self.publish(previous=self.value,now=2_000_000)
        self.assertEqual(self.saved,[self.value,self.value]); self.assertEqual(self.funding,original)
        for value in (dict(self.value,requestId='b'*64),dict(self.value,issuedAtUs=2_000_000,expiresAtUs=302_000_000)):
            with self.assertRaises(ValueError):self.publish(value,previous=self.value,now=2_000_000)
        later=dict(self.value,requestId='b'*64,issuedAtUs=301_000_000,expiresAtUs=601_000_000)
        self.assertEqual(self.publish(later,previous=self.value,now=301_000_000),later)

    def test_exact_identity_boot_deadline_and_shape_are_required(self):
        for field in ('userId','workspaceId','instanceId','activationId','cycleId','bootId'):
            value=deepcopy(self.value);value['binding'][field]=OTHER
            with self.assertRaises(ValueError):self.publish(value)
        for value in (dict(self.value,extra=True),dict(self.value,schemaVersion=True),dict(self.value,requestId='bad'),
                      dict(self.value,expiresAtUs=301_000_001),dict(self.value,issuedAtUs='1000000')):
            with self.assertRaises(ValueError):permit(value)
        for now in (999_999,301_000_000):
            with self.assertRaises(ValueError):self.publish(now=now)
        self.assertEqual(self.saved,[])

    def test_reader_rechecks_revocation_binding_and_monotonic_age(self):
        wall=[1_000_000];mono=[100]
        values={ROOT/'permit.json':self.value,FUNDING:self.funding}
        read=reader(DEPLOYMENT,'a'*64,read=lambda p:deepcopy(values[p]),boot=lambda:ID,wall=lambda:wall[0],mono=lambda:mono[0])
        self.assertTrue(read())
        del values[ROOT/'permit.json'];self.assertFalse(read())
        values[ROOT/'permit.json']=self.value
        self.funding['binding']['cycleId']=OTHER;self.assertFalse(read())
        self.funding['binding']['cycleId']=ID
        wall[0]=999_999;mono[0]=300_000_100
        self.assertFalse(read(),'Backward wall clock cannot lengthen the five-minute request')

    def test_reader_rejects_renewal_same_id_and_foreign_request(self):
        values={ROOT/'permit.json':self.value,FUNDING:self.funding}
        arguments=dict(read=lambda p:deepcopy(values[p]),boot=lambda:ID,wall=lambda:2_000_000,mono=lambda:100)
        read=reader(DEPLOYMENT,'a'*64,**arguments)
        self.assertTrue(read())
        self.value.update(issuedAtUs=2_000_000,expiresAtUs=302_000_000)
        self.assertFalse(read())
        self.assertFalse(reader(DEPLOYMENT,'b'*64,**arguments)())


if __name__=='__main__':unittest.main()
