"""Actual local signatures, bounded artifacts and software-only transaction acceptance."""
import base64
import copy
import hashlib
import io
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest
from unittest.mock import patch
import zipfile
from types import SimpleNamespace

import cloud_release_contract as contract
import cloud_release_installer as engine

NODE = shutil.which('node')
BASE = {'codeServer': '4.140.0', 'core': '2.6.48'}


def digest(data):return hashlib.sha256(data).hexdigest()


def node_json(source, value=None):
    r=subprocess.run([NODE,'-e',source],input=json.dumps(value).encode() if value is not None else None,capture_output=True,check=True)
    return json.loads(r.stdout)


class SignedReleaseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not NODE:raise unittest.SkipTest('Existing Node runtime required')
        source="const c=require('node:crypto');const p=c.generateKeyPairSync('ed25519');process.stdout.write(JSON.stringify({public:p.publicKey.export({type:'spki',format:'pem'}),private:p.privateKey.export({type:'pkcs8',format:'pem'})}));"
        # Disposable test keys in memory only; no operator/production key is accessed.
        cls.anchor=node_json(source);cls.signer=node_json(source)

    def sign(self,value,key=None,raw=None):
        data=raw or json.dumps(value,separators=(',',':')).encode()
        source="const c=require('node:crypto'),fs=require('node:fs');const r=JSON.parse(fs.readFileSync(0));process.stdout.write(JSON.stringify(c.sign(null,Buffer.from(r.payload,'base64'),r.key).toString('base64')));"
        signature=node_json(source,{'payload':base64.b64encode(data).decode(),'key':(key or self.signer)['private']})
        return json.dumps({'payload':base64.b64encode(data).decode(),'signature':{'algorithm':'Ed25519','keyId':'test-key','value':signature}}).encode()

    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.base=Path(self.tmp.name);self.root=self.base/'root';self.home=self.base/'home';self.state=self.base/'state'
        self.root.mkdir();self.home.mkdir();(self.root/'extensions').mkdir();(self.root/'runtime').mkdir();(self.root/'bin').mkdir()
        old='editorlm.office-open-xml-viewer-0.1.0';self.old=self.root/'extensions'/old;self.old.mkdir();(self.old/'package.json').write_text('{"unchanged":true}')
        (self.root/'extensions-manifest.json').write_text(json.dumps([{'id':'editorlm.office-open-xml-viewer','version':'0.1.0','directory':old},{'id':'openai.chatgpt','version':'keep','directory':'untouched-codex'}]))
        (self.root/'asset-manifest.json').write_text('[]')
        self.user_extensions=self.home/'.local/share/code-server/extensions';self.user_extensions.mkdir(parents=True)
        (self.user_extensions/old).symlink_to(self.old,target_is_directory=True)
        self.user_registry=self.user_extensions/'extensions.json'
        self.user_registry.write_text(json.dumps([{'identifier':{'id':'editorlm.office-open-xml-viewer'},'version':'0.1.0','relativeLocation':old,'location':{'scheme':'file','path':str(self.user_extensions/old)},'metadata':{'userChoice':'keep'}},{'identifier':{'id':'openai.chatgpt'},'version':'keep','metadata':{'model':'user-choice'}}]))
        for path,value in {'.codex/auth.json':'private-test-only','.codex/config.toml':'model="user-choice"','.claude/settings.json':'{"retain":true}','Documents/project/.mcp.json':'{"unchanged":true}','Documents/project/sources/source.txt':'original source','Documents/project/work/draft.md':'working document','Documents/project/.editorlm/index.sqlite':'synthetic index','.codex/sessions/test.jsonl':'synthetic saved conversation'}.items():
            p=self.home/path;p.parent.mkdir(parents=True,exist_ok=True);p.write_text(value)
        self.old_python=self.root/'runtime/python-3.12.10';self.old_python.mkdir();(self.old_python/'keep.txt').write_text('old runtime')
        self.ring={'schemaVersion':1,'version':1,'keys':[{'keyId':'test-key','publicKey':self.signer['public'],'notBefore':0,'notAfter':4102444800,'revoked':False}]}
        self.keyring=self.sign(self.ring,self.anchor)
        self.office=self.component('office-viewer','0.2.0',{'package.json':json.dumps({'publisher':'editorlm','name':'office-open-xml-viewer','version':'0.2.0'}).encode(),'out/main.js':b'new tested module'},'vsix')
        self.python=self.component('python-runtime','3.12.15',{'bin/python3':b'new runtime fixture'},'tar')
        self.manifest={'schemaVersion':1,'releaseId':'local-test-1','sequence':1,'channel':'sandbox','platform':'linux-x64','base':BASE,'components':[self.office,self.python]}
        self.metadata={str(p):p.read_bytes() for p in [self.root/'asset-manifest.json',self.root/'extensions-manifest.json',self.user_registry]}
        self.personal={str(p):p.read_bytes() for p in self.home.rglob('*') if p.is_file() and p!=self.user_registry}

    def tearDown(self):self.tmp.cleanup()

    def component(self,id,version,files,kind):
        p=self.base/(id+'.archive');modes={n:0o755 if n.startswith('bin/') else 0o644 for n in files}
        if kind=='vsix':
            with zipfile.ZipFile(p,'w') as z:
                for n,data in files.items():
                    i=zipfile.ZipInfo('extension/'+n);i.external_attr=modes[n]<<16;z.writestr(i,data)
        else:
            with tarfile.open(p,'w:gz') as t:
                for n,data in files.items():i=tarfile.TarInfo(n);i.size=len(data);i.mode=modes[n];t.addfile(i,io.BytesIO(data))
        return {'id':id,'version':version,'artifact':{'format':kind,'sha256':digest(p.read_bytes()),'bytes':p.stat().st_size,'unpackedBytes':sum(map(len,files.values()))},'files':[{'path':n,'sha256':digest(data),'bytes':len(data),'mode':modes[n]} for n,data in files.items()]}

    def verify(self,manifest=None,**kwargs):
        return contract.verify_release(self.sign(manifest or self.manifest),self.keyring,self.anchor['public'],NODE,channel=kwargs.pop('channel','sandbox'),base=BASE,**kwargs)

    def install(self,manifest=None,**kwargs):
        options=dict(root=self.root,home=self.home,state_dir=self.state,node=NODE,channel='sandbox',base=BASE,activity=lambda:False,health=lambda _:True)
        options.update(kwargs)
        return engine.install_release(self.sign(manifest or self.manifest),self.keyring,self.anchor['public'],{'office-viewer':self.base/'office-viewer.archive','python-runtime':self.base/'python-runtime.archive'},**options)

    def unchanged(self):
        for name,value in self.metadata.items():self.assertEqual(Path(name).read_bytes(),value)
        for name,value in self.personal.items():self.assertEqual(Path(name).read_bytes(),value)
        self.assertTrue((self.old_python/'keep.txt').is_file())

    def test_real_signatures_and_scoped_contract(self):self.assertEqual(self.verify()[0],self.manifest)

    def test_es256_key_vault_signature_format_and_algorithm_confusion(self):
        source = "const c=require('node:crypto');const p=c.generateKeyPairSync('ec',{namedCurve:'prime256v1'});process.stdout.write(JSON.stringify({public:p.publicKey.export({type:'spki',format:'pem'}),private:p.privateKey.export({type:'pkcs8',format:'pem'})}));"
        key = node_json(source)
        raw = json.dumps(self.manifest).encode()
        encoded = base64.b64encode(raw).decode()
        signer = "const c=require('node:crypto'),fs=require('node:fs');const r=JSON.parse(fs.readFileSync(0));process.stdout.write(JSON.stringify(c.sign('sha256',Buffer.from(r.payload,'base64'),{key:r.key,dsaEncoding:'ieee-p1363'}).toString('base64')));"
        signature = node_json(signer, {'payload': encoded, 'key': key['private']})
        envelope = {'payload': encoded, 'signature': {'algorithm': 'ES256', 'keyId': 'test-key', 'value': signature}}
        self.assertEqual(contract.envelope(json.dumps(envelope).encode(), key['public'], NODE)[0], self.manifest)
        # A label cannot change how a different key type is verified.
        envelope['signature']['algorithm'] = 'Ed25519'
        with self.assertRaises(contract.ReleaseError): contract.envelope(json.dumps(envelope).encode(), key['public'], NODE)
        envelope['signature']['algorithm'] = 'ES256'
        with self.assertRaises(contract.ReleaseError): contract.envelope(json.dumps(envelope).encode(), self.signer['public'], NODE)
        envelope['payload'] = base64.b64encode(raw + b' ').decode()
        with self.assertRaises(contract.ReleaseError): contract.envelope(json.dumps(envelope).encode(), key['public'], NODE)

    def test_unsigned_sandbox_is_rejected(self):
        with self.assertRaises(contract.ReleaseError):contract.verify_release(json.dumps(self.manifest).encode(),self.keyring,self.anchor['public'],NODE,channel='sandbox',base=BASE)

    def test_realistic_large_manifest_has_separate_bound_from_keyring_and_metadata(self):
        manifest = copy.deepcopy(self.manifest)
        manifest['components'][0]['files'] += [
            {'path': 'vendor/dependency/file-' + str(i) + '.js', 'sha256': 'a'*64, 'bytes': 1, 'mode': 0o644}
            for i in range(20000)]
        raw = json.dumps(manifest, separators=(',', ':')).encode()
        self.assertGreater(len(raw), contract.MAX_DOCUMENT)
        signed = self.sign(manifest, raw=raw)
        checked, _ = contract.verify_release(signed, self.keyring, self.anchor['public'], NODE,
                                             channel='sandbox', base=BASE)
        self.assertEqual(checked, manifest)
        with self.assertRaisesRegex(contract.ReleaseError, 'document_size_invalid'): contract.parse(raw)
        with self.assertRaises(contract.ReleaseError): contract.envelope(signed, self.signer['public'], NODE)
        with self.assertRaisesRegex(contract.ReleaseError, 'document_size_invalid'):
            contract.parse(b' ' * (contract.MAX_MANIFEST + 1), contract.MAX_MANIFEST)
        with self.assertRaisesRegex(contract.ReleaseError, 'document_size_invalid'):
            contract.verify_release(b' ' * (contract.MAX_MANIFEST_ENVELOPE + 1), self.keyring,
                                    self.anchor['public'], NODE, channel='sandbox', base=BASE)

    def test_bad_signature_and_mutated_payload_fail(self):
        signed=json.loads(self.sign(self.manifest));signed['payload']=base64.b64encode(b'{}').decode()
        with self.assertRaisesRegex(contract.ReleaseError,'signature_invalid'):contract.verify_release(json.dumps(signed).encode(),self.keyring,self.anchor['public'],NODE,channel='sandbox',base=BASE)

    def test_revoked_and_expired_key_fail(self):
        for field,value in [('revoked',True),('notAfter',1)]:
            ring=copy.deepcopy(self.ring);ring['keys'][0][field]=value;self.keyring=self.sign(ring,self.anchor)
            with self.assertRaisesRegex(contract.ReleaseError,'key_untrusted'):self.verify()

    def test_keyring_replay_is_rejected(self):
        with self.assertRaisesRegex(contract.ReleaseError,'keyring_replay'):self.verify(state={'keyringVersion':2})

    def test_global_sequence_cannot_be_reset_by_changing_channel(self):
        m=copy.deepcopy(self.manifest);m['channel']='production'
        with self.assertRaisesRegex(contract.ReleaseError,'release_replay'):self.verify(m,channel='production',state={'highestSequence':2})

    def test_same_sequence_different_manifest_is_rejected(self):
        with self.assertRaisesRegex(contract.ReleaseError,'sequence_conflict'):self.verify(state={'highestSequence':1,'manifestSha256':'0'*64})

    def test_duplicate_json_key_is_rejected_even_with_valid_signature(self):
        raw=b'{"schemaVersion":1,"schemaVersion":2}'
        with self.assertRaisesRegex(contract.ReleaseError,'duplicate_json_key'):contract.verify_release(self.sign(None,raw=raw),self.keyring,self.anchor['public'],NODE,channel='sandbox',base=BASE)

    def test_unknown_component_and_path_are_rejected(self):
        for mutate in [lambda m:m['components'][0].update(id='shell'),lambda m:m['components'][0]['files'][0].update(path='../settings.json')]:
            m=copy.deepcopy(self.manifest);mutate(m)
            with self.assertRaises(contract.ReleaseError):self.verify(m)

    def test_channel_and_base_cannot_be_taken_from_manifest(self):
        with self.assertRaisesRegex(contract.ReleaseError,'release_not_assigned'):self.verify(channel='production')

    def test_corrupt_archive_has_no_installed_side_effects(self):
        (self.base/'python-runtime.archive').write_bytes(b'corrupt')
        with self.assertRaisesRegex(contract.ReleaseError,'artifact_corrupt'):self.install()
        self.unchanged()

    def test_archive_traversal_is_rejected(self):
        p=self.base/'python-runtime.archive'
        with tarfile.open(p,'w:gz') as t:
            i=tarfile.TarInfo('../escape');i.size=1;t.addfile(i,io.BytesIO(b'x'))
        self.python['artifact'].update(sha256=digest(p.read_bytes()),bytes=p.stat().st_size)
        with self.assertRaisesRegex(contract.ReleaseError,'path_invalid'):self.install()
        self.unchanged();self.assertFalse((self.base/'escape').exists())

    def test_install_preserves_user_state_and_repeated_install_is_verified(self):
        self.assertTrue(self.install()['protectedStateUnchanged'])
        registry=self.user_registry.read_bytes()
        self.assertTrue(self.old_python.is_symlink());self.assertFalse(self.install()['changed'])
        self.assertEqual(self.user_registry.read_bytes(),registry)
        for name,value in self.personal.items():self.assertEqual(Path(name).read_bytes(),value)
        rows=json.loads(registry)
        self.assertEqual(rows[1]['metadata'],{'model':'user-choice'})
        self.assertEqual(rows[0]['metadata'],{'userChoice':'keep','pinned':True})

    def test_failed_health_rolls_back_software_not_user_data_and_keeps_sequence(self):
        with self.assertRaisesRegex(contract.ReleaseError,'health_unknown_or_failed'):self.install(health=lambda _:False)
        self.unchanged();self.assertFalse(self.old_python.is_symlink())
        state=json.loads((self.state/'release-state.json').read_bytes());self.assertEqual(state['highestSequence'],1);self.assertEqual(state['phase'],'rolled_back')

    def test_unknown_health_never_counts_as_success(self):
        with self.assertRaisesRegex(contract.ReleaseError,'health_unknown_or_failed'):self.install(health=None)
        self.unchanged()

    def test_busy_unknown_and_guard_exception_all_defer(self):
        for callback in [lambda:True,lambda:None,lambda:(_ for _ in ()).throw(OSError())]:
            with self.assertRaisesRegex(contract.ReleaseError,'activity_unknown_or_busy'):self.install(activity=callback)
        self.unchanged()

    def test_disk_preflight_defers_before_installation(self):
        with self.assertRaisesRegex(contract.ReleaseError,'disk_space_insufficient'):self.install(free_space=lambda _:SimpleNamespace(free=0))
        self.unchanged()

    def test_parallel_installation_uses_one_lock(self):
        with engine.locked(self.state):
            with self.assertRaisesRegex(contract.ReleaseError,'update_locked'):self.install()
        self.unchanged()

    def test_incomplete_transaction_requires_recovery(self):
        self.state.mkdir();(self.state/'transaction.json').write_text('{"phase":"applying"}')
        with self.assertRaisesRegex(contract.ReleaseError,'recovery_required'):self.install()
        self.unchanged()

    def test_crash_after_activation_can_recover_from_software_journal(self):
        class SimulatedCrash(BaseException):pass
        with self.assertRaises(SimulatedCrash):self.install(health=lambda _:(_ for _ in ()).throw(SimulatedCrash()))
        self.assertTrue(engine.recover(self.root,self.home,self.state,lambda:False)['recovered']);self.unchanged()

    def test_recovery_refuses_to_overwrite_concurrent_metadata(self):
        class SimulatedCrash(BaseException):pass
        with self.assertRaises(SimulatedCrash):self.install(health=lambda _:(_ for _ in ()).throw(SimulatedCrash()))
        self.user_registry.write_bytes(b'[]')
        with self.assertRaisesRegex(contract.ReleaseError,'concurrent_metadata_change'):engine.recover(self.root,self.home,self.state,lambda:False)

    def test_same_signed_release_cannot_hide_tampered_installation(self):
        self.install();area,name=engine.directory(self.office);(self.root/area/name/'out/main.js').write_bytes(b'tampered')
        with self.assertRaisesRegex(contract.ReleaseError,'version_directory_conflict'):self.install()

    def test_promotion_uses_new_sequence_without_rebuilding_artifacts(self):
        self.install();m=copy.deepcopy(self.manifest);m.update(sequence=2,channel='production',releaseId='promoted-test')
        self.assertTrue(self.install(m,channel='production')['changed']);self.assertEqual(json.loads((self.state/'release-state.json').read_bytes())['highestSequence'],2)
        for name,value in self.personal.items():self.assertEqual(Path(name).read_bytes(),value)

    def test_adapter_sha_and_unknown_native_bundle_fail_before_install(self):
        c=self.component('claude-code','2.1.294',{'package.json':b'{"publisher":"anthropic","name":"claude-code","version":"2.1.294"}','extension.js':b'unrecognized native bundle'},'vsix')
        helper=self.root/'provision/cloud-claude-login.cjs';helper.parent.mkdir();helper.write_text("exports.patch=()=>{throw Error('unknown version')};")
        c['customization']={'bundlePath':'extension.js','originalBundleSha256':digest(b'unrecognized native bundle'),'installedBundleSha256':digest(b'unrecognized native bundle'),'adapterSha256':digest(helper.read_bytes())}
        with self.assertRaisesRegex(contract.ReleaseError,'adapter_failed'):engine.prepare(c,self.base/'claude-code.archive',self.root,NODE)
        c['customization']['adapterSha256']='0'*64
        with self.assertRaisesRegex(contract.ReleaseError,'adapter_mismatch'):engine.prepare(c,self.base/'claude-code.archive',self.root,NODE)
        self.unchanged()


    def test_trusted_key_rotation_accepts_higher_keyring_and_rejects_same_version_mutation(self):
        _,state=self.verify();ring=copy.deepcopy(self.ring);ring['version']=2
        self.keyring=self.sign(ring,self.anchor);self.assertEqual(self.verify(state=state)[1]['keyringVersion'],2)
        ring['version']=1;ring['keys'][0]['notAfter']-=1;self.keyring=self.sign(ring,self.anchor)
        with self.assertRaisesRegex(contract.ReleaseError,'keyring_conflict'):self.verify(state=state)

    def test_parent_link_cannot_redirect_artifact_or_control_file(self):
        real=self.base/'python-runtime.archive';link=self.base/'linked.archive';link.symlink_to(real)
        with self.assertRaisesRegex(contract.ReleaseError,'linked_control_path'):engine.prepare(self.python,link,self.root,NODE)
        self.state.mkdir();(self.state/'install.lock').symlink_to(self.home/'.codex/auth.json')
        with self.assertRaisesRegex(contract.ReleaseError,'linked_control_path'):self.install()
        self.unchanged()

    def test_runtime_internal_symlink_and_archive_prefix_are_verified(self):
        p=self.base/'python-runtime.archive';data=b'fixture binary';target='python3.12'
        with tarfile.open(p,'w:gz') as t:
            i=tarfile.TarInfo('python-3.12.15/bin/python3.12');i.mode=0o755;i.size=len(data);t.addfile(i,io.BytesIO(data))
            i=tarfile.TarInfo('python-3.12.15/bin/python3');i.type=tarfile.SYMTYPE;i.linkname=target;t.addfile(i)
        self.python['artifact'].update(stripPrefix='python-3.12.15',sha256=digest(p.read_bytes()),bytes=p.stat().st_size,unpackedBytes=len(data)+len(target))
        self.python['files']=[{'path':'bin/python3.12','sha256':digest(data),'bytes':len(data),'mode':0o755},{'path':'bin/python3','sha256':digest(target.encode()),'bytes':len(target),'mode':0o755,'linkTarget':target}]
        self.install();area,name=engine.directory(self.python);link=self.root/area/name/'bin/python3'
        self.assertTrue(link.is_symlink());self.assertEqual(link.read_bytes(),data);self.assertFalse(self.install()['changed'])

    def test_runtime_link_outside_component_and_hardlink_are_rejected(self):
        m=copy.deepcopy(self.manifest);f=m['components'][1]['files'][0];f.update(linkTarget='../../outside',sha256=digest(b'../../outside'),bytes=len('../../outside'))
        with self.assertRaisesRegex(contract.ReleaseError,'path_invalid'):self.verify(m)
        p=self.base/'python-runtime.archive'
        with tarfile.open(p,'w:gz') as t:
            i=tarfile.TarInfo('bin/python3');i.type=tarfile.LNKTYPE;i.linkname='other';t.addfile(i)
        self.python['artifact'].update(sha256=digest(p.read_bytes()),bytes=p.stat().st_size)
        with self.assertRaisesRegex(contract.ReleaseError,'archive_link_forbidden'):self.install()
        self.unchanged()

    def test_generic_core_component_uses_source_build_identity_and_same_installer(self):
        old='editorlm.editorlm-2.6.48';dest=self.root/'extensions'/old;dest.mkdir()
        rows=json.loads((self.root/'extensions-manifest.json').read_bytes());rows.append({'id':'editorlm.editorlm','version':'2.6.48','directory':old});(self.root/'extensions-manifest.json').write_text(json.dumps(rows))
        (self.user_extensions/old).symlink_to(dest,target_is_directory=True)
        core=self.component('editorlm-core','2.6.48',{'package.json':b'{"publisher":"editorlm","name":"editorlm","version":"2.6.48"}','resources/project-shell/tools/pdf_reader.py':b'# source-code fixture'},'tar')
        m=copy.deepcopy(self.manifest);m['components']=[core]
        with self.assertRaisesRegex(contract.ReleaseError,'core_build_identity_missing'):self.verify(m)
        core['buildId']='synthetic-core-build';m['components']=[core]
        result=engine.install_release(self.sign(m),self.keyring,self.anchor['public'],{'editorlm-core':self.base/'editorlm-core.archive'},root=self.root,home=self.home,state_dir=self.state,node=NODE,channel='sandbox',base=BASE,activity=lambda:False,health=lambda _:True)
        self.assertTrue(result['protectedStateUnchanged']);self.assertTrue(dest.is_dir())
        for name,value in self.personal.items():self.assertEqual(Path(name).read_bytes(),value)

    def native_codex_fixture(self):
        from cloud_release_activity import apply_activity
        version='26.1002.51308';original=b'exports.activate=()=>{};'
        helper=self.root/'provision';helper.mkdir()
        login=helper/'cloud-codex-login.cjs'
        login.write_text('exports.releases=[{version:"'+version+'",originalHash:"'+digest(original)+'"}];exports.patch=s=>s;')
        for name in contract.ACTIVITY_HELPERS['codex']:
            (helper/name).write_text("exports.patch=s=>s+'\\n// activity';")
        files={'package.json':json.dumps({'publisher':'openai','name':'chatgpt','version':version}).encode(),
               'out/extension.js':original}
        c=self.component('codex',version,files,'vsix')
        c['customization']={'bundlePath':'out/extension.js','originalBundleSha256':digest(original),
                            'installedBundleSha256':digest(original),'adapterSha256':digest(login.read_bytes())}
        prepared,receipt=apply_activity(c,{k:(v,0o644) for k,v in files.items()},helper,NODE)
        c['nativeActivity']=receipt
        c['files']=[{'path':k,'sha256':digest(v),'bytes':len(v),'mode':mode} for k,(v,mode) in prepared.items()]
        baseline=self.root/'extensions'/('openai.chatgpt-'+version);baseline.mkdir()
        for k,v in files.items():
            target=baseline/k;target.parent.mkdir(exist_ok=True,parents=True);target.write_bytes(v)
        registry=json.loads((self.root/'extensions-manifest.json').read_bytes())
        registry[1].update(version=version,directory=baseline.name)
        (self.root/'extensions-manifest.json').write_text(json.dumps(registry))
        rows=json.loads(self.user_registry.read_bytes());rows[1].update(version=version,relativeLocation=baseline.name,
            location={'scheme':'file','path':str(self.user_extensions/baseline.name)})
        self.user_registry.write_text(json.dumps(rows))
        (self.user_extensions/baseline.name).symlink_to(baseline,target_is_directory=True)
        m=copy.deepcopy(self.manifest);m['components']=[c]
        return c,m,baseline,files

    def install_native(self,manifest,**options):
        return engine.install_release(self.sign(manifest),self.keyring,self.anchor['public'],
            {'codex':self.base/'codex.archive'},root=self.root,home=self.home,state_dir=self.state,
            node=NODE,channel='sandbox',base=BASE,activity=lambda:False,health=options.get('health',lambda _:True))

    def test_native_same_vendor_version_preserves_baseline_and_verifies_new_tree(self):
        c,m,baseline,original=self.native_codex_fixture()
        self.assertNotEqual(engine.directory(c)[1],baseline.name)
        changed=copy.deepcopy(c);changed['files'][0]['sha256']='0'*64
        self.assertNotEqual(engine.directory(c),engine.directory(changed))
        reordered=copy.deepcopy(c);reordered['files'].reverse()
        self.assertEqual(engine.directory(c),engine.directory(reordered))
        result=self.install_native(m);self.assertTrue(result['changed'])
        self.assertFalse(self.install_native(m)['changed'])
        for k,v in original.items():self.assertEqual((baseline/k).read_bytes(),v)
        for k,v in self.personal.items():self.assertEqual(Path(k).read_bytes(),v)
        dest=self.root.joinpath(*engine.directory(c))
        self.assertTrue(engine.verify_tree(c,dest))
        (dest/'out/extension.js').write_bytes(b'tampered')
        with self.assertRaisesRegex(contract.ReleaseError,'version_directory_conflict'):self.install_native(m)

    def test_native_same_version_health_failure_restores_baseline_registration(self):
        c,m,baseline,original=self.native_codex_fixture()
        before=self.user_registry.read_bytes()
        with self.assertRaises(contract.ReleaseError):self.install_native(m,health=lambda _:False)
        self.assertEqual(self.user_registry.read_bytes(),before)
        self.assertEqual((self.user_extensions/baseline.name).resolve(),baseline)
        for k,v in original.items():self.assertEqual((baseline/k).read_bytes(),v)
        for k,v in self.personal.items():self.assertEqual(Path(k).read_bytes(),v)

    def test_native_adapter_mapping_must_match_declared_version(self):
        original=b'native fixture';patched=original+b' patched';helper=self.root/'provision/cloud-claude-login.cjs';helper.parent.mkdir()
        helper.write_text('exports.releases=[{version:"known",originalHash:"'+digest(original)+'"}];exports.patch=s=>s+" patched";')
        c=self.component('claude-code','known',{'package.json':b'{"publisher":"anthropic","name":"claude-code","version":"known"}','extension.js':original},'vsix')
        c['customization']={'bundlePath':'extension.js','originalBundleSha256':digest(original),'installedBundleSha256':digest(patched),'adapterSha256':digest(helper.read_bytes())}
        f=next(f for f in c['files'] if f['path']=='extension.js');f.update(sha256=digest(patched),bytes=len(patched))
        self.assertEqual(engine.prepare(c,self.base/'claude-code.archive',self.root,NODE)['extension.js'][0],patched)
        c['version']='unknown'
        with self.assertRaisesRegex(contract.ReleaseError,'adapter_failed'):engine.prepare(c,self.base/'claude-code.archive',self.root,NODE)

    def test_same_release_requires_active_runtime_pointer_and_no_foreign_files(self):
        self.install();area,name=engine.directory(self.office);(self.root/area/name/'foreign.js').write_bytes(b'foreign')
        with self.assertRaisesRegex(contract.ReleaseError,'version_directory_conflict'):self.install()
        (self.root/area/name/'foreign.js').unlink();self.old_python.unlink();self.old_python.symlink_to(self.old,target_is_directory=True)
        with self.assertRaisesRegex(contract.ReleaseError,'active_pointer_mismatch'):self.install()


    def test_declared_archive_metadata_is_verified_and_never_installed(self):
        p=self.base/'python-runtime.archive';data=b'runtime';metadata=b'{"fixture":true}'
        with tarfile.open(p,'w:gz') as t:
            for name,value in [('bin/python3',data),('component-manifest.json',metadata)]:
                i=tarfile.TarInfo(name);i.mode=0o755 if name.startswith('bin/') else 0o644;i.size=len(value);t.addfile(i,io.BytesIO(value))
        self.python['artifact'].update(sha256=digest(p.read_bytes()),bytes=p.stat().st_size,unpackedBytes=len(data),metadata=[{'path':'component-manifest.json','sha256':digest(metadata),'bytes':len(metadata)}])
        self.python['files']=[{'path':'bin/python3','sha256':digest(data),'bytes':len(data),'mode':0o755}]
        self.install();area,name=engine.directory(self.python);self.assertFalse((self.root/area/name/'component-manifest.json').exists())
        self.python['artifact']['metadata'][0]['sha256']='0'*64
        with self.assertRaisesRegex(contract.ReleaseError,'artifact_metadata_invalid'):engine.prepare(self.python,p,self.root,NODE)

    @unittest.skipUnless(__import__('os').name=='nt','Windows filesystem fixture guard')
    def test_windows_activation_rejects_linux_case_distinct_directories(self):
        c=self.component('python-runtime','3.12.15',{'bin/python3':b'runtime','share/E/test':b'one','share/e/other':b'two'},'tar');self.python.update(c)
        with self.assertRaisesRegex(contract.ReleaseError,'filesystem_case_conflict'):self.install()
        self.unchanged()

    def test_unknown_core_schema_and_fractional_mode_fail_before_install(self):
        for mutate in [lambda m:m.update(schemaVersion=True),lambda m:m['components'][0]['files'][0].update(mode=420.0)]:
            m=copy.deepcopy(self.manifest);mutate(m)
            with self.assertRaises(contract.ReleaseError):self.verify(m)

    def test_archive_duplicate_exact_paths_are_rejected(self):
        p=self.base/'python-runtime.archive'
        with tarfile.open(p,'w:gz') as t:
            for value in [b'a',b'b']:
                i=tarfile.TarInfo('bin/python3');i.mode=0o755;i.size=1;t.addfile(i,io.BytesIO(value))
        self.python['artifact'].update(sha256=digest(p.read_bytes()),bytes=p.stat().st_size,unpackedBytes=2)
        with self.assertRaisesRegex(contract.ReleaseError,'archive_duplicate'):self.install()
        self.unchanged()


    def crash_child(self,point):
        code=r"""
import base64,json,os,sys
from pathlib import Path
sys.path.insert(0,sys.argv[1])
import cloud_release_installer as engine
r=json.loads(sys.stdin.buffer.read());root=Path(r['root'])
if r['point']=='metadata':
 original=engine.codex.atomic
 def atomic(p,*args,**kwargs):
  original(p,*args,**kwargs)
  if p==root/'extensions-manifest.json':os._exit(86)
 engine.codex.atomic=atomic
else:
 original=Path.rename
 def rename(self,target):
  result=original(self,target)
  if self==root/'runtime/python-3.12.10':os._exit(87)
  return result
 Path.rename=rename
engine.install_release(base64.b64decode(r['release']),base64.b64decode(r['keyring']),r['anchor'],r['artifacts'],root=root,home=Path(r['home']),state_dir=Path(r['state']),node=r['node'],channel='sandbox',base=r['base'],activity=lambda:False,health=lambda _:True)
"""
        request={'point':point,'root':str(self.root),'home':str(self.home),'state':str(self.state),'node':NODE,'base':BASE,'anchor':self.anchor['public'],'release':base64.b64encode(self.sign(self.manifest)).decode(),'keyring':base64.b64encode(self.keyring).decode(),'artifacts':{'office-viewer':str(self.base/'office-viewer.archive'),'python-runtime':str(self.base/'python-runtime.archive')}}
        result=subprocess.run([sys.executable,'-c',code,str(Path(__file__).parent)],input=json.dumps(request).encode(),capture_output=True,timeout=30)
        self.assertEqual(result.returncode,86 if point=='metadata' else 87,result.stderr.decode())

    def test_real_process_exit_during_metadata_write_recovers_and_retains_new_user_work(self):
        self.crash_child('metadata');p=self.home/'.codex/sessions/test.jsonl';p.write_bytes(p.read_bytes()+b'\nnew user work after interruption');self.personal[str(p)]=p.read_bytes()
        self.assertTrue(engine.recover(self.root,self.home,self.state,lambda:False)['recovered']);self.unchanged()

    def test_real_process_exit_during_runtime_pointer_rename_recovers(self):
        self.crash_child('runtime')
        self.assertTrue(engine.recover(self.root,self.home,self.state,lambda:False)['recovered']);self.unchanged()


    def test_health_probe_cannot_change_protected_preferences(self):
        p=self.home/'.codex/config.toml'
        def probe(_):p.write_bytes(b'model="new user choice"');self.personal[str(p)]=p.read_bytes();return True
        with self.assertRaisesRegex(contract.ReleaseError,'protected_settings_changed'):self.install(health=probe)
        self.unchanged()

    def test_repeated_release_detects_stale_user_registration_without_rewriting_it(self):
        self.install();rows=json.loads(self.user_registry.read_bytes());rows[0]['relativeLocation']='old-location';self.user_registry.write_text(json.dumps(rows));before=self.user_registry.read_bytes()
        with self.assertRaisesRegex(contract.ReleaseError,'active_registration_mismatch'):self.install()
        self.assertEqual(self.user_registry.read_bytes(),before)


    def es_pair(self,curve='prime256v1'):
        return node_json("const c=require('node:crypto');const p=c.generateKeyPairSync('ec',{namedCurve:"+json.dumps(curve)+"});process.stdout.write(JSON.stringify({public:p.publicKey.export({type:'spki',format:'pem'}),private:p.privateKey.export({type:'pkcs8',format:'pem'})}));")

    def es_sign(self,value,key,encoding='ieee-p1363'):
        data=json.dumps(value,separators=(',',':')).encode()
        source="const c=require('node:crypto'),fs=require('node:fs');const r=JSON.parse(fs.readFileSync(0));process.stdout.write(JSON.stringify(c.sign('sha256',Buffer.from(r.payload,'base64'),{key:r.key,dsaEncoding:r.encoding}).toString('base64')));"
        signature=node_json(source,{'payload':base64.b64encode(data).decode(),'key':key['private'],'encoding':encoding})
        return json.dumps({'payload':base64.b64encode(data).decode(),'signature':{'algorithm':'ES256','keyId':'test-key','value':signature}}).encode()

    def test_es256_root_keyring_and_release_are_verified_with_p1363(self):
        root=self.es_pair();signer=self.es_pair();ring=copy.deepcopy(self.ring);ring['keys'][0].update(publicKey=signer['public'],algorithm='ES256')
        m,state=contract.verify_release(self.es_sign(self.manifest,signer),self.es_sign(ring,root),root['public'],NODE,channel='sandbox',base=BASE)
        self.assertEqual(m,self.manifest);self.assertEqual(state['highestSequence'],1)

    def test_es256_does_not_accept_other_curves_der_or_algorithm_confusion(self):
        root=self.es_pair();signer=self.es_pair();ring=copy.deepcopy(self.ring);ring['keys'][0].update(publicKey=signer['public'],algorithm='ES256');keyring=self.es_sign(ring,root)
        invalid=json.loads(self.es_sign(self.manifest,signer));invalid['signature']['algorithm']='Ed25519'
        with self.assertRaisesRegex(contract.ReleaseError,'signature_algorithm_mismatch'):contract.verify_release(json.dumps(invalid).encode(),keyring,root['public'],NODE,channel='sandbox',base=BASE)
        with self.assertRaisesRegex(contract.ReleaseError,'signature_invalid'):contract.verify_release(self.es_sign(self.manifest,signer,'der'),keyring,root['public'],NODE,channel='sandbox',base=BASE)
        other=self.es_pair('secp256k1');ring['keys'][0]['publicKey']=other['public']
        with self.assertRaisesRegex(contract.ReleaseError,'signature_invalid'):contract.verify_release(self.es_sign(self.manifest,other),self.es_sign(ring,root),root['public'],NODE,channel='sandbox',base=BASE)

    def test_es256_tamper_and_unsigned_payload_still_fail_closed(self):
        root=self.es_pair();signer=self.es_pair();ring=copy.deepcopy(self.ring);ring['keys'][0].update(publicKey=signer['public'],algorithm='ES256');keyring=self.es_sign(ring,root)
        changed=json.loads(self.es_sign(self.manifest,signer));changed['payload']=base64.b64encode(b'{}').decode()
        with self.assertRaisesRegex(contract.ReleaseError,'signature_invalid'):contract.verify_release(json.dumps(changed).encode(),keyring,root['public'],NODE,channel='sandbox',base=BASE)


if __name__=='__main__':unittest.main()
