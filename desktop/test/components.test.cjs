'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const {generateKeyPairSync} = require('node:crypto');
const {build,prepare} = require('../package_components.cjs');
const {coreAdaptations:sharedAdaptations,checkStagedExtensions} = require('../component_continuity.cjs');
const pickerFile='out/src/tagging/presentation.js';
const coreAdaptations={...sharedAdaptations,[pickerFile]:[...sharedAdaptations[pickerFile],'disk_full']};

async function fixtureCore(folder) {
  for (const [file,markers] of Object.entries(coreAdaptations)) {
    const target = path.join(folder,file);
    await fs.mkdir(path.dirname(target),{recursive:true});
    await fs.writeFile(target,markers.join(' '));
  }
}
const {refreshBuiltinCache, incompleteBuiltinCache} = require('../access/builtin-cache.cjs');
const {components, validateEnvelope, prepareComponent} = require('../access/updates.cjs');

test('component inputs exclude native probes everywhere and core test trees before opening any signing key', async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'elm-component-probe-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const core=path.join(dir,'core'), mail=path.join(dir,'mail');
  const put=async (folder,name,text='fixture')=>{
    await fs.mkdir(path.dirname(path.join(folder,name)),{recursive:true});
    await fs.writeFile(path.join(folder,name),text);
  };
  const manifest=(name,main)=>JSON.stringify({publisher:'editorlm',name,main,version:'1.2.0'});
  await fixtureCore(core);
  await put(core,'package.json',manifest('editorlm','./out/src/extension.js'));
  await put(mail,'package.json',manifest('email-reader','./dist/extension.js'));
  await put(mail,'dist/extension.js','editorlm-preview-refresh.cjs dir="auto" decode:');
  await put(mail,'dist/editorlm-preview-refresh.cjs','watchLocalFile closedOfficePackage markdownSnapshot');
  const options={previous:null,platform:'windows',minBase:'1.0.0',version:'1.2.0',directories:[core,mail]};
  const valid=[[core,'resources/lib/test/data.js'],[core,'out/test-support/data.js'],
    [core,'mac-hidden-test.requested'],[mail,'test/lib.js'],[mail,'dist/native-update-probe.cjs.map']];
  for (const [folder,name] of valid) await put(folder,name);
  const snapshot=JSON.parse(require('node:zlib').gunzipSync((await prepare(options)).archive));
  for (const [folder,name] of valid) {
    const id=folder===core?'editorlm.editorlm':'editorlm.email-reader';
    assert(snapshot.files.some(row=>row.path===id+'/'+name));
  }
  for (const [folder,name] of [[mail,'dist/NATIVE-UPDATE-PROBE.CJS'],[mail,'mac-hidden-test.request'],
    [core,'nested/mac-hidden-test.request'],[core,'native-update-probe.cjs'],[core,'test/file'],
    [core,'desktop/test/file'],[core,'out/test/file'],[core,'test-reports/file']]) {
    await put(folder,name);
    await assert.rejects(build({...options,get key(){throw Error('premature key access');}}),/test-only component/);
    await fs.unlink(path.join(folder,name));
  }
  await put(core,'nested/mac-hidden-test.request');
  const out=path.join(dir,'output');
  const result=require('node:child_process').spawnSync(process.execPath,[
    require.resolve('../package_components.cjs'),'windows',options.version,options.minBase,
    out,path.join(dir,'nonexistent-key'),'-','--from-base',core
  ],{cwd:dir,encoding:'utf8',timeout:15000});
  assert.equal(result.status,1);
  assert.match(result.stderr,/test-only component/);
  await assert.rejects(fs.stat(out),{code:'ENOENT'});
});

test('snapshot reports real progress, validates every path before writes and drains failed writes',async t=>{
  const {installSnapshot}=require('../access/updates.cjs');
  const {gzipSync}=require('node:zlib');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'editorlm-apply-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const builtin=path.join(root,'stock'),folder=path.join(root,'stage'),bundle=path.join(root,'package.gz');
  await fs.mkdir(builtin);
  await fs.mkdir(folder);
  const row=(name,data)=>({path:'editorlm.editorlm/'+name,data:Buffer.from(data).toString('base64')});
  const files=[row('package.json',JSON.stringify({publisher:'editorlm',name:'editorlm',version:'1.0.0',main:'./out/src/extension.js'})),
    row('out/src/extension.js','module.exports={}'),
    ...Array.from({length:126},(_,i)=>row('sub/'+(i%6)+'/'+i+'.txt',String(i)))];
  const write=entries=>fs.writeFile(bundle,gzipSync(JSON.stringify({format:1,files:entries})));
  await write([...files,row('SUB/0/0.txt','collision')]);
  await assert.rejects(installSnapshot(bundle,folder,builtin),/Invalid component entry/);
  assert.deepEqual(await fs.readdir(folder),[]);
  await write(files);
  const events=[];
  await installSnapshot(bundle,folder,builtin,undefined,event=>events.push(event));
  assert.equal(events.length<=21,true);
  assert.deepEqual(events[0],{phase:'applying',done:0,total:files.length});
  assert.equal(events.at(-1).done,files.length);
  assert(events.every((event,i)=>!i||events[i-1].done<event.done));
  for(const file of files)
    assert.equal((await fs.readFile(path.join(folder,file.path))).toString('base64'),file.data);
  const collision=path.join(root,'collision');
  await fs.mkdir(path.join(collision,'editorlm.editorlm'),{recursive:true});
  await fs.writeFile(path.join(collision,'editorlm.editorlm/package.json'),'preserve');
  await assert.rejects(installSnapshot(bundle,collision,builtin),{code:'EEXIST'});
  assert.equal(await fs.readFile(path.join(collision,'editorlm.editorlm/package.json'),'utf8'),'preserve');
  await fs.rm(collision,{recursive:true});
  await new Promise(resolve=>setTimeout(resolve,55));
  await assert.rejects(fs.stat(collision),{code:'ENOENT'});
});

