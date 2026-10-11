from copy import deepcopy
import json
import tempfile
import unittest

from test_workspace_billing import Store, USER, WORKSPACE, INSTANCE, CONTROLLER, Accounts
from workspace_billing import MachineBilling, BillingDenied, BillingUnavailable, BillingConflict, BillingStateError
from workspace_registration import MachineRegistration

OWNER='owner_fixture_'+'b'*40


class Registry:
    def __init__(self):
        self.offer={'account_id':USER,'assignment_id':USER,'plan_id':WORKSPACE,'plan_revision':1,'resource':'standard','disk_gib':16}
        self.offers=0
        self.calls=[]
        self.receipts={}
        self.current=None
        self.lose=False
        self.deny=False
        self.conflict=False
        self.before_bind=lambda intent:None
        self.mutate=lambda result:result

    def provisioning_offer(self, token):
        assert token==OWNER
        self.offers+=1
        if self.deny: raise BillingDenied()
        return deepcopy(self.offer)

    def bind_workspace(self, token, intent):
        assert token==OWNER
        self.calls.append(deepcopy(intent))
        self.before_bind(intent)
        if self.deny: raise BillingDenied()
        if self.conflict: raise BillingConflict()
        key=intent['operation_id']
        if key not in self.receipts:
            if intent['expected_revision']!=(self.current['revision'] if self.current else 0):
                raise BillingConflict()
            self.current=intent|{'account_id':USER,'controller_id':CONTROLLER,'target':'dedicated-test','revision':intent['expected_revision']+1}
            self.receipts[key]=deepcopy(self.current)
        if self.lose:
            self.lose=False
            raise BillingUnavailable()
        return self.mutate(deepcopy(self.receipts[key]))


