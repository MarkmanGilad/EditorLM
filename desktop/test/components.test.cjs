'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const {generateKeyPairSync} = require('node:crypto');
const {build} = require('../package_components.cjs');
const {refreshBuiltinCache} = require('../access/builtin-cache.cjs');
const {components, validateEnvelope, prepareComponent} = require('../access/updates.cjs');

test('signed snapshots apply on startup, reject incomplete downloads and roll back failed activation',async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'editorlm-update-'));
  t.after(() => fs.rm(dir,{recursive:true,force:true}));
  const builtin = path.join(dir,'builtin'), core = path.join(builtin,'editorlm');
  await fs.mkdir(path.join(core, 'out', 'src'),{recursive:true});
  await fs.writeFile(path.join(core,'package.json'),JSON.stringify({publisher:'editorlm',name:'editorlm',version:'1.0.0',main:'./out/src/extension.js'}));
  const entry = path.join('out','src','extension.js');
  await fs.writeFile(path.join(core,entry),'exports.activate = () => {};');
  const {privateKey,publicKey} = generateKeyPairSync('ed25519');
  const keys = [{id:'test',publicKey:publicKey.export({format:'pem',type:'spki'})}];
  const platform = process.platform === 'darwin' ? 'macos' : 'windows';
  const context = {base:'0.9.0',platform,userData:path.join(dir,'profile'),builtin,origin:'https://account.example',access:'test',keys};
  let release, version, mode = 'ok', grants = 0;
  async function issue(v,minBase='0.9.0',feature=v) {
    version=v;
    await fs.writeFile(path.join(core,'feature.txt'),feature);
    release = await build({platform,version,minBase,directories:[core],key:privateKey,keys});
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
  const chosen = await apply(first);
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
  release = await build({platform,version,minBase:context.base,directories:[],agents:approved,key:privateKey,keys});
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
  await assert.rejects(build({platform,version,minBase:context.base,directories:[],agents:[approved[0]],key:privateKey,keys}),/agent versions/);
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
  await fs.unlink(path.join(core,entry));
  const incomplete = await issue('1.5.0');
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
    '(async () => { let componentState; ' + source.slice(start, end) + 'return extensionPath; })', {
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