test('Windows handoff prepares only the next base archive, then startup verifies again and activates without a download',async t=>{
  const {prefetchForInstaller,componentRoot} = require('../access/updates.cjs');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'next-base-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const builtin=path.join(root,'builtin'), core=path.join(builtin,'editorlm');
  await fs.mkdir(core,{recursive:true});
  await fs.writeFile(path.join(core,'package.json'),JSON.stringify({publisher:'editorlm',name:'editorlm',version:'1.3.0',main:'./out/src/extension.js'}));
  await fixtureCore(core);
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const keys=[{id:'test',publicKey:publicKey.export({type:'spki',format:'pem'})}];
  const release=await build({previous:null,platform:'windows',version:'1.3.0',minBase:'1.2.0',directories:[core],key:privateKey,keys});
  const envelope=release.envelope;
  const input={base:'1.0.0',target:'1.2.0',platform:'windows',access:'test',origin:'https://example.invalid',
    signal:new AbortController().signal,remaining:60000,keys,envelope,userData:path.join(root,'user')};
  const original=global.fetch;
  t.after(()=>{global.fetch=original;});
  let grants=0,blocked,mode='complete';
  global.fetch=async(url,opts)=>{
    if(String(url)===input.origin+'/download/components?platform=windows') {
      grants++;
      assert.equal(opts.headers.Authorization,'Bearer test');
      const location='https://editorlmpilotfilesilc.blob.core.windows.net/desktop-installers/1.3.0/windows/EditorLM-Components-1.3.0.json.gz?sp=r&sr=b&spr=https';
      return new Response(null,{status:303,headers:{location}});
    }
    assert.equal(opts.headers,undefined);
    if(mode==='cancel'){
      blocked();
      return new Promise((_,reject)=>opts.signal.addEventListener('abort',()=>reject(opts.signal.reason),{once:true}));
    }
    const data=Buffer.from(release.archive);
    if(mode==='corrupt')data[0]^=1;
    return new Response(data,{headers:{'content-length':String(data.length)}});
  };
  for(const other of [{base:'1.2.0'},{target:'1.1.0'},{target:'1.3.0'},{platform:'macos'},
    {remaining:0},{access:undefined},{envelope:undefined},{signal:AbortSignal.abort()}])
    assert.equal(prefetchForInstaller({...input,...other}),undefined);
  assert.throws(()=>prefetchForInstaller({...input,envelope:{...envelope,signature:'A'.repeat(86)}}),/signature/);
  assert.equal(grants,0);
  const old=componentRoot(input.userData,input.base);
  const next=componentRoot(input.userData,input.target);
  const file=path.join(next,validateEnvelope(envelope,keys,input.platform).sha256+'.gz');
  mode='cancel';
  const gate=new Promise(resolve=>{blocked=resolve;});
  const cancelled=prefetchForInstaller(input);
  await gate; await cancelled.cancel(); await cancelled.done;
  assert.deepEqual(await fs.readdir(next),[]);
  mode='corrupt';
  await prefetchForInstaller(input).done;
  assert.deepEqual(await fs.readdir(next),[]);
  mode='complete';
  const handoff=prefetchForInstaller(input);
  await handoff.done;await handoff.cancel();
  await assert.rejects(fs.stat(old),{code:'ENOENT'});
  assert.deepEqual(await fs.readdir(next),[path.basename(file)]);
  const before=grants;
  const startup={...input,base:input.target,builtin};
  const selected=await components(startup);
  assert.equal(selected.version,'1.3.0');
  assert.equal(grants,before);
  const pointer=path.join(next,'active.json');
  assert.equal(JSON.parse(await fs.readFile(pointer)).pending,true);
  await selected.confirm();
  assert.equal(JSON.parse(await fs.readFile(pointer)).pending,false);
  await prefetchForInstaller(input).done;
  assert.equal(grants,before,'do not pre-stage over a recorded trial or a rejection');
  const second={...input,userData:path.join(root,'other')};
  await prefetchForInstaller(second).done;
  const bad=path.join(componentRoot(second.userData,second.target),path.basename(file));
  const changed=await fs.readFile(bad);changed[0]^=1;await fs.writeFile(bad,changed);
  mode='corrupt';
  assert.equal((await components({...startup,userData:second.userData})).folder,undefined);
  assert.equal(grants,before+2,'tampered files must trigger a new verified download');
});