class RegistrationTests(unittest.TestCase):
    def setUp(self):
        self.directory=self.enterContext(tempfile.TemporaryDirectory())
        self.store=Store(self.directory)
        self.store.save({'userId':USER,'workspaceId':WORKSPACE,'status':'pending'})
        self.registry=Registry()
        self.proof={'target':'dedicated-test','account_id':USER,'workspace_id':WORKSPACE,'instance_id':INSTANCE,
                    'resource':'standard','disk_gib':16,'power':'absent','operation_terminal':True}
        self.restart()

    def restart(self):
        self.store=Store(self.directory)
        self.registration=MachineRegistration(self.store,self.registry,lambda _:deepcopy(self.proof))

    def register(self):
        return self.registration.register(USER,OWNER)

    def test_intent_is_durable_before_rpc_and_lost_response_reuses_it_after_restart(self):
        self.registry.before_bind=lambda intent:self.assertEqual(self.store.read(USER)['billingRegistration']['pending'],intent)
        self.registry.lose=True
        self.assertEqual(self.register(),{'action':'wait'})
        operation=self.registry.calls[0]['operation_id']
        self.restart()
        result=self.register()
        self.assertEqual(result['action'],'bound')
        self.assertEqual(result['binding']['operation_id'],operation)
        self.assertEqual(self.registry.offers,1)
        self.assertEqual(len(self.registry.receipts),1)
        self.assertNotIn(OWNER,(self.store.root/(USER+'.json')).read_text())

    def test_pending_conflict_or_owner_denial_never_discards_an_uncertain_registration(self):
        self.registry.lose=True
        self.register()
        pending=deepcopy(self.store.read(USER)['billingRegistration']['pending'])
        self.registry.conflict=True
        self.assertEqual(self.register(),{'action':'reconcile'})
        self.registry.conflict=False
        self.registry.deny=True
        self.assertEqual(self.register(),{'action':'denied'})
        self.assertEqual(self.store.read(USER)['billingRegistration']['pending'],pending)
        self.registry.deny=False
        self.assertEqual(self.register()['action'],'bound')

    def test_malformed_or_substituted_receipt_never_authorizes_start(self):
        for change in ({'account_id':WORKSPACE},{'controller_id':USER},{'instance_id':USER},{'disk_gib':True},
                       {'revision':99},{'extra':'value'}):
            self.registry.mutate=lambda result:result|change
            self.assertEqual(self.register(),{'action':'wait'})
            self.assertIsNone(self.store.read(USER)['billingRegistration']['current'])
        self.registry.mutate=lambda result:result
        self.assertEqual(self.register()['action'],'bound')
        self.assertEqual(len(self.registry.receipts),1)

    def test_running_unknown_or_unresolved_operations_cannot_register(self):
        for power,terminal in [('running',True),('unknown',True),('absent',False),('deallocated',False)]:
            self.proof.update(power=power,operation_terminal=terminal)
            self.assertEqual(self.register(),{'action':'wait'})
        self.assertEqual(self.registry.offers,0)
        self.assertEqual(self.registry.calls,[])

    def test_replacement_requires_old_incarnation_absence_and_settled_local_cycle(self):
        self.assertEqual(self.register()['action'],'bound')
        self.proof['instance_id']=USER
        self.assertEqual(self.register(),{'action':'verify'})
        self.proof.update(previous_instance_id=INSTANCE,previous_instance_absent=True)
        record=self.store.read(USER)
        record['billing']={'phase':'starting','current':None,'pending':{'id':'uncertain'},'queue':[]}
        self.store.save_billing_fields(record,{'billing','billingHistory'})
        self.assertEqual(self.register(),{'action':'wait'})
        record['billing']={'phase':'closed','current':None,'pending':None,'queue':[]}
        self.store.save_billing_fields(record,{'billing','billingHistory'})
        result=self.register()
        self.assertEqual(result['action'],'bound')
        self.assertEqual(result['binding']['revision'],2)
        self.assertEqual(self.registry.calls[-1]['expected_revision'],1)

    def test_changed_observation_does_not_replace_a_pending_intent(self):
        self.registry.lose=True
        self.register()
        self.proof['instance_id']=USER
        self.assertEqual(self.register(),{'action':'verify'})
        self.assertEqual(len(self.registry.calls),1)

    def test_offered_tier_and_disk_must_match_the_observed_plan_before_registration(self):
        self.registry.offer['disk_gib']=32
        self.assertEqual(self.register()['action'],'configure')
        self.assertEqual(self.registry.calls,[])
        self.assertNotIn('billingRegistration',self.store.read(USER))

    def test_start_is_blocked_until_matching_registration_then_reservation_can_resume(self):
        accounts=Accounts()
        meter=MachineBilling(self.store,accounts,lambda _:deepcopy(self.proof),clock=lambda:1000)
        self.assertEqual(meter.authorize_start(USER),{'action':'wait'})
        self.assertEqual(accounts.reserve_calls,[])
        self.register()
        accounts.lose_reserve=True
        self.assertEqual(meter.authorize_start(USER),{'action':'wait'})
        self.assertEqual(self.register()['action'],'bound')
        self.assertEqual(meter.authorize_start(USER)['action'],'start')
        self.proof['disk_gib']=32
        self.assertEqual(meter.authorize_start(USER),{'action':'wait'})
        self.proof['disk_gib']=16.0
        self.assertEqual(meter.authorize_start(USER),{'action':'wait'})

    def test_stale_ordinary_and_financial_writers_preserve_each_others_fields(self):
        stale=self.store.read(USER)
        self.register()
        registered=self.store.read(USER)['billingRegistration']
        stale['status']='ready'
        self.store.save(stale)
        self.assertEqual(self.store.read(USER)['billingRegistration'],registered)
        financial=self.store.read(USER)
        fresh=self.store.read(USER); fresh['status']='holding'; self.store.save(fresh)
        financial['billing']={'phase':'closed','pending':None,'current':None,'queue':[]}
        self.store.save_billing_fields(financial,{'billing','billingHistory'})
        self.assertEqual(self.store.read(USER)['status'],'holding')
        self.assertEqual(self.store.read(USER)['billingRegistration'],registered)
        self.store.save(stale)
        self.assertEqual(self.store.read(USER)['billing'],financial['billing'])

    def test_wrong_observer_identity_or_configuration_never_reaches_service(self):
        for key,value in [('account_id',WORKSPACE),('workspace_id',USER),('target','production'),('disk_gib',True)]:
            previous=self.proof[key]; self.proof[key]=value
            with self.assertRaises(BillingStateError): self.register()
            self.proof[key]=previous
        self.assertEqual(self.registry.offers,0)
        self.store.configuration['deploymentTarget']='production'
        with self.assertRaises(BillingStateError): MachineRegistration(self.store,self.registry,lambda _:self.proof)

    def test_crash_after_receipt_commit_reuses_confirmed_binding_without_another_rpc(self):
        save=self.store.save_billing_fields
        def crash(record,fields):
            save(record,fields)
            if record.get('billingRegistration',{}).get('current'):
                raise RuntimeError('synthetic termination')
        self.store.save_billing_fields=crash
        with self.assertRaises(RuntimeError): self.register()
        self.restart()
        self.assertEqual(self.register()['action'],'bound')
        self.assertEqual(len(self.registry.calls),1)


if __name__=='__main__': unittest.main()
