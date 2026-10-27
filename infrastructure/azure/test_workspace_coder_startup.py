"""Restricted startup reads: real route/identity logic with no provider access."""
from copy import deepcopy
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock,patch

import workspace_coder_startup as helper
from workspace_control import Fault

OWNER='c30f2c47-57cc-4287-a015-37f992b081e4'
WORKSPACE='b0e2126f-4620-4a59-8efe-43cdfd55f19f'
BUILD='4231e266-1467-4866-b12b-ec73c25552cb'
TEMPLATE='5cbcc384-66f1-4373-856b-ed711251aa05'
VERSION='84735cda-2a50-4c91-bc14-fc458589afca'
ORG='1ff0b334-7bdb-45e6-93da-16b7c696f6e1'
OPERATOR='2c17a08f-36ef-495e-b6db-667a018b7285'
EMAIL='owner@example.invalid'
SECRET='synthetic-agent-secret-1234567890'


class StartupTests(unittest.TestCase):
    def setUp(self):
        self.config={'deploymentTarget':'dedicated-test','accountDeployment':{'name':'credits-new-azure'},
            'templateId':TEMPLATE,'allowedEmails':[EMAIL],
            'coderStartupHelper':{'organizationId':ORG,'operatorId':OPERATOR,'owners':{OWNER:EMAIL}}}
        self.selected=helper.policy(self.config)
        build={'id':BUILD,'workspace_id':WORKSPACE,'status':'running','transition':'start','job':{'status':'succeeded'},'template_version_id':VERSION}
        self.routes={'/users/me':{'id':OPERATOR,'status':'active'},'/workspacebuilds/'+BUILD:build,
            '/workspaces/'+WORKSPACE:{'id':WORKSPACE,'owner_id':OWNER,'organization_id':ORG,'template_id':TEMPLATE,
                'name':'integration-workspace','deleted':False,'latest_build':deepcopy(build)},
            '/users/'+OWNER:{'id':OWNER,'email':EMAIL,'status':'active','login_type':'oidc','roles':[{'name':'member'}]},
            '/workspacebuilds/'+BUILD+'/state':{'privateExtra':'do-not-return','resources':[{'mode':'managed','type':'coder_agent','name':'main',
                'instances':[{'attributes':{'token':SECRET,'otherSecret':'do-not-return'}}]}]}}
        self.read=Mock(side_effect=lambda route:deepcopy(self.routes[route]))

    def fetch(self):return helper.startup_state(self.read,self.selected,BUILD)

    def test_exact_identity_returns_only_startup_token_and_rechecks(self):
        state=self.fetch()
        self.assertEqual(state,{'resources':[{'type':'coder_agent','name':'main','instances':[{'attributes':{'token':SECRET}}]}]})
        self.assertEqual([c.args[0] for c in self.read.call_args_list].count('/users/'+OWNER),2)
        self.assertEqual([c.args[0] for c in self.read.call_args_list].count('/users/me'),2)
        self.assertNotIn('do-not-return',json.dumps(state))

    def test_wrong_owner_template_org_status_and_build_never_read_state(self):
        originals=deepcopy(self.routes)
        cases=[('/users/me','id',OWNER),('/users/'+OWNER,'status','suspended'),('/users/'+OWNER,'email','other@example.invalid'),
            ('/users/'+OWNER,'login_type','password'),('/users/'+OWNER,'roles',[{'name':'owner'}]),
            ('/workspacebuilds/'+BUILD,'transition','stop'),('/workspacebuilds/'+BUILD,'status','stopped'),
            ('/workspaces/'+WORKSPACE,'template_id',WORKSPACE),('/workspaces/'+WORKSPACE,'organization_id',WORKSPACE),
            ('/workspaces/'+WORKSPACE,'owner_id',OPERATOR),('/workspaces/'+WORKSPACE,'deleted',True),('/workspaces/'+WORKSPACE,'name','my-workspace')]
        for route,key,value in cases:
            with self.subTest(route=route,key=key):
                self.routes=deepcopy(originals);self.routes[route][key]=value;self.read.reset_mock()
                with self.assertRaises(Fault):self.fetch()
                self.assertNotIn('/workspacebuilds/'+BUILD+'/state',[c.args[0] for c in self.read.call_args_list])

    def test_stale_latest_build_is_rejected_before_state(self):
        self.routes['/workspaces/'+WORKSPACE]['latest_build']['id']=VERSION
        with self.assertRaises(Fault):self.fetch()
        self.assertNotIn('/workspacebuilds/'+BUILD+'/state',[c.args[0] for c in self.read.call_args_list])

    def test_changed_authority_after_state_never_returns_token(self):
        for kind in ('build','owner','operator'):
            with self.subTest(kind=kind):
                count=0
                def changing(route):
                    nonlocal count
                    if route.endswith('/state'):count+=1
                    value=deepcopy(self.routes[route])
                    if count and kind=='build' and route=='/workspaces/'+WORKSPACE:value['latest_build']['id']=VERSION
                    if count and kind=='owner' and route=='/users/'+OWNER:value['roles']=[{'name':'owner'}]
                    if count and kind=='operator' and route=='/users/me':value['status']='suspended'
                    return value
                with self.assertRaises(Fault):helper.startup_state(changing,self.selected,BUILD)

    def test_ambiguous_or_malformed_agent_state_fails_closed(self):
        original=deepcopy(self.routes['/workspacebuilds/'+BUILD+'/state'])
        for kind in ('duplicate','missing','bad-name','bad-mode','bad-token','instances'):
            state=deepcopy(original)
            if kind=='duplicate':state['resources']*=2
            if kind=='missing':state['resources']=[]
            if kind=='bad-name':state['resources'][0]['name']='other'
            if kind=='bad-mode':state['resources'][0]['mode']='data'
            if kind=='bad-token':state['resources'][0]['instances'][0]['attributes']['token']='bad'
            if kind=='instances':state['resources'][0]['instances']*=2
            self.routes['/workspacebuilds/'+BUILD+'/state']=state
            with self.subTest(kind=kind),self.assertRaises(Fault):self.fetch()

    def test_policy_is_only_new_target_and_explicit_owner_allowlist(self):
        for change in ({'deploymentTarget':'pilot'},{'allowedEmails':[]},{'accountDeployment':{'name':'legacy'}},
                {'coderStartupHelper':{}},{'coderStartupHelper':dict(self.config['coderStartupHelper'],owners={OPERATOR:EMAIL})},
                {'coderStartupHelper':dict(self.config['coderStartupHelper'],owners={OWNER:'other@example.invalid'})}):
            with self.subTest(change=change),self.assertRaises(Fault):helper.policy(dict(self.config,**change))
        self.selected['owners'].clear();self.assertEqual(self.config['coderStartupHelper']['owners'],{OWNER:EMAIL})

    def test_interceptor_preserves_scoped_credential_and_sanitizes_errors(self):
        coder=helper.StartupCoder(self.config,token='scoped-controller-token');self.addCleanup(coder.http.session.close)
        with patch.object(helper,'operator_token',return_value='root-operator-secret'),patch.object(helper,'LocalReads',return_value=self.read):
            self.assertEqual(coder.call('GET','/workspacebuilds/'+BUILD+'/state')['resources'][0]['instances'][0]['attributes']['token'],SECRET)
        self.assertEqual(coder.token,'scoped-controller-token')
        with patch.object(helper,'operator_token',side_effect=ValueError(SECRET)):
            with self.assertRaisesRegex(Fault,'^coder_startup_unavailable$'):coder.call('GET','/workspacebuilds/'+BUILD+'/state')

    def test_interceptor_does_not_use_operator_for_other_routes_or_writes(self):
        coder=helper.StartupCoder(self.config,token='scoped-controller-token');self.addCleanup(coder.http.session.close)
        with patch.object(helper,'operator_token') as operator,patch.object(helper.Coder,'call',return_value={'scoped':True}) as scoped:
            self.assertEqual(coder.call('GET','/users/'+OWNER),{'scoped':True});scoped.assert_called_once()
            with self.assertRaises(Fault):coder.call('POST','/workspacebuilds/'+BUILD+'/state')
            with self.assertRaises(Fault):coder.call('GET','/workspacebuilds/'+BUILD+'/state',{'unexpected':True})
            operator.assert_not_called()

    def test_ordinary_scoped_calls_reload_without_touching_the_operator(self):
        reader=Mock(side_effect=['a'*43,'b'*43])
        coder=helper.StartupCoder(self.config,token='c'*43,token_provider=reader)
        self.addCleanup(coder.http.session.close)
        coder.http.call=Mock(return_value=(200,{}, {'id':OPERATOR}))
        with patch.object(helper,'operator_token') as operator:
            for _ in range(2):coder.call('GET','/users/me')
            operator.assert_not_called()
        self.assertEqual([c.kwargs['headers']['Coder-Session-Token'] for c in coder.http.call.call_args_list],['a'*43,'b'*43])

    def test_expired_operator_is_reported_without_reading_or_exposing_its_response(self):
        response=Mock(status=401)
        connection=Mock();connection.getresponse.return_value=response
        coder=helper.StartupCoder(self.config,token='scoped-controller-token');self.addCleanup(coder.http.session.close)
        with patch.object(helper,'operator_token',return_value='private-operator-secret'), \
                patch.object(helper.http.client,'HTTPConnection',return_value=connection):
            with self.assertRaises(Fault) as raised:coder.call('GET','/workspacebuilds/'+BUILD+'/state')
        self.assertEqual(raised.exception.code,'coder_authentication_failed')
        response.read.assert_not_called()
        connection.close.assert_called_once()
        self.assertEqual(connection.request.call_count,1)
        self.assertNotIn('private',str(raised.exception))

    def test_documented_missing_deleted_field_is_valid_but_explicit_unknown_is_not(self):
        workspace=self.routes['/workspaces/'+WORKSPACE]
        del workspace['deleted'];self.assertEqual(self.fetch()['resources'][0]['name'],'main')
        workspace['deleted']=None
        with self.assertRaises(Fault):self.fetch()

    def test_scoped_workspace_reads_normalize_only_documented_live_routes(self):
        coder=helper.StartupCoder(self.config,token='scoped-controller-token');self.addCleanup(coder.http.session.close)
        value=deepcopy(self.routes['/workspaces/'+WORKSPACE]);del value['deleted']
        def scoped(method,route,body=None):
            return {'workspaces':[deepcopy(value)],'count':1} if route.startswith('/workspaces?limit=') else deepcopy(value)
        with patch.object(helper.Coder,'call',side_effect=scoped),patch.object(helper,'operator_token') as operator:
            self.assertIs(coder.call('GET','/workspaces/'+WORKSPACE)['deleted'],False)
            self.assertIs(coder.call('GET','/workspaces?limit=100&offset=0')['workspaces'][0]['deleted'],False)
            self.assertIs(coder.call('POST','/users/'+OWNER+'/workspaces',{})['deleted'],False)
            self.assertNotIn('deleted',coder.call('GET','/workspaces/'+WORKSPACE+'?include_deleted=true'))
            operator.assert_not_called()

    def test_missing_deleted_list_entry_requires_successful_current_read(self):
        coder=helper.StartupCoder(self.config,token='scoped-controller-token');self.addCleanup(coder.http.session.close)
        value=deepcopy(self.routes['/workspaces/'+WORKSPACE]);del value['deleted']
        with patch.object(helper.Coder,'call',side_effect=[{'workspaces':[value],'count':1},Fault('coder_request_failed')]):
            with self.assertRaises(Fault):coder.call('GET','/workspaces?limit=100&offset=0')

    def test_loopback_transport_has_no_redirect_proxy_or_write_path(self):
        response=Mock(status=200);response.read.return_value=b'{"id":"fixture"}'
        connection=Mock();connection.getresponse.return_value=response
        with patch.object(helper.http.client,'HTTPConnection',return_value=connection) as factory:
            self.assertEqual(helper.LocalReads('secret')('/users/me'),{'id':'fixture'})
            factory.assert_called_once_with('127.0.0.1',3001,timeout=20)
            self.assertEqual(connection.request.call_args.args[:2],('GET','/api/v2/users/me'))
            response.status=302
            with self.assertRaises(Fault):helper.LocalReads('secret')('/users/me')
            response.status=200;response.read.return_value=b'x'*(helper.LIMIT+1)
            with self.assertRaises(Fault):helper.LocalReads('secret')('/users/me')
            for route in ('https://example.invalid','//example.invalid','/users/me?token=x','/templates/'+TEMPLATE):
                with self.assertRaises(Fault):helper.LocalReads('secret')(route)

    @unittest.skipUnless(os.name=='posix' and os.geteuid()==0,'native root file protection')
    def test_operator_file_rejects_links_shared_permissions_and_hardlinks(self):
        with tempfile.TemporaryDirectory() as folder:
            # The production helper forbids writable ancestors; use a private root-owned fixture below /root.
            with tempfile.TemporaryDirectory(dir='/root') as private:
                p=Path(private)/'operator.json';p.write_text(json.dumps({'token':SECRET}));p.chmod(0o600)
                with patch.object(helper,'OPERATOR',p):self.assertEqual(helper.operator_token(),SECRET)
                p.chmod(0o644)
                with patch.object(helper,'OPERATOR',p),self.assertRaises(Fault):helper.operator_token()
                p.chmod(0o600);link=Path(private)/'linked';link.symlink_to(p)
                with patch.object(helper,'OPERATOR',link),self.assertRaises(Fault):helper.operator_token()
                hard=Path(private)/'hard';os.link(p,hard)
                with patch.object(helper,'OPERATOR',p),self.assertRaises(Fault):helper.operator_token()


if __name__=='__main__':unittest.main()