test('signed snapshots apply on startup, reject incomplete downloads and roll back failed activation',async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'editorlm-update-'));
  t.after(() => fs.rm(dir,{recursive:true,force:true}));
  const builtin = path.join(dir,'builtin'), core = path.join(builtin,'editorlm');
  await fs.mkdir(path.join(core, 'out', 'src'),{recursive:true});
  await fs.writeFile(path.join(core,'package.json'),JSON.stringify({publisher:'editorlm',name:'editorlm',version:'1.0.0',main:'./out/src/extension.js'}));
  const entry = path.join('out','src','extension.js');
  await fixtureCore(core);
  const {privateKey,publicKey} = generateKeyPairSync('ed25519');
  const keys = [{id:'test',publicKey:publicKey.export({format:'pem',type:'spki'})}];
  const platform = process.platform === 'darwin' ? 'macos' : 'windows';
  const context = {base:'0.9.0',platform,userData:path.join(dir,'profile'),builtin,origin:'https://account.example',access:'test',keys};
  let release, version, mode = 'ok', grants = 0;
  async function issue(v,minBase='0.9.0',feature=v) {
    version=v;
    await fs.writeFile(path.join(core,'feature.txt'),feature);
    release = await build({previous:null,platform,version,minBase,directories:[core],key:privateKey,keys});
    return release.envelope;
  }
  const original = global.fetch;
  t.after(() => {global.fetch = original;});
  global.fetch = async (url, options) => {
    if (String(url).startsWith(context.origin)) {
      grants++;
      assert.equal(options.headers.Authorization,'Bearer test');
      const location = 'https://editorlmpilotfilesilc.blob.core.windows.net/desktop-installers/' + version + '/' + platform + '/EditorLM-Components-' + version + '.json.gz?sp=r&sr=b&spr=https';
      return new Response(null,{status:303,headers:{location}});
    }
    assert.equal(options.headers,undefined);
    if (mode === 'interrupt') throw Error('Interrupted');
    const bytes = Buffer.from(release.archive);
    if (mode === 'corrupt') bytes[0] ^= 1;
    return new Response(bytes,{headers:{'content-length':String(bytes.length)}});
  };
  const apply = envelope => components({...context,envelope});
  for (const v of ['0.8.0','0.9.0']) {
    const old = await issue(v, '0.8.0');
    assert.equal((await apply(old)).folder, undefined);
    assert.equal(grants, 0, 'A new full installer must not activate an older component release');
  }
  const first = await issue('1.0.0');
  const progress=[];
  const chosen = await components({...context,envelope:first,report:event=>progress.push(event.phase)});
  assert(progress.includes('downloading') && progress.includes('verified') && progress.at(-1)==='applying');
  assert.equal(await fs.readFile(path.join(chosen.folder,'editorlm.editorlm','package.json'),'utf8'), await fs.readFile(path.join(core,'package.json'),'utf8'));
  await chosen.confirm();
  assert.equal((await apply(first)).folder,chosen.folder);
  const second = await issue('1.1.0');
  const other = generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'});
  assert.throws(() => validateEnvelope(second,[{id:'test',publicKey:other}],platform),/signature/);
  const bad = {...second,signature:'A'.repeat(86)};
  assert.equal((await apply(bad)).folder,chosen.folder);
  for (mode of ['interrupt','corrupt']) assert.equal((await apply(second)).folder,chosen.folder);
  mode='ok';
  const manifest = validateEnvelope(second, keys, platform);
  const pointer = path.join(context.userData, 'User', 'globalStorage', 'editorlm.editorlm', 'desktop-components', context.base, 'active.json');
  const initialPointer = await fs.readFile(pointer, 'utf8');
  const cached = await prepareComponent({...context, manifest});
  assert.equal(await fs.readFile(pointer, 'utf8'), initialPointer, 'Manual download leaves running extensions active');
  const good = await fs.readFile(cached);
  const damaged = Buffer.from(good);
  damaged[0] ^= 1;
  await fs.writeFile(cached, damaged);
  mode = 'interrupt';
  assert.equal((await apply(second)).folder, chosen.folder, 'A damaged cached archive cannot be activated');
  await fs.writeFile(cached, good);
  const beforeRestart = grants;
  const pending = await apply(second);
  assert.equal(grants, beforeRestart, 'Restart applies the verified download without fetching twice');
  await assert.rejects(fs.stat(cached), {code:'ENOENT'});
  assert.notEqual(pending.folder,chosen.folder);
  const pendingPointer = await fs.readFile(pointer, 'utf8');
  const peer = await components({...context, envelope:second, readOnly:true});
  assert.equal(peer.folder, pending.folder);
  await peer.confirm();
  assert.equal(await fs.readFile(pointer, 'utf8'), pendingPointer, 'A second open cannot confirm or roll back a pending update');
  // A window already using the original directory retains all of its files.
  assert.ok(await fs.stat(path.join(chosen.folder,'editorlm.editorlm','package.json')));
  const restored = await apply(second);
  assert.equal(restored.folder,chosen.folder);
  const required = await issue('1.2.0','3.0.0');
  const before=grants;
  assert.equal((await apply(required)).needsBase,true);
  assert.equal(grants,before);
  const approved = require('../access/agents.json');
  const settings = path.join(context.userData,'User','settings.json');
  await fs.writeFile(settings, '{"custom":"keep"}');
  version='1.3.0'; mode='ok';
  release = await build({previous:null,platform,version,minBase:context.base,directories:[],agents:approved,key:privateKey,keys});
  const updated = await apply(release.envelope);
  assert.equal(updated.version,version);
  const agentPath = path.join(updated.folder,'.agent-versions.json');
  assert.deepEqual(JSON.parse(await fs.readFile(agentPath,'utf8')), approved);
  assert.equal(await fs.realpath(path.join(updated.folder,'editorlm')), await fs.realpath(core));
  const peerUpdate = await components({...context, readOnly:true});
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(peerUpdate.folder,'.agent-versions.json'),'utf8')),approved);
  await updated.confirm();
  const afterUpdate = grants;
  assert.equal((await apply(release.envelope)).folder, updated.folder);
  assert.equal(grants,afterUpdate, 'Reopening a verified agent snapshot needs no additional download');
  await assert.rejects(build({previous:null,platform,version,minBase:context.base,directories:[],agents:[approved[0]],key:privateKey,keys}),/agent versions/);
  assert.equal(await fs.readFile(settings,'utf8'),'{"custom":"keep"}');

  // Simulate storage cleanup between launches. Never point the editor to a
  // missing extensions directory. A peer cannot repair the owner's state.
  const confirmed = await fs.readFile(pointer,'utf8');
  await fs.rename(updated.folder,updated.folder+'.missing');
  const offlineOwner=await apply(undefined);
  assert.equal(offlineOwner.folder,chosen.folder);
  const missingPeer=await components({...context,readOnly:true});
  assert.equal(missingPeer.folder,offlineOwner.folder);
  assert.equal(missingPeer.version,offlineOwner.version);
  await missingPeer.confirm();
  assert.equal(await fs.readFile(pointer,'utf8'),confirmed);
  await fs.rename(chosen.folder,chosen.folder+'.missing');
  try {
    assert.equal((await apply(undefined)).folder,undefined);
    assert.equal((await components({...context,readOnly:true})).folder,undefined);
  } finally { await fs.rename(chosen.folder+'.missing',chosen.folder); }
  assert.equal(await fs.readFile(pointer,'utf8'),confirmed);
  const repaired=await apply(release.envelope);
  assert.equal(repaired.version,version);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(repaired.folder,'.agent-versions.json'),'utf8')),approved);
  assert.equal(grants,afterUpdate+1);
  await repaired.confirm();
  // A failed pointer write must leave both this launch and the next one on
  // the previously confirmed snapshot. No uncommitted state can be exposed.
  const next=await issue('1.4.0');
  const rename=fs.rename;
  const deny=t.mock.method(fs,'rename', async(from,to)=>{
    if(to===pointer) throw Object.assign(Error('temporary sharing violation'),{code:'EPERM'});
    return rename(from,to);
  });
  try {
    const unchanged=await apply(next);
    assert.equal(unchanged.folder,repaired.folder);
    await unchanged.confirm();
    assert.equal((await components({...context,readOnly:true})).folder,repaired.folder);
    assert.deepEqual((await fs.readdir(path.dirname(pointer))).filter(f=>f.startsWith('active.json.')),[]);
  } finally { deny.mock.restore(); }
  const retry=await apply(next);
  assert.equal(retry.version,'1.4.0');
  await retry.confirm();

  // A partial cleanup can leave both the snapshot directory and its manifest.
  // Opening that directory without an entry point would strand the user at startup.
  const partial = path.join(retry.folder, 'editorlm.editorlm', entry);
  const confirmedRetry = await fs.readFile(pointer,'utf8');
  await fs.unlink(partial);
  assert.equal((await apply(undefined)).folder,repaired.folder);
  assert.equal((await components({...context,readOnly:true})).folder,repaired.folder);
  assert.equal(await fs.readFile(pointer,'utf8'),confirmedRetry);
  const fixed = await apply(next);
  assert.equal(fixed.version,'1.4.0');
  assert.equal(await fs.readFile(partial,'utf8'),await fs.readFile(path.join(core,entry),'utf8'));
  await fixed.confirm();
  await t.test('a newer signed release can restore the previous payload from its verified archive',async()=>{
    const current=await apply(await issue('1.4.1'));
    await current.confirm();
    // The old directory still exists, but a file outside the entry point is damaged.
    const feature=path.join(fixed.folder,'editorlm.editorlm','feature.txt');
    await fs.writeFile(feature,'damaged');
    const reissued=await issue('1.4.2',context.base,'1.4.0');
    assert.equal(validateEnvelope(reissued,keys,platform).sha256,path.basename(fixed.folder));
    const blocked=t.mock.method(fs,'rename',async(from,to)=>{
      if (path.basename(from)==='extensions' && to===fixed.folder)
        throw Object.assign(Error('temporary sharing violation'),{code:'EPERM'});
      return rename(from,to);
    });
    try {
      assert.equal((await apply(reissued)).folder,current.folder);
      assert.equal((await components({...context,readOnly:true})).folder,current.folder);
      assert.equal(await fs.readFile(feature,'utf8'),'damaged');
    } finally { blocked.mock.restore(); }
    const selected=await apply(reissued);
    assert.equal(selected.version,'1.4.2');
    assert.equal(selected.folder,fixed.folder);
    assert.equal(await fs.readFile(feature,'utf8'),'1.4.0');
    assert.deepEqual((await fs.readdir(path.dirname(pointer))).filter(name=>/^(replaced|stage)-/.test(name)),[]);
    assert.equal(await fs.readFile(path.join(current.folder,'editorlm.editorlm','feature.txt'),'utf8'),'1.4.1');
    await selected.confirm();
    assert.equal((await apply(undefined)).version,'1.4.2');
  });
  // An incomplete but correctly signed build must not replace a working editor.
  const incomplete = await issue('1.5.0');
  await fs.unlink(path.join(core,entry));
  await assert.rejects(issue('1.5.0'),/entry point/);
  // A test-only signer models an incomplete archive from an older packager.
  const {createHash,sign}=require('node:crypto'), {gzipSync,gunzipSync}=require('node:zlib');
  const content=JSON.parse(gunzipSync(release.archive));
  content.files=content.files.filter(row=>row.path!=='editorlm.editorlm/out/src/extension.js');
  release.archive=gzipSync(JSON.stringify(content));
  const payload=Buffer.from(JSON.stringify({...validateEnvelope(incomplete,keys,platform),
    bytes:release.archive.length,sha256:createHash('sha256').update(release.archive).digest('hex')}));
  incomplete.payload=payload.toString('base64url');
  incomplete.signature=sign(null,payload,privateKey).toString('base64url');
  assert.equal((await apply(incomplete)).folder,fixed.folder);
  assert.equal((await components({...context,readOnly:true})).folder,fixed.folder);
});

