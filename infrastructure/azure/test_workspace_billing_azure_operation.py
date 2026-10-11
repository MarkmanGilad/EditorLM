from copy import deepcopy
import unittest
from unittest.mock import Mock

from test_workspace_billing import USER, INSTANCE
from test_workspace_billing_power import PowerTests
from workspace_billing import BillingStateError
from workspace_billing_azure_operation import capture_monitor, operation_path
from workspace_control import Azure, Fault
from workspace_target import target


TARGET=target({'deploymentTarget':'dedicated-test'})
URL=('https://management.azure.com'+TARGET.scope.split('/resourceGroups/')[0]
     +'/providers/Microsoft.Compute/locations/'+TARGET.location+'/operations/'+INSTANCE+'?api-version=2024-03-01')


class MonitorBoundaryTests(unittest.TestCase):
    def test_monitor_only_gets_validated_new_subscription_region_and_operation(self):
        azure=Azure({'deploymentTarget':'dedicated-test'})
        self.addCleanup(azure.http.session.close)
        azure.http=Mock()
        azure.http.call.side_effect=[(200,{},{'access_token':'private-fixture'}),(200,{},{'status':'Failed'})]
        self.assertEqual(azure.poll_compute_operation(URL)[2],{'status':'Failed'})
        args,kwargs=azure.http.call.call_args
        self.assertEqual(args,('GET',URL))
        self.assertEqual(kwargs['headers'],{'Authorization':'Bearer private-fixture'})
        azure.http.reset_mock()
        invalid=[URL.replace('management.azure.com','evil.invalid'),URL.replace('https://','http://'),
                 URL.replace('management.azure.com','management.azure.com@evil.invalid'),
                 URL.replace(TARGET.location,'westus'),URL.replace(TARGET.scope.split('/')[2],INSTANCE),
                 URL.replace('/operations/','/virtualMachines/'),URL+'&other=1',URL+'#fragment',
                 URL.replace('/operations/','/%6fperations/'),URL.replace('https://','https://\n')]
        for value in invalid:
            with self.subTest(value=value),self.assertRaises(Fault): azure.poll_compute_operation(value)
        azure.http.call.assert_not_called()
        with self.assertRaises(Fault): azure.call('DELETE',operation_path(URL,TARGET))
        azure.http.call.assert_not_called()

    def test_preferred_invalid_or_duplicate_header_cannot_fall_back_to_another_url(self):
        self.assertIsNone(capture_monitor({'Azure-AsyncOperation':'https://evil.invalid','Location':URL},TARGET,0))
        self.assertIsNone(capture_monitor({'Azure-AsyncOperation':URL,'azure-asyncoperation':URL},TARGET,0))
        self.assertEqual(capture_monitor({'Location':URL,'Retry-After':'60'},TARGET,0)['nextPollUs'],60_000_000)
        long_url=URL.replace('/operations/'+INSTANCE,'/operations/'+'a'*4096)
        self.assertGreater(len(long_url),4096)
        self.assertEqual(capture_monitor({'Azure-AsyncOperation':long_url},TARGET,0)['url'],long_url)


