"""Linux attribution over synthetic /proc, without signalling any process."""
from copy import deepcopy
from pathlib import Path, PurePosixPath
from types import SimpleNamespace
from unittest.mock import Mock, patch
import stat
import json
import tempfile
import unittest

import workspace_billing_agents as agents
import idle_guard
from workspace_billing_editor import EditorClient, EditorEvidenceError, agent_evidence

POLICY={'revision':1,'warningMs':1800000,'disconnectMs':2700000}
DEPLOYMENT='credits-new-azure:synthetic'
HOLD='b'*64
PROCESS={'provider':'claude','version':'2.1.294','pid':30,'start':'303'}


class ProcessTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.proc=Path(self.temp.name)
        self.registry=[{'id':'anthropic.claude-code','version':'2.1.294','directory':'anthropic.claude-code-2.1.294'},
            {'id':'openai.chatgpt','version':'26.1002.51308','directory':'openai.chatgpt-26.1002.51308'}]
        self.patch(agents,'read_registry',side_effect=lambda:deepcopy(self.registry))
        self.exes={20:agents.NODE,30:agents.CLAUDE}
        self.write(20,10,'202'); self.write(30,20,'303')
        resolve,stat_original=Path.resolve,Path.stat
        def resolve_exe(path,*args,**kwargs):
            if path.name=='exe' and path.parent.parent==self.proc: return self.exes[int(path.parent.name)]
            return resolve(path,*args,**kwargs)
        def stat_exe(path,*args,**kwargs):
            if path.name=='exe' and path.parent.parent==self.proc:
                return SimpleNamespace(st_dev=1,st_ino=int(path.parent.name),st_mode=stat.S_IFREG|0o755)
            return stat_original(path,*args,**kwargs)
        self.patch(Path,'resolve',side_effect=resolve_exe,autospec=True)
        self.patch(Path,'stat',side_effect=stat_exe,autospec=True)
        self.protected=self.patch(agents,'protected_executable',side_effect=lambda p:(1,20 if p==agents.NODE else 30))

    def patch(self,owner,name,**kwargs):
        p=patch.object(owner,name,**kwargs); value=p.start(); self.addCleanup(p.stop); return value

    def write(self,pid,parent,start,*,uid=1000,group=agents.GROUP,extra=None):
        path=self.proc/str(pid);path.mkdir(exist_ok=True)
        fields={'Uid':'\t'.join([str(uid)]*4),'PPid':str(parent),'State':'S (sleeping)',
                'TracerPid':'0','NSpid':str(pid),'CapEff':'0000000000000000'}
        fields.update(extra or {})
        (path/'status').write_text('\n'.join(k+':\t'+v for k,v in fields.items())+'\n')
        (path/'stat').write_text(str(pid)+' (synthetic native) '+' '.join(['S']+['0']*18+[start]))
        (path/'cgroup').write_text(group+'\n')
        args=[str(agents.NODE),'/opt/editorlm/code-server/lib/vscode/out/bootstrap-fork','--type=extensionHost'] if pid==20 else [str(agents.CLAUDE)]
        (path/'cmdline').write_bytes(('\0'.join(args)+'\0').encode())

    def check(self): return agents.attribute_process(PROCESS,20,'202',1000,proc=self.proc)

    def test_exact_managed_parent_uid_incarnation_and_binary_are_attributed(self):
        self.assertEqual(self.check(),{'pid':30,'start':'303','hostPid':20,'hostStart':'202','device':1,'inode':30,'provider':'claude','version':'2.1.294'})
        self.assertEqual({call.args[0] for call in self.protected.call_args_list},{agents.NODE,agents.CLAUDE})

    def test_codex_requires_its_own_pinned_binary_and_preserves_provider_for_frozen_recheck(self):
        process=PROCESS|{'provider':'codex','version':'26.1002.51308'}
        with self.assertRaises(EditorEvidenceError): agents.attribute_process(process,20,'202',1000,proc=self.proc)
        self.exes[30]=agents.CODEX
        proof=agents.attribute_process(process,20,'202',1000,proc=self.proc)
        self.assertEqual((proof['provider'],proof['version']),('codex','26.1002.51308'))
        self.exes[30]=Path('/tmp/codex')
        with self.assertRaises(EditorEvidenceError): agents.attribute_process(process,20,'202',1000,proc=self.proc)

    def test_updated_codex_uses_exact_active_version_and_binary(self):
        version='26.1117.41037'
        self.registry[1].update(version=version,directory='openai.chatgpt-'+version+'-0123456789abcdef')
        process=PROCESS|{'provider':'codex','version':version}
        self.exes[30]=agents.CODEX.parents[3]/self.registry[1]['directory']/'bin/linux-x86_64/codex'
        proof=agents.attribute_process(process,20,'202',1000,proc=self.proc)
        self.assertEqual((proof['provider'],proof['version']),('codex',version))
        self.registry[1]['version']='26.1002.51308'
        with self.assertRaises(EditorEvidenceError): agents.attribute_process(process,20,'202',1000,proc=self.proc)

    def test_active_inventory_directories_are_attributed_but_retained_baselines_are_not(self):
        for provider,version,index,base in [('claude','2.1.294',0,agents.CLAUDE),('codex','26.1002.51308',1,agents.CODEX)]:
            process=PROCESS|{'provider':provider,'version':version}
            self.registry[index]['directory']+='-0123456789abcdef'
            current=base.parents[3]/self.registry[index]['directory']/base.parts[-3]/base.parts[-2]/base.parts[-1]
            self.exes[30]=current
            self.assertEqual(agents.attribute_process(process,20,'202',1000,proc=self.proc)['provider'],provider)
            self.exes[30]=base
            with self.assertRaises(EditorEvidenceError):agents.attribute_process(process,20,'202',1000,proc=self.proc)

    def test_registration_change_during_attribution_is_not_idle_evidence(self):
        def replace(path):
            if path==agents.CLAUDE:self.registry[0]['directory']+='-0123456789abcdef'
            return 1,20 if path==agents.NODE else 30
        self.protected.side_effect=replace
        with self.assertRaises(EditorEvidenceError):self.check()

    def test_missing_duplicate_wrong_version_and_unmanaged_directory_are_rejected(self):
        row=deepcopy(self.registry[0])
        invalid=[[],[row,row],[row|{'version':'2.1.295'}]]
        invalid += [[row|{'directory':value}] for value in [None,'/tmp/claude','../claude',
            row['directory']+'-other',row['directory']+'-0123456789abcde',
            row['directory']+'-0123456789abcdef/../other','openai.chatgpt-26.1002.51308']]
        for rows in invalid:
            with self.subTest(rows=rows):
                self.registry=rows
                with self.assertRaises(EditorEvidenceError):self.check()

    def test_frozen_root_inventory_reattributes_codex_and_rejects_cross_provider_replay(self):
        self.patch(agents,'NODE',new=PurePosixPath(agents.NODE.as_posix()))
        self.patch(agents,'CODEX',new=PurePosixPath(agents.CODEX.as_posix()))
        self.exes[20]=agents.NODE; self.exes[30]=agents.CODEX
        self.write(20,10,'202'); self.write(30,20,'303')
        (self.proc/'30/cmdline').write_bytes((str(agents.CODEX)+'\0app-server\0').encode())
        proof=agents.attribute_process(PROCESS|{'provider':'codex','version':'26.1002.51308'},20,'202',1000,proc=self.proc)
        state={'MainPID':'20','ActiveState':'active','FreezerState':'frozen','ControlGroup':'/system.slice/editorlm-editor.service'}
        with patch.object(idle_guard,'unit',return_value=state),patch.object(idle_guard,'trusted',return_value=True),\
                patch.object(idle_guard,'editor_connected',return_value=False):
            read=lambda:idle_guard.workload_state(proc=self.proc,uid=1000,prepared_hosts={20:'202'},prepared_agents={30:proof})
            self.assertEqual(read(),'idle')
            proof.update(provider='claude',version='2.1.294')
            self.assertEqual(read(),'unknown')

    def test_wrong_uid_parent_namespace_group_tracer_capability_or_state_cannot_be_idle(self):
        mutations=[{'uid':1001},{'parent':21},{'start':'304'},{'group':'0::/user.slice/untracked'},
            {'extra':{'Uid':'1000\t0\t1000\t1000'}},{'extra':{'TracerPid':'50'}},
            {'extra':{'NSpid':'30\t2'}},{'extra':{'CapEff':'0000000000000001'}},
            {'extra':{'State':'T (stopped)'}},{'extra':{'State':'D (disk sleep)'}}]
        for mutation in mutations:
            self.write(30,**({'parent':20,'start':'303'}|mutation))
            with self.subTest(mutation=mutation),self.assertRaises(EditorEvidenceError): self.check()

    def test_stale_host_and_nonmanaged_or_replaced_executable_are_rejected(self):
        self.write(20,10,'203')
        with self.assertRaises(EditorEvidenceError): self.check()
        self.write(20,10,'202'); self.exes[30]=Path('/tmp/claude')
        with self.assertRaises(EditorEvidenceError): self.check()
        self.exes[30]=agents.CLAUDE; self.protected.side_effect=lambda p:(1,999)
        with self.assertRaises(EditorEvidenceError): self.check()

    def test_pid_reuse_during_asset_lookup_invalidates_earlier_metadata(self):
        def replace(path):
            if path==agents.CLAUDE: self.write(30,20,'999')
            return 1,20 if path==agents.NODE else 30
        self.protected.side_effect=replace
        with self.assertRaises(EditorEvidenceError): self.check()

    def test_root_inventory_accepts_only_the_proven_agent_and_rechecks_after_freeze(self):
        self.patch(agents,'NODE',new=PurePosixPath(agents.NODE.as_posix()))
        self.patch(agents,'CLAUDE',new=PurePosixPath(agents.CLAUDE.as_posix()))
        self.exes[20]=agents.NODE; self.exes[30]=agents.CLAUDE
        self.write(20,10,'202'); self.write(30,20,'303')
        proven={30:self.check()}
        state={'MainPID':'20','ActiveState':'active','FreezerState':'running','ControlGroup':'/system.slice/editorlm-editor.service'}
        with patch.object(idle_guard,'unit',return_value=state),patch.object(idle_guard,'trusted',return_value=True),\
                patch.object(idle_guard,'editor_connected',return_value=False):
            read=lambda:idle_guard.workload_state(proc=self.proc,uid=1000,prepared_hosts={20:'202'},prepared_agents=proven)
            self.assertEqual(read(),'idle')
            state['FreezerState']='frozen'
            self.assertEqual(read(),'idle')
            self.write(31,20,'313'); self.exes[31]=Path('/usr/bin/python3')
            self.assertEqual(read(),'busy','An extra tool remains work even with a valid Claude proof')
            (self.proc/'31/status').unlink()
            self.write(30,20,'999')
            self.assertEqual(read(),'unknown','A reused native PID cannot inherit its old receipt')
            self.write(30,20,'303'); (self.proc/'30/status').unlink()
            self.assertEqual(read(),'unknown','Disappearance of an expected process invalidates the full inventory')

    def test_collection_binds_every_host_and_subtracts_common_lease_time(self):
        client=SimpleNamespace(proc=self.proc,uid=1000,clock=Mock(side_effect=[1,1.5]),
            agents=Mock(return_value={'processes':[PROCESS],'holdRemainingMs':12000,'sequence':7,'fenceProviders':['claude']}))
        result=agents.collect_agents(client,lambda:{20:'202'},POLICY,hold_id=HOLD)
        self.assertEqual(result['remainingMs'],11500)
        self.assertEqual(result['processes'][30],self.check())
        client.agents.assert_called_once_with(20,POLICY,hold_id=HOLD)
        client.clock=Mock(side_effect=[1,20])
        with self.assertRaises(EditorEvidenceError): agents.collect_agents(client,lambda:{20:'202'},POLICY,hold_id=HOLD)

    def test_new_host_or_process_claimed_twice_invalidates_collection(self):
        client=SimpleNamespace(proc=self.proc,uid=1000,clock=lambda:1,
            agents=Mock(return_value={'processes':[PROCESS],'holdRemainingMs':12000,'sequence':7,'fenceProviders':['claude']}))
        with self.assertRaises(EditorEvidenceError):
            agents.collect_agents(client,Mock(side_effect=[{20:'202'},{20:'202',21:'212'}]),POLICY)
        self.write(21,10,'212')
        with self.assertRaises(EditorEvidenceError):
            agents.collect_agents(client,lambda:{20:'202',21:'212'},POLICY)