async function cacheFixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'builtin-cache-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  const folder = path.join(root, 'CachedProfilesData', '__default__profile__');
  const bundled = path.join(root, 'extensions', 'editorlm');
  await fs.mkdir(bundled, {recursive:true});
  await fs.writeFile(path.join(bundled, 'package.json'), '{"version":"2.7.32"}');
  return {root, folder, bundled};
}

function cachedScan(version) {
  return JSON.stringify({input:{type:0, mtime:42}, result:[
    {identifier:{id:'editorlm.editorlm'}, manifest:{version}},
  ]});
}

test('an in-place upgrade invalidates stale localized system scans before the first activation', async t => {
  const {root, folder, bundled} = await cacheFixture(t);
  await refreshBuiltinCache(root, bundled);
  await fs.mkdir(folder, {recursive:true});
  const keep = ['extensions.user.en.cache', 'extensions.builtin.en.cache.bak', 'extensions.builtin.en-US.other.cache'];
  const stale = ['extensions.builtin.en.cache', 'extensions.builtin.zh-cn.cache', 'extensions.builtin.cache'];
  for (const name of [...keep, ...stale]) await fs.writeFile(path.join(folder, name), cachedScan('2.7.29'));
  const current = path.join(folder, 'extensions.builtin.he.cache');
  await fs.writeFile(current, cachedScan('2.7.32'));
  await refreshBuiltinCache(root, bundled);
  await refreshBuiltinCache(root, bundled);
  for (const name of keep) assert.equal(await fs.readFile(path.join(folder, name), 'utf8'), cachedScan('2.7.29'));
  for (const name of stale) await assert.rejects(fs.stat(path.join(folder, name)), {code:'ENOENT'});
  assert.equal(await fs.readFile(current, 'utf8'), cachedScan('2.7.32'));
});

test('same-version caches require a valid EditorLM and each actual activation dependency', async t => {
  const {root, folder, bundled} = await cacheFixture(t);
  await fs.mkdir(folder,{recursive:true});
  const id = 'editorlm.office-open-xml-viewer';
  await fs.writeFile(path.join(bundled,'package.json'), JSON.stringify({version:'2.7.32', extensionDependencies:[id]}));
  const viewer = {identifier:{id}, isValid:true};
  const base = JSON.parse(cachedScan('2.7.32'));
  const [core] = base.result;
  const variants = {
    en:[core], fr:[core,{...viewer,isValid:false}], de:[{...core,isValid:false},viewer],
    es:[core,{identifier:{id:'unrelated'}}], he:[core,viewer]
  };
  for(const [locale,result] of Object.entries(variants))
    await fs.writeFile(path.join(folder,'extensions.builtin.'+locale+'.cache'), JSON.stringify({...base,result}));
  assert.equal(await incompleteBuiltinCache(root,bundled),false,'one complete scan remains');
  const good=path.join(folder,'extensions.builtin.he.cache');
  const before=await fs.readFile(good);
  await fs.unlink(good);
  assert.equal(await incompleteBuiltinCache(root,bundled),true);
  assert.equal((await fs.readdir(folder)).length,4,'diagnosis never mutates the live profile');
  await fs.writeFile(good,before);
  await refreshBuiltinCache(root,bundled);
  assert.deepEqual(await fs.readdir(folder),['extensions.builtin.he.cache']);
});

test('a combined core and viewer update still needs the packaged host catalog',async t=>{
  const {root,folder,bundled}=await cacheFixture(t);
  await fs.mkdir(folder,{recursive:true});
  const scan=path.join(folder,'extensions.builtin.en.cache');
  const id='editorlm.office-open-xml-viewer';
  await fs.writeFile(path.join(bundled,'package.json'),JSON.stringify({version:'2.7.32',extensionDependencies:[id]}));
  const cache=JSON.parse(cachedScan('2.7.32'));
  cache.input.location={path:'/c:/profile/User/globalStorage/editorlm.editorlm/desktop-components/2.7.32/'+'f'.repeat(64)};
  cache.result.push({identifier:{id},isValid:true});
  await fs.writeFile(scan,JSON.stringify(cache));
  assert.equal(await incompleteBuiltinCache(root,bundled),true);
  await refreshBuiltinCache(root,bundled);
  await assert.rejects(fs.stat(scan),{code:'ENOENT'});
  cache.result.push({identifier:{id:'vscode.git'},isValid:true});
  await fs.writeFile(scan,JSON.stringify(cache));
  await refreshBuiltinCache(root,bundled);
  assert.equal(await fs.readFile(scan,'utf8'),JSON.stringify(cache));
});

test('a component update and a rollback follow the selected extension, not the base version', async t => {
  const {root, folder, bundled} = await cacheFixture(t);
  const snapshot = path.join(root, 'snapshot', 'editorlm.editorlm');
  await fs.mkdir(snapshot, {recursive:true});
  await fs.mkdir(folder, {recursive:true});
  await fs.writeFile(path.join(snapshot, 'package.json'), '{"version":"2.7.33"}');
  const scan = path.join(folder, 'extensions.builtin.en.cache');
  await fs.writeFile(scan, cachedScan('2.7.32'));
  await refreshBuiltinCache(root, snapshot);
  await assert.rejects(fs.stat(scan), {code:'ENOENT'});
  await fs.writeFile(scan, cachedScan('2.7.33'));
  await refreshBuiltinCache(root, snapshot);
  assert.equal(await fs.readFile(scan, 'utf8'), cachedScan('2.7.33'));
  await refreshBuiltinCache(root, bundled);
  await assert.rejects(fs.stat(scan), {code:'ENOENT'});
});

test('cache maintenance never follows a redirected profile directory', async t => {
  const {root, folder, bundled} = await cacheFixture(t);
  const outside = path.join(root, 'other-profile');
  await fs.mkdir(outside);
  await fs.mkdir(path.dirname(folder));
  await fs.symlink(outside, folder, process.platform === 'win32' ? 'junction' : 'dir');
  const file = path.join(outside, 'extensions.builtin.en.cache');
  await fs.writeFile(file, cachedScan('2.7.29'));
  await refreshBuiltinCache(root, bundled);
  assert.equal(await fs.readFile(file, 'utf8'), cachedScan('2.7.29'));
});

