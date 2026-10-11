from copy import deepcopy
from datetime import datetime, timezone
import unittest
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit

import test_workspace_billing_azure_operation as monitoring
from test_workspace_billing import USER, INSTANCE, CONTROLLER
from workspace_billing_azure_activity import receipt, query_path, read_receipt
from workspace_control import Azure, Fault

TARGET=monitoring.TARGET
RESOURCE=TARGET.scope+'/providers/Microsoft.Compute/virtualMachines/editorlm-ws-bc000000'
NOW=1_000_000


def event(request=USER, *, state='Failed', event_id=INSTANCE, operation=CONTROLLER, client=True):
    return {'resourceId':RESOURCE,'subscriptionId':TARGET.scope.split('/')[2],
            'operationName':{'value':'Microsoft.Compute/virtualMachines/start/action'},
            'category':{'value':'Administrative'},'operationId':operation,'eventDataId':event_id,
            'eventName':{'value':'EndRequest'},'status':{'value':state},'subStatus':{'value':'OK'},
            'eventTimestamp':datetime.fromtimestamp(NOW/1_000_000,timezone.utc).isoformat(),
            'httpRequest':{'method':'POST',**({'clientRequestId':request} if client else {})},
            'properties':{'message':'private provider content must never be retained'}}


class ActivityEvidenceTests(unittest.TestCase):
    def check(self, events): return receipt(events,TARGET,RESOURCE,USER,NOW,NOW+100_000_000)

    def test_terminal_event_can_join_the_exact_start_request_on_another_page(self):
        begin=event(state='Started',event_id=USER)
        begin['eventName']['value']='BeginRequest'
        end=event(client=False)
        paths=[]
        def get(path):
            paths.append(path)
            if len(paths)==1:
                return 200,{}, {'value':[begin],'nextLink':'https://management.azure.com'+path+'&%24skiptoken=next'}
            return 200,{}, {'value':[end]}
        result=read_receipt(get,TARGET,RESOURCE,USER,NOW,NOW+100_000_000)
        self.assertEqual(result['status'],'Failed')
        self.assertEqual(result['clientRequestId'],USER)
        self.assertEqual(len(paths),2)
        self.assertEqual(parse_qs(urlsplit(paths[1]).query)['$skiptoken'],['next'])
        self.assertNotIn('private provider',str(result))

    def test_other_request_resource_operation_and_nonfinal_events_cannot_resolve(self):
        mutations=[{'resourceId':RESOURCE+'-other'}, {'httpRequest':{'method':'POST','clientRequestId':CONTROLLER}},
                   {'operationName':{'value':'Microsoft.Compute/virtualMachines/deallocate/action'}},
                   {'category':{'value':'ResourceHealth'}},{'eventName':{'value':'BeginRequest'}},
                   {'status':{'value':'Accepted'}},{'subStatus':{'value':'Accepted'}},
                   {'eventTimestamp':'1969-12-31T23:59:59Z'}, {'httpRequest':{'method':'GET','clientRequestId':USER}}]
        for change in mutations:
            with self.subTest(change=change): self.assertIsNone(self.check([event()|change]))

    def test_conflicts_and_duplicate_event_mutation_cannot_choose_a_convenient_outcome(self):
        self.assertIsNone(self.check([event(),event(state='Succeeded',event_id=USER)]))
        self.assertIsNone(self.check([event(),event(operation=INSTANCE,event_id=USER)]))
        with self.assertRaises(ValueError): self.check([event(),event(state='Succeeded')])
        with self.assertRaises(ValueError): self.check([event(),event(request=CONTROLLER,event_id=USER)])

    def test_partial_scan_and_transport_error_never_supply_terminal_evidence(self):
        calls=[]; original=query_path(TARGET,RESOURCE,NOW,NOW)
        def get(path):
            calls.append(path)
            return 200,{}, {'value':[event()],'nextLink':'https://management.azure.com'+original+'&%24skiptoken='+str(len(calls))}
        self.assertIsNone(read_receipt(get,TARGET,RESOURCE,USER,NOW,NOW))
        self.assertEqual(len(calls),4)
        self.assertIsNone(read_receipt(lambda p:(403,{},{}),TARGET,RESOURCE,USER,NOW,NOW))

    def test_foreign_or_broadened_page_url_is_rejected_before_following(self):
        original=query_path(TARGET,RESOURCE,NOW,NOW)
        for link in ('https://evil.invalid'+original+'&%24skiptoken=next',
                     'https://management.azure.com'+original.replace('resourceUri','caller')+'&%24skiptoken=next'):
            get=Mock(return_value=(200,{}, {'value':[event()],'nextLink':link}))
            with self.assertRaises(ValueError): read_receipt(get,TARGET,RESOURCE,USER,NOW,NOW)
            self.assertEqual(get.call_count,1)
        with self.assertRaises(ValueError):
            read_receipt(lambda p:(200,{}, {'value':[event()],'nextLink':False}),TARGET,RESOURCE,USER,NOW,NOW)