class ReceiptTests(unittest.TestCase):
    def result(self,params):
        return {'schemaVersion':2,'scope':'editor-agents','deploymentId':DEPLOYMENT,
            'challenge':params['challenge'],'policy':params['policy'],'sequence':1,'state':'idle',
            'processes':[deepcopy(PROCESS)],'holdId':params.get('holdId'),
            'holdRemainingMs':12000 if params.get('holdId') else 0,'fenceProviders':['claude'] if params.get('holdId') else []}

    def test_client_uses_existing_exchange_and_bounds_the_receipt_lifetime(self):
        client=EditorClient(DEPLOYMENT,1000,clock=Mock(side_effect=[1,1.25]))
        client.exchange=Mock(side_effect=lambda pid,method,params:self.result(params))
        result=client.agents(20,POLICY,hold_id=HOLD)
        self.assertEqual(result['holdRemainingMs'],11750)
        self.assertEqual(client.exchange.call_args.args[:2],(20,'cloud_idle_agents'))

    def test_foreign_stale_unheld_duplicate_or_unknown_agent_data_never_attribute_a_process(self):
        params={'challenge':'a'*64,'policy':POLICY,'holdId':HOLD}
        changes=[{'deploymentId':'legacy'},{'challenge':'c'*64},{'holdId':None},
            {'schemaVersion':1},{'fenceProviders':[]},{'fenceProviders':['codex']},
            {'fenceProviders':['claude','claude']},{'fenceProviders':True},{'fenceProviders':[{}]},
            {'holdRemainingMs':0},{'holdRemainingMs':True},{'sequence':True},{'state':'unknown'},
            {'processes':[PROCESS,PROCESS]},{'processes':[PROCESS|{'provider':'other'}]},
            {'processes':[PROCESS|{'pid':True}]},{'processes':[PROCESS|{'start':'../status'}]},
            {'processes':[PROCESS|{'version':'2.1.295'}]},{'processes':[PROCESS|{'path':'/tmp/tool'}]}]
        for change in changes:
            with self.subTest(change=change),self.assertRaises(EditorEvidenceError):
                agent_evidence(self.result(params)|change,DEPLOYMENT,params)