test('the gate uses the same manifest for cache refresh and Codex and skips a file-open peer', async t => {
  const {root, folder, bundled} = await cacheFixture(t);
  const source = await fs.readFile(path.join(__dirname, '../access/gate.cjs'), 'utf8');
  const start = source.indexOf('const bundled = path.join(app.getAppPath()');
  const end = source.indexOf('if (base || (config.origin.', start);
  assert.ok(start > 0 && end > start && end < source.indexOf('await prepareDesktopMcp({extensionPath,'));
  const startGate = require('node:vm').runInNewContext(
    '(async () => { let componentState, startup, startupExtension; ' + source.slice(start, end) + 'return extensionPath; })', {
      app:{getAppPath:()=>root, getPath:()=>root}, path, base:'2.7.32', platform:'windows',
      config:{origin:'https://example.invalid'}, session:{lease:{}}, __dirname:root,
      fs:require('node:fs'), process:{pid:42, on(){}, kill(){}, argv:[]},
      updates:{components:async()=>({})}, refreshBuiltinCache,
    });
  await fs.mkdir(folder, {recursive:true});
  const file = path.join(folder, 'extensions.builtin.en.cache');
  await fs.writeFile(file, cachedScan('2.7.29'));
  const owner = path.join(root, 'components-owner.json');
  await fs.writeFile(owner, '{"pid":41}');
  assert.equal(await startGate(), bundled);
  assert.equal(await fs.readFile(file, 'utf8'), cachedScan('2.7.29'));
  await fs.unlink(owner);
  await fs.writeFile(path.join(root, 'component-trust.json'), '{"keys":[]}');
  assert.equal(await startGate(), bundled);
  await assert.rejects(fs.stat(file), {code:'ENOENT'});
});

test('every follow-up snapshot carries prior overrides, retains approvals, and replaces only whole extensions',async t => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'elm-snapshot-history-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const core=path.join(dir,'core'), item=path.join(core,'file.txt');
  await fs.mkdir(core);
  const setVersion=v=>fs.writeFile(path.join(core,'package.json'),JSON.stringify({name:'editorlm',publisher:'editorlm',version:v,main:'./out/src/extension.js'}));
  await fixtureCore(core);
  await setVersion('1.2.0');
  await fs.writeFile(item,'first');
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const settings={key:privateKey,keys:[{id:'qa',publicKey:publicKey.export({type:'spki',format:'pem'})}],
    platform:'windows',minBase:'1.0.0',directories:[core],version:'1.2.0'};
  const unpack=release=>JSON.parse(require('node:zlib').gunzipSync(release.archive));
  const agents=require('../access/agents.json');
  await assert.rejects(build(settings),/previous signed snapshot/);
  const original=await build({...settings,previous:null});
  const update={...settings,version:'1.3.0',previous:original,agents,directories:[]};
  const next=await build(update);
  assert.deepEqual(unpack(next).files,unpack(original).files,'agent-only changes must not reset the editor');
  assert.deepEqual(unpack(next).agents,agents);
  // An older test signer may have included a probe in a core carried forward by an agent-only update.
  const {createHash,sign}=require('node:crypto');
  const dirty=unpack(original);
  dirty.files.push({path:'editorlm.editorlm/test/inherited',data:Buffer.from('fixture').toString('base64')});
  const archive=require('node:zlib').gzipSync(JSON.stringify(dirty));
  const payload=Buffer.from(JSON.stringify({...validateEnvelope(original.envelope,settings.keys,settings.platform),
    bytes:archive.length,sha256:createHash('sha256').update(archive).digest('hex')}));
  const envelope={keyId:'qa',payload:payload.toString('base64url'),signature:sign(null,payload,privateKey).toString('base64url')};
  await assert.rejects(prepare({...update,previous:{archive,envelope}}),/test-only component/);
  const replaced={...settings,version:'1.4.0',previous:next};
  assert.deepEqual(unpack(await build(replaced)),unpack(next));
  await fs.writeFile(item,'different');
  await assert.rejects(build(replaced),/newer version/);
  await setVersion('1.1.0');
  await assert.rejects(build(replaced),/newer version/);
  await setVersion('1.3.0');
  await fs.unlink(item);
  const final=unpack(await build(replaced));
  assert.deepEqual(final.files.map(f=>f.path).sort(),
    ['package.json',...Object.keys(coreAdaptations)].map(name=>'editorlm.editorlm/'+name).sort());
  const invalid=agents.map((agent,i)=>i ? agent : {...agent,windows:'f'.repeat(64)});
  await assert.rejects(build({...replaced,agents:invalid}),/checksums changed/);
  for (const [index,pin,pattern] of [[0,'wrong',/Invalid approved/],[1,'f'.repeat(64),/Invalid approved/],
      [0,undefined,/Missing approved/],[0,'e'.repeat(64),/checksums changed/]]) {
    const changed=agents.map((agent,i)=>i===index ? {...agent,windowsEngineSha256:pin} : agent);
    await assert.rejects(build({...replaced,agents:changed}),pattern);
  }
  await fs.unlink(path.join(core,'desktop-ocr.json'));
  await assert.rejects(build(replaced),/adaptation.*desktop-ocr/);
  await fs.unlink(path.join(core,'out/src/extension.js'));
  await assert.rejects(build(replaced),/entry point/);
  assert.deepEqual(final.agents,agents);
  for (const [change,pattern] of [
    [{minBase:'1.1.0'},/same base/],
    [{platform:'macos'},/manifest/],
    [{version:'1.2.0'},/older/],
    [{version:'1.1.0'},/older/],
    [{keys:[]},/signature/],
    [{previous:{...original,archive:next.archive}},/signed manifest/]
  ]) await assert.rejects(build({...update,...change}),pattern);
});