class StartMonitorTests(unittest.TestCase):
    record_compute=PowerTests.record_compute
    publish_vm=PowerTests.publish_vm
    restart=PowerTests.restart
    launch=PowerTests.launch

    def setUp(self):
        PowerTests.setUp(self)
        self.assertEqual(self.launch()['action'],'continue')
        self.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/deallocated'}]
        self.assertEqual(self.power.tick(USER)['action'],'closed')
        self.materialize=False
        original=self.store.azure.call
        self.response_headers={'Azure-AsyncOperation':URL,'Retry-After':'2'}
        def transport(method,path,body=None):
            result=original(method,path,body)
            return (result[0],deepcopy(self.response_headers),result[2]) if method=='POST' else result
        self.store.azure.call=transport
        self.polls=[]; self.poll_result=(200,{}, {'status':'InProgress'})
        self.during_poll=lambda:None
        def poll(url):
            self.polls.append(url); self.during_poll()
            return deepcopy(self.poll_result)
        self.store.azure.poll_compute_operation=poll

    def start(self):
        self.assertEqual(self.launch(),{'action':'reconcile'})
        self.assertEqual(self.polls,[])
        self.now+=2_000_000

    def test_failed_start_is_reconciled_after_restart_without_repeating_post(self):
        self.start(); self.restart()
        self.poll_result=(200,{}, {'status':'Failed','error':{'message':'must not be persisted'}})
        self.assertEqual(self.power.tick(USER),{'action':'closed'})
        current=self.store.read(USER)
        self.assertEqual(current['billingPowerLast']['azureOperationStatus'],'Failed')
        self.assertEqual(self.accounts.finish_calls[-1][2:],(0,True))
        self.assertNotIn('must not be persisted',str(current))
        self.assertEqual(len(self.calls),2)
        self.assertEqual(self.polls,[URL])
        self.assertEqual(self.power.tick(USER),{'action':'wait'})
        self.assertEqual(len(self.accounts.finish_calls),2)

    def test_poll_errors_and_nonterminal_payloads_never_release_or_repeat_start(self):
        self.start()
        for result in [(404,{},None),(401,{},{}),(503,{}, {'status':'Failed'}),
                       (200,{},{}),(200,{}, {'status':'InProgress'})]:
            self.poll_result=result
            self.assertEqual(self.power.tick(USER),{'action':'reconcile'})
            self.assertEqual(len(self.accounts.finish_calls),1)
            self.assertIsNotNone(self.store.read(USER)['billing']['current'])
            self.now+=15_000_000
        self.assertEqual(len(self.calls),2)

    def test_retry_after_is_durable_and_does_not_delay_power_observation(self):
        self.start(); self.poll_result=(200,{'retry-after':'60'},{'status':'InProgress'})
        self.power.tick(USER); self.restart(); self.now+=59_000_000
        self.power.tick(USER); self.assertEqual(len(self.polls),1)
        self.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/running'}]
        self.assertEqual(self.power.tick(USER)['action'],'continue')
        self.assertEqual(len(self.polls),1)

    def test_terminal_success_without_running_observation_releases_unused_hold(self):
        self.response_headers={'Location':URL,'Retry-After':'2'}
        self.start(); self.poll_result=(204,{},None)
        self.assertEqual(self.power.tick(USER),{'action':'closed'})
        self.assertEqual(self.store.read(USER)['billingPowerLast']['result'],'stopped')
        self.assertEqual(self.accounts.finish_calls[-1][2:],(0,True))

    def test_synchronous_start_completion_still_checks_actual_power(self):
        self.response=200
        self.assertEqual(self.launch(),{'action':'closed'})
        self.assertEqual(self.store.read(USER)['billingPowerLast']['result'],'stopped')
        self.assertEqual(self.accounts.finish_calls[-1][2:],(0,True))
        self.assertEqual(self.polls,[])

    def test_power_is_reobserved_after_poll_and_a_running_machine_is_never_released(self):
        self.start(); self.poll_result=(200,{}, {'status':'Canceled'})
        def running(): self.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/running'}]
        self.during_poll=running
        self.assertEqual(self.power.tick(USER)['action'],'continue')
        self.assertEqual(len(self.accounts.finish_calls),1)
        self.assertEqual(self.store.read(USER)['billing']['phase'],'running')

    def test_replaced_vm_after_poll_cannot_receive_the_old_receipt(self):
        self.start(); self.poll_result=(200,{}, {'status':'Failed'})
        def replaced(): self.vm['properties']['vmId']=USER
        self.during_poll=replaced
        with self.assertRaises(BillingStateError): self.power.tick(USER)
        self.assertEqual(len(self.accounts.finish_calls),1)
        self.assertIsNotNone(self.store.read(USER)['operation'])

    def test_crash_after_terminal_poll_commit_reuses_receipt_without_another_poll(self):
        self.start(); self.poll_result=(200,{}, {'status':'Canceled'})
        save=self.store.save_billing_power
        def crash(record,expected):
            save(record,expected)
            if ((record.get('operation') or {}).get('monitor') or {}).get('state')=='Canceled':
                raise RuntimeError('synthetic terminal commit interruption')
        self.store.save_billing_power=crash
        with self.assertRaises(RuntimeError): self.power.tick(USER)
        self.store.save_billing_power=save; self.restart()
        self.assertEqual(self.power.tick(USER),{'action':'closed'})
        self.assertEqual(self.polls,[URL])
        self.assertEqual(self.accounts.finish_calls[-1][2:],(0,True))

    def test_lost_response_has_no_monitor_and_never_guesses_an_operation_url(self):
        self.lost=True
        self.assertEqual(self.launch(),{'action':'reconcile'})
        self.now+=100_000_000; self.restart()
        self.assertEqual(self.power.tick(USER),{'action':'reconcile'})
        self.assertNotIn('monitor',self.store.read(USER)['operation'])
        self.assertEqual(self.polls,[])
        self.assertEqual(len(self.calls),2)
