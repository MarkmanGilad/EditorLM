"""Complete provider lists recover interrupted entry without duplicate creation."""
from copy import deepcopy
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

import test_workspace_billing_provisioning as provisioning
from test_workspace_billing import USER
from workspace_coder_inventory import complete_list, MAX_ITEMS
from workspace_control import Fault, checked_uuid


def require(value):
    if not value:raise Fault('coder_inventory_invalid')


class CoderInventoryTests(unittest.TestCase):
    def read(self,call,kind='users'):
        return complete_list(call,kind,require=require,identifier=checked_uuid)

    def test_all_pages_are_collected_with_count_and_identity_checks(self):
        rows=[{'id':str(uuid4())} for _ in range(203)]
        calls=[]
        def call(method,path):
            calls.append((method,path));offset=int(path.rsplit('=',1)[1])
            return {'count':len(rows),'users':rows[offset:offset+100]}
        result=self.read(call)
        self.assertEqual(list(result.values()),rows)
        self.assertEqual([path for _,path in calls],['/users?limit=100&offset='+str(n) for n in (0,100,200)])
        rows[0]['id']=str(uuid4())
        self.assertNotEqual(next(iter(result.values())),rows[0])

    def test_short_missing_malformed_or_over_limit_lists_are_never_absence(self):
        for value in ({'count':1,'users':[]},{'users':[]},{'count':True,'users':[]},
                      {'count':MAX_ITEMS+1,'users':[]},{'count':0,'users':[{'id':str(uuid4())}]},
                      {'count':1,'users':[{'id':'bad'}]},{'count':-1,'users':[]}):
            with self.subTest(value=value),self.assertRaises(Fault):self.read(Mock(return_value=value))

    def test_changed_count_duplicate_identity_and_unreadable_second_page_fail(self):
        first=[{'id':str(uuid4())} for _ in range(100)]
        for second in ({'count':102,'users':[{'id':str(uuid4())}]},
                       {'count':101,'users':[first[0]]},{'count':101,'users':[]}):
            call=Mock(side_effect=[{'count':101,'users':first},second])
            with self.assertRaises(Fault):self.read(call)
            self.assertEqual(call.call_count,2)

    def test_provider_error_does_not_return_a_partial_inventory(self):
        rows=[{'id':str(uuid4())} for _ in range(100)]
        call=Mock(side_effect=[{'count':101,'users':rows},Fault('provider_unavailable')])
        with self.assertRaises(Fault):self.read(call)

    def test_exact_bound_completes_and_unknown_kind_never_calls_provider(self):
        rows=[{'id':str(uuid4())} for _ in range(MAX_ITEMS)]
        def call(method,path):
            offset=int(path.rsplit('=',1)[1]);return {'count':len(rows),'users':rows[offset:offset+100]}
        self.assertEqual(len(self.read(call)),MAX_ITEMS)
        provider=Mock()
        with self.assertRaises(Fault):self.read(provider,'templates')
        provider.assert_not_called()


class PartialEntryPaginationTests(unittest.TestCase):
    def setUp(self):
        self.f=provisioning.ProvisioningTests();self.f.setUp();self.addCleanup(self.f.doCleanups)

    def test_lost_creation_reply_finds_owner_and_workspace_on_later_pages_without_another_create(self):
        f=self.f;f.lost_coder=True
        with self.assertRaises(Fault):f.launch()
        intent=deepcopy(f.store.read(USER)['operation'])
        users=[{'id':str(uuid4()),'email':str(uuid4())+'@example.invalid'} for _ in range(100)]+[f.owner]
        workspaces=[{'id':str(uuid4()),'owner_id':str(uuid4())} for _ in range(100)]+f.metadata
        original=f.store.coder.call.side_effect
        def call(method,path,body=None):
            for kind,rows in (('users',users),('workspaces',workspaces)):
                if path.startswith('/'+kind+'?limit=100&offset='):
                    offset=int(path.rsplit('=',1)[1]);return {'count':len(rows),kind:deepcopy(rows[offset:offset+100])}
            return original(method,path,body)
        f.store.coder.call.side_effect=call;f.provisioner=f.service()
        with patch('workspace_control.subprocess.run',side_effect=AssertionError('no duplicate user creation')):
            self.assertEqual(f.launch().decision['action'],'bootstrap')
        self.assertEqual(len(f.coder_writes),1)
        self.assertEqual(len(f.calls),1)
        self.assertEqual(len(f.accounts.reserve_calls),1)
        self.assertEqual(f.store.read(USER)['billingIdentity']['operationId'],intent['id'])
        routes=[c.args[1] for c in f.store.coder.call.call_args_list]
        self.assertIn('/users?limit=100&offset=100',routes)
        self.assertIn('/workspaces?limit=100&offset=100',routes)

    def test_unreadable_owner_page_leaves_intent_without_creation_or_credit_reservation(self):
        f=self.f;original=f.store.coder.call.side_effect
        def call(method,path,body=None):
            if path.startswith('/users?'):return {'count':1,'users':[]}
            return original(method,path,body)
        f.store.coder.call.side_effect=call
        with patch('workspace_control.subprocess.run',side_effect=AssertionError('no creation from incomplete list')):
            with self.assertRaises(Fault):f.launch()
        self.assertEqual(f.store.read(USER)['operation']['kind'],'billing-identity')
        self.assertEqual(f.coder_writes,[]);self.assertEqual(f.accounts.reserve_calls,[]);self.assertEqual(f.calls,[])

    def test_lost_user_creation_result_recovers_later_page_without_creating_user_twice(self):
        import subprocess
        f=self.f;original=f.store.coder.call.side_effect
        users=[{'id':str(uuid4()),'email':str(uuid4())+'@example.invalid'} for _ in range(100)]
        def call(method,path,body=None):
            if path.startswith('/users?limit=100&offset='):
                offset=int(path.rsplit('=',1)[1]);return {'count':len(users),'users':deepcopy(users[offset:offset+100])}
            return original(method,path,body)
        f.store.coder.call.side_effect=call
        def create(command,**kwargs):
            self.assertEqual(command[:3],['/usr/local/bin/coder','users','create'])
            self.assertEqual(f.store.read(USER)['operation']['kind'],'billing-identity')
            users.append(deepcopy(f.owner))
            raise subprocess.TimeoutExpired('synthetic coder command',60)
        with patch('workspace_control.subprocess.run',side_effect=create) as cli:
            with self.assertRaises(subprocess.TimeoutExpired):f.launch()
            self.assertEqual(f.accounts.reserve_calls,[]);self.assertEqual(f.calls,[])
            f.provisioner=f.service()
            self.assertEqual(f.launch().decision['action'],'bootstrap')
            self.assertEqual(cli.call_count,1)
        self.assertEqual(len(f.coder_writes),1);self.assertEqual(len(f.accounts.reserve_calls),1)

    def test_unreadable_workspace_page_cannot_create_another_workspace(self):
        f=self.f;original=f.store.coder.call.side_effect
        def call(method,path,body=None):
            if path.startswith('/workspaces?'):return {'count':1,'workspaces':[]}
            return original(method,path,body)
        f.store.coder.call.side_effect=call
        with self.assertRaises(Fault):f.launch()
        self.assertEqual(f.coder_writes,[]);self.assertEqual(f.accounts.reserve_calls,[]);self.assertEqual(f.calls,[])


if __name__=='__main__':unittest.main()