test('packaging rejects unadapted viewers and missing navigation, direction, refresh and worker changes',async t=>{
  const {completeSnapshot}=require('../component_continuity.cjs');
  const input={previous:null,version:'2.1.0',platform:'windows',minBase:'2.0.0'};
  function pack(name,source,extra={}) {
    const data={'package.json':JSON.stringify({name,publisher:'editorlm',version:'1.1.1',main:'./dist/extension.js',...extra}),
      'dist/editorlm-preview-refresh.cjs':'watchLocalFile closedOfficePackage markdownSnapshot',...source};
    return Object.entries(data).map(([p,text])=>({path:'editorlm.'+name+'/'+p,data:Buffer.from(text).toString('base64')}));
  }
  const check=rows=>completeSnapshot(input,rows);
  const refresh='editorlm-preview-refresh.cjs';
  const links=refresh+' editorlm.openSlideAt editorlm.openSlideEvidenceLink editorlm.openPdfEvidenceLink editorlm.openPdfAtPage';
  const mail=pack('email-reader',{'dist/extension.js':refresh+' dir="auto" decode:'});
  const rich=pack('rtf-markdown-editor',{'dist/extension.js':links+' editorlm_attachment','media/editor.bundle.js':'/open-media /open-slide /open-pdf'});
  const office=active=>pack('office-open-xml-viewer',{
    'dist/extension.js':links+' editorlm-slide-navigation.cjs editorlm-word-reading.cjs trackWord wordReadingApi',
    'dist/editorlm-word-reading.cjs':'editorlm-reading-tags/v1 trackWord wordReadingApi selectionSession',
    'dist/editorlm-slide-navigation.cjs':'registerSlideNavigation ooxmlViewer.openSlide editorlm-slide-result',
    'dist/webview.js':'editorlm-reading-tags/v1 elm-reading-chip data-ooxml-selection-surface @media print afterprint editorlm-slides-ready editorlm-show-slide editorlm-slide-result scrollToSlide bytes=0- function sharesParagraphSpacing assets/render-worker-word.js assets/render-worker-sheet.js',
    'dist/assets/render-worker-word.js':'word/document.xml flowBounds function sharesParagraphSpacing',
    'dist/assets/render-worker-sheet.js':'spreadsheet'
  },{activationEvents:['onCommand:ooxmlViewer.openSlide'],contributes:{configuration:{properties:{'ooxmlViewer.mcpServer.enabled':{default:active}}}}});
  const all=[...mail,...rich,...office('never')];
  assert.deepEqual(check(all).files,all);
  const main = './out/src/extension.js';
  const core = pack('editorlm',Object.fromEntries(Object.entries(coreAdaptations).map(([n,m])=>[n,m.join(' ')])),{main});
  const markdown = {
    'extension.js':'editorlm-markdown-direction.cjs editorlm-preview-refresh.cjs markdownSnapshot editorlm.openSlideAt editorlm.openPdfEvidenceLink editorlm-evidence pdf|media|slide',
    'editorlm-markdown-direction.cjs':'direction rtl',
    'editorlm-preview-refresh.cjs':'markdownSnapshot watchLocalFile'
  };
  const full=[...core,...all];
  // A late opener can still have a supported core with PDF.js 4. Verify
  // the shared evidence contract before exercising the 6.x-only hooks.
  assert.deepEqual(check(core).files,core);
  const assets = 'resources/pdf-viewer/assets/';
  const pdf = assets+'pdf.js/';
  const updated = Object.fromEntries(Object.entries(coreAdaptations).map(([n,m])=>[n,m.join(' ')]));
  updated[assets+'main.mjs'] += ' editorlmHost as vscode workerSrc wasmUrl standardFontDataUrl';
  updated[assets+'pdfReadingTags.mjs'] += ' eventBus.on( eventBus.off(';
  updated['out/src/integrations/pdfViewer.js'] += ' resourceRoot wasm-unsafe-eval';
  updated[pdf+'web/viewer.mjs'] += ' editorlmHost = acquireVsCodeApi() VSCodeLinkService';
  for (const part of ['build/pdf.mjs','build/pdf.worker.mjs','build/pdf.renderer.mjs','build/pdf.sandbox.mjs','web/viewer.mjs'])
    updated[pdf+part] = (updated[pdf+part] || '') + ' pdfjsVersion = 6.5.438';
  for (const name of ['jbig2','openjpeg','qcms_bg','quickjs-eval'])
    updated[pdf+'web/wasm/'+name+'.wasm'] = Buffer.from('0061736d01000000','hex');
  const candidate = changes => pack('editorlm',{...updated,...changes},{main});
  check(candidate({}));
  assert.throws(()=>check(candidate({[assets+'main.mjs']:updated[assets+'main.mjs']+' acquireVsCodeApi()'})),/PDF webview API/);
  assert.throws(()=>check(candidate({[assets+'pdfReadingTags.mjs']:updated[assets+'pdfReadingTags.mjs'].replace('eventBus.on(', 'eventBus._on(')})),/adaptation/);
  assert.throws(()=>check(candidate({[pdf+'build/pdf.renderer.mjs']:'wrong renderer'})),/adaptation/);
  assert.throws(()=>check(candidate({[pdf+'web/wasm/qcms_bg.wasm']:'invalid'})),/PDF decoder/);
  checkStagedExtensions(full,markdown);
  assert.throws(()=>checkStagedExtensions(all,markdown),/Missing staged/);
  for (const name of Object.keys(markdown))
    assert.throws(()=>checkStagedExtensions(full,{...markdown,[name]:''}),/Markdown adaptation/);
  // Losing only the active bundle hook must fail even with intact standalone modules, and vice versa.
  for (const [module, marker] of [
    ['extension','_editorlm.waitForAssistantView'], ['extension','EDITORLM_DESKTOP_SELECTED_AGENTS'],
    ['extension','agentProgress'], ['extension','agentInstallPercent'], ['extension','assistantProgressText'],
    ['core/agentHosts','invalid_desktop_assistant_selection'], ['gateway/desktopSession','addDesktopAgent'],
    ['gateway/desktopSession','Codex Audio'], ['gateway/desktopSession','retry-download'],
    ['integrations/desktopStartup','workspace-chat'], ['integrations/capabilityIntegration','addSelectedDesktopAgent'],
    ['integrations/capabilityIntegration','assistantProgressText'], ['ui/capabilityMessages','"audio"'],
    ['ui/desktopAgents','onDesktopAgentAdded'],
    ['extension','registerTagging'], ['extension','registerTagViewers'], ['extension','readTagQuery'],
    ['tagging/registration','editorlm.tagsReady'], ['tagging/viewerMapping','wordLocations'],
    ['tagging/registration','recoverTagPublication'], ['tagging/store','settleScratch'],
    ['tagging/store','disk_full'], ['tagging/presentation','disk_full'],
    ['tagging/publication','reserveScratch'], ['tagging/publication','checkScratch'],
    ['tagging/publication','finishScratch'], ['tagging/publication','settleScratch'],
    ['extension','nestedProjectFolder'], ['shared/projectBoundary','ProjectBoundary'],
    ['extension','checkTagReader'], ['integrations/editorLmBridge','checkTagReader'],
    ['extension','locationMapSha256'], ['tagging/viewerMapping','locationMapSha256'],
    ['tagging/readingSession','retainedWords'], ['integrations/pdfViewer','trackPdfView'],
    ['mcp/server','editorlm_find_tagged'], ['integrations/codexMcpConfig','editorlm_list_tags']
  ]) {
    const target = 'editorlm.editorlm/out/src/' + module + '.js';
    const broken = core.map(row => row.path !== target ? row : {...row,
      data:Buffer.from(Buffer.from(row.data,'base64').toString().replace(marker,'missing')).toString('base64')});
    assert.throws(()=>check(broken),/adaptation/,target);
    assert.throws(()=>checkStagedExtensions([...broken,...all],markdown),/adaptation/,target);
  }
  for (const marker of ['recoverAzureOcr','checkSchoolAccess','openSystemPdf','editorlm.openSlideAt',
    'registerClaudeGuidance','prepareDesktopMcp','codexQueuePatchVersionFamily','RegistryBusyError','initialPage',
    'resultObj.editorlmEvidence','dataset.editorlmEvidence','open-(?:pdf|media|slide)','evidenceLink','printPdf',
    'attachPdfTags','pdfQuad','currentText','sameText','afterprint','editorlm-reading-tags/v1','TagResults','registerWebviewViewProvider']) {
    const broken = core.map(row => ({...row,
      data:Buffer.from(Buffer.from(row.data,'base64').toString().replace(marker,'missing')).toString('base64')}));
    assert.throws(()=>check(broken),/adaptation/,marker);
    assert.throws(()=>checkStagedExtensions([...broken,...all],markdown),/adaptation/,marker);
  }
  for (const file of all) assert.throws(()=>check(all.filter(f=>f!==file)),/adaptation|manifest|worker|entry point/);
  for (const marker of ['editorlm.openSlideAt','/open-slide','dir="auto"','editorlm-slide-result','bytes=0-','closedOfficePackage',
    'wordReadingApi','trackWord','editorlm-reading-tags/v1','elm-reading-chip','data-ooxml-selection-surface','afterprint']) {
    const damaged=all.map(row=>({...row,data:Buffer.from(Buffer.from(row.data,'base64').toString().replace(marker,'missing')).toString('base64')}));
    assert.throws(()=>check(damaged),/adaptation/);
  }
  const stock=all.map(row=>row.path.endsWith('worker-word.js')?{...row,data:Buffer.from('word/document.xml flowBounds').toString('base64')}:row);
  const old=all.find(row=>row.path.endsWith('worker-word.js'));
  assert.throws(()=>check([...stock,{...old,path:old.path.replace('word.js','old.js')}]),/worker/);
  const badIcon=pack('email-reader',{'dist/extension.js':refresh+' dir="auto" decode:'},
    {contributes:{viewsContainers:{activitybar:[{icon:'media/missing.svg'}]}}});
  assert.throws(()=>check(badIcon),/icon/);
  assert.throws(()=>check(office('always')),/MCP/);
  const changeManifest=(list,properties)=>list.map(row=>!row.path.endsWith('/package.json') ? row : {...row,
    data:Buffer.from(JSON.stringify({...JSON.parse(Buffer.from(row.data,'base64')), ...properties})).toString('base64')});
  const oldViewer=changeManifest(office('never'),{version:'0.86.5'});
  assert.throws(()=>check(oldViewer),/Office viewer version/);
  const v='2.7.60';
  const {commands,views}=require('../../package.json').contributes;
  const current=changeManifest(core,{version:v,contributes:{commands,views}});
  // The active esbuild output and retained tsc modules must each route the
  // space error to the same five translations. Neither can mask the other.
  const presentation='out/src/tagging/presentation.js', messages='out/src/tagging/tagMessages.js';
  const call='return (0, tagMessages_js_1.tagText)((0, files_js_1.problem)(error).code, {}, locale);';
  const lookup='return (0, interfaceLocale_js_1.message)(exports.tagMessages, locale, key, params);';
  const table='exports.tagMessages = {\n  disk_full: {\n'+
    '    en: "Disk space",\n    he: "אין מספיק מקום",\n    fr: "Espace insuffisant, libérez",\n'+
    '    es: "Sin espacio",\n    ar: "مساحة غير كافية",\n  },\n};';
  const source='selectionKey\nconst tagMessages_js_1 = require("./tagMessages.js");\n'+call;
  const labels='exports.tagText = tagText;\n'+table+'\n'+lookup;
  const entry=main.slice(2), bundled=updated[entry]+'\n// tagging/presentation.js\n"tagging/presentation.js"\n'+
    source.replace('require("./tagMessages.js")','require_tagMessages()')+'\n// tagging/tagMessages.js\n"tagging/tagMessages.js"\n'+
    labels.replaceAll('exports.', 'exports2.').replaceAll('é','\\xe9').replace(/[\u0080-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
  const translated={...updated,[presentation]:source,[messages]:labels,[entry]:bundled};
  const release=(version,contents)=>pack('editorlm',contents,{main,version,contributes:{commands,views}});
  const verify=(version,contents,ok)=>{
    const rows=release(version,contents);
    for(const run of [()=>completeSnapshot({...input,version,minBase:version},rows),
      ()=>checkStagedExtensions([...rows,...all],markdown)]) {
      if(ok) assert.doesNotThrow(run,version);
      else assert.throws(run,/adaptation/,version);
    }
  };
  for(const version of ['2.7.65','2.7.60066','2.8.0','2.8.2','2.8.60000','2.8.60002']){
    verify(version,updated,true);
    verify(version,{...updated,[presentation]:'selectionKey',[messages]:labels},false);
  }
  for(const version of ['2.8.3','2.8.60003','2.9.0']){
    verify(version,translated,true);
    verify(version,updated,false);
  }
  const damaged=(name,marker,replacement='missing')=>{
    const changed=translated[name].replace(marker,replacement);
    assert.notEqual(changed,translated[name],marker);
    verify('2.8.3',{...translated,[name]:changed},false);
  };
  damaged(presentation,'selectionKey');
  damaged(presentation,'require("./tagMessages.js")','require("./other.js") /* disk_full */');
  damaged(presentation,'problem)(error).code');
  damaged(presentation,'{}, locale','{}, "en"');
  damaged(messages,'exports.tagText = tagText');
  damaged(messages,'tagMessages, locale','tagMessages, "en"');
  damaged(entry,'tagMessages_js_1.tagText');
  for(const name of [entry,messages]){
    damaged(name,'disk_full:','other:');
    for(const lang of ['en','he','fr','es','ar'])damaged(name,lang+': "',lang+'X: "');
  }
  damaged(messages,'Espace insuffisant, libérez','Disk space');
  damaged(messages,'exports.tagMessages = {','exports.other = {');
  damaged(entry,'require_tagMessages()','require_other()');
  verify('2.8.3',{...translated,[entry]:bundled.replace('require_tagMessages()', 'other()')+
    '\n// tagging/other.js\nvar tagMessages_js_1 = require_tagMessages();'},false);
  damaged(messages,'אין מספיק מקום','');
  damaged(entry,'Sin espacio','Otro espacio');
  const { [messages]:omitted, ...missingTable }=translated;
  verify('2.8.60003',missingTable,false);

  for(const [platform,minBase] of [['windows','2.7.56'],['macos','2.7.45']]){
    const snapshot=files=>completeSnapshot({...input,platform,minBase,version:v},files);
    assert.throws(()=>snapshot(current),/matching Word viewer/);
    assert.throws(()=>snapshot([...current,...oldViewer]),/Office viewer version/);
    const ready=changeManifest(office('never'),{version:'0.86.6'});
    assert.throws(()=>snapshot([...changeManifest(current,{contributes:{}}),...ready]),/tagging activation/);
    assert.doesNotThrow(()=>snapshot([...current,...ready]));
    if (platform === 'macos') {
      const {verifyReleaseContents}=require('./verify-mac-components.cjs');
      const verify=(files,version=v,extra={})=>verifyReleaseContents({format:1,files,...extra},
        require('../access/updates.cjs'),minBase,version);
      const pair=[...current,...ready];
      assert.deepEqual(verify(pair),new Set(['editorlm.editorlm','editorlm.office-open-xml-viewer']));
      const prior=changeManifest(core,{version:'2.7.59'});
      assert.deepEqual(verify(prior,'2.7.59'),new Set(['editorlm.editorlm']));
      assert.throws(()=>verify([...prior,...ready],'2.7.59'),/Unexpected component/);
      assert.throws(()=>verify(current),/Missing component/);
      assert.throws(()=>verify([...current,...oldViewer]),/Office viewer version/);
      assert.throws(()=>verify([...prior,...ready]),/core version/);
      assert.throws(()=>verify([...pair,...mail]),/Unexpected component/);
      assert.throws(()=>verify([...pair,pair[0]]),/duplicate/);
      assert.throws(()=>verify(pair,v,{agents:[]}),/agent change/);
      assert.throws(()=>verify([...pair,{path:'editorlm.editorlm/school-mcp/file.js',data:'YQ=='}]),/Unexpected path/);
      assert.throws(()=>verify(pair.filter(row=>!row.path.endsWith('/editorlm-word-reading.cjs'))),/adaptation/);
    }
    for(const name of ['toolbar.js','rows.js','results.js','panel.js','panel.css']){
      assert.throws(()=>snapshot([...current.filter(f=>!f.path.endsWith('/tagging/'+name)),...ready]),/adaptation/);
    }
  }
  assert.throws(()=>check([...mail,mail[0]]),/duplicate/);
  assert.throws(()=>check([...mail,{...mail[1],path:mail[1].path.replace('dist','Dist')}]),/duplicate/);
  assert.throws(()=>check([...mail,{...mail[1],path:'editorlm.email-reader/../secret'}]),/Invalid/);
});

test('accept only a fully reviewed viewer replacement and reject stale files after installation', async t=>{
  const {collect, verifyTransition, verifyInstalled} = require('./reviewed-component-files.cjs');
  const {createHash}=require('node:crypto');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'reviewed-files-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const core='editorlm.editorlm',office='editorlm.office-open-xml-viewer';
  const encode=text=>Buffer.from(text).toString('base64');
  const row=(name,text)=>({path:name,data:encode(text)});
  const pkg=(id,version)=>row(id+'/package.json',JSON.stringify({
    publisher:'editorlm',name:id.split('.')[1],version,main:'extension.js'
  }));
  const oldWorker=office+'/dist/assets/render-worker-a.js';
  const worker=office+'/dist/assets/render-worker-b.js';
  const pdf=core+'/resources/pdf-viewer/assets/';
  const shared=[row(core+'/desktop-service.json','service'),row(core+'/desktop-ocr.json','ocr'),
    row(core+'/extension.js','core'),row(office+'/extension.js','office'),row(office+'/layout.js','layout')];
  const previous=[pkg(core,'2.7.63'),pkg(office,'0.86.6'),...shared,row(oldWorker,'old'),row(pdf+'old.mjs','old')];
  const next=[pkg(core,'2.7.64'),pkg(office,'0.92.0'),...shared,row(worker,'current'),row(pdf+'new.mjs','new')];
  async function stage(folder,rows){
    for(const file of rows){
      const target=path.join(folder,file.path);
      await fs.mkdir(path.dirname(target),{recursive:true});
      await fs.writeFile(target,Buffer.from(file.data,'base64'));
    }
  }
  async function proof(name,rows){
    const dir=path.join(root,name);
    await stage(dir,rows);
    const bytes=Buffer.from(JSON.stringify(collect([path.join(dir,office),path.join(dir,core)])));
    const receipt={file:path.join(root,name+'.json'),sha256:createHash('sha256').update(bytes).digest('hex')};
    await fs.writeFile(receipt.file,bytes);
    return receipt;
  }
  const receipt=await proof('approved',next);
  const check=rows=>verifyTransition(previous,rows,receipt);
  const approved=check([...next].reverse());
  assert.throws(()=>verifyTransition(previous,next),/Dropped prior/);
  assert.throws(()=>verifyTransition(previous,next,{...receipt,sha256:'0'.repeat(64)}),/checksum/);
  assert.throws(()=>check(next.filter(f=>!f.path.startsWith(office+'/'))),/previous extension/);
  const missingCore=next.filter(f=>f.path!==core+'/extension.js');
  const badApproval=await proof('core-without-entry',missingCore);
  assert.throws(()=>verifyTransition(previous,missingCore,badApproval),/Dropped prior/);
  const unchanged=[...previous];
  assert.doesNotThrow(()=>verifyTransition(previous,unchanged));
  const partial=next.map(f=>f.path===worker?{...f,data:encode('bad'),bytes:Buffer.from('current')}:f);
  assert.throws(()=>check(partial),/reviewed file list/);
  for(const obsolete of [row(oldWorker,'old'),row(pdf+'old.mjs','old')])
    assert.throws(()=>check([...next,obsolete]),/reviewed file list/);
  for(const file of [worker,office+'/layout.js',pdf+'new.mjs']){
    assert.throws(()=>check(next.filter(f=>f.path!==file)),/reviewed file list/);
    assert.throws(()=>check(next.map(f=>f.path===file?{...f,data:encode('wrong')}:f)),/reviewed file list/);
  }
  for(const name of ['desktop-service.json','desktop-ocr.json']){
    const changed=next.map(row=>row.path===core+'/'+name?{...row,data:encode('changed')}:row);
    const altered=await proof('altered-'+name,changed);
    assert.throws(()=>verifyTransition(previous,changed,altered),/Missing or changed/);
    assert.throws(()=>check(next.filter(f=>f.path!==core+'/'+name)),/Dropped prior/);
  }
  for(const [id,version] of [[core,'2.7.63'],[office,'0.86.6'],[office,'0.86.5']]){
    const stale=next.map(f=>f.path===id+'/package.json'?pkg(id,version):f);
    const matching=await proof('stale-'+version,stale);
    assert.throws(()=>verifyTransition(previous,stale,matching),/newer version/);
  }
  assert.throws(()=>check([...next,next[0]]),/Duplicate/);
  assert.throws(()=>check([...next,row(worker.replace('/dist/','/Dist/'),'same')]),/Duplicate/);
  assert.throws(()=>verifyTransition([...previous,previous[0]],next,receipt),/Duplicate/);
  const installed=path.join(root,'installed');
  await stage(installed,next);
  verifyInstalled(installed,approved);
  await stage(installed,[row(oldWorker,'old')]);
  assert.throws(()=>verifyInstalled(installed,approved),/Stale/);
  await fs.unlink(path.join(installed,oldWorker));
  await stage(installed,[row(worker,'altered')]);
  assert.throws(()=>verifyInstalled(installed,approved),/altered/);
  await fs.unlink(path.join(installed,worker));
  assert.throws(()=>verifyInstalled(installed,approved),/missing/);
});