class ProtectedAssetTests(unittest.TestCase):
    def test_registry_is_bounded_protected_and_unchanged_during_read(self):
        with tempfile.TemporaryDirectory() as folder:
            registry=Path(folder)/'extensions-manifest.json'
            rows=[{'id':'openai.chatgpt','version':'26.1002.51308','directory':'openai.chatgpt-26.1002.51308-0123456789abcdef'}]
            registry.write_text(json.dumps(rows))
            info=registry.stat();identity=(info.st_dev,info.st_ino)
            with patch.object(agents,'REGISTRY',registry),patch.object(agents,'protected_file',return_value=identity) as protected:
                self.assertEqual(agents.read_registry(),rows)
                self.assertEqual(protected.call_count,2)
                for invalid in [{},[None],[{'id':True}],[{'id':'x'}]*129]:
                    registry.write_text(json.dumps(invalid))
                    with self.subTest(invalid=type(invalid)),self.assertRaises(EditorEvidenceError):agents.read_registry()
                registry.write_bytes(b' '*1048577)
                with self.assertRaises(EditorEvidenceError):agents.read_registry()
                registry.write_text(json.dumps(rows))
                protected.side_effect=[identity,(identity[0],identity[1]+1)]
                with self.assertRaises(EditorEvidenceError):agents.read_registry()
                protected.side_effect=None;protected.return_value=(identity[0],identity[1]+1)
                with self.assertRaises(EditorEvidenceError):agents.read_registry()
                protected.return_value=identity;registry.unlink()
                with self.assertRaises(FileNotFoundError):agents.read_registry()

    def test_asset_and_every_ancestor_require_root_ownership_and_no_writable_link(self):
        target=agents.CLAUDE
        def info(path):
            return SimpleNamespace(st_mode=(stat.S_IFREG if path==target else stat.S_IFDIR)|0o755,
                st_uid=0,st_nlink=1,st_dev=1,st_ino=10)
        with patch.object(Path,'lstat',autospec=True,side_effect=info),patch.object(Path,'stat',autospec=True,side_effect=info):
            self.assertEqual(agents.protected_executable(target),(1,10))
        for location,field,value in [(target,'st_uid',1000),(target.parent,'st_uid',1000),
                (target.parent,'st_mode',stat.S_IFDIR|0o777),(target.parent,'st_mode',stat.S_IFLNK|0o777),
                (target,'st_nlink',2),(target,'st_mode',stat.S_IFREG|0o644)]:
            def changed(path):
                result=info(path)
                if path==location:setattr(result,field,value)
                return result
            with self.subTest(field=field,location=location),patch.object(Path,'lstat',autospec=True,side_effect=changed),\
                    patch.object(Path,'stat',autospec=True,side_effect=changed),self.assertRaises(EditorEvidenceError):
                agents.protected_executable(target)


if __name__=='__main__': unittest.main()