class ActivityTransportTests(unittest.TestCase):
    def test_delete_audit_read_uses_matching_operation_method_and_narrow_resource(self):
        azure=self.azure()
        for kind,part,suffix,action in (
                ('vm','Microsoft.Compute/virtualMachines/','','Microsoft.Compute/virtualMachines/delete'),
                ('os_disk','Microsoft.Compute/disks/','-os','Microsoft.Compute/disks/delete'),
                ('documents_disk','Microsoft.Compute/disks/','-data','Microsoft.Compute/disks/delete'),
                ('network','Microsoft.Network/networkInterfaces/','-nic','Microsoft.Network/networkInterfaces/delete')):
            resource=TARGET.scope+'/providers/'+part+'editorlm-ws-bc000000'+suffix
            value=event();value['resourceId']=resource;value['operationName']['value']=action;value['httpRequest']['method']='DELETE'
            http=Mock();http.call.side_effect=[(200,{}, {'access_token':'fixture'}),(200,{}, {'value':[value]})]
            with self.subTest(kind=kind),patch('workspace_control.Http',return_value=http):
                result=azure.read_delete_activity(resource,kind,USER,NOW,NOW)
            self.assertEqual(result['status'],'Failed');http.session.close.assert_called_once()
            self.assertIn("resourceUri eq '"+resource+"'",parse_qs(urlsplit(http.call.call_args.args[1]).query)['$filter'][0])
        with patch('workspace_control.Http') as constructor:
            with self.assertRaises(Fault):azure.read_delete_activity(RESOURCE+'-foreign','vm',USER,NOW,NOW)
            constructor.assert_not_called()

    def azure(self):
        azure=Azure({'deploymentTarget':'dedicated-test'})
        self.addCleanup(azure.http.session.close)
        azure.http=Mock()
        return azure

    def test_start_sends_persisted_request_id_only_to_the_scoped_vm(self):
        azure=self.azure()
        azure.http.call.side_effect=[(200,{}, {'access_token':'fixture'}),(202,{},None)]
        self.assertEqual(azure.start_billing_vm('editorlm-ws-bc000000',USER)[0],202)
        args,kwargs=azure.http.call.call_args
        self.assertEqual(args,('POST','https://management.azure.com'+RESOURCE+'/start?api-version=2024-03-01'))
        self.assertEqual(kwargs['headers'],{'Authorization':'Bearer fixture','x-ms-client-request-id':USER})
        azure.http.reset_mock()
        with self.assertRaises(Fault): azure.start_billing_vm('../foreign',USER)
        with self.assertRaises(Fault): azure.start_billing_vm('editorlm-ws-bc000000','arbitrary')
        azure.http.call.assert_not_called()

    def test_activity_transport_keeps_resource_filter_and_closes_bounded_client(self):
        azure=self.azure(); http=Mock()
        http.call.side_effect=[(200,{}, {'access_token':'fixture'}),(200,{}, {'value':[event()]})]
        with patch('workspace_control.Http',return_value=http) as create:
            result=azure.read_start_activity('editorlm-ws-bc000000',USER,NOW,NOW)
        self.assertEqual(result['status'],'Failed')
        create.assert_called_once_with(timeout=(3,4))
        http.session.close.assert_called_once()
        args,kwargs=http.call.call_args
        self.assertEqual(args[0],'GET')
        values=parse_qs(urlsplit(args[1]).query)
        self.assertIn("resourceUri eq '"+RESOURCE+"'",values['$filter'][0])
        self.assertNotIn('claims',values['$select'][0])
        azure.http.call.assert_not_called()


class LostResponseTests(unittest.TestCase):
    record_compute=monitoring.StartMonitorTests.record_compute
    publish_vm=monitoring.StartMonitorTests.publish_vm
    restart=monitoring.StartMonitorTests.restart
    launch=monitoring.StartMonitorTests.launch

    def setUp(self):
        monitoring.StartMonitorTests.setUp(self)
        self.lost=True
        self.assertEqual(self.launch(),{'action':'reconcile'})
        operation=self.store.read(USER)['operation']
        self.request=operation['id']; self.activity_calls=[]; self.events=[]
        self.assertEqual(self.store.azure.last_client_request_id,self.request)
        self.assertIn('activity',operation)
        self.during_read=lambda:None
        def read(name,request,since,until):
            self.activity_calls.append((name,request,since,until)); self.during_read()
            return read_receipt(lambda p:(200,{}, {'value':deepcopy(self.events)}),TARGET,RESOURCE,request,since,until)
        self.store.azure.read_start_activity=read

    def test_lost_start_reply_is_resolved_once_by_its_own_terminal_log(self):
        self.events=[event(self.request)]
        self.now+=60_000_000; self.restart()
        self.assertEqual(self.power.tick(USER),{'action':'closed'})
        last=self.store.read(USER)['billingPowerLast']
        self.assertEqual(last['azureActivityReceipt']['clientRequestId'],self.request)
        self.assertNotIn('private provider',str(last))
        self.assertEqual(self.accounts.finish_calls[-1][2:],(0,True))
        self.assertEqual(len(self.calls),2)
        self.assertEqual(self.polls,[])
        self.assertEqual(self.power.tick(USER),{'action':'wait'})
        self.assertEqual(len(self.activity_calls),1)

    def test_missing_or_wrong_event_is_not_failure_and_later_event_can_resolve(self):
        self.now+=60_000_000; self.events=[event()]
        self.assertEqual(self.power.tick(USER),{'action':'reconcile'})
        self.assertEqual(len(self.accounts.finish_calls),1)
        self.now+=59_000_000; self.restart(); self.power.tick(USER)
        self.assertEqual(len(self.activity_calls),1)
        self.events=[event(self.request)]; self.now+=1_000_000
        self.assertEqual(self.power.tick(USER),{'action':'closed'})
        self.assertEqual(len(self.calls),2)

    def test_unavailable_audit_or_wrong_receipt_retains_hold_and_persists_throttle(self):
        original=self.store.azure.read_start_activity
        for replacement in (Mock(side_effect=RuntimeError('unavailable')),Mock(return_value={
                'status':'Failed','operationId':CONTROLLER,'eventDataId':INSTANCE,
                'clientRequestId':USER,'eventTimestamp':'1970-01-01T00:00:01Z'})):
            self.store.azure.read_start_activity=replacement; self.now+=60_000_000
            self.assertEqual(self.power.tick(USER),{'action':'reconcile'})
            self.restart(); self.assertEqual(self.power.tick(USER),{'action':'reconcile'})
            self.assertEqual(replacement.call_count,1)
            self.assertEqual(len(self.accounts.finish_calls),1)
        self.store.azure.read_start_activity=original

    def test_terminal_log_cannot_release_a_machine_that_started_while_reading(self):
        self.events=[event(self.request)]; self.now+=60_000_000
        def running(): self.vm['properties']['instanceView']['statuses']=[{'code':'PowerState/running'}]
        self.during_read=running
        self.assertEqual(self.power.tick(USER)['action'],'continue')
        self.assertEqual(len(self.accounts.finish_calls),1)

    def test_restart_after_receipt_commit_does_not_requery_or_repeat_start(self):
        self.events=[event(self.request)]; self.now+=60_000_000
        save=self.store.save_billing_power
        def crash(record,expected):
            save(record,expected)
            if ((record.get('operation') or {}).get('activity') or {}).get('receipt'):
                raise RuntimeError('synthetic receipt commit interruption')
        self.store.save_billing_power=crash
        with self.assertRaises(RuntimeError): self.power.tick(USER)
        self.store.save_billing_power=save; self.restart()
        self.assertEqual(self.power.tick(USER),{'action':'closed'})
        self.assertEqual(len(self.activity_calls),1)
        self.assertEqual(len(self.calls),2)
